import { createHash, randomUUID } from "node:crypto";
import type { DevelopmentTaskExecutionGate } from "./development-task-contract";
import { startDevelopmentTaskChild } from "./development-task-harness";
import type { ChatDevelopmentTaskToolObserver } from "./chat-controller-runtime";

/** Passed only to trusted raw leaf factories, below their existing permission and policy wrappers. */
export function createDevelopmentTaskToolObserver(options: {
  gate: DevelopmentTaskExecutionGate; chatId: string; executionContextDigest: string; signal: AbortSignal; assertCurrent(): void;
}): ChatDevelopmentTaskToolObserver {
  return { observe(name, args, start) {
    options.assertCurrent();
    const input = structuredClone(args);
    const inputDigest = createHash("sha256").update(JSON.stringify({ name, input })).digest("hex");
    const current = () => {
      options.assertCurrent();
      if (createHash("sha256").update(JSON.stringify({ name, input: args })).digest("hex") !== inputDigest)
        throw new Error("Observed tool input changed after immutable admission.");
    };
    return startDevelopmentTaskChild(options.gate, options.chatId, {
      kind: "tool", operationId: `observed-tool:${name}:${randomUUID()}`, inputDigest,
      executionContextDigest: options.executionContextDigest,
    }, scope => {
      const privateScope = { ...scope, assertCurrent() { scope.assertCurrent(); current(); } };
      privateScope.assertCurrent();
      if (options.signal.aborted) throw new Error("Observed tool cancelled before raw invocation.");
      return start(privateScope);
    }).result;
  } };
}
