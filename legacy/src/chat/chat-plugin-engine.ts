import { ChatToolLoopGuard, type ChatLoopRequest } from "./api-chat-client";
import { ChatContextPlanner, ContextBudgetExceededError, ContextCandidateLimitError } from "./chat-context";

export const abi = "pkm.chat.engine/v2";
export { ChatContextPlanner as ContextPlanner };
export { SummaryProjector, ChatConvergence } from "./chat-engine-projection";
export function refinementError(message: string, kind?: string): Error {
  return kind === "candidate-limit" ? new ContextCandidateLimitError(message) : new Error(message);
}
export function errorKind(error: unknown): string {
  return error instanceof ContextBudgetExceededError ? "context-budget" : error instanceof ContextCandidateLimitError ? "candidate-limit" : "engine";
}
export function createLoop(request: ChatLoopRequest): ChatToolLoopGuard {
  return new ChatToolLoopGuard(request);
}
