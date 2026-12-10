import { createHash } from "node:crypto";
import type { ApiConversation, ChatMessage } from "./api-chat-store";

const diagnosticFields = ["retrieval", "retrievalActivity", "budgetReceipts", "invocationBudgets"] as const;
export function messageDiagnostics(message: ChatMessage): string {
  return JSON.stringify(Object.fromEntries(diagnosticFields.filter(key => message[key] !== undefined).map(key => [key, message[key]])));
}
export function diagnosticHash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}
export function presentedMessage(message: ChatMessage): ChatMessage & {
  deferredDiagnostics?: { characters: number; hash: string };
} {
  const content = messageDiagnostics(message);
  if (content.length <= 64_000) return message;
  const projected = { ...message, deferredDiagnostics: { characters: content.length, hash: diagnosticHash(content) } };
  for (const key of diagnosticFields) delete projected[key];
  return projected;
}
export function presentationHistory(chat: ApiConversation, beforeId?: string) {
  const end = beforeId === undefined ? chat.messages.length : chat.messages.findIndex(message => message.id === beforeId);
  if (end < 0) throw new Error("The Chat history cursor is stale. Refresh before loading older messages.");
  const messages: ReturnType<typeof presentedMessage>[] = [];
  let start = end, bytes = 0;
  while (start > 0 && messages.length < 20) {
    const message = presentedMessage(chat.messages[start - 1]);
    const size = Buffer.byteLength(JSON.stringify(message), "utf8");
    if (messages.length && bytes + size > 512 * 1024) break;
    messages.unshift(message); bytes += size; start--;
  }
  return { messages, start, total: chat.messages.length };
}
export function diagnosticPage(message: ChatMessage, hash: unknown, start: unknown) {
  if (typeof hash !== "string" || !Number.isSafeInteger(start) || typeof start !== "number" || start < 0) {
    throw new Error("Choose the current diagnostic hash and a non-negative character offset.");
  }
  const content = messageDiagnostics(message);
  if (diagnosticHash(content) !== hash) throw new Error("Diagnostics changed. Refresh the activity before loading details.");
  if (start >= content.length) throw new Error("Diagnostic offset is outside the current record.");
  const end = Math.min(content.length, start + 64_000);
  return { content: content.slice(start, end), start, end, total: content.length, hash };
}
