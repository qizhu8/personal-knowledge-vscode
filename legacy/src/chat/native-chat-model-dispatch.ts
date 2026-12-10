import { streamApiChat, type ApiChatRequest } from "./api-chat-client";
import { invokeNativeContinuationAdapterWithCompletion, nativePublicRequestCompletionScope, type NativeContinuationAdapter, type NativePublicRequestCompletion } from "./chat-native-continuation";
import { createChatStoppedCheckpointProducer, inheritStoppedCheckpoint, type ChatStoppedCheckpointProducer, type ChatStoppedCheckpointScope } from "./chat-stopped-checkpoint";
export type { ChatStoppedCheckpointProducer, ChatStoppedCheckpointScope, ChatStoppedCheckpointWitness, ChatStoppedCheckpointReceipt } from "./chat-stopped-checkpoint";

type ModelRequest = Omit<ApiChatRequest, "provider">;
type TextDelta = (text: string) => void;
export type NativeChatModelDispatch =
  | { provider: ApiChatRequest["provider"] }
  | { provider: "vscode"; stream(request: ModelRequest, onText: TextDelta): Promise<void>;
      start?(request: ModelRequest, onText: TextDelta): NativeChatModelExecution;
      nativeContinuationAdapter?: NativeContinuationAdapter };

export interface NativeChatModelExecution {
  result: Promise<void>;
  settled: Promise<{ status: "complete" } | { status: "failed"; error: unknown }>;
  /** Optional same-process evidence after actual adapter settlement, never caller cancellation or a serialized reply. */
  completion?: Promise<NativePublicRequestCompletion | undefined>;
  stoppedCheckpoint?: ChatStoppedCheckpointProducer;
}

/**
 * Dispatches an already prepared, authorized native turn. The owner still selects the
 * model, supplies credentials, builds context/tools and owns persistence and Stop.
 * A missing host adapter never falls back to HTTP.
 */
export async function dispatchNativeChatModel(target: NativeChatModelDispatch, request: ModelRequest, onText: TextDelta): Promise<void> {
  await startNativeChatModelDispatch(target, request, onText).result;
}

/** Settlement describes the underlying adapter promise, not remote effect reconciliation. */
export function startNativeChatModelDispatch(target: NativeChatModelDispatch, request: ModelRequest, onText: TextDelta,
  checkpointScope?: ChatStoppedCheckpointScope):
  NativeChatModelExecution & { completion: Promise<NativePublicRequestCompletion | undefined> } {
  const { signal } = request;
  const checkpoint = checkpointScope ? createChatStoppedCheckpointProducer(request, target.provider === "vscode" ? "native" : "http", checkpointScope) : undefined;
  if (checkpoint) request = checkpoint.request;
  const completionRequested = request.nativeCompletionScope !== undefined;
  let completionScopeSignature: string | undefined, completionScopeError: unknown;
  if (completionRequested) {
    try { completionScopeSignature = JSON.stringify(nativePublicRequestCompletionScope(request.nativeCompletionScope)); }
    catch (error) { completionScopeError = error; }
  }
  let completionBinding: NativeContinuationAdapter | undefined;
  let actualNative: NativeChatModelExecution["settled"] | undefined;
  const activeText: TextDelta = chunk => {
    if (!signal.aborted) {
      const work = onText(chunk);
      if (completionRequested) return work;
    }
  };
  const transport = Promise.resolve().then(() => {
    if (signal.aborted) throw new Error("Request cancelled.");
    if (completionScopeError) throw completionScopeError;
    if (completionRequested && JSON.stringify(nativePublicRequestCompletionScope(request.nativeCompletionScope)) !== completionScopeSignature)
      throw new Error("Native completion scope changed before dispatch; no model was invoked.");
    switch (target.provider) {
      case "vscode":
        if (request.httpContinuation !== undefined || request.onContinuationBoundary !== undefined)
          throw new Error("HTTP continuation cannot resume through a native/SDK adapter; no model was invoked.");
        if (request.nativeContinuation !== undefined || request.onNativeContinuationBoundary !== undefined || request.nativeCompletionScope !== undefined || completionRequested) {
          const adapter = target.nativeContinuationAdapter;
          if (!adapter) throw new Error("Native continuation requires the exact native model/host adapter; arbitrary streams cannot restore it.");
          if (checkpoint && target.start && !completionRequested) {
            const execution = target.start(request, activeText);
            actualNative = execution.settled;
            void actualNative.catch(() => {});
            return execution.result;
          }
          if (completionRequested) completionBinding = adapter;
          return invokeNativeContinuationAdapterWithCompletion(adapter, request, activeText);
        }
        if (typeof target.stream !== "function") throw new Error("The selected VS Code model requires its owning host.");
        if (target.start) {
          const execution = target.start(request, activeText);
          actualNative = execution.settled;
          void actualNative.catch(() => {});
          return execution.result;
        }
        return target.stream(request, activeText);
      case "openai-compatible":
      case "azure-openai":
        {
          const executionRequest = { ...request, provider: target.provider };
          inheritStoppedCheckpoint(request, executionRequest);
          return streamApiChat(executionRequest, activeText);
        }
      default: throw new Error("Unsupported Native Chat model provider.");
    }
  });
  const settled: NativeChatModelExecution["settled"] = transport.then(
    () => ({ status: "complete" as const }), error => ({ status: "failed" as const, error }),
  ).then(async outcome => {
    let actual;
    try { actual = await actualNative; }
    catch (error) { checkpoint?.refuse(); throw error; }
    const final = actual?.status === "failed" ? actual : outcome;
    await checkpoint?.finish(final);
    return final;
  });
  const completion: Promise<NativePublicRequestCompletion | undefined> = transport.then(
    value => completionBinding ? value || undefined : undefined, () => undefined);
  let cancel!: () => void;
  const result = new Promise<void>((resolve, reject) => {
    cancel = () => reject(new Error("Request cancelled."));
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    void transport.then(() => resolve(), reject);
  }).finally(() => signal.removeEventListener("abort", cancel));
  return { result, settled, completion, ...(checkpoint ? { stoppedCheckpoint: checkpoint.producer } : {}) };
}
