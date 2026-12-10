export type DevelopmentTaskKind = "direction" | "feature" | "idea" | "task";
export type DevelopmentTaskStatus = "planning" | "todo" | "working" | "blocked" | "need-input" | "failed" | "ignored" | "done";
export type DevelopmentTaskView = "all" | "active-todo" | "failed" | "planning";

/** Source definitions remain authoritative; the execution ledger must not become a second planning store. */
export interface DevelopmentTaskDefinition {
  projectId: string;
  workItemId: string;
  kind: DevelopmentTaskKind;
  parentId?: string;
  dependencies: string[];
  title: string;
  goal: string;
  acceptance: string[];
  specificationDigest: string;
}

export interface DevelopmentTaskSource {
  /** Complete project census; partial pages must not masquerade as an entire tree. */
  list(projectId: string): DevelopmentTaskDefinition[];
  read(projectId: string, workItemId: string): DevelopmentTaskDefinition;
  /**
   * Optional synchronous operation scope: list/read share one fresh complete census.
   * Implementations must hold source mutation exclusion through action's persistence,
   * recheck Root/authority at both boundaries, and discard the census on exit.
   * This is not a trusted-census flag: the ledger still compares every list/read pair,
   * with or without this capability. No scope or lock may span asynchronous dispatch.
   */
  withCensus?<T>(projectId: string, action: () => T): T;
}

export interface DevelopmentTaskBinding {
  projectId: string;
  workItemId: string;
  attemptId: string;
  chatId: string;
  agentId: string;
  specificationDigest: string;
  inputDigest: string;
}

export interface DevelopmentTaskAttempt {
  binding: DevelopmentTaskBinding;
  previousAttemptId?: string;
  startedAt: string;
  settledAt?: string;
  outcome?: "complete" | "failed" | "cancelled" | "unknown";
  evidence: string[];
  reason?: string;
}

export interface DevelopmentTaskRecord {
  workItemId: string;
  specificationDigest: string;
  version: number;
  status: DevelopmentTaskStatus;
  reason?: string;
  attempts: DevelopmentTaskAttempt[];
  review?: { scope: "attempt" | "aggregate"; attemptId?: string; decision: "accept" | "reject"; evidence: string[]; at: string };
}

export interface DevelopmentTaskSnapshot {
  schema: "pkm.development-task-ledger/v1";
  projectId: string;
  revision: number;
  enabled: boolean;
  items: DevelopmentTaskRecord[];
  events: Array<{ sequence: number; workItemId?: string; attemptId?: string; action: string; at: string; reason?: string }>;
}

export interface DevelopmentTaskVersion {
  projectId: string;
  workItemId: string;
  expectedRevision: number;
  expectedVersion: number;
}

/** Owner-private methods; source identities and JSON records are not execution grants. */
export interface DevelopmentTaskLedger {
  snapshot(projectId: string): DevelopmentTaskSnapshot;
  enable(projectId: string, expectedRevision: number): DevelopmentTaskSnapshot;
  register(projectId: string, workItemId: string, expectedRevision: number): DevelopmentTaskSnapshot;
  transition(command: DevelopmentTaskVersion & {
    status: "planning" | "todo" | "blocked" | "need-input" | "ignored";
    reason?: string;
  }): DevelopmentTaskSnapshot;
  claim(command: DevelopmentTaskVersion & {
    chatId: string; agentId: string; inputDigest: string; previousAttemptId?: string;
  }): DevelopmentTaskBinding;
  assertAttempt(binding: DevelopmentTaskBinding): void;
  settle(binding: DevelopmentTaskBinding, result: {
    outcome: "complete" | "failed" | "cancelled" | "unknown"; evidence: string[]; reason?: string;
  }): DevelopmentTaskSnapshot;
  review(command: DevelopmentTaskVersion & {
    decision: "accept" | "reject"; evidence: string[];
  }): DevelopmentTaskSnapshot;
}

/** Optional only for a disabled/unenrolled owner. An enabled owner must reject unbound Chat execution. */
export interface DevelopmentTaskExecutionGate {
  assertChatExecution(chatId: string): void;
}
