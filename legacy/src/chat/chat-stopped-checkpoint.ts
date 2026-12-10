import { createHash, randomUUID } from "node:crypto";
import type { ApiChatRequest, ChatHttpContinuation } from "./api-chat-client";
import type { ChatNativeContinuation } from "./chat-native-continuation";

export interface ChatStoppedCheckpointScope {
  ownerId: string; chatId: string; attemptId: string; inputDigest: string; executionContextDigest: string;
}
declare const witnessBrand: unique symbol;
/** Private process-local identity. JSON and error instances are not producer evidence. */
export interface ChatStoppedCheckpointWitness { readonly [witnessBrand]: true; }
export interface ChatStoppedCheckpointReceipt {
  schema: "pkm.chat.stopped-checkpoint/v1";
  invocationId: string;
  scope: Readonly<ChatStoppedCheckpointScope>;
  requestContextDigest: string;
  provider: "http" | "native";
  continuation: ChatHttpContinuation | ChatNativeContinuation;
  settlement: "raw-producer-drained-and-loop-closed";
}
export interface ChatStoppedCheckpointProducer {
  readonly invocationId: string;
  readonly witness: Promise<ChatStoppedCheckpointWitness | undefined>;
  /** Original method only. This proves producer drain, not child-domain drain or task/goal completion. */
  consume(witness: unknown, expected: ChatStoppedCheckpointScope): ChatStoppedCheckpointReceipt;
}

type Request = Pick<ApiChatRequest, "signal"> & Partial<ApiChatRequest>;
type IteratorState = { iterator: AsyncIterator<unknown>; done: boolean };
type Observation = {
  request: Request; originalRequest: Request; provider: "http" | "native"; context: string; functions: unknown[];
  pending: Set<Promise<void>>; streams: Set<IteratorState>; failure?: unknown; closed: boolean;
  suspension?: { error: unknown; continuation: ChatHttpContinuation | ChatNativeContinuation };
  loopClosed: boolean;
  assertProducerIdentity?: () => void;
};
const observations = new WeakMap<object, Observation>();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function scope(value: ChatStoppedCheckpointScope): ChatStoppedCheckpointScope {
  if (!value || Object.keys(value).sort().join() !== "attemptId,chatId,executionContextDigest,inputDigest,ownerId"
    || Object.values(value).some(item => typeof item !== "string" || !item || item.length > 256 || /[\u0000-\u001f\u007f]/.test(item))
    || !/^[a-f0-9]{64}$/.test(value.inputDigest) || !/^[a-f0-9]{64}$/.test(value.executionContextDigest))
    throw new Error("Stopped checkpoints require an exact bounded private invocation scope.");
  return { ownerId: value.ownerId, chatId: value.chatId, attemptId: value.attemptId,
    inputDigest: value.inputDigest, executionContextDigest: value.executionContextDigest };
}
function context(request: Request): string {
  return hash({
    provider: request.provider, endpoint: request.endpoint, model: request.model, apiVersion: request.apiVersion,
    messages: request.messages, tools: request.tools?.map(({ execute: _execute, readVersion: _read, ...tool }) => tool),
    maxOutputTokens: request.maxOutputTokens, contextWindow: request.contextWindow, thinkingBudget: request.thinkingBudget,
    timeoutMs: request.timeoutMs, maxToolRounds: request.maxToolRounds, hardToolRoundLimit: request.hardToolRoundLimit,
    loopReviewAfterMs: request.loopReviewAfterMs, loopExemptTools: request.loopExemptTools,
    httpContinuation: request.httpContinuation, nativeContinuation: request.nativeContinuation, purpose: request.purpose,
    nativeCompletionScope: request.nativeCompletionScope, automaticKnowledge: request.automaticKnowledge
      && { inputBudget: request.automaticKnowledge.inputBudget },
  });
}
function functions(request: Request): unknown[] {
  return [request.signal, request.apiKey, request.tools, request.automaticKnowledge, request.automaticKnowledge?.includes,
    ...Object.keys(request).sort().filter(key => typeof (request as Record<string, unknown>)[key] === "function")
      .flatMap(key => [key, (request as Record<string, unknown>)[key]]),
    ...(request.tools || []).flatMap(tool => [tool, tool.execute, tool.readVersion])];
}
function unchanged(record: Observation): boolean {
  try { record.assertProducerIdentity?.(); } catch { return false; }
  const current = functions(record.request);
  const original = functions(record.originalRequest);
  return context(record.request) === record.context && context(record.originalRequest) === record.context
    && current.length === record.functions.length && original.length === record.functions.length
    && current.every((value, index) => value === record.functions[index])
    && original.every((value, index) => value === record.functions[index]);
}

export function createChatStoppedCheckpointProducer<T extends Request>(request: T, provider: "http" | "native",
  binding: ChatStoppedCheckpointScope): { request: T; producer: ChatStoppedCheckpointProducer;
    refuse(): void; finish(outcome: { status: "complete" } | { status: "failed"; error: unknown }): Promise<void> } {
  const capturedScope = Object.freeze(scope(binding)), owned = { ...request };
  const record: Observation = { request: owned, originalRequest: request, provider, context: context(owned), functions: functions(owned),
    pending: new Set(), streams: new Set(), closed: false, loopClosed: false };
  observations.set(owned, record);
  let issue!: (value: ChatStoppedCheckpointWitness | undefined) => void;
  const witness = new Promise<ChatStoppedCheckpointWitness | undefined>(resolve => { issue = resolve; });
  let issued: ChatStoppedCheckpointWitness | undefined, used = false;
  const invocationId = randomUUID();
  const producer = Object.freeze({ invocationId, witness,
    consume(value: unknown, expected: ChatStoppedCheckpointScope): ChatStoppedCheckpointReceipt {
      if (!issued || value !== issued || used || !record.closed || !record.suspension || record.request.signal.aborted
        || hash(scope(expected)) !== hash(capturedScope) || !unchanged(record))
        throw new Error("No matching unconsumed original stopped-checkpoint producer witness.");
      used = true;
      return { schema: "pkm.chat.stopped-checkpoint/v1", invocationId, scope: { ...capturedScope },
        requestContextDigest: record.context, provider, continuation: structuredClone(record.suspension.continuation),
        settlement: "raw-producer-drained-and-loop-closed" };
    } });
  return { request: owned, producer, refuse() { record.closed = true; issue(undefined); }, async finish(outcome) {
    try {
      while (record.pending.size) await Promise.all([...record.pending]);
      for (const stream of record.streams) {
        while (!stream.done) {
          try { await stream.iterator.next(); }
          catch (error) { stream.done = true; record.failure ??= error; }
        }
      }
      while (record.pending.size) await Promise.all([...record.pending]);
      record.closed = true;
      if (outcome.status === "failed" && record.suspension?.error === outcome.error && record.loopClosed
        && record.failure === undefined && !owned.signal.aborted && unchanged(record))
        {
          issued = Object.create(null) as ChatStoppedCheckpointWitness;
          Object.defineProperty(issued, "toJSON", { value() { throw new Error("Stopped-checkpoint evidence is nonpersisted original producer identity."); } });
          Object.freeze(issued);
        }
    } finally { record.closed = true; record.streams.clear(); issue(issued); }
  } };
}

export function inheritStoppedCheckpoint(source: object, target: object): void {
  const record = observations.get(source);
  if (record) observations.set(target, record);
}
export function hasStoppedCheckpointCustody(request: object): boolean { return observations.has(request); }
export function stoppedCheckpointRawStream(request: object): (error?: unknown) => void {
  const record = observations.get(request);
  if (!record) return () => {};
  let release!: () => void, ended = false;
  const pending = new Promise<void>(resolve => { release = resolve; });
  record.pending.add(pending);
  return error => {
    if (ended) return;
    ended = true;
    if (error !== undefined) record.failure ??= error;
    record.pending.delete(pending);
    release();
  };
}
export function bindStoppedCheckpointIdentity(request: object, assertCurrent: () => void): void {
  const record = observations.get(request);
  if (!record || record.closed) return;
  assertCurrent();
  record.assertProducerIdentity = assertCurrent;
}
export function stoppedCheckpointOperation<T>(request: object, start: () => T | PromiseLike<T>): Promise<T> {
  const record = observations.get(request);
  if (!record) return Promise.resolve().then(start);
  if (record.closed) return Promise.reject(new Error("Stopped-checkpoint producer is closed."));
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  record.pending.add(pending);
  const result = Promise.resolve().then(start);
  void result.then(() => { record.pending.delete(pending); release(); },
    error => { record.failure ??= error; record.pending.delete(pending); release(); });
  return result;
}
export function stoppedCheckpointIterator<T>(request: object, iterator: AsyncIterator<T>): AsyncIterator<T> {
  const record = observations.get(request);
  if (!record) return iterator;
  const state: IteratorState = { iterator: undefined as unknown as AsyncIterator<T>, done: false };
  state.iterator = { next: async () => {
    try {
      const value = await stoppedCheckpointOperation(request, () => iterator.next());
      state.done = value.done === true;
      return value;
    } catch (error) { state.done = true; throw error; }
  } };
  record.streams.add(state);
  return state.iterator as AsyncIterator<T>;
}
export function stoppedCheckpointBoundary(request: object, provider: "http" | "native",
  continuation: ChatHttpContinuation | ChatNativeContinuation, error: unknown): void {
  const record = observations.get(request);
  if (!record || record.closed || record.provider !== provider || record.suspension || record.request.signal.aborted || !unchanged(record)) return;
  record.suspension = { continuation: structuredClone(continuation), error };
}
export function stoppedCheckpointLoopClosed(request: object): void {
  const record = observations.get(request);
  if (record && !record.closed) record.loopClosed = true;
}
