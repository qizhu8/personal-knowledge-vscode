import OpenAI from "openai";
import { imageSize } from "image-size";
import { createHash } from "crypto";
import { ChatBudgetExceededError, ChatTokenUsage, ThinkingBudget, checkReportedOutput, reportedReasoningTokens, reportedCopilotUsage } from "./api-chat-models";
import { ChatInferenceClock, ChatInferenceTiming } from "./chat-inference-timing";
import { executeChatToolBatch } from "./chat-tool-execution";
import { isReplaceTextNoop } from "./chat-effectiveness";
import { wireMessage } from "./chat-plugin-context-wire";
import { hasStoppedCheckpointCustody, stoppedCheckpointOperation, stoppedCheckpointRawStream, stoppedCheckpointBoundary, stoppedCheckpointLoopClosed } from "./chat-stopped-checkpoint";

export interface ChatImage { label: string; mimeType: "image/png" | "image/jpeg"; dataBase64: string; }

export function decodeChatImage(image: ChatImage): Buffer {
  if (!image || typeof image.label !== "string" || !image.label || image.label.length > 120 || /[\u0000-\u001f\u007f]/.test(image.label) || !["image/png", "image/jpeg"].includes(image.mimeType) || typeof image.dataBase64 !== "string" || image.dataBase64.length > 700_000) throw new Error("Choose a bounded PNG/JPEG image.");
  const bytes = Buffer.from(image.dataBase64, "base64");
  if (!bytes.length || bytes.length > 512 * 1024 || bytes.toString("base64") !== image.dataBase64) throw new Error("Image must be valid Base64 and at most 512 KB.");
  let dimensions: ReturnType<typeof imageSize>;
  try { dimensions = imageSize(bytes); } catch { throw new Error("Invalid image data."); }
  if ((dimensions.type === "png" ? "image/png" : dimensions.type === "jpg" ? "image/jpeg" : "") !== image.mimeType || !dimensions.width || !dimensions.height || dimensions.width > 4096 || dimensions.height > 4096 || dimensions.width * dimensions.height > 16_000_000) throw new Error("Choose a PNG/JPEG image no larger than 4096 pixels per side and 16 megapixels.");
  return bytes;
}

export interface ApiChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: ChatImage[];
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
}

export interface ChatInputBaseline {
  inputTokens: number;
  outputTokens: number;
  messageHashes: readonly string[];
}

export interface ChatRoundContext {
  kind: "final-summary";
  inputOverhead: number;
}

export interface ApiChatTool {
  name: string;
  label?: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (arguments_: Record<string, unknown>, signal: AbortSignal) => Promise<string>;
  execution?: "parallel-read";
  readVersion?: (arguments_: Record<string, unknown>, signal: AbortSignal) => Promise<string>;
}
export interface ApiChatToolEvent {
  id: string; name: string; arguments: string; status: "running" | "complete" | "failed"; result?: string;
  round?: number; queuedMs?: number; reused?: boolean;
  dispatch?: { name:"capability_read" | "capability_call"; operation:string; version:1 };
}
export interface ChatToolLoopNotice { reason: "round-limit" | "stalled" | "no-progress" | "repeated-failure"; rounds: number; limit: number; tool?: string; repeats?: number; }
export type ChatToolLoopDecision = "continue" | "summarize" | "cancel";
export const chatInferenceOutputByteLimit = 100_000;

export interface ChatSdkSetupTiming {
  schema: "pkm.chat.sdk-setup-timing/v1";
  observation: "extension-host-clock";
  clientAcquisition: { startedAt: number; finishedAt: number };
  sessionCreation: { startedAt: number; finishedAt: number };
}

export interface ChatTransportReceipt {
  schema: "pkm.chat.transport/v1";
  provider: "http" | "vscode";
  messageHashes: string[];
  toolSchemaHash: string;
  countingMethod: "utf8-byte-estimate" | "utf8-byte-upper-bound" | "vscode-countTokens-plus-overhead" | "provider-usage-plus-byte-bound";
  inputTokens: number;
  payloadScope?: "sdk-managed-context";
  /** Optional local SDK setup boundaries; not provider dispatch or model timing. */
  sdkSetupTiming?: ChatSdkSetupTiming;
  automaticKnowledge?: { inputBudget: number; inputTokens: number; countingMethod: "utf8-byte-upper-bound" | "vscode-countTokens-plus-overhead" };
  payloadBytes?: { messages: number; tools: number; total: number; byMessage: number[] };
  prefix?: { messages: number; bytes: number; toolsUnchanged: boolean };
}

export function chatTransportReceipt(provider: ChatTransportReceipt["provider"], messages: unknown[], tools: unknown[],
  countedInput?: number, countedBy: ChatTransportReceipt["countingMethod"] = "vscode-countTokens-plus-overhead"): ChatTransportReceipt {
  const serialize = (value: unknown) => {
    const text = JSON.stringify(value);
    if (text === undefined) throw new Error("Transport payload contains an unserializable value.");
    return text;
  };
  const serialized = messages.map(serialize), schema = serialize(tools);
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const byMessage = serialized.map(text => Buffer.byteLength(text, "utf8"));
  const messageBytes = 2 + Math.max(0, messages.length - 1) + byMessage.reduce((sum, size) => sum + size, 0);
  const toolBytes = Buffer.byteLength(schema, "utf8"), total = messageBytes + toolBytes + 3;
  return { schema:"pkm.chat.transport/v1", provider, messageHashes:serialized.map(hash), toolSchemaHash:hash(schema),
    countingMethod:countedInput === undefined ? "utf8-byte-estimate" : countedBy,
    inputTokens:countedInput ?? 32 + total,
    payloadBytes: { messages: messageBytes, tools: toolBytes, total, byMessage } };
}

export function chatTransportPrefix(current: ChatTransportReceipt, previous?: ChatTransportReceipt): ChatTransportReceipt["prefix"] {
  if (!previous || previous.provider !== current.provider || !current.payloadBytes
    || current.payloadScope === "sdk-managed-context" || previous.payloadScope === "sdk-managed-context") return undefined;
  let messages = 0;
  while (messages < Math.min(current.messageHashes.length, previous.messageHashes.length)
    && current.messageHashes[messages] === previous.messageHashes[messages]) messages++;
  return { messages, bytes: current.payloadBytes.byMessage.slice(0, messages).reduce((sum, size) => sum + size, 0),
    toolsUnchanged: current.toolSchemaHash === previous.toolSchemaHash };
}

export interface ChatModelActivity {
  operation: "inference" | "token-count" | "model-access";
  label: string;
  status: "running" | "complete" | "failed";
}

export interface ChatInputTokenCounter {
  countMessage: (message: ApiChatMessage) => Promise<number>;
  countTools: () => Promise<number>;
}

export interface ApiChatRequest {
  provider: "openai-compatible" | "azure-openai";
  endpoint: string;
  apiKey: string;
  model: string;
  apiVersion?: string;
  messages: ApiChatMessage[];
  signal: AbortSignal;
  /** Maximum model inactivity, not total task or stream duration. */
  timeoutMs?: number;
  maxOutputTokens?: number;
  /** Hidden-reasoning allowance on top of maxOutputTokens; omitted means reasoning counts against maxOutputTokens. */
  thinkingBudget?: ThinkingBudget;
  contextWindow?: number;
  onImage?: (image: ChatImage) => void;
  outputTokenParameter?: "max_tokens" | "max_completion_tokens";
  includeUsage?: boolean;
  onUsage?: (usage: ChatTokenUsage, round?: number) => void;
  /** Only explicitly public provider summaries; never hidden reasoning_content or opaque thinking metadata. */
  onReasoningSummary?: (text: string) => void;
  /** Readable thinking text explicitly streamed by the VS Code model API; never encrypted/opaque reasoning. */
  onThinking?: (text: string) => void;
  onUsageMetadata?: (valid: boolean) => void;
  onInferenceTiming?: (timing: ChatInferenceTiming) => void;
  onOutputBudgetWarning?: (warning: string) => void;
  onStage?: (stage: "connecting" | "waiting") => void;
  onModelActivity?: (activity: ChatModelActivity) => void;
  fetch?: typeof fetch;
  tools?: ApiChatTool[];
  maxToolRounds?: number;
  /** Non-renewable request limit; the next inference may only summarize without tools. */
  hardToolRoundLimit?: number;
  onHardToolRoundLimit?: (receipt: { limit: number; rounds: number }) => void;
  loopReviewAfterMs?: number;
  loopReviewClock?: () => number;
  loopExemptTools?: string[];
  onToolLoopNotice?: (notice: ChatToolLoopNotice, signal: AbortSignal) => Promise<ChatToolLoopDecision>;
  onTool?: (event: ApiChatToolEvent) => void;
  /** Bounded Host context after completed tools, separate from original results and not acceptance. */
  onToolResultContext?: (event: ApiChatToolEvent) => string | undefined;
  /** One bounded Host context after a complete tool batch; receives successful terminal events in call order. */
  onToolResultsContext?: (events: readonly ApiChatToolEvent[]) => string | undefined;
  beforeRound?: (messages: ApiChatMessage[], outputTokens: number, baseline?: ChatInputBaseline, context?: ChatRoundContext) => void | Promise<void>;
  afterRound?: (round: number) => void | Promise<void>;
  /** Admission before pending effects or transport-managed continuation, not final settlement. */
  beforeWork?: () => void | Promise<void>;
  prepareContext?: (messages: ApiChatMessage[], outputTokens: number, counter: ChatInputTokenCounter) => Promise<void>;
  automaticKnowledge?: { inputBudget: number; includes: (message: ApiChatMessage) => boolean };
  onTransportPrepared?: (receipt: ChatTransportReceipt) => void;
  onTransportSent?: (receipt: ChatTransportReceipt) => void;
  afterTools?: () => boolean;
  beforeFinish?: () => string | undefined | Promise<string | undefined>;
  httpContinuation?: ChatHttpContinuation;
  nativeContinuation?: import("./chat-native-continuation").ChatNativeContinuation;
  /** Optional process-local public request-end evidence; not provider stop, permissions or task quiescence. */
  nativeCompletionScope?: import("./chat-native-continuation").NativePublicRequestCompletionScope;
  /** Public native context only, not provider runtime state or durable effect/authority settlement. */
  onNativeContinuationBoundary?: (state: import("./chat-native-continuation").ChatNativeContinuation, signal: AbortSignal) => Promise<"continue" | "suspend">;
  /** Transport boundary only. The owner must independently reconcile tools/effects and persist before suspending. */
  onContinuationBoundary?: (state: ChatHttpContinuation, signal: AbortSignal) => Promise<"continue" | "suspend">;
  summaryEvidenceOwner?: import("./chat-engine-projection").SummaryEvidenceOwner;
  /** Local caller label (never sent to the provider); "memory" marks Memory Engine model steps. */
  purpose?: "memory";
}

export function chatToolRoundLimit(value = 30): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 1000) throw new Error("Choose a tool round limit of 1-1000.");
  return value;
}

export function chatToolRoundBudgetNotice(completedRounds: number, hardLimit?: number): string | undefined {
  if (hardLimit === undefined) return undefined;
  const limit = chatToolRoundLimit(hardLimit);
  if (!Number.isSafeInteger(completedRounds) || completedRounds < 0 || completedRounds > limit) {
    throw new Error("Completed inference rounds must be a safe integer from 0 to the hard limit.");
  }
  const remaining = limit - completedRounds;
  const budget = `Inference rounds: total=${limit}, completed=${completedRounds}, remaining=${remaining}. Remaining includes the coming inference, not calls/tools. No extra reporting allowance after the boundary.`;
  const advice = remaining === 0
    ? " Tools stopped; only summary allowed."
    : remaining <= 3
      ? " Close the current slice: explicitly save applied edits, verify saved files with focused tests, then report_work with actual evidence. Stop new edits and rereading; if checks cannot fit, report blocked with saved versus unsaved paths and unrun checks. Unverified criteria stay unverified."
      : "";
  return `${budget}${advice} Plan small saved-and-tested slices; a final model summary may not fit the input budget. Advisory only; does not change caps/guards or authorize tools, permissions or acceptance.`;
}

export const toolBudgetSummary = "The tool-call round budget or repeated-call review stopped further tool execution. Give the best answer from completed tool results without calling more tools. Clearly state any unresolved work; do not claim it succeeded.";
export const defaultLoopExemptTools = ["wait", "sleep", "poll", "core.sleep", "mcp_pkm_chat_standby", "mcp_pkm_api_chat_request_get", "mcp_pkm_recipe_run_progress"];
const readOnlyToolNames = new Set(["read_file", "find_files", "list_directory", "search_text", "find_vscode_tools"]);
/** File reads have a Host content-version check; mutable search/list snapshots are not reusable. */
export const reusableReadOnlyTools = new Set(["read_file"]);

export interface ChatToolLoop {
  readonly summarizing: boolean;
  readonly limit: number;
  reuse: ChatToolLoopGuard["reuse"];
  remember: ChatToolLoopGuard["remember"];
  record: ChatToolLoopGuard["record"];
  beforeRound: ChatToolLoopGuard["beforeRound"];
  checkpoint?(): ChatToolLoopCheckpoint | Promise<ChatToolLoopCheckpoint>;
  restoreCheckpoint?(value: unknown): void | Promise<void>;
  close?(): Promise<void>;
}
export class ChatPluginExecutionError extends Error {
  constructor(message: string, readonly kind?: string) { super(message); }
}
export type ChatLoopRequest = Pick<ApiChatRequest, "maxToolRounds" | "hardToolRoundLimit" | "onHardToolRoundLimit" | "loopExemptTools" | "onToolLoopNotice" | "loopReviewAfterMs" | "loopReviewClock">
  & { continuation?: ChatToolLoopCheckpoint };
export interface ChatToolLoopCheckpoint {
  schema: "pkm.chat.loop-checkpoint/v1";
  config: { limit: number; hardToolRoundLimit?: number; loopReviewAfterMs?: number; loopExemptTools: string[] };
  boundary: number; currentRound: number; staleRounds: number; roundObserved: boolean;
  summarizing: boolean; reviewElapsedMs: number;
  observed: Array<[string, { signature: string; repeats: number }]>;
  recent: Array<{ key: string; name: string }>;
  stalled?: { tool: string; repeats: number };
  reads: Array<[string, { callId: string; result: string; version?: string }]>;
  failure?: { key: string; tool: string; repeats: number };
  failures: Array<[string, { key: string; tool: string; repeats: number }]>;
  roundResults: string[]; seenResults: string[];
}
export interface ChatHttpContinuation {
  schema: "pkm.chat.http-continuation/v1";
  configurationSha256: string; nextRound: number;
  messages: ApiChatMessage[]; callIds: string[]; loop: ChatToolLoopCheckpoint;
}
export class ChatContinuationSuspendedError extends Error {
  constructor(readonly continuation: ChatHttpContinuation) {
    super("HTTP Chat execution suspended at a continuation boundary; this is not completion or proof of external effect quiescence.");
    this.name = "ChatContinuationSuspendedError";
  }
}
function httpContinuationConfiguration(request: ApiChatRequest): string {
  return createHash("sha256").update(stableToolValue({
    provider: request.provider, endpoint: request.endpoint, model: request.model, apiVersion: request.apiVersion,
    initialMessages: request.messages,
    tools: request.tools?.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters })) || [],
    maxOutputTokens: request.maxOutputTokens, thinkingBudget: request.thinkingBudget,
    outputTokenParameter: request.outputTokenParameter, includeUsage: request.includeUsage,
  })).digest("hex");
}
export function parseChatHttpContinuation(value: unknown, request: ApiChatRequest): ChatHttpContinuation {
  const state = checkpointObject(value);
  if (Object.keys(state).sort().join() !== "callIds,configurationSha256,loop,messages,nextRound,schema"
    || state.schema !== "pkm.chat.http-continuation/v1" || state.configurationSha256 !== httpContinuationConfiguration(request)
    || !Array.isArray(state.messages) || state.messages.length > 16_384
    || Buffer.byteLength(JSON.stringify(state), "utf8") > 16 * 1024 * 1024)
    throw new Error("Invalid HTTP continuation or changed request configuration.");
  const loop = parseChatToolLoopCheckpoint(state.loop, request);
  const nextRound = checkpointInteger(state.nextRound);
  if (nextRound !== loop.currentRound + 1) throw new Error("HTTP continuation inference round does not match retained loop state.");
  const { messages, callIds } = parseChatCompletedContinuationContext(state.messages, state.callIds, "HTTP");
  if (messages.some(message => message.images?.length)) throw new Error("HTTP continuation cannot contain vision messages.");
  return { schema: "pkm.chat.http-continuation/v1", configurationSha256: state.configurationSha256,
    nextRound, messages, callIds, loop };
}
export function parseChatCompletedContinuationContext(values: unknown, identities: unknown, transport: "HTTP" | "Native"): { messages: ApiChatMessage[]; callIds: string[] } {
  if (!Array.isArray(values) || values.length > 16_384) throw new Error(`Invalid ${transport} continuation messages.`);
  const messages = values.map(message => structuredClone(wireMessage(message)));
  const callIds = checkpointStrings(identities, 65_536);
  if (messages.some(message => message.tool_calls?.some(call => !call.id || !callIds.includes(call.id))))
    throw new Error(`${transport} continuation lost a consumed tool call identity.`);
  const pending = new Set<string>(), retained = new Set<string>();
  for (const message of messages) {
    for (const call of message.tool_calls || []) {
      if (retained.has(call.id)) throw new Error(`${transport} continuation contains duplicate tool call identities.`);
      retained.add(call.id); pending.add(call.id);
    }
    if (message.role === "tool" && (!message.tool_call_id || !pending.delete(message.tool_call_id)))
      throw new Error(`${transport} continuation contains an unmatched tool result.`);
  }
  if (pending.size) throw new Error(`${transport} continuation contains an unfinished tool batch.`);
  return { messages, callIds };
}
function checkpointObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid loop checkpoint object.");
  return value as Record<string, unknown>;
}
function checkpointInteger(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error("Invalid loop checkpoint counter.");
  return value;
}
function checkpointString(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid loop checkpoint string.");
  return value;
}
function checkpointStrings(value: unknown, max: number): string[] {
  if (!Array.isArray(value) || value.length > max) throw new Error("Invalid loop checkpoint collection.");
  const strings = value.map(checkpointString);
  if (new Set(strings).size !== strings.length) throw new Error("Duplicate loop checkpoint collection entry.");
  return strings;
}
function checkpointEntries<T>(value: unknown, max: number, decode: (item: unknown) => T): Array<[string, T]> {
  if (!Array.isArray(value) || value.length > max) throw new Error("Invalid loop checkpoint entries.");
  const seen = new Set<string>();
  return value.map(item => {
    if (!Array.isArray(item) || item.length !== 2) throw new Error("Invalid loop checkpoint entry.");
    const key = checkpointString(item[0]);
    if (seen.has(key)) throw new Error("Duplicate loop checkpoint key.");
    seen.add(key);
    return [key, decode(item[1])];
  });
}
/** Validates local/remote loop state only; callers must separately prove durable effects and ownership. */
export function parseChatToolLoopCheckpoint(value: unknown, request: ChatLoopRequest): ChatToolLoopCheckpoint {
  const state = checkpointObject(value);
  const required = ["schema", "config", "boundary", "currentRound", "staleRounds", "roundObserved", "summarizing",
    "reviewElapsedMs", "observed", "recent", "reads", "failures", "roundResults", "seenResults"];
  if (state.schema !== "pkm.chat.loop-checkpoint/v1" || required.some(key => !(key in state))
    || Object.keys(state).some(key => !required.includes(key) && !["stalled", "failure"].includes(key))
    || Buffer.byteLength(JSON.stringify(state), "utf8") > 8 * 1024 * 1024) throw new Error("Invalid or oversized loop checkpoint.");
  const config = checkpointObject(state.config);
  const expected = {
    limit: chatToolRoundLimit(request.maxToolRounds),
    ...(request.hardToolRoundLimit === undefined ? {} : { hardToolRoundLimit: chatToolRoundLimit(request.hardToolRoundLimit) }),
    ...(request.loopReviewAfterMs === undefined ? {} : { loopReviewAfterMs: request.loopReviewAfterMs }),
    loopExemptTools: [...(request.loopExemptTools ?? defaultLoopExemptTools)],
  };
  if (stableToolValue(config) !== stableToolValue(expected)) throw new Error("Loop checkpoint configuration does not match the current request.");
  if (typeof state.roundObserved !== "boolean" || typeof state.summarizing !== "boolean"
    || typeof state.reviewElapsedMs !== "number" || !Number.isFinite(state.reviewElapsedMs) || state.reviewElapsedMs < 0)
    throw new Error("Invalid loop checkpoint progress.");
  const failure = (item: unknown) => {
    const entry = checkpointObject(item);
    return { key: checkpointString(entry.key), tool: checkpointString(entry.tool), repeats: checkpointInteger(entry.repeats, 1) };
  };
  if (!Array.isArray(state.recent) || state.recent.length > 24) throw new Error("Invalid loop checkpoint recent observations.");
  const stalled = state.stalled === undefined ? undefined : checkpointObject(state.stalled);
  return {
    schema: "pkm.chat.loop-checkpoint/v1", config: expected,
    boundary: checkpointInteger(state.boundary, expected.limit), currentRound: checkpointInteger(state.currentRound, -1),
    staleRounds: checkpointInteger(state.staleRounds), roundObserved: state.roundObserved,
    summarizing: state.summarizing, reviewElapsedMs: state.reviewElapsedMs,
    observed: checkpointEntries(state.observed, 24, item => {
      const entry = checkpointObject(item), signature = checkpointString(entry.signature);
      if (!/^[a-f0-9]{64}$/.test(signature)) throw new Error("Invalid loop checkpoint result signature.");
      return { signature, repeats: checkpointInteger(entry.repeats, 1, 24) };
    }),
    recent: state.recent.map(item => {
      const entry = checkpointObject(item);
      return { key: checkpointString(entry.key), name: checkpointString(entry.name) };
    }),
    ...(stalled ? { stalled: { tool: checkpointString(stalled.tool), repeats: checkpointInteger(stalled.repeats, 3, 24) } } : {}),
    reads: checkpointEntries(state.reads, 4096, item => {
      const entry = checkpointObject(item);
      return { callId: checkpointString(entry.callId), result: checkpointString(entry.result),
        ...(entry.version === undefined ? {} : { version: checkpointString(entry.version) }) };
    }),
    ...(state.failure === undefined ? {} : { failure: failure(state.failure) }),
    failures: checkpointEntries(state.failures, 24, failure),
    roundResults: checkpointStrings(state.roundResults, 2048), seenResults: checkpointStrings(state.seenResults, 2048),
  };
}
let loopFactory: ((request: ChatLoopRequest) => ChatToolLoop) | undefined;
let attemptScope: (<T>(work: () => Promise<T>, owner?: string) => Promise<T>) | undefined;
export function configureChatToolLoopFactory(factory: typeof loopFactory): void { loopFactory = factory; }
export function configureChatPluginAttemptScope(scope: typeof attemptScope): void { attemptScope = scope; }
export function withChatPluginAttempt<T>(work: () => Promise<T>, owner?: string): Promise<T> { return attemptScope ? attemptScope(work, owner) : work(); }
export function createChatToolLoop(request: ChatLoopRequest): ChatToolLoop {
  if (loopFactory) return loopFactory(request);
  const loop = new ChatToolLoopGuard(request);
  if (request.continuation) loop.restoreCheckpoint(request.continuation);
  return loop;
}

function stableToolValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableToolValue).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableToolValue((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

export class ChatToolLoopGuard {
  private boundary: number;
  private readonly observed = new Map<string, { signature: string; repeats: number }>();
  private readonly recent: Array<{ key: string; name: string }> = [];
  private stalled?: { tool: string; repeats: number };
  private readonly reads = new Map<string, { callId: string; result: string; version?: string }>();
  private failure?: { key: string; tool: string; repeats: number };
  private readonly failures = new Map<string, { key: string; tool: string; repeats: number }>();
  private readonly roundResults = new Set<string>();
  private readonly seenResults = new Set<string>();
  private currentRound = -1;
  private staleRounds = 0;
  private roundObserved = false;
  private review?: Promise<void>;
  summarizing = false;
  readonly limit: number;
  private reviewStartedAt: number;

  constructor(private readonly request: Pick<ApiChatRequest, "maxToolRounds" | "hardToolRoundLimit" | "onHardToolRoundLimit" | "loopExemptTools" | "onToolLoopNotice" | "loopReviewAfterMs" | "loopReviewClock">, private readonly now: () => number = request.loopReviewClock || Date.now) {
    this.limit = chatToolRoundLimit(request.maxToolRounds);
    if (request.hardToolRoundLimit !== undefined) chatToolRoundLimit(request.hardToolRoundLimit);
    this.boundary = this.limit;
    if (request.loopReviewAfterMs !== undefined && (!Number.isFinite(request.loopReviewAfterMs) || request.loopReviewAfterMs < 0)) throw new Error("Choose a non-negative loop review interval.");
    this.reviewStartedAt = now();
  }

  checkpoint(): ChatToolLoopCheckpoint {
    if (this.review) throw new Error("Cannot checkpoint an outstanding tool-loop review.");
    return parseChatToolLoopCheckpoint({
      schema: "pkm.chat.loop-checkpoint/v1",
      config: { limit: this.limit,
        ...(this.request.hardToolRoundLimit === undefined ? {} : { hardToolRoundLimit: this.request.hardToolRoundLimit }),
        ...(this.request.loopReviewAfterMs === undefined ? {} : { loopReviewAfterMs: this.request.loopReviewAfterMs }),
        loopExemptTools: [...(this.request.loopExemptTools ?? defaultLoopExemptTools)] },
      boundary: this.boundary, currentRound: this.currentRound, staleRounds: this.staleRounds, roundObserved: this.roundObserved,
      summarizing: this.summarizing, reviewElapsedMs: Math.max(0, this.now() - this.reviewStartedAt),
      observed: [...this.observed], recent: this.recent, stalled: this.stalled, reads: [...this.reads],
      failure: this.failure, failures: [...this.failures], roundResults: [...this.roundResults], seenResults: [...this.seenResults],
    }, this.request);
  }

  restoreCheckpoint(value: unknown): void {
    if (this.review || this.currentRound !== -1 || this.observed.size || this.reads.size || this.failures.size
      || this.roundObserved || this.summarizing) throw new Error("Loop checkpoint restore requires a fresh guard.");
    const state = parseChatToolLoopCheckpoint(value, this.request);
    this.boundary = state.boundary; this.currentRound = state.currentRound; this.staleRounds = state.staleRounds;
    this.roundObserved = state.roundObserved; this.summarizing = state.summarizing;
    this.reviewStartedAt = this.now() - state.reviewElapsedMs;
    for (const [key, item] of state.observed) this.observed.set(key, item);
    this.recent.push(...state.recent); this.stalled = state.stalled;
    for (const [key, item] of state.reads) this.reads.set(key, item);
    this.failure = state.failure;
    for (const [key, item] of state.failures) this.failures.set(key, item);
    for (const item of state.roundResults) this.roundResults.add(item);
    for (const item of state.seenResults) this.seenResults.add(item);
  }

  private readKey(name: string, arguments_: string): string | undefined {
    if (!reusableReadOnlyTools.has(name)) return undefined;
    try { return stableToolValue([name, JSON.parse(arguments_)]); } catch { return undefined; }
  }

  /** Returns a short pointer when an identical read already succeeded and its result is still in the prompt. */
  reuse(name: string, arguments_: string, messages: ApiChatMessage[], version?: string): { result: string; original: string } | undefined {
    const key = this.readKey(name, arguments_);
    const earlier = key === undefined ? undefined : this.reads.get(key);
    if (!earlier || earlier.version !== version || !messages.some(message => message.role === "tool" && message.tool_call_id === earlier.callId && message.content === earlier.result)) return undefined;
    return { original:earlier.result, result:JSON.stringify({ reused:true, sameAsToolCall:earlier.callId,
      note:"Identical read-only call already returned this result earlier in this request and nothing has been modified since. Use that result; do not repeat this call." }) };
  }

  /** Remembers successful pure reads; any other tool may change state, so earlier reads stop being reusable. */
  remember(name: string, arguments_: string, callId: string, result: string, succeeded: boolean, version?: string): void {
    const key = this.readKey(name, arguments_);
    if (key === undefined) { this.reads.clear(); return; }
    if (succeeded) this.reads.set(key, { callId, result, version });
  }

  record(tool: ApiChatTool | undefined, name: string, arguments_: string, result: string, succeeded = true): void {
    const exempt = this.request.loopExemptTools ?? defaultLoopExemptTools;
    if (exempt.includes(name) || tool?.label && exempt.includes(tool.label)) return;
    let parsedArguments: unknown = arguments_;
    let parsedResult: unknown = result;
    try { parsedArguments = JSON.parse(arguments_); } catch {}
    try { parsedResult = JSON.parse(result); } catch {}
    if (parsedResult && typeof parsedResult === "object" && !Array.isArray(parsedResult)) {
      const observed = parsedResult as Record<string, unknown>;
      if (observed.error || observed.ok === false || typeof observed.exitCode === "number" && observed.exitCode !== 0
        || ["failed", "cancelled", "timed-out", "output-limit"].includes(String(observed.state))) succeeded = false;
      if (["process_get", "run_process"].includes(name) && observed.schema === "pkm.chat.process/v1") {
        const { updatedAt, ...stable } = observed;
        parsedResult = stable;
      }
    }
    const key = createHash("sha256").update(stableToolValue([name, parsedArguments])).digest("hex");
    const signature = createHash("sha256").update(stableToolValue(parsedResult)).digest("hex");
    const noOp = isReplaceTextNoop(name, parsedResult, succeeded);
    if (!["session_info", "report_work", "record_harness", "list_chats", "list_workers"].includes(name)) {
      this.roundObserved = true;
      const evidence = readOnlyToolNames.has(name) || tool?.execution === "parallel-read"
        ? `${name}:${signature}` : `${name}:${key}:${signature}`;
      if (succeeded && !noOp && !this.seenResults.has(evidence)) this.roundResults.add(evidence);
      if (!succeeded) {
        this.failures.set(key, { key, tool: name, repeats: (this.failures.get(key)?.repeats || 0) + 1 });
        if (this.failures.size > 24) this.failures.delete(this.failures.keys().next().value!);
      } else this.failures.delete(key);
      this.failure = [...this.failures.values()].find(item => item.repeats >= 2);
    }
    // No-op edits are observed rounds but neither novel results nor repeated-call stalls;
    // round-level no-progress accounting must catch them even when their arguments differ.
    if (noOp) return;
    const previous = this.observed.get(key);
    if (previous && previous.signature !== signature) {
      for (let index = this.recent.length - 1; index >= 0; index--) if (this.recent[index].key === key) this.recent.splice(index, 1);
    }
    this.recent.push({ key, name });
    if (this.recent.length > 24) {
      const removed = this.recent.shift()!;
      if (!this.recent.some(item => item.key === removed.key)) this.observed.delete(removed.key);
      else this.observed.get(removed.key)!.repeats = this.recent.filter(item => item.key === removed.key).length;
    }
    const repeats = this.recent.filter(item => item.key === key).length;
    this.observed.set(key, { signature, repeats });
    const stalled = this.recent.find(item => (this.observed.get(item.key)?.repeats || 0) >= 3);
    this.stalled = stalled ? { tool:stalled.name, repeats:this.observed.get(stalled.key)!.repeats } : undefined;
  }

  async beforeRound(rounds: number, signal: AbortSignal): Promise<void> {
    if (!Number.isSafeInteger(rounds) || rounds < 0) throw new Error("Invalid inference round.");
    if (rounds < this.currentRound) throw new Error("Inference round cannot move backwards after checkpoint restore.");
    if (signal.aborted) throw new Error("Request cancelled.");
    if (this.review) return this.review;
    if (this.summarizing) return;
    if (rounds > this.currentRound) {
      if (this.currentRound >= 0 && this.roundObserved) this.staleRounds = this.roundResults.size ? 0 : this.staleRounds + 1;
      for (const result of this.roundResults) this.seenResults.add(result);
      if (this.seenResults.size > 2048) this.seenResults.clear();
      this.roundResults.clear(); this.roundObserved = false; this.currentRound = rounds;
    }
    if (this.request.hardToolRoundLimit !== undefined && rounds >= this.request.hardToolRoundLimit) {
      this.summarizing = true;
      this.request.onHardToolRoundLimit?.({ limit: this.request.hardToolRoundLimit, rounds });
      return;
    }
    const notice: ChatToolLoopNotice | undefined = this.request.loopReviewAfterMs === undefined && rounds >= this.boundary
      ? { reason:"round-limit", rounds, limit:this.limit }
      : this.failure && this.failure.repeats >= 2 ? { reason:"repeated-failure", rounds, limit:this.limit, ...this.failure }
      : this.stalled ? { reason:"stalled", rounds, limit:this.limit, ...this.stalled }
      : this.staleRounds >= 3 ? { reason:"no-progress", rounds, limit:this.limit, repeats:this.staleRounds } : undefined;
    if (!notice) return;
    this.review = this.decide(notice, rounds, signal);
    try { await this.review; } finally { this.review = undefined; }
  }

  private async decide(notice: ChatToolLoopNotice, rounds: number, signal: AbortSignal): Promise<void> {
    let cancel: () => void = () => {};
    const aborted = new Promise<never>((_, reject) => { cancel = () => reject(new Error("Request cancelled.")); signal.addEventListener("abort", cancel, { once: true }); });
    let decision: ChatToolLoopDecision;
    try {
      decision = await Promise.race([this.request.onToolLoopNotice ? this.request.onToolLoopNotice(notice, signal) : Promise.resolve("summarize" as const), aborted]);
      if (signal.aborted) throw new Error("Request cancelled.");
    } finally { signal.removeEventListener("abort", cancel); }
    if (decision === "cancel") throw new Error("Request cancelled by the user at a tool-loop pause. Completed results were preserved.");
    if (decision === "summarize") this.summarizing = true;
    else if (decision === "continue") {
      if (rounds >= this.boundary) this.boundary = rounds + this.limit;
      this.observed.clear(); this.recent.length = 0; this.stalled = undefined;
      this.staleRounds = 0; this.failure = undefined;
      this.failures.clear();
      this.reviewStartedAt = this.now();
    } else throw new Error("Invalid tool-loop decision; no further tool was executed.");
  }
}

export async function streamApiChat(request: ApiChatRequest, onText: (text: string) => void): Promise<void> {
  if (request.nativeContinuation !== undefined || request.onNativeContinuationBoundary !== undefined || request.nativeCompletionScope !== undefined)
    throw new Error("Native continuation is not supported by the HTTP adapter; no model was invoked.");
  if (request.messages.some(message => message.images?.length)) throw new Error("Image messages require a vision-capable VS Code model. Direct HTTP image transport is not supported yet.");
  const endpoint = new URL(request.endpoint);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("Use a base endpoint without credentials, query parameters or fragments.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && local)) {
    throw new Error("The endpoint must use HTTPS, except for a local HTTP model server.");
  }
  if (!request.model.trim()) throw new Error("Choose a model or Azure deployment.");
  if (!request.apiKey && !local) throw new Error("Set an API key before sending.");
  const continuation = request.httpContinuation === undefined ? undefined : parseChatHttpContinuation(request.httpContinuation, request);
  const configurationSha256 = httpContinuationConfiguration(request);
  const loop = createChatToolLoop({ ...request, continuation: continuation?.loop });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  request.signal.addEventListener("abort", cancel, { once: true });
  if (request.signal.aborted) cancel();
  let timedOut = false;
  const inferenceClock = new ChatInferenceClock("http", request.onInferenceTiming);
  const idleMs = request.timeoutMs ?? 1_800_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const activity = () => {
    if (controller.signal.aborted) return;
    inferenceClock.activity();
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; controller.abort(); }, idleMs);
  };
  const baseURL = request.endpoint.replace(/\/+$/, "");
  const azure = request.provider === "azure-openai";
  const client = new OpenAI({
    apiKey: request.apiKey || "local",
    baseURL: azure ? `${baseURL}/openai/deployments/${encodeURIComponent(request.model)}` : baseURL,
    defaultHeaders: azure ? { "api-key": request.apiKey } : undefined,
    defaultQuery: azure ? { "api-version": request.apiVersion || "2024-06-01" } : undefined,
    maxRetries: 0,
    timeout: idleMs,
    fetch: async (input, init) => {
      const response = await stoppedCheckpointOperation(request, () => (request.fetch || fetch)(input, init));
      activity();
      if (!response.body) return response;
      let raw: ReadableStream<Uint8Array> = response.body;
      if (hasStoppedCheckpointCustody(request)) {
        const reader = raw.getReader();
        const terminal = stoppedCheckpointRawStream(request);
        let finished = false, cancelling = false;
        raw = new ReadableStream<Uint8Array>({
          async pull(stream) {
            try {
              const value = await stoppedCheckpointOperation(request, () => reader.read());
              if (value.done) {
                if (!cancelling) { stream.close(); finished = true; reader.releaseLock(); terminal(); }
              }
              else if (!cancelling) stream.enqueue(value.value);
            } catch (error) { terminal(error); throw error; }
          },
          async cancel(reason) {
            if (finished) return;
            cancelling = true;
            try {
              await stoppedCheckpointOperation(request, async () => {
                await reader.cancel(reason);
                await reader.closed;
                finished = true;
                reader.releaseLock();
              });
              terminal();
            } catch (error) { terminal(error); throw error; }
          },
        });
      }
      const body = raw.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, stream) {
          if (chunk.byteLength) activity();
          stream.enqueue(chunk);
        },
      }));
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    },
  });
  try {
    if (controller.signal.aborted) throw new Error("Cancelled");
    if (continuation) {
      if (!loop.checkpoint) throw new Error("Selected Chat loop cannot verify exact continuation restore.");
      const restored = parseChatToolLoopCheckpoint(await loop.checkpoint(), request);
      if (restored.reviewElapsedMs < continuation.loop.reviewElapsedMs
        || stableToolValue({ ...restored, reviewElapsedMs: 0 }) !== stableToolValue({ ...continuation.loop, reviewElapsedMs: 0 }))
        throw new Error("Selected Chat loop did not restore the exact continuation; no inference was sent.");
    }
    const messages = continuation ? continuation.messages : [...request.messages];
    const callIds = new Set(continuation?.callIds ?? messages.flatMap(message => message.tool_calls?.map(call => call.id) || []));
    const checkLoop = async (round: number) => {
      clearTimeout(timer);
      await loop.beforeRound(round, controller.signal);
    };
    for (let round = continuation?.nextRound ?? 0; ; round++) {
    if (request.onContinuationBoundary) {
      if (!loop.checkpoint) throw new Error("Selected Chat loop does not support exact HTTP continuation.");
      const checkpoint = parseChatHttpContinuation({
        schema: "pkm.chat.http-continuation/v1", configurationSha256,
        nextRound: round, messages, callIds: [...callIds], loop: await loop.checkpoint(),
      }, request);
      const decision = await request.onContinuationBoundary(structuredClone(checkpoint), controller.signal);
      if (controller.signal.aborted) throw new Error("Request cancelled.");
      if (decision === "suspend") {
        const error = new ChatContinuationSuspendedError(checkpoint);
        stoppedCheckpointBoundary(request, "http", checkpoint, error);
        throw error;
      }
      if (decision !== "continue") throw new Error("Invalid continuation boundary decision; no inference was sent.");
    }
    await checkLoop(round);
    const notice = chatToolRoundBudgetNotice(round, request.hardToolRoundLimit);
    if (notice && !loop.summarizing) messages.push({ role: "system", content: notice });
    if (loop.summarizing) messages.push({ role: "system", content: toolBudgetSummary });
    if (controller.signal.aborted) throw new Error("Request cancelled.");
    const outputTokens = request.maxOutputTokens;
    if (outputTokens !== undefined && (!Number.isSafeInteger(outputTokens) || outputTokens < 1)) throw new Error("Choose a positive per-inference output token budget.");
    await request.beforeRound?.(messages, outputTokens || 0);
    request.onStage?.("connecting");
    activity();
    const payload = {
      model: request.model,
      messages: messages.map(message => {
        if (message.role === "tool") return { role: "tool" as const, content: message.content, tool_call_id: message.tool_call_id! };
        if (message.role === "assistant") return { role: "assistant" as const, content: message.content, tool_calls: message.tool_calls };
        return { role: message.role, content: message.content };
      }),
      stream: true as const,
      ...(outputTokens && request.thinkingBudget !== "unlimited" ? { [request.outputTokenParameter || "max_completion_tokens"]: outputTokens + (request.thinkingBudget || 0) } : {}),
      ...(request.includeUsage ? { stream_options: { include_usage: true } } : {}),
      ...(request.tools?.length && !loop.summarizing ? { tools: request.tools.map(tool => ({ type: "function" as const, function: { name: tool.name, description: tool.description, parameters: tool.parameters } })) } : {}),
    };
    const transport = chatTransportReceipt("http", payload.messages, payload.tools || []);
    if (request.automaticKnowledge) {
      const inputTokens = messages.filter(request.automaticKnowledge.includes)
        .reduce((sum, message) => sum + Buffer.byteLength(message.content, "utf8") + 32, 32);
      if (!Number.isSafeInteger(request.automaticKnowledge.inputBudget) || request.automaticKnowledge.inputBudget < 32
        || inputTokens > request.automaticKnowledge.inputBudget) throw new Error("Automatic PKM reference input budget exceeded; no model request was sent.");
      transport.automaticKnowledge = { inputBudget:request.automaticKnowledge.inputBudget, inputTokens, countingMethod:"utf8-byte-upper-bound" };
    }
    request.onTransportPrepared?.(transport);
    inferenceClock.start();
    const stream = await client.chat.completions.create(payload, { signal: controller.signal });
    activity();
    request.onTransportSent?.(transport);
    request.onStage?.("waiting");
    let finishReason = "";
    let responseText = "";
    let measuredUsage: ChatTokenUsage | undefined;
    const calls = new Map<number, { id: string; type: "function"; function: { name: string; arguments: string } }>();
    for await (const chunk of stream) {
      activity();
      if (chunk.usage) {
        if (![chunk.usage.prompt_tokens, chunk.usage.completion_tokens].every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error("The provider returned invalid token usage; no pending tool was executed.");
        measuredUsage = { inputTokens: chunk.usage.prompt_tokens, outputTokens: chunk.usage.completion_tokens, cachedInputTokens: chunk.usage.prompt_tokens_details?.cached_tokens, ...reportedReasoningTokens(chunk.usage), ...reportedCopilotUsage(chunk.usage) };
        request.onUsage?.(measuredUsage);
      }
      const choice = chunk.choices[0];
      if (choice?.delta && "reasoning_summary" in choice.delta && typeof choice.delta.reasoning_summary === "string") {
        request.onReasoningSummary?.(choice.delta.reasoning_summary);
      }
      const text = choice?.delta.content || choice?.delta.refusal || "";
      if (text || choice?.delta.tool_calls?.length) inferenceClock.publicOutput();
      responseText += text;
      for (const fragment of choice?.delta.tool_calls || []) {
        if (!calls.has(fragment.index)) calls.set(fragment.index, { id: "", type: "function", function: { name: "", arguments: "" } });
        const call = calls.get(fragment.index)!;
        call.id += fragment.id || ""; call.function.name += fragment.function?.name || ""; call.function.arguments += fragment.function?.arguments || "";
        if (calls.size > 16 || call.function.arguments.length > 32_000) throw new Error("Tool call exceeded the local limit.");
      }
      const outputBytes = Buffer.byteLength(responseText, "utf8") + [...calls.values()].reduce((bytes, call) =>
        bytes + Buffer.byteLength(JSON.stringify({ id: call.id, name: call.function.name, arguments: call.function.arguments }), "utf8"), 0);
      if (outputBytes > chatInferenceOutputByteLimit) {
        controller.abort();
        throw new ChatBudgetExceededError("Inference output exceeded the 100,000-byte local size limit. Partial output was preserved; no pending tool was executed.", "output");
      }
      if (text) onText(text);
      if (choice?.finish_reason) finishReason = choice.finish_reason;
    }
    clearTimeout(timer);
    inferenceClock.finish("stream-ended");
    if (!finishReason) throw new Error("The response ended before completion.");
    await request.afterRound?.(round);
    const toolCalls = [...calls.values()];
    if (outputTokens !== undefined && measuredUsage) checkReportedOutput(measuredUsage, outputTokens, request.thinkingBudget);
    if (finishReason === "stop") {
      if (calls.size) throw new Error("Invalid tool completion. No pending tool was executed.");
      if (!responseText) throw new Error("The model returned an empty response.");
      const continuation = !loop.summarizing && await request.beforeFinish?.();
      if (continuation) {
        messages.push({ role: "assistant", content: responseText }, { role: "system", content: continuation });
        continue;
      }
      return;
    }
    if (finishReason !== "tool_calls" || !toolCalls.length) throw new Error(`Response stopped with ${finishReason}. Partial output was preserved.`);
    if (!request.tools?.length) throw new Error("Tool execution is not enabled.");
    if (loop.summarizing) throw new Error("The model requested more tools during the final summary. Completed results were preserved; no additional tool was executed.");
    for (const call of toolCalls) {
      if (!call.id || !call.function.name || call.id.length > 200 || call.function.name.length > 200 || callIds.has(call.id)) {
        throw new Error("Invalid or duplicate tool call identity. No pending tool was executed; completed evidence was preserved.");
      }
      callIds.add(call.id);
    }
    messages.push({ role: "assistant", content: responseText, tool_calls: toolCalls });
    await request.beforeWork?.();
    if (controller.signal.aborted) throw new Error("Request cancelled.");
    await executeChatToolBatch(toolCalls, request, messages, loop, controller.signal, round);
    if (request.afterTools?.()) return;
    }
  } catch (error) {
    if (timedOut) throw new Error("The model API timed out due to inactivity. Partial output was preserved; no automatic retry was performed.");
    if (request.signal.aborted) throw new Error("Request cancelled.");
    if (error instanceof OpenAI.APIConnectionError) throw new Error("Cannot connect to the model API.");
    if (error instanceof OpenAI.APIError) {
      throw new Error(`Model API returned HTTP ${error.status ?? "error"}. Check the endpoint, model and credentials.`);
    }
    throw error;
  } finally {
    controller.abort();
    clearTimeout(timer);
    request.signal.removeEventListener("abort", cancel);
    inferenceClock.finish("interrupted");
    await loop.close?.();
    stoppedCheckpointLoopClosed(request);
  }
}