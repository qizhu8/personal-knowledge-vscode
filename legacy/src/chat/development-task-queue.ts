import { randomUUID, createHash } from "node:crypto";
import { CanonicalQueueBlockedError, type CanonicalQueueRuntime, type FreshCanonicalTaskPort, type CanonicalTaskRestore } from "./agent-control";
import type { ApiConversation, QueuedChatInput, QueueTaskEvent } from "./api-chat-store";
import type { DevelopmentTaskDefinition, DevelopmentTaskLedger, DevelopmentTaskSnapshot, DevelopmentTaskSource } from "./development-task-contract";
import { developmentTaskInputDigest, type DevelopmentTaskHarness, type DevelopmentTaskSettlement, type DevelopmentTaskStoppedCheckpoint } from "./development-task-harness";
import { safeTaskQueueCheckpoint, type TaskQueueCheckpoint } from "./task-context-checkpoint";

export interface DevelopmentTaskControlSelection {
  projectId: string;
  expectedRevision: number;
  workItemId?: string;
  attemptId?: string;
}

/** Deterministic Manager projection. Admission still belongs to the ledger's locked claim. */
export function readyDevelopmentTaskDefinitions(snapshot: DevelopmentTaskSnapshot,
  definitions: DevelopmentTaskDefinition[]): DevelopmentTaskDefinition[] {
  if (!snapshot.enabled) return [];
  const source = new Map(definitions.map(value => [value.workItemId, value]));
  const records = new Map(snapshot.items.map(value => [value.workItemId, value]));
  if (source.size !== definitions.length || definitions.some(value => value.projectId !== snapshot.projectId))
    throw new Error("Manager requires an unambiguous complete project census.");
  const unresolved = (id: string) => {
    const attempt = records.get(id)?.attempts.slice(-1)[0];
    return !!attempt && (!attempt.outcome || attempt.outcome === "unknown");
  };
  const current = (id: string) => !!source.get(id) && records.get(id)?.specificationDigest === source.get(id)!.specificationDigest;
  const accepted = (id: string, allowIgnored = false, visiting = new Set<string>()): boolean => {
    if (visiting.has(id) || !current(id) || unresolved(id)) return false;
    const record = records.get(id)!, definition = source.get(id)!, attempt = record.attempts.slice(-1)[0];
    if (!(allowIgnored && record.status === "ignored" && !!record.reason
      || record.status === "done" && record.review?.decision === "accept"
        && (record.review.scope === "aggregate" || attempt?.outcome === "complete"
          && record.review.attemptId === attempt.binding.attemptId))) return false;
    const next = new Set(visiting).add(id);
    return definition.dependencies.every(value => accepted(value, false, next))
      && definitions.filter(value => value.parentId === id).every(value => accepted(value.workItemId, true, next));
  };
  return definitions.filter(definition => {
    const record = records.get(definition.workItemId);
    if (!record || record.status !== "todo" || unresolved(definition.workItemId)
      || definitions.some(value => value.parentId === definition.workItemId)) return false;
    let cursor: string | undefined = definition.workItemId;
    const visited = new Set<string>();
    while (cursor) {
      if (visited.has(cursor) || !current(cursor)) return false;
      visited.add(cursor);
      if (cursor !== definition.workItemId && ["done", "ignored", "failed"].includes(records.get(cursor)!.status)) return false;
      const node: DevelopmentTaskDefinition = source.get(cursor)!;
      if (!node.dependencies.every(value => accepted(value))) return false;
      cursor = node.parentId;
    }
    return true;
  }).sort((a, b) => a.workItemId < b.workItemId ? -1 : a.workItemId > b.workItemId ? 1 : 0);
}

/** Account-owned canonical model adapter. Stored metadata never substitutes for the exact live Harness. */
export function createDevelopmentTaskQueue(options: {
  ledger: DevelopmentTaskLedger; source: DevelopmentTaskSource; harness: DevelopmentTaskHarness; assertCurrent(): void;
  input(definition: DevelopmentTaskDefinition): string;
}) {
  let port: FreshCanonicalTaskPort | undefined;
  const active = new Map<string, string>();
  const managerIntents = new Map<string, { text: string; sessionId: string; revision: number;
    projectId: string; workItemId: string; specificationDigest: string }>();
  const stopped = new Map<string, { seal: DevelopmentTaskStoppedCheckpoint; restore: CanonicalTaskRestore;
    checkpoint: TaskQueueCheckpoint; state: string; inputId: string }>();
  const stoppedHistory = new Map<string, { projectId: string; chatId: string; replyId: string; invocationId: string }>();
  let handoff: { source: FreshCanonicalTaskPort; candidate?: FreshCanonicalTaskPort; committed: boolean } | undefined;
  const workerClaims = new Map<string, { inputId: string; parentSignal: AbortSignal;
    parent: NonNullable<NonNullable<QueuedChatInput["developmentTask"]>["parentAttempt"]> }>();
  const workerCounts = new Map<string, number>();
  const owner = () => {
    options.assertCurrent();
    if (!port) throw new Error("Fresh development task Queue is not attached to its production controller.");
    return port;
  };
  const census = (projectId: string) => {
    const collect = () => {
      const snapshot = options.ledger.snapshot(projectId), definitions = options.source.list(projectId);
      for (const definition of definitions) if (JSON.stringify(options.source.read(projectId, definition.workItemId)) !== JSON.stringify(definition))
        throw new Error("Authoritative Work Item census changed; no Manager dispatch was admitted.");
      return { snapshot, definitions, ready: readyDevelopmentTaskDefinitions(snapshot, definitions) };
    };
    return options.source.withCensus ? options.source.withCensus(projectId, collect) : collect();
  };
  const taskText = (definition: DevelopmentTaskDefinition) => {
    const text = options.input(definition);
    if (typeof text !== "string" || !text.trim() || text.length > 16_000)
      throw new Error("Work Item specification exceeds fresh canonical input capacity; replan explicitly.");
    return text;
  };
  const expectedText = (chatId: string, definition: DevelopmentTaskDefinition) => {
    const intent = managerIntents.get(chatId);
    if (!intent) return taskText(definition);
    const session = owner().managerContext?.(chatId).session;
    if (session?.mode === "normal") {
      const previous = options.ledger.snapshot(intent.projectId).items.find(value => value.workItemId === intent.workItemId)?.attempts.slice(-1)[0];
      if (previous?.settledAt && previous.outcome && previous.outcome !== "unknown") {
        managerIntents.delete(chatId);
        return taskText(definition);
      }
    }
    if (session?.mode !== "manager" || session.id !== intent.sessionId || session.revision !== intent.revision
      || session.binding?.projectId !== intent.projectId || session.binding.workItemId !== intent.workItemId
      || definition.projectId !== intent.projectId || definition.workItemId !== intent.workItemId
      || definition.specificationDigest !== intent.specificationDigest)
      throw new Error("Manager input requires its original owner-private intent and unchanged role/coordination binding.");
    return intent.text;
  };
  const blocked = (kind: "authorization" | "dependency" | "input", action: string): never => {
    throw new CanonicalQueueBlockedError(kind === "dependency" ? "dependency" : "authorization",
      { kind, owner: "development-task-owner", action, resumeConditions: ["explicit-current-work-item-review"] });
  };
  const assertControlSelection = (chatId: string, selection: DevelopmentTaskControlSelection,
    operation: "prepareModel" | "requestCheckpoint" | "restore") => {
    const executionPort = owner(), state = census(selection.projectId), frame = executionPort.projection(chatId);
    if (state.snapshot.revision !== selection.expectedRevision || !state.snapshot.enabled
      || !state.definitions.length || frame.agent.agentId !== chatId)
      return blocked("authorization", "Stale or mismatched project/Chat control selection.");
    if (operation === "prepareModel") {
      if (selection.workItemId !== undefined || selection.attemptId !== undefined || frame.inputs.length || frame.active)
        return blocked("authorization", "Model preparation precedes Work Item capture; supplied attempt authority is not accepted.");
      return;
    }
    const status = operation === "requestCheckpoint" ? "running" : "suspended";
    const input = frame.inputs.find(value => value.task?.status === status);
    const binding = input?.developmentTask, attempt = state.snapshot.items
      .find(value => value.workItemId === selection.workItemId)?.attempts.slice(-1)[0];
    if (!input || !binding || binding.parentAttempt || binding.projectId !== selection.projectId
      || binding.workItemId !== selection.workItemId || input.task?.attemptId !== selection.attemptId
      || !attempt || attempt.binding.attemptId !== selection.attemptId || attempt.binding.chatId !== chatId)
      return blocked("authorization", "Control requires the exact current root Work Item/Chat/attempt frame.");
  };
  const validate = (chat: ApiConversation, input: QueuedChatInput, restoring = false) => {
    options.assertCurrent();
    const binding = input.developmentTask;
    if (!binding || !input.task || input.id !== input.task.taskId || input.task.agent.agentId !== chat.id)
      return blocked("authorization", "Queue input has no exact Work Item selection");
    if (binding.parentAttempt) {
      const parent = binding.parentAttempt;
      const grant = workerClaims.get(chat.id);
      if (!grant || grant.inputId !== input.id || JSON.stringify(grant.parent) !== JSON.stringify(parent))
        return blocked("authorization", "Worker provenance requires its live owner-private dispatch, never reconstructed JSON");
      options.harness.assertChatExecution(parent.chatId);
      const attempt = options.ledger.snapshot(parent.projectId).items.find(value => value.workItemId === parent.workItemId)
        ?.attempts.find(value => value.binding.attemptId === parent.attemptId);
      if (!attempt || attempt.binding.chatId !== parent.chatId || parent.projectId !== binding.projectId)
        return blocked("authorization", "Canonical worker parent attempt is unavailable or changed");
      options.ledger.assertAttempt(attempt.binding);
    }
    const saved = stopped.get(chat.id);
    if (restoring && (!saved || saved.inputId !== input.id || input.task.status !== "suspended"
      || input.task.attemptId !== saved.seal.binding.attemptId || JSON.stringify(input.task.checkpoint) !== JSON.stringify(saved.checkpoint)
      || !owner().captureRestore || owner().captureRestore!(chat, input) !== saved.state))
      return blocked("authorization", "Restore requires its original stopped owner seal and unchanged current Chat/history/grants");
    const captured = !restoring && binding.chatStateDigest ? owner().capture(chat.id, input.text, binding.execution) : undefined;
    if (input.editToken || (!restoring && (captured ? captured.inputDigest !== binding.inputDigest
      || captured.chatStateDigest !== binding.chatStateDigest : binding.inputDigest !== developmentTaskInputDigest(input.text)))
      || restoring && binding.inputDigest !== saved!.seal.binding.inputDigest)
      return blocked("input", "Queued input changed; explicitly replan and enqueue the current specification");
    const state = census(binding.projectId);
    if (!restoring && (state.snapshot.revision !== binding.expectedRevision
      || state.snapshot.items.find(value => value.workItemId === binding.workItemId)?.version !== binding.expectedVersion)
    )
      return blocked("authorization", "Stale Work Item revision/version; explicitly review a new selection");
    const definition = state.definitions.find(value => value.workItemId === binding.workItemId);
    if (!definition || definition.specificationDigest !== binding.specificationDigest || expectedText(chat.id, definition) !== input.text)
      return blocked("input", "Source specification changed; explicitly replan the queued input");
    const ready = restoring ? readyDevelopmentTaskDefinitions({ ...state.snapshot, items: state.snapshot.items.map(value =>
      value.workItemId === binding.workItemId ? { ...value, status: "todo" as const } : value) }, state.definitions) : state.ready;
    if (!ready.some(value => value.workItemId === binding.workItemId))
      return blocked("dependency", "Work Item or ancestor prerequisites lack current accepted completion");
    if (!restoring && (input.task.attemptId || input.task.checkpoint) || chat.workerState || chat.workerActivity
      || chat.queuedInputs?.length !== 1 || !restoring && !captured && (chat.messages.length || chat.progress || chat.sessionId || chat.taskHistory?.length))
      return blocked("authorization", "Canonical admission requires captured settled history, never unknown/running migration");
    return binding;
  };
  const parentAttempt = (parentChatId: string) => {
    options.harness.assertChatExecution(parentChatId);
    const projection = owner().projection(parentChatId), input = projection.inputs.find(value => value.task?.status === "running");
    if (!input?.developmentTask || !input.task?.attemptId || active.get(parentChatId) !== input.task.attemptId)
      return blocked("authorization", "Canonical workers require their live exact parent Queue attempt");
    return { projectId: input.developmentTask.projectId, workItemId: input.developmentTask.workItemId,
      attemptId: input.task.attemptId, chatId: parentChatId };
  };
  const workerRoot = (parent: ReturnType<typeof parentAttempt>) => {
    let cursor = parent, grant = workerClaims.get(cursor.chatId);
    while (grant) {
      if (grant.parentSignal.aborted)
        return blocked("authorization", "An ancestor cancelled; no additional canonical workers may start");
      cursor = grant.parent;
      grant = workerClaims.get(cursor.chatId);
    }
    return cursor.attemptId;
  };
  const enqueueDefinition = (state: ReturnType<typeof census>, definition: DevelopmentTaskDefinition, chatId?: string,
    parent?: NonNullable<QueuedChatInput["developmentTask"]>["parentAttempt"],
    execution?: NonNullable<QueuedChatInput["developmentTask"]>["execution"], inputId?: string) => {
    const executionPort = owner(), record = state.snapshot.items.find(value => value.workItemId === definition.workItemId)!;
    const target = chatId || executionPort.create(), text = expectedText(target, definition);
    const captured = executionPort.capture(target, text, execution);
    const input = executionPort.enqueue(target, text, { projectId: state.snapshot.projectId, workItemId: definition.workItemId,
      expectedRevision: state.snapshot.revision, expectedVersion: record.version,
      specificationDigest: definition.specificationDigest, ...captured,
      ...(execution ? { execution: { ...execution } } : {}),
      ...(parent ? { parentAttempt: parent } : {}) }, inputId);
    return { chatId: target, input };
  };
  const runtime: CanonicalQueueRuntime = {
    prepareModel(chatId, modelId) {
      const executionPort = owner();
      if (!executionPort.prepareModel) throw new Error("Canonical model preparation requires its private controller port.");
      executionPort.prepareModel(chatId, modelId);
    },
    workers: {
      ready(parentChatId) {
        const parent = parentAttempt(parentChatId), state = census(parent.projectId);
        const remaining = 4 - (workerCounts.get(workerRoot(parent)) || 0);
        return { projectId: parent.projectId, revision: state.snapshot.revision, tasks: remaining > 0 ? state.ready : [] };
      },
      async dispatch(parentChatId, command, signal) {
        const parent = parentAttempt(parentChatId), state = census(parent.projectId);
        const rootAttempt = workerRoot(parent);
        if (state.snapshot.revision !== command.expectedRevision || !Array.isArray(command.workItemIds)
          || !command.workItemIds.length || command.workItemIds.length > 4
          || new Set(command.workItemIds).size !== command.workItemIds.length
          || command.workItemIds.some(id => !state.ready.some(value => value.workItemId === id)))
          return blocked("authorization", "Worker batch requires exact ready Work Items at the current project revision");
        if ((workerCounts.get(rootAttempt) || 0) + command.workItemIds.length > 4)
          return blocked("authorization", "This canonical root attempt permits at most four separately claimed workers, including descendants");
        const selected = state.ready.filter(value => command.workItemIds.includes(value.workItemId));
        const results: Awaited<ReturnType<NonNullable<CanonicalQueueRuntime["workers"]>["dispatch"]>> = [];
        for (const original of selected) {
          if (signal.aborted) throw new Error("Parent cancelled; no further canonical workers were claimed.");
          parentAttempt(parentChatId);
          workerRoot(parent);
          const current = census(parent.projectId), definition = current.ready.find(value => value.workItemId === original.workItemId);
          if (!definition || definition.specificationDigest !== original.specificationDigest)
            return blocked("authorization", "Worker source or readiness changed before its independent claim");
          if ((workerCounts.get(rootAttempt) || 0) >= 4)
            return blocked("authorization", "The canonical root worker limit was consumed by descendants; no additional claim was admitted");
          const child = enqueueDefinition(current, definition, undefined, parent);
          workerCounts.set(rootAttempt, (workerCounts.get(rootAttempt) || 0) + 1);
          workerClaims.set(child.chatId, { inputId: child.input.id, parentSignal: signal, parent: { ...parent } });
          try { await owner().advance(child.chatId); }
          finally { workerClaims.delete(child.chatId); }
          const projection = owner().projection(child.chatId), task = projection.history.find(value => value.taskId === child.input.id);
          const record = options.ledger.snapshot(parent.projectId).items.find(value => value.workItemId === definition.workItemId)!;
          if (!task?.terminal || !task.attemptId || !["need-input", "failed"].includes(record.status))
            throw new Error(`Canonical worker ${child.chatId} has no genuine terminal receipt; explicit reconciliation is required.`);
          const reply = owner().readResult(child.chatId, task.attemptId);
          results.push({ workItemId: definition.workItemId, chatId: child.chatId, attemptId: task.attemptId,
            receiptId: task.terminal.receiptId, status: record.status as "need-input" | "failed",
            reply: reply.slice(0, 2000), replyTruncated: reply.length > 2000 });
        }
        return results;
      },
    },
    classifyBlocker(error) { return error instanceof CanonicalQueueBlockedError ? error : undefined; },
    ownsRunningTask(chat, input) {
      options.assertCurrent();
      return !!input.task?.attemptId && active.get(chat.id) === input.task.attemptId;
    },
    bindFreshTasks(gate, supplied) {
      options.assertCurrent();
      if (gate !== options.harness) throw new Error("Fresh canonical Queue requires the exact installed owner Harness.");
      if (port && port !== supplied) {
        if (!handoff || handoff.source !== port || handoff.candidate || handoff.committed)
          throw new Error("Fresh canonical Queue controller replacement requires its private verified retirement handoff.");
        handoff.candidate = supplied;
      } else port = supplied;
    },
    prepareControllerRetirement() {
      const source = owner();
      if (active.size || handoff || workerClaims.size)
        throw new Error("Canonical retirement refuses active or uncertain attempts and workers.");
      const pending: { source: FreshCanonicalTaskPort; candidate?: FreshCanonicalTaskPort; committed: boolean } = { source, committed: false };
      handoff = pending;
      return {
        commit() {
          options.assertCurrent();
          if (handoff !== pending || pending.committed || !pending.candidate || active.size)
            throw new Error("Canonical retirement requires the original held source and staged candidate.");
          port = pending.candidate; pending.committed = true;
        },
        release() { if (handoff === pending) handoff = undefined; },
      };
    },
    verifiedSuspendedTask(chat, input) {
      try { validate(chat, input, true); return true; } catch { return false; }
    },
    verifiedStoppedHistory(chatId, replyId, attemptId) {
      options.assertCurrent();
      const saved = stoppedHistory.get(attemptId);
      if (!saved || saved.chatId !== chatId || saved.replyId !== replyId) return false;
      const attempt = options.ledger.snapshot(saved.projectId).items.flatMap(value => value.attempts)
        .find(value => value.binding.attemptId === attemptId);
      return attempt?.outcome === "cancelled" && attempt.binding.chatId === chatId
        && attempt.evidence.includes(`stopped-producer:${saved.invocationId}`);
    },
    authorize(chat, input, purpose) {
      options.assertCurrent();
      // Pausing/reordering is not execution. Stale/unknown work must remain controllable.
      if (purpose === "apply") return;
      validate(chat, input, purpose === "restore");
    },
    authorizeEvent(event) {
      options.assertCurrent();
      const receipt = /^development-task:([A-Za-z0-9][A-Za-z0-9_-]{0,79}):[a-f0-9-]{36}$/.exec(event.receiptId);
      if (!receipt || event.envelope || JSON.stringify(event.source) !== JSON.stringify(event.target)) return false;
      const attempt = options.ledger.snapshot(receipt[1]).items.flatMap(value => value.attempts)
        .find(value => value.binding.attemptId === event.source.attemptId);
      if (!attempt?.settledAt || attempt.outcome !== event.outcome
        || attempt.binding.chatId !== event.source.chatId || attempt.binding.agentId !== event.source.agent.agentId
        || JSON.stringify(owner().projection(event.source.chatId).agent) !== JSON.stringify(event.source.agent)) return false;
      return [`queue-receipt:${event.receiptId}`, `queue-event:${event.eventId}`, `queue-task:${event.source.taskId}`,
        `queue-source-version:${event.source.workerVersion}`, `queue-settled-at:${event.createdAt}`]
        .every(value => attempt.evidence.includes(value));
    },
    requestInput() { throw new Error("Development task delegated request execution is unsupported."); },
    reconcile() { throw new Error("Development task callback reconciliation requires explicit owner review; no reconstructed receipts."); },
    checkpoint(chat) { owner().requestCheckpoint?.(chat.id); return undefined; },
    validateRestore() { return blocked("authorization", "Development task checkpoint restore is unsupported"); },
    dispatch() { return Promise.reject(new Error("Fresh tasks must enter the exact Harness claim, not continuation dispatch.")); },
    admitFreshTask(chat, input, commit) { return admit(chat, input, commit); },
    admitRestoreTask(chat, input, commit) { return admit(chat, input, commit, true); },
  };
  async function admit(chat: ApiConversation, input: QueuedChatInput,
    commit: (attemptId: string, restore?: NonNullable<TaskQueueCheckpoint["restore"]>) =>
      { chat: ApiConversation; input: QueuedChatInput }, restoring = false) {
      const selection = validate(chat, input, restoring), executionPort = owner(), previous = restoring ? stopped.get(chat.id)! : undefined;
      let claimed: ReturnType<typeof commit> | undefined;
      let event: QueueTaskEvent | undefined;
      const eventId = randomUUID(), receiptId = `development-task:${selection.projectId}:${randomUUID()}`;
      const state = census(selection.projectId), record = state.snapshot.items.find(value => value.workItemId === selection.workItemId)!;
      const command = { ...selection, chatId: chat.id, agentId: input.task!.agent.agentId,
        ...(restoring ? { expectedRevision: state.snapshot.revision, expectedVersion: record.version } : {}) };
      const start = (binding: import("./development-task-contract").DevelopmentTaskBinding,
        receipt?: import("./chat-stopped-checkpoint").ChatStoppedCheckpointReceipt) => {
        const grants = previous ? executionPort.captureGrants!(chat.id) : undefined;
        const checkpointRestore = previous ? { checkpointId: previous.checkpoint.id,
          previousAttemptId: previous.seal.binding.attemptId, attemptId: binding.attemptId, restoredAt: new Date().toISOString(),
          validation: { inputsDigest: createHash("sha256").update(JSON.stringify(previous.checkpoint.safety!.inputs)).digest("hex"),
            grantsDigest: grants!.digest, grantsRevision: grants!.revision,
            receiptId: previous.seal.receipt.invocationId } } : undefined;
        claimed = commit(binding.attemptId, checkpointRestore);
        active.set(chat.id, binding.attemptId);
        const result = executionPort.execute(claimed.chat, claimed.input,
          previous && receipt ? { receipt, material: structuredClone(previous.restore.material) } : undefined);
        const settled: Promise<DevelopmentTaskSettlement> = result.then(value => {
          const outcome = value.stopped ? "cancelled" : value.reply.status === "complete" ? "complete" : value.reply.status === "failed" ? "failed" : "unknown";
          const task = claimed!.input.task!, createdAt = new Date().toISOString();
          const endpoint = { agent: task.agent, chatId: chat.id, taskId: task.taskId,
            attemptId: binding.attemptId, workerVersion: task.workerVersion };
          if (outcome !== "unknown" && !value.stopped) event = { schema: "pkm.chat.task-event/v1", eventId, receiptId,
            source: endpoint, target: endpoint, outcome, createdAt, delivery: "pending" };
          return {
            outcome, evidence: [`chat:${chat.id}`, `reply:${value.reply.id}`, `queue-task:${input.id}`,
              `attempt:${binding.attemptId}`, `input-sha256:${selection.inputDigest}`,
              ...(value.stopped ? [`stopped-producer:${value.stopped.receipt.invocationId}`]
                : [`queue-receipt:${receiptId}`, `queue-event:${eventId}`, `queue-source-version:${task.workerVersion}`, `queue-settled-at:${createdAt}`])],
            ...(outcome === "complete" ? {} : { reason: value.stopped
              ? "Verified stopped provider checkpoint; the Work Item goal remains unresolved."
              : "Actual canonical model execution did not complete successfully." }),
          };
        }, error => ({ outcome: "unknown", evidence: [], reason: error instanceof Error ? error.message : String(error) }));
        return { result, settled };
      };
      const execution = previous ? options.harness.restore(previous.seal, command, start) : options.harness.execute(command, start);
      const [result, settlement] = await Promise.all([
        execution.result.then(value => ({ value }), error => ({ error })), execution.settled,
      ]);
      active.delete(chat.id);
      if (!workerClaims.has(chat.id)) workerCounts.delete(execution.binding.attemptId);
      const seal = await execution.stoppedCheckpoint;
      if (claimed && "value" in result && result.value.stopped && seal && settlement.outcome === "cancelled") {
        if (!executionPort.suspend || !executionPort.captureRestore || !executionPort.captureGrants)
          throw new Error("Stopped canonical task requires its original private suspension persistence port.");
        const source = { inputId: input.id, revision: selection.expectedVersion, digest: selection.inputDigest };
        const checkpoint: TaskQueueCheckpoint = { schema: "pkm.chat.task-queue-checkpoint/v1", id: randomUUID(),
          taskId: input.task!.taskId, attemptId: execution.binding.attemptId, workerVersion: claimed.input.task!.workerVersion,
          policy: "safe-checkpoint-auto", createdAt: new Date().toISOString(), executionDigest: seal.receipt.scope.executionContextDigest,
          sourceInputIds: [input.id], continuation: { messageId: result.value.reply.id, nextRound: seal.receipt.continuation.nextRound },
          completedToolReceipts: [], uncertainToolCallIds: [], safety: { objective: source, inputs: [source],
            grants: executionPort.captureGrants(chat.id),
            boundaryReceiptId: seal.receipt.invocationId, children: [], processes: [], resources: [] } };
        if (!safeTaskQueueCheckpoint(checkpoint)) throw new Error("Original stopped checkpoint projection is invalid.");
        executionPort.suspend(chat.id, input.id, checkpoint);
        const projection = executionPort.projection(chat.id), suspended = projection.inputs.find(value => value.id === input.id)!;
        // The private seal, never the serialized checkpoint, authorizes a future linked claim.
        stopped.set(chat.id, { seal, restore: structuredClone(result.value.stopped), checkpoint,
          state: executionPort.captureRestore(claimed.chat, suspended), inputId: input.id });
        stoppedHistory.set(seal.binding.attemptId, { projectId: seal.binding.projectId, chatId: chat.id,
          replyId: result.value.reply.id, invocationId: seal.receipt.invocationId });
        return;
      }
      if (!claimed || !event || settlement.outcome === "unknown" || "error" in result)
        throw new Error("Canonical development task settlement is unknown; retained ownership requires explicit reconciliation and must not replay.");
      // These receipt fields are evidence in the genuinely persisted Harness settlement.
      // Reading them can authorize callback delivery, never a new execution attempt.
      executionPort.finish({ ...event, outcome: settlement.outcome });
      stopped.delete(chat.id);
  }
  return Object.freeze({
    runtime,
    manager: {
      context(chatId: string) {
        const executionPort = owner();
        if (!executionPort.managerContext) throw new Error("The current controller has no private Manager session port.");
        return executionPort.managerContext(chatId);
      },
      enqueue(chatId: string, text: string, inputId?: string) {
        const executionPort = owner(), session = executionPort.managerContext?.(chatId).session;
        if (session?.mode !== "manager" || !session.binding || typeof text !== "string" || !text.trim() || text.length > 16_000)
          throw new Error("Manager input requires a current bound role and a nonempty bounded user request.");
        const state = census(session.binding.projectId), definition = state.ready
          .find(value => value.workItemId === session.binding!.workItemId);
        if (!definition || definition.specificationDigest !== session.binding.specificationDigest)
          throw new Error("The Manager coordination Work Item is not currently ready.");
        const execution = executionPort.managerContext!(chatId).continuation;
        const frame = executionPort.projection(chatId);
        if (frame.active || frame.inputs.length || frame.queue.paused)
          throw new Error("Manager input requires an idle unpaused canonical queue; no pending work was replaced.");
        executionPort.capture(chatId, text, execution);
        managerIntents.set(chatId, { text, sessionId: session.id, revision: session.revision,
          projectId: definition.projectId, workItemId: definition.workItemId, specificationDigest: definition.specificationDigest });
        return enqueueDefinition(state, definition, chatId, undefined, execution, inputId);
      },
      async advance(chatId: string) { await owner().advance(chatId); return owner().projection(chatId); },
    },
    assertControlSelection,
    restore(chatId: string) {
      const executionPort = owner(), frame = executionPort.projection(chatId);
      if (frame.queue.paused || frame.inputs.filter(input => input.task?.status === "suspended").length !== 1 || frame.ready.length || frame.active)
        return blocked("authorization", "Restore requires one original suspended task in an unpaused queue without competing work.");
      return executionPort.advance(chatId);
    },
    prepareModel(chatId: string, modelId: string) {
      const executionPort = owner();
      if (!executionPort.prepareModel) throw new Error("Canonical model preparation requires its private controller port.");
      executionPort.prepareModel(chatId, modelId);
    },
    requestCheckpoint(chatId: string) {
      const executionPort = owner(), projection = executionPort.projection(chatId);
      const input = projection.inputs.find(value => value.task?.status === "running");
      if (!input || input.developmentTask?.parentAttempt || !input.task?.attemptId || active.get(chatId) !== input.task.attemptId
        || !executionPort.requestCheckpoint || !executionPort.captureRestore || !executionPort.captureGrants || !executionPort.suspend)
        throw new Error("Only the exact live root canonical attempt with verified persistence ports can request a stopped checkpoint.");
      executionPort.requestCheckpoint(chatId);
    },
    ready(projectId: string) { owner(); return census(projectId); },
    enqueue(command: { projectId: string; expectedRevision: number; chatId?: string; workItemId?: string;
      execution?: NonNullable<QueuedChatInput["developmentTask"]>["execution"] }) {
      const executionPort = owner(), state = census(command.projectId);
      if (state.snapshot.revision !== command.expectedRevision) return blocked("authorization", "Stale Manager project revision.");
      const definition = command.workItemId ? state.ready.find(value => value.workItemId === command.workItemId) : state.ready[0];
      if (!definition) return blocked("dependency", "No ready executable Work Item; planning, prerequisites or independent evidence review is required.");
      if (command.execution) {
        const record = state.snapshot.items.find(value => value.workItemId === definition.workItemId)!;
        const previous = record.attempts[record.attempts.length - 1], operation = command.execution;
        if (!command.chatId || !["retry", "continue"].includes(operation.kind)
          || previous?.binding.attemptId !== operation.previousAttemptId || previous.binding.chatId !== command.chatId
          || !previous.settledAt || !previous.outcome || previous.outcome === "unknown"
          || (operation.kind === "retry" ? !["failed", "cancelled"].includes(previous.outcome) : previous.outcome !== "complete"))
          return blocked("authorization", "Explicit retry/continuation requires the exact genuinely settled prior Work Item attempt");
      }
      return enqueueDefinition(state, definition, command.chatId, undefined, command.execution);
    },
  });
}
