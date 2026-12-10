import { createHash } from "crypto";
import { decodeChatImage, parseChatCompletedContinuationContext, parseChatToolLoopCheckpoint } from "./api-chat-client";
import type { ApiChatMessage, ChatToolLoopCheckpoint } from "./api-chat-client";
import type { VscodeChatModel, VscodeChatRequest } from "./api-chat-vscode";

const nativeAdapterBrand: unique symbol = Symbol("native-continuation-adapter");
export interface NativeContinuationAdapter { readonly [nativeAdapterBrand]: true; }
declare const nativeCompletionBrand: unique symbol;
/** Process/bundle-local, single-use evidence. Never serialize or transfer this object as a DTO. */
export interface NativePublicRequestCompletion { readonly [nativeCompletionBrand]: true; }
/** Caller routing labels only; no ownership, permission or effect-settlement authority is conferred. */
export interface NativePublicRequestCompletionScope {
  ownerId: string; chatId: string; attemptId: string; messageId: string;
}
export interface NativePublicRequestCompletionClaim {
  request: VscodeChatRequest;
  scope: NativePublicRequestCompletionScope;
  /** This invocation's emitted primary text (UTF-16), not prior Chat text or readable thinking sections. */
  text: string;
  images?: readonly import("./api-chat-client").ChatImage[];
}
/** Descriptive receipt after local consumption; a serialized copy is not completion evidence. */
export interface NativePublicRequestCompletionReceipt {
  schema: "pkm.chat.native-public-request-completion/v1";
  settlement: "native-stream-exhausted-and-awaited-work/v1";
  scope: NativePublicRequestCompletionScope;
  configurationSha256: string;
  transportSha256: string;
  toolCallsSha256: string;
  responseSha256: string;
  responseUtf16Length: number;
  imagesSha256: string;
  imageCount: number;
  completedRounds: number;
}
type NativeContinuationTransport = (request: VscodeChatRequest, onText: (text: string) => void) => Promise<void | NativePublicRequestCompletion>;
type NativeCompletionVerifier = (value: unknown, claim: NativePublicRequestCompletionClaim) => NativePublicRequestCompletionReceipt;
const nativeAdapters = new WeakMap<NativeContinuationAdapter, {
  transport: NativeContinuationTransport; verifyCompletion?: NativeCompletionVerifier;
}>();

/** Called by the native adapter factory, not by generic model streams. Keeps Host imports out of shared engines. */
export function bindNativeContinuationAdapter(transport: NativeContinuationTransport, verifyCompletion?: NativeCompletionVerifier): NativeContinuationAdapter {
  if (typeof transport !== "function" || verifyCompletion !== undefined && typeof verifyCompletion !== "function")
    throw new Error("Native binding registration requires executable adapter code, not a completion DTO.");
  const adapter: NativeContinuationAdapter = Object.freeze({ [nativeAdapterBrand]: true as const });
  nativeAdapters.set(adapter, { transport, verifyCompletion });
  return adapter;
}

export async function invokeNativeContinuationAdapter(adapter: NativeContinuationAdapter, request: VscodeChatRequest,
  onText: (text: string) => void): Promise<void> {
  await invokeNativeContinuationAdapterWithCompletion(adapter, request, onText);
}

export async function invokeNativeContinuationAdapterWithCompletion(adapter: NativeContinuationAdapter, request: VscodeChatRequest,
  onText: (text: string) => void): Promise<void | NativePublicRequestCompletion> {
  const binding = nativeAdapters.get(adapter);
  if (!binding) throw new Error("Native continuation requires a verified native adapter binding; no model was invoked.");
  const completionRequested = request.nativeCompletionScope !== undefined;
  if (completionRequested && !binding.verifyCompletion)
    throw new Error("Selected native binding cannot certify public request completion; no model was invoked.");
  const value = await binding.transport(request, onText);
  return completionRequested ? value : undefined;
}

/** Consumes an actual native adapter's opaque evidence, not a completion flag or serialized receipt. */
export function consumeNativePublicRequestCompletion(adapter: NativeContinuationAdapter, value: unknown,
  claim: NativePublicRequestCompletionClaim): NativePublicRequestCompletionReceipt {
  const binding = nativeAdapters.get(adapter);
  if (!binding?.verifyCompletion) throw new Error("Selected native binding cannot verify public request completion.");
  return binding.verifyCompletion(value, claim);
}

export function nativePublicRequestCompletionScope(value: unknown): NativePublicRequestCompletionScope {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).sort().join() !== "attemptId,chatId,messageId,ownerId"
    || Object.values(value).some(item => typeof item !== "string" || !item.trim() || item.length > 256 || /[\u0000-\u001f\u007f]/.test(item)))
    throw new Error("Choose an exact bounded native public request completion scope.");
  const scope = value as NativePublicRequestCompletionScope;
  return { ownerId: scope.ownerId, chatId: scope.chatId, attemptId: scope.attemptId, messageId: scope.messageId };
}

/** Exact public request context only; opaque provider metadata is neither replayed nor restored. */
export interface ChatNativeContinuation {
  schema: "pkm.chat.native-continuation/v1";
  configurationSha256: string;
  nextRound: number;
  messages: ApiChatMessage[];
  callIds: string[];
  loop: ChatToolLoopCheckpoint;
  imagesReturned: number;
  automaticKnowledgeIndices: number[];
}

export class ChatNativeContinuationSuspendedError extends Error {
  constructor(readonly continuation: ChatNativeContinuation) {
    super("Native Chat execution suspended at a public-context boundary; this is not completion, provider runtime restoration or proof of external effect quiescence.");
    this.name = "ChatNativeContinuationSuspendedError";
  }
}

export function nativeContinuationConfiguration(model: VscodeChatModel, request: VscodeChatRequest): string {
  return createHash("sha256").update(JSON.stringify({
    model: { vendor: model.vendor, id: model.id, name: model.name, version: model.version, family: model.family,
      maxInputTokens: model.maxInputTokens, maxOutputTokens: model.maxOutputTokens,
      capabilities: model.capabilities, tokenizer: typeof model.countTokens === "function" },
    initialMessages: request.messages,
    tools: request.tools?.map(tool => ({ name: tool.name, description: tool.description, parameters: tool.parameters,
      execution: tool.execution, versionedRead: typeof tool.readVersion === "function" })) || [],
    maxOutputTokens: request.maxOutputTokens, thinkingBudget: request.thinkingBudget,
    contextWindow: request.contextWindow, timeoutMs: request.timeoutMs, purpose: request.purpose,
    automaticKnowledge: request.automaticKnowledge && { inputBudget: request.automaticKnowledge.inputBudget,
      initialIndices: request.messages.flatMap((message, index) => request.automaticKnowledge!.includes(message) ? [index] : []) },
    imageOutput: typeof request.onImage === "function", thinkingOutput: typeof request.onThinking === "function",
  })).digest("hex");
}

export function parseChatNativeContinuation(value: unknown, model: VscodeChatModel, request: VscodeChatRequest): ChatNativeContinuation {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid native continuation.");
  const state = value as ChatNativeContinuation;
  if (Object.keys(state).sort().join() !== "automaticKnowledgeIndices,callIds,configurationSha256,imagesReturned,loop,messages,nextRound,schema"
    || state.schema !== "pkm.chat.native-continuation/v1" || state.configurationSha256 !== nativeContinuationConfiguration(model, request)
    || Buffer.byteLength(JSON.stringify(state), "utf8") > 16 * 1024 * 1024)
    throw new Error("Invalid native continuation or changed native request configuration.");
  const loop = parseChatToolLoopCheckpoint(state.loop, request);
  if (!Number.isSafeInteger(state.nextRound) || state.nextRound < 0 || state.nextRound !== loop.currentRound + 1)
    throw new Error("Native continuation inference round does not match retained loop state.");
  const { messages, callIds } = parseChatCompletedContinuationContext(state.messages, state.callIds, "Native");
  if (callIds.some(id => !id || id.length > 200)) throw new Error("Invalid native continuation consumed call identity.");
  for (const message of messages) {
    for (const image of message.images || []) decodeChatImage(image);
    if (message.tool_calls && (message.role !== "assistant" || message.tool_calls.length > 16)
      || message.tool_call_id !== undefined && message.role !== "tool")
      throw new Error("Invalid native continuation tool message.");
    for (const call of message.tool_calls || []) {
      let input: unknown;
      try { input = JSON.parse(call.function.arguments); } catch { throw new Error("Invalid native continuation tool arguments."); }
      if (!call.function.name || call.function.name.length > 200 || call.function.arguments.length > 32_000
        || !input || typeof input !== "object" || Array.isArray(input))
        throw new Error("Invalid native continuation tool arguments.");
    }
  }
  const assistantImages = (entries: ApiChatMessage[]) => entries.filter(message => message.role === "assistant")
    .reduce((sum, message) => sum + (message.images?.length || 0), 0);
  if (!Number.isSafeInteger(state.imagesReturned) || state.imagesReturned < 0 || state.imagesReturned > 2
    || assistantImages(messages) - assistantImages(request.messages) > state.imagesReturned)
    throw new Error("Invalid native continuation image accounting.");
  if (!Array.isArray(state.automaticKnowledgeIndices) || state.automaticKnowledgeIndices.length > messages.length
    || state.automaticKnowledgeIndices.some(index => !Number.isSafeInteger(index) || index < 0 || index >= messages.length)
    || new Set(state.automaticKnowledgeIndices).size !== state.automaticKnowledgeIndices.length
    || !request.automaticKnowledge && state.automaticKnowledgeIndices.length)
    throw new Error("Invalid native continuation automatic knowledge accounting.");
  return { schema: state.schema, configurationSha256: state.configurationSha256, nextRound: state.nextRound,
    messages, callIds, loop, imagesReturned: state.imagesReturned, automaticKnowledgeIndices: [...state.automaticKnowledgeIndices] };
}
