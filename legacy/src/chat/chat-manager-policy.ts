import { randomUUID } from "node:crypto";

export type ChatRoleCommand = "/manager" | "/normal";

export interface ChatManagerBinding {
  projectId: string;
  projectName: string;
  workItemId: string;
  specificationDigest: string;
  objective: string;
}

export interface ChatManagerMemory {
  schema: "pkm.chat-manager-memory/v1";
  sessionId: string;
  chatId: string;
  projectId: string;
  workItemId: string;
  objective: string;
  revision: number;
  treeRevision: number;
  recordedAt: string;
  summary: string;
  pendingWorkItemIds: string[];
  reviewWorkItemIds: string[];
  receiptIds: string[];
}

export interface ChatManagerSession {
  schema: "pkm.chat-manager-session/v1";
  id: string;
  mode: "manager" | "normal";
  revision: number;
  binding?: ChatManagerBinding;
  memory?: ChatManagerMemory;
  lastCommand?: { submissionId: string; text: ChatRoleCommand };
}

export interface ChatManagerProject {
  projectId: string;
  name: string;
  enabled: boolean;
}

export interface ChatManagerReadiness {
  checkedAt: string;
  projectTree: boolean;
  sessionMemory: boolean;
  subagents: boolean;
  blockers: string[];
}

/** Supplied by the real account owner, never reconstructed from UI readiness flags. */
export interface ChatManagerBackend {
  projects(): ChatManagerProject[];
  bind(chatId: string, projectId: string): ChatManagerBinding;
  inspect(chatId: string, session: ChatManagerSession): ChatManagerReadiness;
  checkpoint(chatId: string, session: ChatManagerSession, summary?: string): ChatManagerMemory;
  enqueue(chatId: string, session: ChatManagerSession, text: string, submissionId?: string): Promise<void>;
  tree(chatId: string, session: ChatManagerSession, command?: Record<string, unknown>): unknown;
  assertExecution(chatId: string, session: ChatManagerSession): void;
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const identity = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const digest = /^[a-f0-9]{64}$/;
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const text = (value: unknown, limit: number): value is string =>
  typeof value === "string" && !!value.trim() && value.length <= limit && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
const identities = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= 5000 && value.every(item => typeof item === "string" && identity.test(item))
  && new Set(value).size === value.length;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function parseChatRoleCommand(input: string): ChatRoleCommand | undefined {
  const value = input.trim();
  if (!/^\/(?:[a-z][a-z-]*)(?:\s|$)/i.test(value) && value !== "/") return undefined;
  if (value === "/manager" || value === "/normal") return value;
  if (/^\/(?:manager|normal)\s/.test(value))
    throw new Error("Send /manager or /normal on its own, then send your request separately.");
  throw new Error("Unknown Chat command. Available role commands: /manager and /normal. Quote literal paths or command examples as code.");
}

export function assertChatManagerSession(value: unknown, chatId: string): asserts value is ChatManagerSession {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Manager session state is invalid; no ordinary-mode fallback was admitted.");
  const session = value as Partial<ChatManagerSession>;
  if (session.schema !== "pkm.chat-manager-session/v1" || typeof session.id !== "string" || !uuid.test(session.id)
    || session.mode !== "manager" && session.mode !== "normal" || !positive(session.revision))
    throw new Error("Manager session identity or policy revision is invalid.");
  const binding = session.binding;
  if (binding !== undefined && (!record(binding) || typeof binding.projectId !== "string" || !identity.test(binding.projectId) || !text(binding.projectName, 512)
    || typeof binding.workItemId !== "string" || !digest.test(binding.workItemId)
    || typeof binding.specificationDigest !== "string" || !digest.test(binding.specificationDigest) || !text(binding.objective, 16000)))
    throw new Error("Manager requires an exact project and coordination Work Item binding.");
  const memory = session.memory;
  if (memory !== undefined && (!record(memory) || !binding || memory.schema !== "pkm.chat-manager-memory/v1" || memory.sessionId !== session.id
    || memory.chatId !== chatId || memory.projectId !== binding.projectId || memory.workItemId !== binding.workItemId
    || memory.objective !== binding.objective || !positive(memory.revision)
    || !Number.isSafeInteger(memory.treeRevision) || memory.treeRevision < 0
    || !text(memory.recordedAt, 64) || !Number.isFinite(Date.parse(memory.recordedAt))
    || !text(memory.summary, 16000) || !identities(memory.pendingWorkItemIds) || !identities(memory.reviewWorkItemIds)
    || !Array.isArray(memory.receiptIds) || memory.receiptIds.length > 5000
    || memory.receiptIds.some(id => !text(id, 256)) || new Set(memory.receiptIds).size !== memory.receiptIds.length))
    throw new Error("Manager session memory is missing its exact scope or meaningful recoverable checkpoint.");
  if (session.lastCommand !== undefined && (!record(session.lastCommand) || typeof session.lastCommand.submissionId !== "string" || !uuid.test(session.lastCommand.submissionId)
    || !["/manager", "/normal"].includes(session.lastCommand.text)))
    throw new Error("Manager command acknowledgement identity is invalid.");
}

export function selectChatRole(command: ChatRoleCommand, current?: ChatManagerSession,
  submissionId?: string): ChatManagerSession {
  if (submissionId && current?.lastCommand?.submissionId === submissionId) {
    if (current.lastCommand.text !== command) throw new Error("A role command submission cannot be reused for a different command.");
    return structuredClone(current);
  }
  return {
    ...(current || { schema: "pkm.chat-manager-session/v1" as const, id: randomUUID(), revision: 0 }),
    mode: command === "/manager" ? "manager" : "normal",
    revision: (current?.revision || 0) + 1,
    ...(submissionId ? { lastCommand: { submissionId, text: command } } : {}),
  };
}

export const chatManagerToolNames: ReadonlySet<string> = new Set([
  "read_file", "find_files", "search_text", "list_directory", "pkm_search", "pkm_read", "note_todo_read",
  "ask_user", "session_info", "report_work", "list_worker_tasks", "spawn_workers",
  "manager_tree", "manager_memory", "manager_checkpoint",
]);

export function assertChatManagerTool(session: ChatManagerSession | undefined, name: string): void {
  if (session?.mode === "manager" && !chatManagerToolNames.has(name))
    throw new Error(`Manager mode cannot execute ${name} directly. Delegate development execution to a genuinely claimed Work Item subagent.`);
}

export function assertChatManagerReady(chatId: string, session: ChatManagerSession,
  backend: ChatManagerBackend | undefined): void {
  assertChatManagerSession(session, chatId);
  if (session.mode !== "manager") return;
  if (!backend) throw new Error("Manager mode requires the canonical account backend; no native, remote or ordinary Chat fallback was used.");
  const ready = backend.inspect(chatId, session);
  if (!ready.projectTree || !ready.sessionMemory || !ready.subagents || ready.blockers.length)
    throw new Error(`Manager mode is blocked: ${ready.blockers.join("; ") || "Project Tree, session memory and genuine subagent runtime must all be ready."}`);
}

export const chatManagerInstructions = [
  "You are in persistent PKM Manager mode, enforced by the backend, not a persona prompt.",
  "Coordinate the bound Project Tree: inspect requirements, plan, clarify, dispatch genuinely claimed Work Items and review independent evidence.",
  "You may plan and clarify without starting a subagent. Actual development execution must be delegated through canonical spawn_workers.",
  "Do not modify code, run commands, use alternate MCP/native tools, manufacture worker identities, or bypass a blocked tree or session-memory checkpoint.",
  "Use manager_memory and manager_checkpoint to retain decisions and handoff context; narrative memory is not execution or acceptance evidence.",
  "A completed reply is not accepted project completion. Current tree state and original execution receipts remain authoritative.",
].join("\n");
