import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type {
  ChatStoppedCheckpointProducer, ChatStoppedCheckpointReceipt, ChatStoppedCheckpointScope,
} from "./chat-stopped-checkpoint";
import type {
  DevelopmentTaskBinding, DevelopmentTaskExecutionGate, DevelopmentTaskLedger, DevelopmentTaskVersion,
} from "./development-task-contract";

export interface DevelopmentTaskSettlement {
  outcome: "complete" | "failed" | "cancelled" | "unknown";
  evidence: string[];
  reason?: string;
}

export interface DevelopmentTaskExecution<T> {
  readonly binding: DevelopmentTaskBinding;
  readonly result: Promise<T>;
  /** Actual adapter settlement, not caller cancellation or certification of external effects. */
  readonly settled: Promise<DevelopmentTaskSettlement>;
  readonly stoppedCheckpoint?: Promise<DevelopmentTaskStoppedCheckpoint | undefined>;
}

export interface DevelopmentTaskStoppedCheckpoint {
  readonly binding: Readonly<DevelopmentTaskBinding>;
  readonly receipt: ChatStoppedCheckpointReceipt;
}

type DevelopmentTaskCommand = DevelopmentTaskVersion & { chatId: string; agentId: string; inputDigest: string };
type DevelopmentTaskStarter<T> = (binding: DevelopmentTaskBinding) => {
  result: Promise<T>; settled: Promise<DevelopmentTaskSettlement>;
};

export interface DevelopmentTaskChildIdentity {
  kind: "tool" | "auxiliary-model";
  operationId: string;
  inputDigest: string;
  executionContextDigest: string;
}

export interface DevelopmentTaskChildScope {
  readonly binding: DevelopmentTaskBinding;
  readonly identity: Readonly<DevelopmentTaskChildIdentity>;
  assertCurrent(): void;
}

export interface DevelopmentTaskHarness extends DevelopmentTaskExecutionGate {
  currentBinding(chatId: string): DevelopmentTaskBinding;
  execute<T>(command: DevelopmentTaskVersion & { chatId: string; agentId: string; inputDigest: string },
    start: (binding: DevelopmentTaskBinding) => {
      result: Promise<T>; settled: Promise<DevelopmentTaskSettlement>;
    }): DevelopmentTaskExecution<T>;
  stoppedCheckpointScope(chatId: string): ChatStoppedCheckpointScope;
  registerStoppedCheckpointProducer(chatId: string,
    producer: ChatStoppedCheckpointProducer): Promise<ChatStoppedCheckpointReceipt | undefined>;
  restore<T>(checkpoint: DevelopmentTaskStoppedCheckpoint, command: DevelopmentTaskCommand,
    start: (binding: DevelopmentTaskBinding, receipt: ChatStoppedCheckpointReceipt) => {
      result: Promise<T>; settled: Promise<DevelopmentTaskSettlement>;
    }): DevelopmentTaskExecution<T>;
  /** Private owner capability on the installed gate, never accepted from request JSON. */
  admitChatInput(chatId: string, inputDigest: string, executionContextDigest: string): void;
  observeChatSettlement(chatId: string, settled: Promise<{ status: "complete" } | { status: "failed"; error: unknown }>): void;
  /** Custody is enrolled before start; settled must describe raw effects, never a cancellation race. */
  startChild<T>(chatId: string, identity: DevelopmentTaskChildIdentity,
    start: (scope: DevelopmentTaskChildScope) => {
      result: Promise<T>; settled: Promise<DevelopmentTaskSettlement>;
    }): DevelopmentTaskExecution<T>;
}

/** The runtime separately captures and revalidates its own Root/grants execution context. */
export function developmentTaskInputDigest(text: string): string {
  return createHash("sha256").update(JSON.stringify(text)).digest("hex");
}

export function admitDevelopmentTaskChatInput(gate: DevelopmentTaskExecutionGate, chatId: string,
  text: string, executionContextDigest: string): void {
  gate.assertChatExecution(chatId);
  const admission = (gate as Partial<DevelopmentTaskHarness>).admitChatInput;
  if (typeof admission !== "function" || typeof (gate as Partial<DevelopmentTaskHarness>).observeChatSettlement !== "function")
    throw new Error("Development task execution requires the owner's private input admission capability.");
  admission.call(gate, chatId, developmentTaskInputDigest(text), executionContextDigest);
}

export function observeDevelopmentTaskChatSettlement(gate: DevelopmentTaskExecutionGate, chatId: string,
  settled: Promise<{ status: "complete" } | { status: "failed"; error: unknown }>): void {
  const observe = (gate as Partial<DevelopmentTaskHarness>).observeChatSettlement;
  if (typeof observe !== "function") throw new Error("Development task execution lacks actual adapter settlement custody.");
  observe.call(gate, chatId, settled);
}

export function startDevelopmentTaskChild<T>(gate: DevelopmentTaskExecutionGate, chatId: string,
  identity: DevelopmentTaskChildIdentity, start: (scope: DevelopmentTaskChildScope) => {
    result: Promise<T>; settled: Promise<DevelopmentTaskSettlement>;
  }): DevelopmentTaskExecution<T> {
  const owner = gate as Partial<DevelopmentTaskHarness>;
  if (typeof owner.startChild !== "function")
    throw new Error("Development task execution lacks the owner's private raw child-effect custody capability.");
  return owner.startChild(chatId, identity, start);
}

/** Owner-only: installing this gate does not enroll account Chat automatically. */
export function createDevelopmentTaskHarness(options: {
  ledger: DevelopmentTaskLedger;
  assertCurrent(): void;
  /** Exact owner/Root authority for terminal bookkeeping, never admission of new effects. */
  assertSettlementCurrent?(): void;
  report(error: Error): void;
}): DevelopmentTaskHarness {
  type Outcomes = { childUnknown: boolean; childFailed: boolean; childCancelled: boolean };
  type Authority = Outcomes & { binding: DevelopmentTaskBinding; executing: boolean; inputAdmitted: boolean; executionContextDigest?: string;
    children: Set<Promise<void>>; operationIds: Set<string>; receipts: ReturnType<typeof createHash>; receiptCount: number;
    checkpointProducer?: ChatStoppedCheckpointProducer; stoppedReceipt?: ChatStoppedCheckpointReceipt };
  type ChildAuthority = Outcomes & { authority: Authority; executing: boolean; parent?: ChildAuthority; children: Set<Promise<void>> };
  const scope = new AsyncLocalStorage<Authority>();
  const childScope = new AsyncLocalStorage<ChildAuthority | undefined>();
  const active = new Map<string, Authority>();
  const ownerId = randomUUID();
  const checkpoints = new WeakMap<DevelopmentTaskStoppedCheckpoint, {
    binding: DevelopmentTaskBinding; receipt: ChatStoppedCheckpointReceipt; used: boolean;
  }>();
  const report = (error: unknown) => {
    try { options.report(error instanceof Error ? error : new Error(String(error))); }
    catch { /* Reporting failure must not create an unobserved background rejection. */ }
  };
  const assert = (chatId: string): Authority => {
    options.assertCurrent();
    const authority = scope.getStore();
    if (!authority || !authority.executing || authority.binding.chatId !== chatId || active.get(chatId) !== authority)
      throw new Error("Chat execution requires a current private development task attempt lifetime.");
    for (let child = childScope.getStore(); child; child = child.parent)
      if (!child.executing || child.authority !== authority)
        throw new Error("Child execution requires its current private operation lifetime.");
    options.ledger.assertAttempt(authority.binding);
    return authority;
  };
  const enroll = (authority: Authority, child: Promise<void>) => {
    const children = childScope.getStore()?.children ?? authority.children;
    children.add(child);
    void child.then(() => children.delete(child));
  };
  const drain = async (children: Set<Promise<void>>) => {
    while (children.size) await Promise.all([...children]);
  };
  const aggregate = (value: DevelopmentTaskSettlement, children: Outcomes): DevelopmentTaskSettlement => {
    const outcome = children.childUnknown ? "unknown" : value.outcome !== "complete" ? value.outcome
      : children.childFailed ? "failed" : children.childCancelled ? "cancelled" : value.outcome;
    return { outcome, evidence: [...value.evidence],
      ...(children.childUnknown ? { reason: "Actual child settlement rejected or unknown; explicit reconciliation is required." }
        : value.outcome === "complete" && outcome !== "complete" ? { reason: `Actual child execution ${outcome}.` }
        : value.reason === undefined ? {} : { reason: value.reason }) };
  };
  const observeOutcome = (target: Outcomes, outcome: DevelopmentTaskSettlement["outcome"]) => {
    target.childUnknown ||= outcome === "unknown";
    target.childFailed ||= outcome === "failed";
    target.childCancelled ||= outcome === "cancelled";
  };
  const stoppedScope = (authority: Authority): ChatStoppedCheckpointScope => {
    if (!authority.inputAdmitted || !authority.executionContextDigest)
      throw new Error("Stopped checkpoints require the exact admitted Chat input and execution context.");
    return Object.freeze({ ownerId, chatId: authority.binding.chatId, attemptId: authority.binding.attemptId,
      inputDigest: authority.binding.inputDigest, executionContextDigest: authority.executionContextDigest });
  };
  return Object.freeze({
    assertChatExecution(chatId: string) { assert(chatId); },
    currentBinding(chatId: string) { return Object.freeze({ ...assert(chatId).binding }); },
    stoppedCheckpointScope(chatId: string) { return stoppedScope(assert(chatId)); },
    registerStoppedCheckpointProducer(chatId: string, producer: ChatStoppedCheckpointProducer) {
      const authority = assert(chatId), expected = stoppedScope(authority);
      if (authority.checkpointProducer || !producer || typeof producer.invocationId !== "string"
        || !(producer.witness instanceof Promise) || typeof producer.consume !== "function")
        throw new Error("Stopped checkpoint custody requires one original private producer per attempt.");
      authority.checkpointProducer = producer;
      const consume = producer.consume, invocationId = producer.invocationId;
      const consumed = producer.witness.then(witness => {
        if (witness === undefined) return undefined;
        if (options.assertSettlementCurrent) options.assertSettlementCurrent();
        else options.assertCurrent();
        options.ledger.assertAttempt(authority.binding);
        const receipt = consume.call(producer, witness, expected);
        if (!receipt || receipt.schema !== "pkm.chat.stopped-checkpoint/v1"
          || receipt.invocationId !== invocationId || receipt.settlement !== "raw-producer-drained-and-loop-closed"
          || !["http", "native"].includes(receipt.provider)
          || !/^[a-f0-9]{64}$/.test(receipt.requestContextDigest)
          || !receipt.scope || Object.keys(receipt.scope).length !== Object.keys(expected).length
          || (Object.keys(expected) as Array<keyof ChatStoppedCheckpointScope>).some(key => receipt.scope[key] !== expected[key]))
          throw new Error("Stopped checkpoint producer returned a mismatched invocation or scope.");
        authority.stoppedReceipt = structuredClone(receipt);
        return structuredClone(receipt);
      });
      enroll(authority, consumed.then(() => undefined, error => { authority.childUnknown = true; report(error); }));
      return consumed;
    },
    restore<T>(checkpoint: DevelopmentTaskStoppedCheckpoint, command: DevelopmentTaskCommand,
      start: (binding: DevelopmentTaskBinding, receipt: ChatStoppedCheckpointReceipt) => {
        result: Promise<T>; settled: Promise<DevelopmentTaskSettlement>;
      }): DevelopmentTaskExecution<T> {
      options.assertCurrent();
      const original = checkpoints.get(checkpoint);
      if (!original || original.used || ["projectId", "workItemId", "chatId", "agentId", "inputDigest"]
        .some(key => command[key as keyof DevelopmentTaskCommand] !== original.binding[key as keyof DevelopmentTaskBinding]))
        throw new Error("Restore requires the original unused owner-private stopped checkpoint and exact input binding.");
      original.used = true;
      return execute(command, binding => start(binding, structuredClone(original.receipt)), original.binding.attemptId);
    },
    admitChatInput(chatId: string, inputDigest: string, executionContextDigest: string) {
      const authority = assert(chatId);
      if (authority.inputAdmitted || authority.binding.inputDigest !== inputDigest || !executionContextDigest)
        throw new Error("Development task input changed or its single Chat send was already admitted.");
      authority.inputAdmitted = true;
      authority.executionContextDigest = executionContextDigest;
    },
    observeChatSettlement(chatId: string, settled: Promise<{ status: "complete" } | { status: "failed"; error: unknown }>) {
      const authority = assert(chatId);
      if (!authority.inputAdmitted) throw new Error("Actual model work requires an admitted Chat input.");
      const owner = childScope.getStore() ?? authority;
      const child = settled.then(value => {
        if (!value || !["complete", "failed"].includes(value.status)) throw new Error("Invalid actual model settlement.");
        if (value.status === "failed") { authority.childFailed = true; owner.childFailed = true; }
      }).catch(error => { authority.childUnknown = true; owner.childUnknown = true; report(error); });
      enroll(authority, child);
    },
    startChild<T>(chatId: string, input: DevelopmentTaskChildIdentity,
      start: (scope: DevelopmentTaskChildScope) => {
        result: Promise<T>; settled: Promise<DevelopmentTaskSettlement>;
      }): DevelopmentTaskExecution<T> {
      const authority = assert(chatId);
      if (!authority.inputAdmitted || !input || !["tool", "auxiliary-model"].includes(input.kind)
        || typeof input.operationId !== "string" || !/^[A-Za-z0-9._:-]{1,256}$/.test(input.operationId)
        || typeof input.inputDigest !== "string" || !/^[a-f0-9]{64}$/.test(input.inputDigest)
        || input.executionContextDigest !== authority.executionContextDigest || authority.operationIds.has(input.operationId))
        throw new Error("Child operation requires an exact current input/context and unique private operation identity.");
      const identity = Object.freeze({ kind: input.kind, operationId: input.operationId,
        inputDigest: input.inputDigest, executionContextDigest: input.executionContextDigest });
      authority.operationIds.add(identity.operationId);
      const child: ChildAuthority = { authority, parent: childScope.getStore(), executing: true, children: new Set(),
        childUnknown: false, childFailed: false, childCancelled: false };
      let release!: () => void;
      enroll(authority, new Promise<void>(resolve => { release = resolve; }));
      const privateScope = Object.freeze({ binding: authority.binding, identity, assertCurrent() {
        if (childScope.getStore() !== child || !child.executing)
          throw new Error("Child operation scope is not current.");
        assert(chatId);
      } });
      let execution: { result: Promise<T>; settled: Promise<DevelopmentTaskSettlement> };
      try {
        execution = childScope.run(child, () => {
          privateScope.assertCurrent();
          const value = start(privateScope);
          if (value?.result instanceof Promise) void value.result.catch(() => undefined);
          if (!(value?.result instanceof Promise) || !(value?.settled instanceof Promise))
            throw new Error("Child starter must expose result and raw effect settlement promises.");
          return value;
        });
      } catch (error) {
        report(error);
        execution = { result: Promise.reject(error), settled: Promise.resolve({
          outcome: "unknown", evidence: [], reason: "Child starter lost actual effect custody; explicit reconciliation is required.",
        }) };
      }
      void execution.result.catch(() => undefined);
      const settled = execution.settled.then(value => {
        if (!value || !["complete", "failed", "cancelled", "unknown"].includes(value.outcome)
          || !Array.isArray(value.evidence) || value.evidence.some(item => typeof item !== "string")
          || value.reason !== undefined && typeof value.reason !== "string"
          || value.outcome === "complete" && !value.evidence.length)
          throw new Error("Child effect settlement requires a known outcome and actual evidence.");
        return { outcome: value.outcome, evidence: [...value.evidence], ...(value.reason === undefined ? {} : { reason: value.reason }) };
      }).catch(error => {
        report(error);
        return { outcome: "unknown" as const, evidence: [],
          reason: "Raw child effect settlement rejected; explicit reconciliation is required." };
      }).then(async value => {
        await drain(child.children);
        child.executing = false;
        const receipt = aggregate(value, child);
        observeOutcome(authority, receipt.outcome);
        if (child.parent) observeOutcome(child.parent, receipt.outcome);
        authority.receipts.update(JSON.stringify({ identity, settlement: receipt })).update("\n");
        authority.receiptCount++;
        release();
        return receipt;
      });
      return Object.freeze({ binding: authority.binding, result: execution.result, settled });
    },
    execute,
  });
  function execute<T>(command: DevelopmentTaskCommand, start: DevelopmentTaskStarter<T>,
    previousAttemptId?: string): DevelopmentTaskExecution<T> {
      options.assertCurrent();
      if (active.has(command.chatId)) throw new Error("Chat already has an active or unreconciled development task execution.");
      let binding: DevelopmentTaskBinding;
      try { binding = Object.freeze({ ...options.ledger.claim({
        projectId: command.projectId, workItemId: command.workItemId,
        expectedRevision: command.expectedRevision, expectedVersion: command.expectedVersion,
        chatId: command.chatId, agentId: command.agentId, inputDigest: command.inputDigest,
        ...(previousAttemptId === undefined ? {} : { previousAttemptId }),
      }) }); }
      catch (error) { report(error); throw error; }
      const authority: Authority = { binding, executing: true, inputAdmitted: false,
        children: new Set(), childUnknown: false, childFailed: false, childCancelled: false,
        operationIds: new Set(), receipts: createHash("sha256"), receiptCount: 0 };
      active.set(binding.chatId, authority);
      let execution: { result: Promise<T>; settled: Promise<DevelopmentTaskSettlement> };
      try {
        execution = childScope.run(undefined, () => scope.run(authority, () => {
          assert(binding.chatId);
          const value = start(Object.freeze({ ...binding }));
          const result = value?.result;
          if (result instanceof Promise) void result.catch(() => undefined);
          const settled = value?.settled;
          if (!(result instanceof Promise) || !(settled instanceof Promise))
            throw new Error("Development task starter must expose result and actual settlement promises.");
          return { result, settled };
        }));
      } catch (error) {
        report(error);
        execution = { result: Promise.reject(error), settled: Promise.resolve({
          outcome: "unknown", evidence: [], reason: "Starter threw; effects may have started. Explicit reconciliation is required.",
        }) };
      }
      // Observe both channels immediately, even when the owner only awaits one.
      void execution.result.catch(() => undefined);
      const settled = execution.settled.catch(error => {
        report(error);
        return { outcome: "unknown" as const, evidence: [],
          reason: "Actual settlement rejected; explicit reconciliation is required." };
      }).then(async value => {
        await drain(authority.children);
        authority.executing = false;
        try {
          if (options.assertSettlementCurrent) options.assertSettlementCurrent();
          else options.assertCurrent();
          options.ledger.assertAttempt(binding);
          const result = aggregate(value, authority);
          if (authority.receiptCount)
            result.evidence.push(`Actual child settlements (${authority.receiptCount}): sha256:${authority.receipts.digest("hex")}`);
          options.ledger.settle(binding, result);
          active.delete(binding.chatId);
          return result;
        } catch (error) {
          report(error);
          // Keep the reservation quarantined when late authority/persistence cannot be verified.
          return { outcome: "unknown" as const, evidence: [],
            reason: "Settlement could not be persisted under current authority; explicit reconciliation is required." };
        }
      });
      const stoppedCheckpoint = settled.then(result => {
        if (result.outcome !== "cancelled" || authority.childUnknown || !authority.stoppedReceipt) return undefined;
        const receipt = structuredClone(authority.stoppedReceipt);
        const checkpoint = Object.freeze({ binding: Object.freeze({ ...binding }), receipt: structuredClone(receipt),
          toJSON() { throw new Error("Owner-private stopped checkpoints are nonpersisted; JSON cannot authorize restore."); } });
        checkpoints.set(checkpoint, { binding, receipt, used: false });
        return checkpoint;
      });
      return Object.freeze({ binding: Object.freeze({ ...binding }), result: execution.result, settled, stoppedCheckpoint });
  }
}
