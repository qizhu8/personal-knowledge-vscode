import type * as vscode from "vscode";
import { requireNativeChatHost } from "./chat-controller-runtime";
import type { NativeModelHost } from "./chat-native-ports";
import { createHash } from "crypto";
import { ChatInferenceClock } from "./chat-inference-timing";
import { ApiChatMessage, ApiChatRequest, ApiChatToolEvent, ChatImage, ChatPluginExecutionError, decodeChatImage, createChatToolLoop, parseChatToolLoopCheckpoint, toolBudgetSummary, chatInferenceOutputByteLimit, chatTransportReceipt, chatToolRoundBudgetNotice } from "./api-chat-client";
import { bindNativeContinuationAdapter, ChatNativeContinuationSuspendedError, nativeContinuationConfiguration, nativePublicRequestCompletionScope, parseChatNativeContinuation } from "./chat-native-continuation";
import type { NativeContinuationAdapter, NativePublicRequestCompletion, NativePublicRequestCompletionReceipt } from "./chat-native-continuation";
import { ChatBudgetExceededError, ChatModelProfile, ChatTokenUsage, checkReportedOutput, reportedReasoningTokens, reportedCopilotUsage } from "./api-chat-models";
import { abortable } from "./api-chat-tools";
import { executeChatToolBatch } from "./chat-tool-execution";
import { discoverCopilotSdkModels, isCopilotSdkModel, streamCopilotSdkChat, type CopilotSdkDeps } from "./api-chat-copilot-sdk";
import { hasModelCustody, modelIterator, modelOperation, startModelCustody } from "./chat-model-custody";
import { bindStoppedCheckpointIdentity, hasStoppedCheckpointCustody, inheritStoppedCheckpoint, stoppedCheckpointBoundary, stoppedCheckpointLoopClosed } from "./chat-stopped-checkpoint";

export interface VscodeChatModel extends vscode.LanguageModelChat {
  maxOutputTokens?: number;
  capabilities?: { toolCalling?: boolean | number; imageInput?: boolean };
}

export function sortVscodeModelsAutoFirst(models: readonly VscodeChatModel[]): VscodeChatModel[] {
  const isAuto = (model: VscodeChatModel) => /^auto$/i.test(model.id) || /^auto$/i.test(model.name);
  return [...models].sort((a, b) => Number(isAuto(b)) - Number(isAuto(a)));
}

class VscodeChatError extends Error {}
export class VscodeModelsUnavailableError extends Error {}

export function isVscodeModelAccessError(error: unknown): error is Error & { code: string } {
  return error instanceof Error && "code" in error && typeof error.code === "string" && ["NoPermissions", "NotFound"].includes(error.code);
}

function errorChainText(error: unknown): string[] {
  const parts: string[] = [];
  for (let current = error, depth = 0; current && depth < 4; depth++) {
    if (current instanceof Error) {
      parts.push(current.message);
      if ("code" in current && typeof current.code === "string") parts.push(current.code);
      current = (current as Error & { cause?: unknown }).cause;
    } else { if (typeof current === "string") parts.push(current); break; }
  }
  return parts.filter(Boolean);
}

export function isTransientNetworkError(error: unknown): boolean {
  if (isVscodeModelAccessError(error) || error instanceof VscodeChatError) return false;
  return /fetch failed|GOAWAY|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENETUNREACH|EAI_AGAIN|socket hang up|other side closed|network ?error|UND_ERR_SOCKET|UND_ERR_CLOSED/i.test(errorChainText(error).join(" "));
}

const networkReasons: Array<[RegExp, string]> = [
  [/GOAWAY/i, "HTTP/2 GOAWAY"], [/ECONNRESET|other side closed|socket hang up/i, "connection reset"],
  [/ECONNREFUSED/i, "connection refused"], [/ETIMEDOUT/i, "connection timed out"], [/ENETUNREACH/i, "network unreachable"],
  [/EAI_AGAIN/i, "DNS lookup failed"], [/EPIPE|UND_ERR_SOCKET|UND_ERR_CLOSED/i, "socket closed"], [/fetch failed|network ?error/i, "fetch failed"],
];

// Provider messages can contain secrets, so only fixed classifications are surfaced.
export function modelFailureReason(error: unknown): string {
  const text = errorChainText(error).join(" ");
  return networkReasons.filter(([pattern]) => pattern.test(text)).map(([, label]) => label).slice(0, 2).join(", ");
}

export function assertVscodeModelCallable(vendor: string): void {
  if (vendor === "copilotcli") throw new VscodeChatError("Copilot CLI models are catalog-only in the current provider, not callable through the VS Code Language Model API. Choose a request-capable VS Code model or configure an API provider; PKM does not invoke Copilot Agent Host.");
}

export function vscodeModelProfile(model: VscodeChatModel): ChatModelProfile {
  if (!Number.isSafeInteger(model.maxInputTokens) || model.maxInputTokens < 256) throw new VscodeChatError("This model does not report a usable input limit.");
  return {
    id: `vscode:${encodeURIComponent(model.vendor)}:${encodeURIComponent(model.id)}`, model: model.id,
    label: `${model.name} · ${model.vendor === "copilot-sdk" ? "Copilot SDK" : model.vendor}`, status: "active", contextWindow: model.maxInputTokens,
    maxOutputTokens: Math.min(Number.isSafeInteger(model.maxOutputTokens) && model.maxOutputTokens! > 0 ? model.maxOutputTokens! : 4096, Math.floor(model.maxInputTokens / 4)),
    currency: "", includeUsage: false, outputTokenParameter: "max_tokens",
    imageInput: model.capabilities?.imageInput === true,
  };
}

export async function discoverVscodeModels(host: NativeModelHost = requireNativeChatHost(), signal?: AbortSignal,
  vendor?: "copilot" | "copilot-sdk", custody?: { signal: AbortSignal }, sdk?: CopilotSdkDeps): Promise<VscodeChatModel[]> {
  if (vendor !== "copilot-sdk" && !host.lm?.selectChatModels) throw new Error("This VS Code version does not provide the Language Model API. Use an API provider instead.");
  try {
    if (signal?.aborted) throw new Error("Request cancelled.");
    // Neither provider's startup should wait for the other provider's catalog.
    const pending = Promise.all([
      vendor === "copilot-sdk" ? Promise.resolve([]) : custody
        ? modelOperation(custody, () => vendor ? host.lm.selectChatModels({ vendor }) : host.lm.selectChatModels())
        : Promise.resolve().then(() => vendor ? host.lm.selectChatModels({ vendor }) : host.lm.selectChatModels()),
      vendor !== "copilot" && host.authentication ? discoverCopilotSdkModels(host, signal, sdk, false, !custody, custody) : Promise.resolve([]),
    ]);
    const [nativeModels, sdkModels] = signal && !custody ? await abortable(pending, signal) : await pending;
    const models = [...nativeModels.filter(model => model.vendor !== "copilotcli" && (!vendor || model.vendor === vendor)), ...sdkModels as unknown as VscodeChatModel[]];
    if (signal?.aborted) throw new Error("Request cancelled.");
    if (!models.length) throw new VscodeModelsUnavailableError("No VS Code models callable through the Language Model API are available. Copilot CLI catalog-only entries are excluded. Sign in to a request-capable provider or configure an API connection.");
    return sortVscodeModelsAutoFirst(models);
  } catch (error) {
    if (signal?.aborted) throw new Error("Request cancelled.");
    if (error instanceof Error && error.message.startsWith("No VS Code models")) throw error;
    throw new Error("Cannot access VS Code models. Check sign-in, extension permission and your organization policy.");
  }
}

function modelAuthority(host: NativeModelHost, signal: AbortSignal, sdk: boolean) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  const runtime = sdk ? host.sdkRuntime : undefined;
  let subscription: { dispose(): void } | undefined;
  try { subscription = runtime?.onDidRevoke(cancel); }
  catch (error) { signal.removeEventListener("abort", cancel); throw error; }
  return { signal: controller.signal,
    assertCurrent() { host.assertCurrent?.(); runtime?.assertCurrent(); },
    dispose() { signal.removeEventListener("abort", cancel); subscription?.dispose(); } };
}

export function startVscodeModelDiscovery(host: NativeModelHost, signal: AbortSignal,
  vendor: "copilot" | "copilot-sdk" | undefined, assertCurrent: () => void,
  sdk?: CopilotSdkDeps & { dispose(): Promise<void> }) {
  let models: VscodeChatModel[] | undefined;
  const authority = modelAuthority(host, signal, vendor === "copilot-sdk");
  const execution = startModelCustody({ signal: authority.signal }, () => {
    assertCurrent(); authority.assertCurrent();
  }, async request => {
    models = await discoverVscodeModels(host, request.signal, vendor, request, sdk);
  }, async () => { try { await sdk?.dispose(); } finally { authority.dispose(); } }, error => host.isUnknownSettlement?.(error) === true);
  return { result: execution.result.then(() => models!), settled: execution.settled };
}

export type VscodeChatRequest = Pick<ApiChatRequest, "messages" | "purpose" | "signal" | "timeoutMs" | "maxOutputTokens" | "thinkingBudget" | "maxToolRounds" | "hardToolRoundLimit" | "onHardToolRoundLimit" | "loopReviewAfterMs" | "loopReviewClock" | "loopExemptTools" | "onToolLoopNotice" | "contextWindow" | "onImage" | "tools" | "onTool" | "onToolResultContext" | "onToolResultsContext" | "beforeRound" | "afterRound" | "beforeWork" | "prepareContext" | "beforeFinish" | "automaticKnowledge" | "onTransportPrepared" | "onTransportSent" | "afterTools" | "onStage" | "onModelActivity" | "onUsage" | "onUsageMetadata" | "onInferenceTiming" | "onOutputBudgetWarning" | "onThinking" | "nativeContinuation" | "onNativeContinuationBoundary" | "nativeCompletionScope">;
type NativePart = { value?: string; callId?: string; name?: string; input?: unknown; data?: Uint8Array; mimeType?: string };

const completionTextLimit = 1_000_000;
const nativeCompletionObservations = new WeakMap<VscodeChatRequest, NativeCompletionObservation>();
function nativeCompletionToolFailed(event: ApiChatToolEvent): boolean {
  if (event.status === "failed") return true;
  if (event.status !== "complete" || event.result === undefined) return false;
  try {
    const result: unknown = JSON.parse(event.result);
    if (!result || typeof result !== "object" || Array.isArray(result)) return false;
    const value = result as Record<string, unknown>;
    return !!value.error || value.ok === false || typeof value.exitCode === "number" && value.exitCode !== 0
      || ["failed", "cancelled", "timed-out", "output-limit"].includes(String(value.state));
  } catch { return false; }
}
class NativeCompletionObservation {
  eligible = true;
  finished = false;
  completedRounds = 0;
  length = 0;
  readonly text = createHash("sha256");
  readonly transports = createHash("sha256");
  readonly calls = createHash("sha256");
  readonly images: ChatImage[] = [];
  matchesBinding?: () => boolean;
  private readonly pending = new Set<Promise<void>>();
  private callbackFailed = false;
  private trackingOverflow = false;
  checkBinding(): void {
    if (this.matchesBinding && !this.matchesBinding()) this.eligible = false;
  }
  track(value: unknown): void {
    if (!value || typeof (value as { then?: unknown }).then !== "function") return;
    const work = Promise.resolve(value).then(() => {}, () => { this.callbackFailed = true; this.eligible = false; });
    if (this.pending.size >= 512) { this.eligible = false; this.trackingOverflow = true; return; }
    this.pending.add(work);
    void work.then(() => this.pending.delete(work));
  }
  async drain(): Promise<void> {
    while (this.pending.size) await Promise.all(this.pending);
    if (this.callbackFailed) throw new Error("Native public request callback work failed.");
    if (this.trackingOverflow) throw new Error("Native public request callback tracking limit exceeded; no completion evidence.");
  }
}

function nativeCompletionConfiguration(model: VscodeChatModel, request: VscodeChatRequest): string {
  return createHash("sha256").update(JSON.stringify({
    native: nativeContinuationConfiguration(model, request), scope: nativePublicRequestCompletionScope(request.nativeCompletionScope),
    maxToolRounds: request.maxToolRounds, hardToolRoundLimit: request.hardToolRoundLimit,
    loopReviewAfterMs: request.loopReviewAfterMs, loopExemptTools: request.loopExemptTools, continuation: request.nativeContinuation,
  })).digest("hex");
}
function nativeCompletionModelBinding(model: VscodeChatModel, host: NativeModelHost): unknown[] {
  return [model.vendor, model.id, model.name, model.version, model.family, model.maxInputTokens, model.maxOutputTokens,
    JSON.stringify(model.capabilities), "copilotSdk" in model, model.sendRequest, model.countTokens,
    host.assertCurrent, host.LanguageModelChatMessage?.User, host.LanguageModelChatMessage?.Assistant, host.CancellationTokenSource,
    ...["LanguageModelTextPart", "LanguageModelToolCallPart", "LanguageModelToolResultPart", "LanguageModelDataPart", "LanguageModelThinkingPart"]
      .map(key => (host as unknown as Record<string, unknown>)[key])];
}
function nativeCompletionReferences(model: VscodeChatModel, request: VscodeChatRequest, host: NativeModelHost): unknown[] {
  return [...nativeCompletionModelBinding(model, host), request.signal, request.tools, request.automaticKnowledge, request.automaticKnowledge?.includes,
    ...Object.keys(request).sort().filter(key => typeof (request as unknown as Record<string, unknown>)[key] === "function")
      .map(key => (request as unknown as Record<string, unknown>)[key]),
    ...request.tools?.flatMap(tool => [tool, tool.execute, tool.readVersion]) || []];
}

/** Completion evidence witnesses public iterator exhaustion, not an unexposed provider finish reason or task quiescence. */
export function createVscodeContinuationAdapter(model: VscodeChatModel,
  host: NativeModelHost = requireNativeChatHost()): NativeContinuationAdapter {
  const proofs = new WeakMap<object, { request: VscodeChatRequest; references: unknown[]; receipt: NativePublicRequestCompletionReceipt }>();
  const adapterBinding = nativeCompletionModelBinding(model, host);
  let outstanding = 0;
  return bindNativeContinuationAdapter(async (request, onText) => {
    const currentBinding = nativeCompletionModelBinding(model, host);
    if (currentBinding.length !== adapterBinding.length || currentBinding.some((entry, index) => entry !== adapterBinding[index]))
      throw new Error("Native continuation adapter model/host binding changed; no model was invoked.");
    if (request.nativeCompletionScope === undefined) return streamVscodeChat(model, request, onText, host);
    const scope = nativePublicRequestCompletionScope(request.nativeCompletionScope);
    if (model.vendor === "copilot-sdk" || "copilotSdk" in model) throw new Error("SDK-managed sessions cannot certify native public request completion.");
    const configurationSha256 = nativeCompletionConfiguration(model, request), references = nativeCompletionReferences(model, request, host);
    const observation = new NativeCompletionObservation();
    observation.matchesBinding = () => {
      try {
        const current = nativeCompletionReferences(model, request, host);
        return nativeCompletionConfiguration(model, request) === configurationSha256
          && current.length === references.length && current.every((entry, index) => entry === references[index]);
      } catch { return false; }
    };
    const executionRequest = { ...request };
    inheritStoppedCheckpoint(request, executionRequest);
    const voidCallbacks = ["onImage", "onTool", "onUsage", "onThinking", "onUsageMetadata", "onInferenceTiming", "onOutputBudgetWarning",
      "onStage", "onModelActivity", "onHardToolRoundLimit", "onTransportPrepared", "onTransportSent"] as const;
    for (const key of voidCallbacks) {
      const callback = request[key];
      if (callback || key === "onTool") Object.assign(executionRequest, { [key]: (...args: unknown[]) => {
        if (key === "onTool") observation.checkBinding();
        if (key === "onTool" && nativeCompletionToolFailed(args[0] as ApiChatToolEvent)) observation.eligible = false;
        if (key === "onHardToolRoundLimit") observation.eligible = false;
        if (key === "onUsageMetadata" && args[0] === false) observation.eligible = false;
        try { observation.track((callback as ((...args: unknown[]) => unknown) | undefined)?.(...args)); }
        catch (error) { observation.eligible = false; throw error; }
      } });
    }
    if (request.onToolLoopNotice) executionRequest.onToolLoopNotice = (...args) => {
      observation.eligible = false; return request.onToolLoopNotice!(...args);
    };
    nativeCompletionObservations.set(executionRequest, observation);
    try {
      await streamVscodeChat(model, executionRequest, text => { observation.track(onText(text)); }, host);
      await observation.drain();
      if (request.signal.aborted) throw new Error("Request cancelled.");
      const currentReferences = nativeCompletionReferences(model, request, host);
      if (!observation.finished || !observation.eligible || outstanding >= 1024
        || nativeCompletionConfiguration(model, request) !== configurationSha256
        || references.length !== currentReferences.length || references.some((value, index) => value !== currentReferences[index])) return;
      const receipt: NativePublicRequestCompletionReceipt = {
        schema: "pkm.chat.native-public-request-completion/v1", settlement: "native-stream-exhausted-and-awaited-work/v1",
        scope, configurationSha256, transportSha256: observation.transports.digest("hex"), toolCallsSha256: observation.calls.digest("hex"),
        responseSha256: observation.text.digest("hex"), responseUtf16Length: observation.length,
        imagesSha256: createHash("sha256").update(JSON.stringify(observation.images)).digest("hex"),
        imageCount: observation.images.length, completedRounds: observation.completedRounds,
      };
      const proof = Object.create(null) as object;
      Object.defineProperty(proof, "toJSON", { value: () => { throw new Error("Native public request completion evidence is nonpersisted and cannot cross a DTO/proxy boundary."); } });
      Object.freeze(proof);
      proofs.set(proof, { request, references, receipt }); outstanding++;
      return proof as NativePublicRequestCompletion;
    } catch (error) {
      await observation.drain();
      throw error;
    } finally { nativeCompletionObservations.delete(executionRequest); }
  }, (value, claim) => {
    const record = value && typeof value === "object" ? proofs.get(value) : undefined;
    if (!record) throw new Error("Unrecognized, mismatched or already consumed native public request completion evidence.");
    if (claim.request !== record.request || claim.request.signal.aborted)
      throw new Error("Native public request completion request/model/scope/response binding changed or was cancelled.");
    const refs = nativeCompletionReferences(model, claim.request, host), images = claim.images === undefined ? [] : claim.images;
    if (!Array.isArray(images) || images.length > 2) throw new Error("Invalid native public request completion images.");
    for (const image of images) {
      if (!image || Object.keys(image).sort().join() !== "dataBase64,label,mimeType")
        throw new Error("Invalid native public request completion images.");
      decodeChatImage(image);
    }
    if (model.vendor === "copilot-sdk" || "copilotSdk" in model
      || nativeCompletionConfiguration(model, claim.request) !== record.receipt.configurationSha256
      || JSON.stringify(nativePublicRequestCompletionScope(claim.scope)) !== JSON.stringify(record.receipt.scope)
      || refs.length !== record.references.length || refs.some((entry, index) => entry !== record.references[index])
      || typeof claim.text !== "string" || claim.text.length > completionTextLimit
      || claim.text.length !== record.receipt.responseUtf16Length
      || createHash("sha256").update(claim.text, "utf16le").digest("hex") !== record.receipt.responseSha256
      || images.length !== record.receipt.imageCount
      || createHash("sha256").update(JSON.stringify(images)).digest("hex") !== record.receipt.imagesSha256)
      throw new Error("Native public request completion request/model/scope/response binding changed or was cancelled.");
    proofs.delete(value as object); outstanding--;
    return Object.freeze({ ...record.receipt, scope: Object.freeze({ ...record.receipt.scope }) });
  });
}

export function startVscodeChatExecution(model: VscodeChatModel, request: VscodeChatRequest,
  onText: (text: string) => void, host: NativeModelHost, assertCurrent: () => void,
  sdk?: CopilotSdkDeps & { dispose(): Promise<void> }) {
  const identity = () => [model.vendor, model.id, model.name, model.version, model.family,
    model.maxInputTokens, model.maxOutputTokens, JSON.stringify(model.capabilities), model.sendRequest, model.countTokens];
  const captured = identity();
  const authority = modelAuthority(host, request.signal, isCopilotSdkModel(model));
  const executionRequest = { ...request, signal: authority.signal };
  inheritStoppedCheckpoint(request, executionRequest);
  return startModelCustody(executionRequest, () => {
    assertCurrent(); authority.assertCurrent();
    if (identity().some((value, index) => value !== captured[index]))
      throw new Error("The selected native/SDK model binding changed; no new provider operation was authorized.");
  }, owned => {
    for (const key of ["onImage", "onTool", "onUsage", "onThinking", "onUsageMetadata", "onInferenceTiming",
      "onOutputBudgetWarning", "onStage", "onModelActivity", "onHardToolRoundLimit", "onTransportPrepared", "onTransportSent"] as const) {
      const callback = owned[key];
      if (callback) Object.assign(owned, { [key]: (...args: unknown[]) => {
        if (!owned.signal.aborted) return (callback as (...values: unknown[]) => unknown)(...args);
      } });
    }
    return streamVscodeChat(model, owned, text => { if (!owned.signal.aborted) onText(text); }, host, sdk);
  }, async () => { try { await sdk?.dispose(); } finally { authority.dispose(); } }, error => host.isUnknownSettlement?.(error) === true);
}

export async function streamVscodeChat(model: VscodeChatModel, request: VscodeChatRequest,
  onText: (text: string) => void, host: NativeModelHost = requireNativeChatHost(), sdk?: CopilotSdkDeps): Promise<void> {
  if ("httpContinuation" in request && request.httpContinuation !== undefined
    || "onContinuationBoundary" in request && request.onContinuationBoundary !== undefined)
    throw new Error("HTTP continuation is not supported by the VS Code adapter; no model was invoked.");
  if ((model.vendor === "copilot-sdk" || "copilotSdk" in model) && (request.nativeContinuation !== undefined || request.onNativeContinuationBoundary !== undefined || request.nativeCompletionScope !== undefined))
    throw new Error("Native continuation cannot restore an SDK-managed session; no model was invoked.");
  if (isCopilotSdkModel(model)) return streamCopilotSdkChat(model, request, onText, host, sdk);
  const stoppedBinding = nativeCompletionModelBinding(model, host);
  bindStoppedCheckpointIdentity(request, () => {
    host.assertCurrent?.();
    const current = nativeCompletionModelBinding(model, host);
    if (current.length !== stoppedBinding.length || current.some((value, index) => value !== stoppedBinding[index]))
      throw new Error("The stopped native invocation's exact model/host binding changed.");
  });
  if (request.nativeCompletionScope !== undefined) nativePublicRequestCompletionScope(request.nativeCompletionScope);
  const completion = nativeCompletionObservations.get(request);
  const continuation = request.nativeContinuation === undefined ? undefined : parseChatNativeContinuation(request.nativeContinuation, model, request);
  const continuationEnabled = continuation !== undefined || request.onNativeContinuationBoundary !== undefined;
  const configurationSha256 = continuationEnabled ? nativeContinuationConfiguration(model, request) : undefined;
  const controller = new AbortController();
  const { signal } = request;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const inferenceClock = new ChatInferenceClock("vscode", request.onInferenceTiming);
  let unreportedUsage: ChatTokenUsage | undefined;
  const loop = createChatToolLoop({ ...request, continuation: continuation?.loop });
  const cancellation = new host.CancellationTokenSource();
  const native = host as typeof host & {
    LanguageModelTextPart?: new (value: string) => NativePart;
    LanguageModelToolCallPart?: new (id: string, name: string, input: unknown) => NativePart;
    LanguageModelToolResultPart?: new (id: string, content: NativePart[]) => NativePart;
    LanguageModelDataPart?: new (data: Uint8Array, mimeType: string) => NativePart;
  };
  const cancel = () => { controller.abort(); cancellation.cancel(); };
  const activity = () => {
    if (controller.signal.aborted) return;
    inferenceClock.activity();
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; cancel(); }, request.timeoutMs ?? 1_800_000);
  };
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  try {
    if (signal.aborted) throw new VscodeChatError("Request cancelled.");
    if (continuationEnabled && !loop.checkpoint)
      throw new VscodeChatError("Selected Chat loop does not support exact native continuation; no inference was sent.");
    if (continuation) {
      const restored = parseChatToolLoopCheckpoint(await loop.checkpoint!(), request);
      if (restored.reviewElapsedMs < continuation.loop.reviewElapsedMs
        || JSON.stringify({ ...restored, reviewElapsedMs: 0 }) !== JSON.stringify({ ...continuation.loop, reviewElapsedMs: 0 }))
        throw new VscodeChatError("Selected Chat loop did not restore the exact native continuation; no inference was sent.");
    }
    assertVscodeModelCallable(model.vendor);
    const toolCalling = model.capabilities?.toolCalling;
    if (request.tools?.length && (toolCalling !== undefined && !(toolCalling === true || typeof toolCalling === "number" && Number.isSafeInteger(toolCalling) && toolCalling >= request.tools.length) || !native.LanguageModelTextPart || !native.LanguageModelToolCallPart || !native.LanguageModelToolResultPart)) {
      throw new VscodeChatError("This VS Code model or host does not expose tool calling. Disable tools or select a tool-capable model.");
    }
    const messages = continuation ? continuation.messages : [...request.messages];
    const retainedAutomatic = new Set(continuation?.automaticKnowledgeIndices.map(index => messages[index]));
    const automaticKnowledge = request.automaticKnowledge && {
      inputBudget: request.automaticKnowledge.inputBudget,
      includes: (message: ApiChatMessage) => retainedAutomatic.has(message) || request.automaticKnowledge!.includes(message),
    };
    const autoRoutingContext = model.vendor === "copilot" && model.id === "auto"
      ? [...request.messages].reverse().find(message => message.role === "user" && message.content.trim())?.content.slice(0, 1024)
      : undefined;
    const callIds = new Set(continuation?.callIds ?? messages.flatMap(message => message.tool_calls?.map(call => call.id) || []));
    const hasOutputTokenizer = typeof model.countTokens === "function";
    if (completion && !hasOutputTokenizer) completion.eligible = false;
    const countTokens = async (value: vscode.LanguageModelChatMessage | string): Promise<number> => {
      request.onModelActivity?.({ operation:"token-count", label:"Counting output tokens with VS Code model", status:"running" });
      try {
        const count = await modelOperation(request, () => model.countTokens(value, cancellation.token), controller.signal);
        if (!Number.isSafeInteger(count) || count < 0) throw new VscodeChatError("Output token count is unavailable. Partial output was preserved; no pending tool was executed.");
        request.onModelActivity?.({ operation:"token-count", label:"Counting output tokens with VS Code model", status:"complete" });
        return count;
      } catch (error) {
        request.onModelActivity?.({ operation:"token-count", label:"Counting output tokens with VS Code model", status:"failed" });
        throw error;
      }
    };
    const inputTokenCounts = new Map<string, number>();
    const countInput = async (value: vscode.LanguageModelChatMessage | string): Promise<number> => {
      const key = createHash("sha256").update(JSON.stringify(value)).digest("hex");
      const cached = inputTokenCounts.get(key);
      if (cached !== undefined) return cached;
      const count = await modelOperation(request, () => model.countTokens(value, cancellation.token), controller.signal);
      if (!Number.isSafeInteger(count) || count < 0) throw new VscodeChatError("Input token count is unavailable.");
      if (inputTokenCounts.size >= 256) inputTokenCounts.delete(inputTokenCounts.keys().next().value!);
      inputTokenCounts.set(key, count);
      return count;
    };
    const nativeMessage = (message: ApiChatMessage) => {
      const content = message.role === "system" ? `[PKM instructions and reference context]\n${message.content}` : message.content;
      const entry = message.role === "assistant" ? host.LanguageModelChatMessage.Assistant(content) : host.LanguageModelChatMessage.User(content);
      if (native.LanguageModelTextPart) {
        const parts: NativePart[] = [new native.LanguageModelTextPart(content)];
        for (const image of message.images || []) parts.push(new native.LanguageModelDataPart!(decodeChatImage(image), image.mimeType));
        if (message.role === "tool") parts.splice(0, 1, new native.LanguageModelToolResultPart!(message.tool_call_id!, [...parts]));
        else for (const call of message.tool_calls || []) parts.push(new native.LanguageModelToolCallPart!(call.id, call.function.name, JSON.parse(call.function.arguments)));
        Object.assign(entry, { content: parts });
      }
      return entry;
    };
    // Auto routes from the last User's text; keep the correlated tool-result messages separate.
    const autoContinuationMessage = model.vendor === "copilot" && model.id === "auto" ? nativeMessage({
      role:"user",
      content:"Continue the existing request using the completed tool results. This is not a new task; do not repeat completed operations."
        + (autoRoutingContext ? `\nOriginal request (routing context only):\n${autoRoutingContext}` : ""),
    }) : undefined;
    const autoContinuationFor = (message: ApiChatMessage | undefined) =>
      message?.role === "tool" && message === [...messages].reverse().find(entry => entry.role !== "system") ? autoContinuationMessage : undefined;
    if (!hasOutputTokenizer) request.onOutputBudgetWarning?.("Output token counting is unavailable. The per-inference token limit can only be checked from valid provider usage; the separate 100,000-byte inference output limit remains active. Bytes are not tokens.");
    const thinkingPart = (host as unknown as { LanguageModelThinkingPart?: abstract new (...args: never[]) => unknown }).LanguageModelThinkingPart;
    let imagesReturned = continuation?.imagesReturned ?? 0;
    for (let round = continuation?.nextRound ?? 0; ; round++) {
      if (controller.signal.aborted) throw new VscodeChatError("Request cancelled.");
      if (request.onNativeContinuationBoundary) {
        const checkpoint = parseChatNativeContinuation({
          schema: "pkm.chat.native-continuation/v1", configurationSha256,
          nextRound: round, messages, callIds: [...callIds], loop: await loop.checkpoint!(), imagesReturned,
          automaticKnowledgeIndices: messages.flatMap((message, index) => automaticKnowledge?.includes(message) ? [index] : []),
        }, model, request);
        const decision = await request.onNativeContinuationBoundary(structuredClone(checkpoint), controller.signal);
        if (controller.signal.aborted) throw new VscodeChatError("Request cancelled.");
        if (decision === "suspend") {
          const error = new ChatNativeContinuationSuspendedError(checkpoint);
          stoppedCheckpointBoundary(request, "native", checkpoint, error);
          throw error;
        }
        if (decision !== "continue") throw new VscodeChatError("Invalid native continuation boundary decision; no inference was sent.");
      }
      await loop.beforeRound(round, signal);
      completion?.checkBinding();
      if (completion && loop.summarizing) completion.eligible = false;
      const notice = chatToolRoundBudgetNotice(round, request.hardToolRoundLimit);
      // Keep sent prefixes immutable so growing tool history remains cacheable.
      if (notice && !loop.summarizing) messages.push({ role: "system", content: notice });
      if (loop.summarizing) messages.push({ role: "system", content: toolBudgetSummary });
      const hasImages = messages.some(message => message.images?.length);
      if (hasImages && (model.capabilities?.imageInput !== true || !native.LanguageModelDataPart || !native.LanguageModelTextPart || typeof model.countTokens !== "function")) throw new VscodeChatError("This model/host does not expose image input and image token counting. Select a vision-capable VS Code model.");
      const remaining = request.maxOutputTokens ?? vscodeModelProfile(model).maxOutputTokens;
      if (!Number.isSafeInteger(remaining) || remaining < 1) throw new VscodeChatError("Choose a positive per-inference output token budget.");
      let outputText = "";
      let nextTokenCheck = remaining;
      // UTF-8 bytes bound tokens from above, so the tokenizer runs only once bytes could exceed the remaining budget.
      const checkOutputBudget = async (text: string) => {
        const bytes = Buffer.byteLength(text, "utf8");
        if (bytes > chatInferenceOutputByteLimit) throw new ChatBudgetExceededError("Inference output exceeded the 100,000-byte local size limit. Partial output was preserved; no pending tool was executed.", "output");
        if (!hasOutputTokenizer) return;
        if (bytes < nextTokenCheck) return;
        const tokens = await countTokens(text);
        if (tokens > remaining) throw new ChatBudgetExceededError("Local output budget exhausted. Partial output was preserved; provider usage may be higher.", "output");
        if (completion && tokens >= remaining) completion.eligible = false;
        nextTokenCheck = bytes + Math.max(1, remaining - tokens);
      };
      const toolDefinitions = request.tools?.length && !loop.summarizing
        ? request.tools.map(tool => ({ name:tool.name, description:tool.description, inputSchema:tool.parameters })) : [];
      try {
        if (hasOutputTokenizer && request.prepareContext) {
          let counting = false;
          const measuredCount = async (value: vscode.LanguageModelChatMessage | string) => {
            if (!counting) {
              counting = true; activity();
              request.onModelActivity?.({ operation:"token-count", label:"Counting context before selecting evidence", status:"running" });
            }
            return countInput(value);
          };
          try {
            await request.prepareContext(messages, remaining, {
              countMessage:async message => {
                const count = await measuredCount(nativeMessage(message)) + 32;
                const continuation = autoContinuationFor(message);
                return continuation ? count + await measuredCount(continuation) + 32 : count;
              },
              countTools:async () => toolDefinitions.length ? await measuredCount(JSON.stringify(toolDefinitions)) + 32 : 0,
            });
            if (counting) request.onModelActivity?.({ operation:"token-count", label:"Counting context before selecting evidence", status:"complete" });
          } catch (error) {
            if (completion) completion.eligible = false;
            if (counting) request.onModelActivity?.({ operation:"token-count", label:"Counting context before selecting evidence", status:"failed" });
            throw error;
          }
        }
        if (controller.signal.aborted) throw new Error("Request cancelled.");
        await request.beforeRound?.(messages, remaining);
      }
      catch (error) {
        if (error instanceof ChatBudgetExceededError) throw error;
        throw new VscodeChatError(error instanceof Error ? error.message : "Context budget exceeded.");
      }
      activity();
      const prompt = messages.map(nativeMessage);
      const autoContinuation = autoContinuationFor([...messages].reverse().find(entry => entry.role !== "system"));
      if (autoContinuation) prompt.push(autoContinuation);
      const options: vscode.LanguageModelChatRequestOptions & { tools?: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> } = {
        justification: "Allow PKM native Chat to use the selected model with your selected context.",
        ...(toolDefinitions.length ? { tools:toolDefinitions } : {}),
      };
      const inputBudget = request.contextWindow === undefined ? model.maxInputTokens : Math.min(request.contextWindow, model.maxInputTokens) - remaining;
      // Byte-level tokenizers never produce more tokens than UTF-8 bytes, so a fitting byte bound needs no slow tokenizer call.
      const entryBytes = prompt.map(entry => Buffer.byteLength(JSON.stringify(entry), "utf8"));
      const toolBytes = options.tools?.length ? Buffer.byteLength(JSON.stringify(options.tools), "utf8") + 32 : 0;
      const byteBound = entryBytes.reduce((sum, bytes) => sum + bytes + 32, 32) + toolBytes;
      let tokens: number | undefined;
      let countingMethod: "utf8-byte-upper-bound" | "vscode-countTokens-plus-overhead" | undefined;
      let knowledgeTokens = messages.reduce((sum, message, index) => automaticKnowledge?.includes(message) ? sum + entryBytes[index] + 32 : sum, 32);
      if (hasOutputTokenizer && !hasImages && Number.isSafeInteger(inputBudget) && byteBound <= inputBudget
        && (!automaticKnowledge || knowledgeTokens <= automaticKnowledge.inputBudget)) {
        tokens = byteBound; countingMethod = "utf8-byte-upper-bound";
      } else if (hasOutputTokenizer) {
        request.onModelActivity?.({ operation:"token-count", label:"Counting input tokens with VS Code model", status:"running" });
        try {
          const counts = await Promise.all([...prompt.map(entry => countInput(entry)), ...(options.tools?.length ? [countInput(JSON.stringify(options.tools))] : [])]);
          tokens = counts.reduce((sum, count) => sum + count + 32, 32);
          knowledgeTokens = messages.reduce((sum, message, index) => automaticKnowledge?.includes(message) ? sum + counts[index] + 32 : sum, 32);
          countingMethod = "vscode-countTokens-plus-overhead";
          request.onModelActivity?.({ operation:"token-count", label:"Counting input tokens with VS Code model", status:"complete" });
        } catch (error) {
          request.onModelActivity?.({ operation:"token-count", label:"Counting input tokens with VS Code model", status:"failed" });
          throw error;
        }
      }
      const transport = chatTransportReceipt("vscode", prompt, options.tools || [], tokens, countingMethod);
      if (automaticKnowledge) {
        const knowledgeBudget = automaticKnowledge;
        if (!Number.isSafeInteger(knowledgeBudget.inputBudget) || knowledgeBudget.inputBudget < 32
          || knowledgeTokens > knowledgeBudget.inputBudget) throw new VscodeChatError("Automatic PKM reference input budget exceeded; no model request was sent.");
        transport.automaticKnowledge = { inputBudget:knowledgeBudget.inputBudget, inputTokens:knowledgeTokens,
          countingMethod:countingMethod === "vscode-countTokens-plus-overhead" ? countingMethod : "utf8-byte-upper-bound" };
      }
      if (!Number.isSafeInteger(inputBudget)) throw new VscodeChatError("Invalid native input budget.");
      if (transport.inputTokens > inputBudget) throw new ChatBudgetExceededError(`${hasImages ? "Image context" : "Native context"} budget exceeded. Remove optional context or increase Context.`, "input");
      completion?.transports.update(JSON.stringify(transport) + "\n");
      try { request.onTransportPrepared?.(transport); }
      catch (error) { throw new VscodeChatError(error instanceof Error ? error.message : "Transport receipt persistence failed."); }
      request.onStage?.("connecting");
      inferenceClock.start();
      let iterator: AsyncIterator<NativePart | string>;
      let pending: IteratorResult<NativePart | string> | undefined;
      for (let networkRetries = hasModelCustody(request) || hasStoppedCheckpointCustody(request) ? 0 : 1; ; networkRetries--) {
        try {
          completion?.checkBinding();
          const response = await modelOperation(request, () => model.sendRequest(prompt, options, cancellation.token), controller.signal);
          activity();
          if (!controller.signal.aborted) request.onStage?.("waiting");
          const structured = (response as typeof response & { stream?: AsyncIterable<NativePart> }).stream;
          iterator = modelIterator<NativePart | string>(request, (structured || response.text)[Symbol.asyncIterator]());
          pending = await modelOperation(request, () => iterator.next(), controller.signal, true);
          break;
        } catch (error) {
          // Nothing was received in this round, so one retry cannot duplicate output, tools or billing.
          if (completion) completion.eligible = false;
          if (networkRetries <= 0 || signal.aborted || timedOut || !isTransientNetworkError(error)) throw error;
          const label = `Network interrupted before output (${modelFailureReason(error)}); retrying once`;
          request.onModelActivity?.({ operation:"inference", label, status:"running" });
          await abortable(new Promise(resolve => setTimeout(resolve, 1000)), controller.signal);
          request.onModelActivity?.({ operation:"inference", label, status:"complete" });
          request.onStage?.("connecting");
        }
      }
      if (!controller.signal.aborted) request.onTransportSent?.(transport);
      const calls: NonNullable<ApiChatMessage["tool_calls"]> = [];
      let responseText = "";
      const responseImages: ChatImage[] = [];
      let usage: ChatTokenUsage | undefined;
      let thinkingBytes = 0;
      let metadataParts = 0;
      while (true) {
        const next = pending ?? await modelOperation(request, () => iterator.next(), controller.signal, true);
        pending = undefined;
        if (next.done) break;
        if ((hasModelCustody(request) || hasStoppedCheckpointCustody(request)) && controller.signal.aborted) continue;
        activity();
        const part = next.value;
        if (typeof part === "string" || (native.LanguageModelTextPart && part instanceof native.LanguageModelTextPart)) {
          const text = typeof part === "string" ? part : part.value || "";
          if (text) inferenceClock.publicOutput();
          const nextOutput = outputText + text;
          await checkOutputBudget(nextOutput);
          outputText = nextOutput;
          responseText += text; if (text) onText(text);
          if (completion) {
            completion.length += text.length;
            if (completion.length > completionTextLimit) completion.eligible = false;
            else completion.text.update(text, "utf16le");
          }
        } else if (native.LanguageModelToolCallPart && part instanceof native.LanguageModelToolCallPart) {
          inferenceClock.publicOutput();
          if (!part.callId || !part.name || part.callId.length > 200 || part.name.length > 200 || callIds.has(part.callId) || calls.length >= 16) throw new VscodeChatError("Invalid or duplicate tool call. No pending tool was executed.");
          const arguments_ = JSON.stringify(part.input);
          if (!arguments_ || arguments_.length > 32_000 || !part.input || typeof part.input !== "object" || Array.isArray(part.input)) throw new VscodeChatError("Invalid tool arguments. No pending tool was executed.");
          outputText += JSON.stringify({ id: part.callId, name: part.name, arguments: arguments_ });
          await checkOutputBudget(outputText);
          callIds.add(part.callId); calls.push({ id: part.callId, type: "function", function: { name: part.name, arguments: arguments_ } });
        } else if (native.LanguageModelDataPart && part instanceof native.LanguageModelDataPart) {
          if (["usage", "stateful_marker", "thinking", "context_management", "phase_data", "cache_control"].includes(part.mimeType || "")) {
            if (!(part.data instanceof Uint8Array) || part.data.byteLength > 64 * 1024 || ++metadataParts > 128) throw new VscodeChatError("Provider metadata exceeded the local limit; partial output was preserved.");
            if (part.mimeType === "usage") {
              let valid = false;
              let reported;
              try {
                reported = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(part.data));
              } catch {}
              let billing: ReturnType<typeof reportedCopilotUsage>;
              try { billing = reportedCopilotUsage(reported); }
              catch (error) { request.onUsageMetadata?.(false); throw new VscodeChatError((error as Error).message); }
              if (reported && !Array.isArray(reported) && [reported.prompt_tokens, reported.completion_tokens].every(value => Number.isSafeInteger(value) && value >= 0)) {
                const cached = reported.prompt_tokens_details?.cached_tokens;
                usage = { inputTokens: reported.prompt_tokens, outputTokens: reported.completion_tokens,
                  ...(Number.isSafeInteger(cached) && cached >= 0 && cached <= reported.prompt_tokens ? { cachedInputTokens: cached } : {}),
                  ...reportedReasoningTokens(reported), ...billing };
                unreportedUsage = usage;
                valid = true;
              }
              if (completion && !valid) completion.eligible = false;
              request.onUsageMetadata?.(valid);
            }
            continue;
          }
          if (!part.mimeType?.startsWith("image/")) throw new VscodeChatError("Unsupported model data response; partial output was preserved.");
          if (!(part.data instanceof Uint8Array) || part.data.byteLength > 512 * 1024 || !["image/png", "image/jpeg"].includes(part.mimeType || "") || ++imagesReturned > 2 || !request.onImage) throw new VscodeChatError("Unsupported or oversized image response; partial output was preserved.");
          const image: ChatImage = { label: `Model image ${imagesReturned}`, mimeType: part.mimeType as ChatImage["mimeType"], dataBase64: Buffer.from(part.data).toString("base64") };
          try { decodeChatImage(image); } catch { throw new VscodeChatError("Invalid PNG/JPEG image response; partial output was preserved."); }
          completion?.images.push(structuredClone(image));
          responseImages.push(image); request.onImage(image);
          inferenceClock.publicOutput();
        } else if (thinkingPart && part instanceof thinkingPart) {
          const value = (part as { value?: unknown }).value;
          const text = Array.isArray(value) ? value.filter(item => typeof item === "string").join("") : typeof value === "string" ? value : "";
          // Readable thinking only; encrypted/opaque reasoning metadata is never shown or stored.
          if (text && thinkingBytes < 32 * 1024) {
            if (completion && Buffer.byteLength(text, "utf8") > 32 * 1024 - thinkingBytes) completion.eligible = false;
            const kept = Buffer.from(text, "utf8").subarray(0, 32 * 1024 - thinkingBytes).toString("utf8").replace(/\uFFFD$/, "");
            thinkingBytes += Buffer.byteLength(kept, "utf8");
            if (kept) {
              if (completion && request.onThinking) completion.eligible = false;
              request.onThinking?.(kept);
            }
          } else if (completion && text) completion.eligible = false;
        } else throw new VscodeChatError("The model returned an unsupported response part.");
      }
      clearTimeout(timer);
      inferenceClock.finish("stream-ended");
      completion?.calls.update(JSON.stringify(calls) + "\n");
      if (usage) { unreportedUsage = undefined; request.onUsage?.(usage); }
      if (usage) checkReportedOutput(usage, remaining, request.thinkingBudget);
      if (completion && usage && usage.outputTokens >= remaining) completion.eligible = false;
      await request.afterRound?.(round);
      completion?.checkBinding();
      if (completion) completion.completedRounds++;
      if (!calls.length) {
        if (!responseText && !responseImages.length) throw new VscodeChatError("The model returned an empty response.");
        const continuation = !loop.summarizing && await request.beforeFinish?.();
        completion?.checkBinding();
        if (continuation) {
          messages.push({ role: "assistant", content: responseText, ...(responseImages.length ? { images: responseImages } : {}) }, { role: "system", content: continuation });
          continue;
        }
        if (completion) completion.finished = !loop.summarizing;
        return;
      }
      if (!request.tools?.length) throw new VscodeChatError("Tool execution is not enabled. No pending tool was executed.");
      if (loop.summarizing) throw new VscodeChatError("The model requested more tools during the final summary. Completed results were preserved; no additional tool was executed.");
      messages.push({ role: "assistant", content: responseText, tool_calls: calls, ...(responseImages.length ? { images: responseImages } : {}) });
      await request.beforeWork?.();
      if (signal.aborted) throw new Error("Request cancelled.");
      await executeChatToolBatch(calls, request, messages, loop, signal, round);
      if (request.afterTools?.()) return;
    }
  } catch (error) {
    if (timedOut) throw new VscodeChatError("The VS Code model call timed out due to inactivity. Partial output was preserved; no automatic retry was performed.");
    if (signal.aborted) throw new Error("Request cancelled.");
    if (isVscodeModelAccessError(error)) {
      const failure = new Error("VS Code model access was denied or the selected model is unavailable. No automatic retry was performed.");
      Object.assign(failure, { code: error.code });
      throw failure;
    }
    if (error instanceof VscodeChatError || error instanceof ChatBudgetExceededError || error instanceof ChatPluginExecutionError || error instanceof ChatNativeContinuationSuspendedError) throw error;
    if (errorChainText(error).some(text => text.includes("Auto mode needs a prompt or a command to route a request."))) {
      throw new VscodeChatError("Copilot Auto could not route the tool follow-up through the VS Code Language Model API. Select Auto · Copilot SDK (or a specific model), then retry explicitly. Completed tool results were preserved; no automatic retry was performed.");
    }
    const reason = modelFailureReason(error);
    throw new Error(isTransientNetworkError(error)
      ? `VS Code model request failed: network interrupted (${reason}). This is usually temporary; retry the message. Partial output was preserved.`
      : `VS Code model request failed. Check extension permission, model availability and account quota. Partial output was preserved.`);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    cancellation.cancel(); cancellation.dispose();
    inferenceClock.finish("interrupted");
    if (unreportedUsage) request.onUsage?.(unreportedUsage);
    await loop.close?.();
    stoppedCheckpointLoopClosed(request);
  }
}