import { abortable } from "./api-chat-tools";
import { hasStoppedCheckpointCustody, inheritStoppedCheckpoint, stoppedCheckpointIterator, stoppedCheckpointOperation } from "./chat-stopped-checkpoint";

type Request = { signal: AbortSignal };
type Settlement = { status: "complete" } | { status: "failed"; error: unknown };
interface Custody {
  assertCurrent(): void;
  closed: boolean;
  pending: Set<Promise<void>>;
  streams: Set<{ iterator: AsyncIterator<unknown>; done: boolean }>;
  failure?: unknown;
}
const owners = new WeakMap<object, Custody>();

/** Private request identity, never an execution grant reconstructed from request properties. */
export function hasModelCustody(request: object): boolean { return owners.has(request); }
export function inheritModelCustody(source: object, target: object): void {
  const owner = owners.get(source);
  if (owner) owners.set(target, owner);
}

export function modelOperation<T>(request: Request, start: () => T | PromiseLike<T>,
  signal: AbortSignal = request.signal, cleanup = false): Promise<T> {
  const owner = owners.get(request);
  if (!owner) {
    if (!hasStoppedCheckpointCustody(request)) return abortable(Promise.resolve().then(start), signal);
    return stoppedCheckpointOperation(request, () => {
      if (!cleanup && signal.aborted) throw new Error("Model operation cancelled before dispatch.");
      return start();
    });
  }
  if (owner.closed) return Promise.reject(new Error("Model custody is settled and revoked."));
  if (!cleanup && signal.aborted) return Promise.reject(new Error("Model operation cancelled before dispatch."));
  let release!: () => void;
  const enrolled = new Promise<void>(resolve => { release = resolve; });
  owner.pending.add(enrolled);
  const result = Promise.resolve().then(() => {
    if (!cleanup) owner.assertCurrent();
    if (!cleanup && signal.aborted) throw new Error("Model operation cancelled before dispatch.");
    return start();
  });
  void result.then(() => {
    owner.pending.delete(enrolled); release();
  }, error => {
    owner.failure ??= error;
    owner.pending.delete(enrolled); release();
  });
  return result;
}

export function modelIterator<T>(request: Request, iterator: AsyncIterator<T>): AsyncIterator<T> {
  const owner = owners.get(request);
  if (!owner) return stoppedCheckpointIterator(request, iterator);
  if (owner.closed) throw new Error("Model custody is settled and revoked.");
  const state = { iterator: undefined as unknown as AsyncIterator<T>, done: false };
  state.iterator = { next: async () => {
    try {
      const value = await iterator.next();
      state.done = value.done === true;
      return value;
    } catch (error) { state.done = true; throw error; }
  } };
  owner.streams.add(state);
  return state.iterator;
}

/** Public cancellation cannot finish this settlement while a raw provider operation is pending. */
export function startModelCustody<T extends Request>(request: T, assertCurrent: () => void,
  start: (ownedRequest: T) => Promise<void>, cleanup?: () => Promise<void>,
  isUnknownSettlement?: (error: unknown) => boolean): {
    result: Promise<void>; settled: Promise<Settlement>;
  } {
  const ownedRequest = { ...request };
  inheritStoppedCheckpoint(request, ownedRequest);
  const owner: Custody = { assertCurrent, closed: false, pending: new Set(), streams: new Set() };
  owners.set(ownedRequest, owner);
  const result = Promise.resolve().then(async () => {
    try { assertCurrent(); await start(ownedRequest); }
    finally { if (cleanup) await modelOperation(ownedRequest, cleanup, request.signal, true); }
  });
  const settled = result.then<Settlement, Settlement>(
    () => ({ status: "complete" }), error => ({ status: "failed", error }),
  ).then(async outcome => {
    for (const stream of owner.streams) {
      while (!stream.done) {
        try { await modelOperation(ownedRequest, () => stream.iterator.next(), request.signal, true); }
        catch (error) { owner.failure ??= error; break; }
      }
    }
    while (owner.pending.size) await Promise.all([...owner.pending]);
    owner.closed = true;
    owner.streams.clear();
    const final = owner.failure === undefined ? outcome : { status: "failed" as const, error: owner.failure };
    if (final.status === "failed" && isUnknownSettlement?.(final.error)) throw final.error;
    return final;
  });
  return { result, settled };
}
