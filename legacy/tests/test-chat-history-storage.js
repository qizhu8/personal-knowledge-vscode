const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
// Opt-in source validation without writing shared build output; other existing producers remain pinned to dist.
if (process.env.PKM_QUEUE_SOURCE_TEST === "1") {
  const ts = require("typescript");
  for (const name of ["task-context-checkpoint", "api-chat-store", "agent-control"]) {
    const filename = require.resolve(`../dist/chat/${name}`);
    const Module = require("node:module");
    const compiled = new Module(filename, module);
    compiled.filename = filename;
    compiled.paths = Module._nodeModulePaths(path.dirname(filename));
    require.cache[filename] = compiled;
    compiled._compile(ts.transpileModule(fs.readFileSync(path.join(__dirname, `../src/chat/${name}.ts`), "utf8"),
      { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
    compiled.loaded = true;
  }
}
const { ApiChatStore, apiChatSessionDiagnostics, apiChatContextSummary, apiChatDiagnostics, chatHistoryPage } = require("../dist/chat/api-chat-store");
const { ChatHistoryStorage } = require("../dist/chat/chat-history-storage");
const { createAgentSnapshot, readAgentSnapshotContents } = require("../dist/agent-sessions/agent-snapshots");
const { prepareWorkGoal, rootWorkCriterion } = require("../dist/chat/chat-work-goal");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-history-test-"));
  const directory = path.join(root, ".pkm", "state");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new ApiChatStore(directory, "0123456789abcdef");
  const chat = store.create();
  return { root, directory, store, chat, file: path.join(directory, "api-chats", store.namespace, `${chat.id}.json`) };
}
test("legacy Chat admission remains runnable without downgrading canonical queue tasks", t => {
  const {root,store,chat}=fixture(t);
  const {captureExecutionContext}=require("../dist/chat/execution-context");
  const executionContext=captureExecutionContext(randomUUID(),[],root,true,"ask");
  const input={id:randomUUID(),text:"Ordinary queued Chat input",mode:"task",executionContext};
  const legacy=store.enqueueInput(chat,input,"legacy");
  assert.equal(legacy.queuedInputs[0].task,undefined);
  assert.equal(store.load(chat.id,false).queuedInputs[0].task,undefined);
  const canonical=store.enqueueInput(chat,{...input,id:randomUUID()});
  const queued=canonical.queuedInputs.at(-1);
  assert.equal(queued.task.status,"queued");
  assert.throws(()=>store.enqueueInput(chat,{...queued,id:randomUUID()},"legacy"),/cannot downgrade/);
  assert.deepEqual(store.load(chat.id,false).queuedInputs.at(-1),queued);
});

test("task queue persists Root Agent identity, default priority and FIFO without migrating legacy inputs", t => {
  const { root, directory, store, chat } = fixture(t);
  const { captureExecutionContext } = require("../dist/chat/execution-context");
  const { readyQueuedTasks } = require("../dist/chat/api-chat-store");
  const executionContext = captureExecutionContext(randomUUID(), [], root, true, "ask");
  chat.queuedInputs = [{ id: randomUUID(), text: "legacy", mode: "task" }];
  store.save(chat);
  const legacy = structuredClone(chat.queuedInputs[0]);
  const submit = (priority, dependencies = []) => {
    const id = randomUUID();
    return store.enqueueInput(chat, { id, text: id, mode: "task", executionContext,
      ...(priority === undefined ? {} : { task: { taskId: id, agent: store.queueAgent(chat.id), priority, dependencies } }) });
  };
  const a = submit();
  const first = a.queuedInputs.at(-1);
  const b = submit(0);
  const high = b.queuedInputs.at(-1);
  const c = submit(2);
  const equal = c.queuedInputs.at(-1);
  const d = submit(0, ["missing-dependency"]);
  const reader = new ApiChatStore(directory, "fedcba9876543210");
  assert.deepEqual(reader.queueAgent(chat.id), store.queueAgent(chat.id), "Agent identity must not depend on workspace namespace");
  const restored = new ApiChatStore(directory, store.namespace).load(chat.id, false);
  assert.deepEqual(restored.queuedInputs[0], legacy);
  assert.equal(first.task.taskId, first.id);
  assert.equal(first.task.priority, 2);
  assert.deepEqual(readyQueuedTasks(restored, store.queueAgent(chat.id)).map(item => item.id), [high.id, first.id, equal.id]);
  assert.equal(d.taskQueueSequence, 4);
  assert.equal(store.enqueueInput(chat, { id: first.id, text: first.text, mode: "task", executionContext }).revision, restored.revision);
  assert.throws(() => submit(-1), /Invalid/);
  assert.throws(() => store.enqueueInput(chat, { id: randomUUID(), text: "foreign", mode: "task", executionContext,
    task: { taskId: randomUUID(), agent: { rootId: "0".repeat(64), agentId: "foreign" }, priority: 2, dependencies: [] } }), /Invalid/);
  assert.throws(() => store.updateQueueTask(chat.id, first.task.taskId, 0,
    { ...first.task, status: "running", workerVersion: 1, attemptId: randomUUID() }), /not ready/,
    "claim must recheck the highest-priority ready task under the persistence lock");
  store.updateQueueTask(chat.id, high.task.taskId, 0,
    { ...high.task, status: "running", workerVersion: 1, attemptId: randomUUID() });
  assert.throws(() => store.updateQueueTask(chat.id, first.task.taskId, 0,
    { ...first.task, status: "running", workerVersion: 1, attemptId: randomUUID() }), /already running/);
});

test("safe-checkpoint-auto suspends and restores linked attempts without replaying receipts or uncertain effects", t => {
  const { root, store, chat, directory } = fixture(t);
  const { captureExecutionContext } = require("../dist/chat/execution-context");
  const executionContext = captureExecutionContext(randomUUID(), [], root, true, "ask");
  const id = randomUUID();
  let current = store.enqueueInput(chat, { id, text: "synthetic task", mode: "task", executionContext });
  let task = current.queuedInputs[0].task;
  const attemptId = randomUUID();
  current = store.updateQueueTask(chat.id, id, 0, { ...task, status: "running", workerVersion: 1, attemptId });
  task = current.queuedInputs[0].task;
  const checkpoint = { schema: "pkm.chat.task-queue-checkpoint/v1", id: randomUUID(), taskId: id, attemptId,
    workerVersion: 1, policy: "safe-checkpoint-auto", createdAt: new Date().toISOString(), executionDigest: executionContext.digest,
    sourceInputIds: [id], continuation: { messageId: "synthetic-response", nextRound: 2 },
    completedToolReceipts: [{ toolCallId: "effect-1", receiptId: "accepted-receipt-1" }], uncertainToolCallIds: [],
    safety: { objective: { inputId: id, revision: 1, digest: executionContext.digest },
      inputs: [{ inputId: id, revision: 1, digest: executionContext.digest }], grants: { revision: 1, digest: executionContext.digest },
      boundaryReceiptId: "boundary", children: [{ taskId: "child", attemptId: "child-attempt", receiptId: "child-receipt", state: "terminal" }],
      processes: [{ handle: "durable-process", state: "terminated", receiptId: "process-receipt" }],
      resources: [{ leaseId: "lease", ownerAttemptId: attemptId, retention: "released", receiptId: "lease-receipt" }] } };
  assert.throws(() => store.updateQueueTask(chat.id, id, 1, { ...task, status: "suspended", workerVersion: 2,
    checkpoint: { ...checkpoint, safety: undefined } }), /safe checkpoint/);
  assert.throws(() => store.updateQueueTask(chat.id, id, 1, { ...task, status: "suspended", workerVersion: 2,
    checkpoint: { ...checkpoint, safety: { ...checkpoint.safety, processes: [{ handle: "busy", state: "running", receiptId: "r" }] } } }), /safe checkpoint/);
  const version = current.revision;
  assert.throws(() => store.updateQueueTask(chat.id, id, 1, { ...task, status: "suspended", workerVersion: 2,
    checkpoint: { ...checkpoint, uncertainToolCallIds: ["unknown-effect"] } }), /safe checkpoint/);
  assert.equal(store.load(chat.id, false).revision, version);
  assert.throws(() => store.updateQueueTask(chat.id, id, 0, { ...task, workerVersion: 1 }), /stale/);
  current = store.updateQueueTask(chat.id, id, 1, { ...task, status: "suspended", workerVersion: 2, checkpoint });
  task = new ApiChatStore(directory, store.namespace).load(chat.id, false).queuedInputs[0].task;
  assert.deepEqual(task.checkpoint.completedToolReceipts, checkpoint.completedToolReceipts);
  assert.throws(() => store.updateQueueTask(chat.id, id, 2, { ...task, status: "queued", workerVersion: 3 }), /Restore/);
  const restoredAttempt = randomUUID();
  current = store.updateQueueTask(chat.id, id, 2, { ...task, status: "queued", workerVersion: 3, attemptId: restoredAttempt,
    checkpoint: { ...checkpoint, restore: { checkpointId: checkpoint.id, previousAttemptId: attemptId,
      attemptId: restoredAttempt, restoredAt: new Date().toISOString(), validation: {
        inputsDigest: createHash("sha256").update(JSON.stringify(checkpoint.safety.inputs)).digest("hex"),
        grantsDigest: executionContext.digest, grantsRevision: 1, receiptId: "restore-validation" } } } });
  const { safeTaskQueueCheckpoint } = require("../dist/chat/task-context-checkpoint");
  const restoredCheckpoint = current.queuedInputs[0].task.checkpoint;
  assert.equal(safeTaskQueueCheckpoint({ ...restoredCheckpoint, restore: { ...restoredCheckpoint.restore,
    validation: { ...restoredCheckpoint.restore.validation, grantsDigest: "0".repeat(64) } } }), false,
    "the same grant revision cannot refer to two different digests");
  assert.deepEqual(new ApiChatStore(directory, store.namespace).load(chat.id, false).queuedInputs[0].task.checkpoint,
    restoredCheckpoint, "all safety and restore references survive restart");
  assert.equal(current.queuedInputs[0].task.checkpoint.continuation.nextRound, 2);
  assert.deepEqual(current.queuedInputs[0].task.checkpoint.completedToolReceipts, checkpoint.completedToolReceipts);
  task = current.queuedInputs[0].task;
  assert.throws(() => store.updateQueueTask(chat.id, id, 3, { ...task, workerVersion: 4, checkpoint: undefined }), /checkpoint/);
  assert.throws(() => store.updateQueueTask(chat.id, id, 3, { ...task, workerVersion: 4, status: "running", attemptId: randomUUID() }), /attempt/);
  current = store.updateQueueTask(chat.id, id, 3, { ...task, workerVersion: 4, status: "running" });
  task = current.queuedInputs[0].task;
  const secondCheckpoint = { ...checkpoint, id: randomUUID(), attemptId: restoredAttempt, workerVersion: 4,
    safety: { ...checkpoint.safety, resources: checkpoint.safety.resources.map(r => ({ ...r, ownerAttemptId: restoredAttempt })) } };
  assert.deepEqual(task.checkpoint.safety, checkpoint.safety);
  assert.throws(() => store.updateQueueTask(chat.id, id, 4, { ...task, workerVersion: 5, status: "suspended",
    checkpoint: { ...secondCheckpoint, completedToolReceipts: [] } }), /retains completed receipts/);
  current = store.updateQueueTask(chat.id, id, 4, { ...task, workerVersion: 5, status: "suspended", checkpoint: secondCheckpoint });
  assert.equal(current.queuedInputs[0].task.checkpoint.attemptId, restoredAttempt);
});

test("queue blockers and invalid serialized contracts remain explicit and non-mutating", t => {
  const { root, store, chat, file } = fixture(t);
  const { captureExecutionContext } = require("../dist/chat/execution-context");
  const { readyQueuedTasks } = require("../dist/chat/api-chat-store");
  const executionContext = captureExecutionContext(randomUUID(), [], root, true, "ask");
  const id = randomUUID();
  let current = store.enqueueInput(chat, { id, text: "blocked fixture", mode: "task", executionContext });
  const task = current.queuedInputs[0].task;
  assert.throws(() => store.updateQueueTask(chat.id, id, 0, { ...task, workerVersion: 1, status: "blocked" }), /Invalid/);
  current = store.updateQueueTask(chat.id, id, 0, { ...task, workerVersion: 1, status: "blocked",
    blocker: { owner: "delegator", action: "Authorize headless provider", resumeConditions: ["existing grant available"] } });
  const secondId = randomUUID();
  current = store.enqueueInput(chat, { id: secondId, text: "unrelated ready fixture", mode: "task", executionContext });
  assert.deepEqual(readyQueuedTasks(current, store.queueAgent(chat.id)).map(item => item.id), [secondId]);
  assert.deepEqual(store.load(chat.id, false).queuedInputs[0].task.blocker.resumeConditions, ["existing grant available"]);
  const bytes = fs.readFileSync(file);
  for (const change of [copy => { copy.taskHistory = {}; }, copy => { copy.taskInbox = [null]; },
    copy => { copy.queuedInputs[0].task.dependencies = [id]; },
    copy => { copy.queuedInputs[1].task.sequence = copy.queuedInputs[0].task.sequence; },
    copy => { copy.taskQueueSequence = 0; }]) {
    const broken = structuredClone(current); change(broken);
    assert.throws(() => store.save(broken), /Invalid persistent task queue/);
    assert.deepEqual(fs.readFileSync(file), bytes);
  }
});

test("terminal task and pending outbox share one save; callbacks dedupe across reload and reject stale attempts", t => {
  const { root, store, chat, file, directory } = fixture(t);
  const { captureExecutionContext } = require("../dist/chat/execution-context");
  const executionContext = captureExecutionContext(randomUUID(), [], root, true, "ask");
  const target = store.create();
  const enqueue = owner => {
    const id = randomUUID();
    let current = store.enqueueInput(owner, { id, text: "synthetic", mode: "task", executionContext });
    current = store.updateQueueTask(owner.id, id, 0, { ...current.queuedInputs[0].task, status: "running", workerVersion: 1, attemptId: randomUUID() });
    return current.queuedInputs[0].task;
  };
  const sourceTask = enqueue(chat), targetTask = enqueue(target);
  const endpoint = (owner, task) => ({ agent: task.agent, chatId: owner.id, taskId: task.taskId, attemptId: task.attemptId, workerVersion: task.workerVersion });
  for (const outcome of ["complete", "failed", "cancelled", "interrupted"]) {
    const owner = outcome === "complete" ? chat : store.create();
    const task = outcome === "complete" ? sourceTask : enqueue(owner);
    const event = { schema: "pkm.chat.task-event/v1", eventId: randomUUID(), source: endpoint(owner, task),
      target: endpoint(target, targetTask), receiptId: randomUUID(), outcome, createdAt: new Date().toISOString(), delivery: "pending" };
    const before = store.load(owner.id, false).revision;
    assert.throws(() => store.finishQueueTask(owner.id, { ...event, source: { ...event.source, workerVersion: 0 } }), /Stale/);
    const finished = store.finishQueueTask(owner.id, event);
    assert.equal(finished.revision, before + 1);
    const saved = outcome === "complete" ? JSON.parse(fs.readFileSync(file, "utf8")) : store.load(owner.id, false);
    assert.equal(saved.taskHistory[0].status, outcome);
    assert.equal(saved.taskOutbox[0].delivery, "pending");
    assert.equal(saved.taskHistory[0].terminal.eventId, saved.taskOutbox[0].eventId);
    assert.equal(saved.queuedInputs.length, 0);
    assert.equal(saved.workGoal, undefined, "execution outcome is not reviewer acceptance");
    assert.equal(store.finishQueueTask(owner.id, event).revision, finished.revision);
    assert.throws(() => store.finishQueueTask(owner.id, { ...event, receiptId: "conflict" }), /conflict/);
    assert.throws(() => store.receiveQueueEvent(target.id, { ...event, target: { ...event.target, attemptId: "old" } }), /Forged/);
    const received = store.receiveQueueEvent(target.id, event);
    const reader = new ApiChatStore(directory, store.namespace);
    const duplicate = reader.receiveQueueEvent(target.id, event);
    assert.equal(duplicate.taskInbox.filter(e => e.eventId === event.eventId).length, 1, "redelivery after a source crash is idempotent");
    assert.ok(duplicate.taskInbox.at(-1).audit.some(a => a.disposition === "duplicate"));
    assert.throws(() => reader.acknowledgeQueueEvent(target.id, event.eventId, "inbox"), /atomic/);
    if (outcome === "complete") {
      reader.applyQueueEvent(target.id, event.eventId, { commandId: randomUUID(), expectedVersion: 1, transition: "review" });
      assert.equal(reader.receiveQueueEvent(target.id, event).taskInbox.at(-1).delivery, "consumed");
    } else assert.equal(received.taskInbox.at(-1).audit[0].disposition, "stale");
    reader.acknowledgeQueueEvent(owner.id, event.eventId, "outbox");
    assert.equal(reader.finishQueueTask(owner.id, event).taskOutbox[0].delivery, "delivered");
  }
  const active = store.load(target.id, false).queuedInputs[0].task;
  store.updateQueueTask(target.id, active.taskId, active.workerVersion, { ...active, workerVersion: active.workerVersion + 1 });
  const newEvent = { ...store.load(chat.id, false).taskOutbox[0], eventId: randomUUID() };
  assert.throws(() => store.receiveQueueEvent(target.id, newEvent), /Forged/);
});

test("A2 request delivery, atomic application and auditable recovery preserve canonical Agent fencing", t => {
  const { root, store, chat, directory } = fixture(t);
  const { captureExecutionContext } = require("../dist/chat/execution-context");
  const context = captureExecutionContext(randomUUID(), [], root, true, "ask");
  const recipient = store.create();
  const id = randomUUID();
  let source = store.enqueueInput(chat, { id, text: "delegate", mode: "task", executionContext: context });
  source = store.updateQueueTask(chat.id, id, 0, { ...source.queuedInputs[0].task, status: "running", workerVersion: 1, attemptId: randomUUID() });
  const sourceTask = source.queuedInputs[0].task;
  const endpoint = (owner, task) => ({ agent: task.agent, chatId: owner.id, taskId: task.taskId, attemptId: task.attemptId, workerVersion: task.workerVersion });
  const targetEndpoint = { agent: store.queueAgent(recipient.id), chatId: recipient.id, taskId: randomUUID(), attemptId: randomUUID(), workerVersion: 0 };
  const event = { schema: "pkm.chat.task-event/v1", eventId: randomUUID(), source: endpoint(chat, sourceTask), target: targetEndpoint,
    receiptId: "request-receipt", outcome: "complete", createdAt: new Date().toISOString(), delivery: "pending",
    envelope: { kind: "request", logicalId: randomUUID(), delegator: endpoint(chat, sourceTask), text: "bounded request" } };
  assert.throws(() => store.receiveQueueEvent(recipient.id, event), /Forged/);
  store.postQueueEvent(chat.id, event);
  assert.throws(() => store.acknowledgeQueueEvent(chat.id, event.eventId, "outbox"), /Durable/);
  const options = { requestInput: { text: event.envelope.text, executionContext: context } };
  let target = store.receiveQueueEvent(recipient.id, event, options);
  assert.equal(target.queuedInputs.length, 1);
  assert.equal(target.queuedInputs[0].task.status, "blocked", "request is not permission to execute");
  assert.equal(target.taskInbox[0].delivery, "delivered");
  assert.equal(store.load(chat.id, false).taskOutbox[0].delivery, "pending");
  const reader = new ApiChatStore(directory, store.namespace);
  assert.equal(reader.receiveQueueEvent(recipient.id, event, options).queuedInputs.length, 1);
  reader.acknowledgeQueueEvent(chat.id, event.eventId, "outbox");
  assert.throws(() => reader.acknowledgeQueueEvent(recipient.id, event.eventId, "inbox"), /atomic/);
  const command = { commandId: randomUUID(), expectedVersion: 0, transition: "resume" };
  const before = reader.load(recipient.id, false).revision;
  const save = reader.saveUnlocked;
  reader.saveUnlocked = () => { throw new Error("simulated precommit crash"); };
  assert.throws(() => reader.applyQueueEvent(recipient.id, event.eventId, command), /precommit crash/);
  reader.saveUnlocked = save;
  assert.equal(reader.load(recipient.id, false).revision, before);
  target = reader.applyQueueEvent(recipient.id, event.eventId, command);
  assert.equal(target.queuedInputs[0].task.status, "queued");
  assert.equal(target.taskInbox[0].delivery, "consumed");
  assert.equal(reader.applyQueueEvent(recipient.id, event.eventId, command).revision, target.revision);
  assert.throws(() => reader.applyQueueEvent(recipient.id, event.eventId, { ...command, commandId: randomUUID() }), /Conflicting/);
  target = reader.updateQueueTask(recipient.id, targetEndpoint.taskId, 1,
    { ...target.queuedInputs[0].task, status: "running", workerVersion: 2 });
  const reply = { ...event, eventId: randomUUID(), source: endpoint(recipient, target.queuedInputs[0].task), target: event.source,
    envelope: { kind: "response", logicalId: event.envelope.logicalId, replyTo: event.eventId, delegator: event.source, text: "result" } };
  reader.postQueueEvent(recipient.id, reply);
  // Even a durably stored reply cannot retarget the original delegator version.
  const retargeted = { ...reply, eventId: randomUUID(), target: { ...reply.target, workerVersion: 99 } };
  const corruptedSource = reader.load(recipient.id, false);
  corruptedSource.taskOutbox.push(retargeted);
  reader.save(corruptedSource);
  const unrelated = reader.receiveQueueEvent(chat.id, retargeted);
  assert.equal(unrelated.taskInbox.at(-1).audit[0].disposition, "unrelated");
  assert.throws(() => reader.applyQueueEvent(chat.id, retargeted.eventId,
    { commandId: randomUUID(), expectedVersion: 1, transition: "review" }), /unrelated/);
  reader.receiveQueueEvent(chat.id, reply);
  source = reader.applyQueueEvent(chat.id, reply.eventId, { commandId: randomUUID(), expectedVersion: 1, transition: "review" });
  assert.equal(source.queuedInputs[0].task.status, "awaiting-review");
  assert.equal(source.taskInbox.find(e => e.eventId === reply.eventId).application.reviewerAcceptance, "pending");
  const independent = randomUUID();
  source = reader.enqueueInput(chat, { id: independent, text: "independent", mode: "task", executionContext: context });
  const ready = source.queuedInputs.find(i => i.id === independent).task;
  reader.updateQueueTask(chat.id, independent, 0, { ...ready, status: "running", workerVersion: 1, attemptId: randomUUID() });
  const callback = { ...reply, eventId: randomUUID(), envelope: { ...reply.envelope, kind: "callback", executionOutcome: "complete" } };
  reader.finishQueueTask(recipient.id, callback);
  source = reader.receiveQueueEvent(chat.id, callback);
  assert.equal(source.taskInbox.at(-1).audit[0].disposition, "stale");
  assert.throws(() => reader.applyQueueEvent(chat.id, callback.eventId, { commandId: randomUUID(), expectedVersion: 2, transition: "review" }), /Stale/);
  source = reader.receiveQueueEvent(chat.id, callback, { disposition: "revoked" });
  assert.equal(source.taskInbox.at(-1).audit.at(-1).disposition, "revoked");
  const sourceTerminal = { ...event, eventId: randomUUID(), envelope: undefined, target: targetEndpoint, source: { ...event.source } };
  sourceTerminal.source.workerVersion = 2;
  reader.finishQueueTask(chat.id, sourceTerminal);
  const late = reader.receiveQueueEvent(chat.id, callback);
  assert.equal(late.taskInbox.at(-1).audit.at(-1).disposition, "late");
  assert.equal(reader.load(chat.id, false).taskInbox.at(-1).audit.at(-1).disposition, "late");
  assert.throws(() => reader.receiveQueueEvent(chat.id, { ...callback, source: { ...callback.source, agent: { ...callback.source.agent, rootId: "0".repeat(64) } } }), /cross-Root/);
  const alternate = store.create();
  assert.throws(() => reader.enqueueInput(alternate, { id: randomUUID(), text: "alias", mode: "task", executionContext: context,
    task: { taskId: randomUUID(), agent: store.queueAgent(chat.id), priority: 2, dependencies: [] } }), /Invalid/);
});

test("C admission persists typed blockers and advances independent work; unknown errors retain fences", async t => {
  const { root, store, chat } = fixture(t);
  const { CanonicalAgentQueue, CanonicalQueueBlockedError } = require("../dist/chat/agent-control");
  const context = require("../dist/chat/execution-context").captureExecutionContext(randomUUID(), [], root, true, "ask");
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [n, id] of ids.entries()) store.enqueueInput(chat, { id, text: id, mode: "task", executionContext: context,
    task: { taskId: id, agent: store.queueAgent(chat.id), priority: n, dependencies: n === 0 ? ["missing-dependency"] : [] } });
  const blocker = { owner: "grant-owner", action: "Renew grant", resumeConditions: ["current-grant"] };
  const calls = [];
  const runtime = { authorize(c, i) { if (i.id === ids[1]) throw new CanonicalQueueBlockedError("authorization", blocker); },
    authorizeEvent() { return true; }, requestInput() { return {}; }, reconcile() { throw new Error("unused"); },
    checkpoint() {}, validateRestore() { throw new Error("unused"); }, async dispatch(c, i) { calls.push(i.id); } };
  const q = new CanonicalAgentQueue(store, runtime); await q.advance(chat.id);
  assert.deepEqual(calls, [ids[2]]);
  assert.deepEqual(q.projection(chat.id).inputs.find(i => i.id === ids[1]).task.blocker, blocker);
  assert.deepEqual(q.projection(chat.id).inputs.find(i => i.id === ids[0]).task.blocker.resumeConditions, ["missing-dependency"]);
  const other = store.create(), id = randomUUID();
  store.enqueueInput(other, { id, text: id, mode: "task", executionContext: context });
  runtime.authorize = () => { throw new Error("unknown admission"); };
  await assert.rejects(q.advance(other.id), /unknown admission/);
  assert.equal(q.projection(other.id).inputs[0].task.status, "queued");
  runtime.authorize = () => {}; runtime.dispatch = async () => { throw new Error("unknown effect"); };
  await assert.rejects(q.advance(other.id), /unknown effect/);
  assert.equal(q.projection(other.id).active.taskId, id);
  await q.advance(other.id); assert.equal(q.projection(other.id).active.taskId, id);
});

test("canonical completion releases only dependency blockers and dispatches each sequential task once", async t => {
  const { root, store, chat } = fixture(t);
  const { CanonicalAgentQueue } = require("../dist/chat/agent-control");
  const context = require("../dist/chat/execution-context").captureExecutionContext(randomUUID(), [], root, true, "ask");
  const [dependent, prerequisite, independent, gated] = Array.from({ length: 4 }, () => randomUUID());
  for (const [priority, id] of [dependent, prerequisite, independent, gated].entries()) {
    store.enqueueInput(chat, { id, text: id, mode: "task", executionContext: context,
      task: { taskId: id, agent: store.queueAgent(chat.id), priority, dependencies: id === dependent ? [prerequisite] : [] } });
  }
  const gate = store.load(chat.id, false).queuedInputs.find(input => input.id === gated).task;
  store.updateQueueTask(chat.id, gated, 0, { ...gate, status: "blocked", workerVersion: 1,
    blocker: { kind: "resource", owner: "resource-owner", action: "Release resource", resumeConditions: ["resource-available"] } });
  const calls = [], sink = store.create();
  const runtime = { authorize() {}, authorizeEvent() { return true; }, requestInput() { return {}; },
    reconcile() { throw new Error("not used"); }, checkpoint() {}, validateRestore() { throw new Error("not used"); },
    async dispatch(c, input) { calls.push(input.id); } };
  const queue = new CanonicalAgentQueue(store, runtime);
  for (let n = 0; n < 3; n++) queue.projection(chat.id);
  assert.deepEqual(calls, [], "inspection never dispatches");
  await Promise.all([queue.advance(chat.id), queue.advance(chat.id)]);
  assert.deepEqual(calls, [prerequisite]);
  assert.equal(queue.projection(chat.id).queue.tasks.find(input => input.id === dependent).state, "blocked");
  const finish = id => {
    const task = queue.projection(chat.id).active;
    assert.equal(task.taskId, id);
    const source = { agent: task.agent, chatId: chat.id, taskId: id, attemptId: task.attemptId, workerVersion: task.workerVersion };
    const event = { schema: "pkm.chat.task-event/v1", eventId: randomUUID(), source,
      target: { ...source, agent: store.queueAgent(sink.id), chatId: sink.id },
      receiptId: randomUUID(), outcome: "complete", createdAt: new Date().toISOString(), delivery: "pending" };
    queue.finish(event); queue.finish(event);
  };
  finish(prerequisite);
  await queue.advance(chat.id);
  assert.deepEqual(calls, [prerequisite, dependent], "the previously blocked dependent is re-authorized and claimed");
  await queue.advance(chat.id);
  assert.deepEqual(calls, [prerequisite, dependent], "repeated admission cannot dispatch a running attempt twice");
  finish(dependent);
  await queue.advance(chat.id);
  assert.deepEqual(calls, [prerequisite, dependent, independent]);
  finish(independent); await queue.advance(chat.id);
  const projection = queue.projection(chat.id).queue;
  assert.equal(projection.tasks[0].state, "resource-blocked", "dependency recovery cannot erase resource ownership");
  assert.equal(projection.history.length, 3);
  assert(projection.history.every(task => !task.current && task.state === "completed" && task.terminal.receiptId));
});

test("canonical queue controls fence source revision and live authority without dispatch or fabricated preemption", async t => {
  const { root, store, chat } = fixture(t);
  const { CanonicalAgentQueue } = require("../dist/chat/agent-control");
  const context = require("../dist/chat/execution-context").captureExecutionContext(randomUUID(), [], root, true, "ask");
  const ids = [randomUUID(), randomUUID()];
  ids.forEach(id => store.enqueueInput(chat, { id, text: id, mode: "task", executionContext: context }));
  let allowed = true;
  const calls = [], queue = new CanonicalAgentQueue(store, {
    authorize() { if (!allowed) throw new Error("Current grant revoked"); }, authorizeEvent() { return true; },
    requestInput() { return {}; }, reconcile() { throw new Error("not used"); }, checkpoint() {},
    validateRestore() { throw new Error("not used"); }, async dispatch(c, input) { calls.push(input.id); },
  });
  const revision = () => queue.projection(chat.id).queue.revision;
  const before = revision();
  queue.control(chat.id, { operation: "priority", taskId: ids[1], expectedVersion: 0, expectedRevision: before, priority: 0 });
  assert.throws(() => queue.control(chat.id, { operation: "priority", taskId: ids[0],
    expectedVersion: 0, expectedRevision: before, priority: 0 }), /Stale queue snapshot/);
  queue.control(chat.id, { operation: "pause", expectedRevision: revision() });
  await queue.advance(chat.id); assert.deepEqual(calls, []);
  const paused = revision();
  allowed = false;
  assert.throws(() => queue.control(chat.id, { operation: "resume", expectedRevision: paused }), /revoked/);
  assert.equal(revision(), paused);
  allowed = true;
  queue.control(chat.id, { operation: "resume", expectedRevision: paused });
  assert.deepEqual(calls, [], "resuming admission is not a model/tool action");
  await queue.advance(chat.id); assert.deepEqual(calls, [ids[1]]);
  const current = queue.projection(chat.id), running = current.active;
  assert.throws(() => queue.control(chat.id, { operation: "priority", expectedRevision: revision(), taskId: running.taskId,
    expectedVersion: running.workerVersion, priority: 9 }), /claimed/);
  assert.throws(() => queue.control(chat.id, { operation: "preempt", expectedRevision: revision() }), /runtime receipts/);
  assert.equal(queue.projection(chat.id).active.attemptId, running.attemptId);
  assert.equal(queue.projection(chat.id).history.length, 0);
});

test("canonical claim rejects pause or input drift after authorization without dispatching stale work", async t => {
  const { root, store, chat } = fixture(t);
  const { CanonicalAgentQueue } = require("../dist/chat/agent-control");
  const context = require("../dist/chat/execution-context").captureExecutionContext(randomUUID(), [], root, true, "ask");
  const id = randomUUID();
  store.enqueueInput(chat, { id, text: "original objective", mode: "task", executionContext: context });
  let action = "pause";
  const authorized = [], dispatched = [];
  const queue = new CanonicalAgentQueue(store, {
    authorize(owner, input, purpose) {
      assert.equal(purpose, "claim");
      authorized.push(input.text);
      if (action === "pause") store.controlQueue(owner.id, { operation: "pause", expectedRevision: owner.revision });
      if (action === "edit") {
        const token = randomUUID();
        store.editQueuedInput(owner, id, "begin", token);
        store.editQueuedInput(owner, id, "save", token, "revised objective");
      }
    },
    authorizeEvent() { return true; }, requestInput() { return {}; },
    reconcile() { throw new Error("not used"); }, checkpoint() {},
    validateRestore() { throw new Error("not used"); },
    async dispatch(owner, input) { dispatched.push(input.text); },
  });
  await assert.rejects(queue.advance(chat.id), /Stale queue snapshot|paused/);
  let current = store.load(chat.id, false);
  assert.equal(current.paused, true);
  assert.equal(current.queuedInputs[0].task.status, "queued");
  assert.equal(current.queuedInputs[0].task.attemptId, undefined);
  assert.deepEqual(dispatched, []);
  const task = current.queuedInputs[0].task;
  assert.throws(() => store.updateQueueTask(chat.id, id, task.workerVersion,
    { ...task, status: "running", attemptId: randomUUID(), workerVersion: task.workerVersion + 1 }), /paused/);
  store.controlQueue(chat.id, { operation: "resume", expectedRevision: current.revision });
  action = "edit";
  await assert.rejects(queue.advance(chat.id), /Stale queue snapshot/);
  current = store.load(chat.id, false);
  assert.equal(current.queuedInputs[0].text, "revised objective");
  assert.equal(current.queuedInputs[0].task.status, "queued");
  assert.deepEqual(dispatched, []);
  action = "none";
  await queue.advance(chat.id);
  assert.deepEqual(authorized, ["original objective", "original objective", "revised objective"]);
  assert.deepEqual(dispatched, ["revised objective"]);
});

test("canonical attempted inputs cannot acquire or save an editor while unclaimed inputs remain editable", t => {
  const { root, store, chat } = fixture(t);
  const context = require("../dist/chat/execution-context").captureExecutionContext(randomUUID(), [], root, true, "ask");
  const id = randomUUID(), token = randomUUID();
  let current = store.enqueueInput(chat, { id, text: "original objective", mode: "task", executionContext: context });
  store.editQueuedInput(current, id, "begin", token);
  current = store.editQueuedInput(current, id, "save", token, "reviewed objective");
  const task = current.queuedInputs[0].task;
  current = store.updateQueueTask(chat.id, id, task.workerVersion,
    { ...task, status: "running", attemptId: randomUUID(), workerVersion: task.workerVersion + 1 });
  const revision = current.revision;
  for (const operation of ["begin", "save", "cancel"]) {
    assert.throws(() => store.editQueuedInput(current, id, operation, token, "changed after claim"), /claimed|attempt/);
  }
  const retained = store.load(chat.id, false);
  assert.equal(retained.revision, revision);
  assert.equal(retained.queuedInputs[0].text, "reviewed objective");
  assert.equal(retained.queuedInputs[0].editToken, undefined);
});

function reviewCallbackFixture(t) {
  const f = fixture(t), { root, store, chat } = f;
  const { CanonicalAgentQueue } = require("../dist/chat/agent-control");
  const context = require("../dist/chat/execution-context").captureExecutionContext(randomUUID(), [], root, true, "ask");
  const child = store.create(), id = randomUUID();
  store.enqueueInput(chat, { id, text: "parent", mode: "task", executionContext: context });
  let task = store.load(chat.id, false).queuedInputs[0].task;
  task = store.updateQueueTask(chat.id, id, 0, { ...task, status: "running", attemptId: randomUUID(), workerVersion: 1 }).queuedInputs[0].task;
  const source = { agent: task.agent, chatId: chat.id, taskId: id, attemptId: task.attemptId, workerVersion: 1 };
  const target = { agent: store.queueAgent(child.id), chatId: child.id, taskId: randomUUID(), attemptId: randomUUID(), workerVersion: 0 };
  const request = { schema: "pkm.chat.task-event/v1", eventId: randomUUID(), source, target, receiptId: "request",
    outcome: "complete", createdAt: new Date().toISOString(), delivery: "pending",
    envelope: { kind: "request", logicalId: id, delegator: source, text: "child" } };
  const runtime = { authorize() {}, authorizeEvent() { return true; },
    requestInput(e) { return { requestInput: { text: e.envelope.text, executionContext: context } }; },
    reconcile(e) { return { receiptId: "current-runtime", sourceVersion: e.source.workerVersion, sourceAttemptId: e.source.attemptId }; },
    checkpoint() {}, validateRestore() { throw new Error("unused"); }, async dispatch() {} };
  const q = new CanonicalAgentQueue(store, runtime);
  store.postQueueEvent(chat.id, request); q.recoverOutbox(chat.id);
  const callback = { ...request, eventId: randomUUID(), source: target, target: source, receiptId: "child-terminal",
    envelope: { kind: "callback", logicalId: id, replyTo: request.eventId, delegator: source, text: "done", executionOutcome: "complete" } };
  q.finish(callback);
  return { ...f, context, child, source, callback, q, runtime };
}

test("C original terminal/absent callback becomes atomic non-executing notification, including crash/retry", t => {
  for (const absent of [false, true]) {
    const { store, chat, source, callback, q, runtime } = reviewCallbackFixture(t);
    if (absent) { const c = store.load(chat.id, false); c.queuedInputs = []; store.save(c); }
    else q.finish({ schema: "pkm.chat.task-event/v1", eventId: randomUUID(), source, target: source, receiptId: "parent-terminal",
      outcome: "complete", createdAt: new Date().toISOString(), delivery: "pending" });
    q.recoverOutbox(callback.source.chatId);
    const before = store.load(chat.id, false), command = { commandId: "notify", expectedVersion: 99, transition: "review" };
    const save = store.saveUnlocked; store.saveUnlocked = () => { throw new Error("notification precommit crash"); };
    assert.throws(() => q.apply(chat.id, callback.eventId, command), /precommit crash/);
    store.saveUnlocked = save;
    assert.equal(store.load(chat.id, false).revision, before.revision);
    const applied = q.apply(chat.id, callback.eventId, command), e = applied.taskInbox.find(e => e.eventId === callback.eventId);
    assert.equal(e.application.notification, true); assert.equal(e.delivery, "consumed");
    assert.equal(e.application.reviewerAcceptance, "pending"); assert.deepEqual(e.target, callback.target);
    assert.deepEqual(applied.queuedInputs, before.queuedInputs); assert.deepEqual(applied.taskHistory, before.taskHistory);
    assert.equal(q.apply(chat.id, callback.eventId, command).revision, applied.revision);
    assert.equal(new CanonicalAgentQueueForTest(store, runtime).apply(chat.id, callback.eventId, command).revision, applied.revision);
    assert.throws(() => q.apply(chat.id, callback.eventId, { ...command, commandId: "conflict" }), /Conflicting/);
    runtime.authorizeEvent = () => false;
    assert.throws(() => q.apply(chat.id, callback.eventId, command), /revoked/);
  }
});
function CanonicalAgentQueueForTest(store, runtime) { return new (require("../dist/chat/agent-control").CanonicalAgentQueue)(store, runtime); }

test("C unavailable recipients retain delivery blockers while independent work advances; corruption throws", async t => {
  const { store, chat, child, callback, q, context, runtime } = reviewCallbackFixture(t);
  const file = path.join(store.stateDirectory, "api-chats", store.namespace, `${chat.id}.json`);
  const bytes = fs.readFileSync(file); fs.unlinkSync(file);
  const id = randomUUID(); store.enqueueInput(child, { id, text: "independent", mode: "task", executionContext: context });
  const calls = []; runtime.dispatch = async (c, i) => calls.push(i.id);
  await q.advance(child.id); assert.deepEqual(calls, [id]);
  const pending = q.projection(child.id).outbox.find(e => e.eventId === callback.eventId);
  assert.equal(pending.delivery, "pending"); assert.equal(pending.deliveryBlocker.owner, chat.id);
  const revision = store.load(child.id, false).revision; q.recoverOutbox(child.id);
  assert.equal(store.load(child.id, false).revision, revision);
  fs.writeFileSync(file, bytes); q.recoverOutbox(child.id);
  const delivered = q.projection(child.id).outbox.find(e => e.eventId === callback.eventId);
  assert.equal(delivered.delivery, "delivered"); assert.equal(delivered.deliveryBlocker, undefined);
  assert.equal(store.load(chat.id, false).taskInbox.filter(e => e.eventId === callback.eventId).length, 1);
  const c = store.load(chat.id, false); c.id = randomUUID();
  fs.writeFileSync(file, JSON.stringify(c));
  assert.throws(() => store.loadQueueRecipient(chat.id));
  fs.writeFileSync(file, bytes);
  assert.throws(() => store.receiveQueueEvent(chat.id, { ...callback, target: { ...callback.target, agent: store.queueAgent(child.id) } }), /Invalid/);
});

test("C controller consumes progress/blocker then reconciles later logical child replies without retargeting", async t => {
  const { root, store, chat } = fixture(t);
  const { CanonicalAgentQueue, canonicalQueueId } = require("../dist/chat/agent-control");
  const context = require("../dist/chat/execution-context").captureExecutionContext(randomUUID(), [], root, true, "ask");
  const child = store.create(), parentId = randomUUID();
  store.enqueueInput(chat, { id: parentId, text: "parent", mode: "task", executionContext: context });
  let allowed = true, dispatched = [];
  const runtime = {
    authorize() { if (!allowed) throw new Error("grant/input changed"); },
    authorizeEvent() { return allowed; },
    requestInput(e) { return { requestInput: { text: e.envelope.text, executionContext: context } }; },
    reconcile(e) { return { receiptId: "live-validation", sourceVersion: e.source.workerVersion, sourceAttemptId: e.source.attemptId }; },
    checkpoint() { return undefined; }, validateRestore() { throw new Error("not used"); },
    async dispatch(owner, input) { dispatched.push([owner.id, input.id]); },
  };
  const controller = new CanonicalAgentQueue(store, runtime);
  await controller.advance(chat.id);
  const parentTask = store.load(chat.id, false).queuedInputs[0].task;
  const endpoint = (owner, task) => ({ agent: task.agent, chatId: owner.id, taskId: task.taskId, attemptId: task.attemptId, workerVersion: task.workerVersion });
  const target = { agent: store.queueAgent(child.id), chatId: child.id, taskId: randomUUID(), attemptId: randomUUID(), workerVersion: 0 };
  const request = { schema: "pkm.chat.task-event/v1", eventId: canonicalQueueId(parentId, "request"), source: endpoint(chat, parentTask), target,
    receiptId: "request-receipt", outcome: "complete", createdAt: new Date().toISOString(), delivery: "pending",
    envelope: { kind: "request", logicalId: parentId, delegator: endpoint(chat, parentTask), text: "child" } };
  store.postQueueEvent(chat.id, request); controller.recoverOutbox(chat.id); controller.recoverOutbox(chat.id);
  assert.equal(store.load(child.id, false).queuedInputs[0].task.status, "blocked");
  await controller.advance(child.id); assert.equal(dispatched.length, 1, "blocked request grants no execution");
  controller.apply(child.id, request.eventId, { commandId: "authorize-request", expectedVersion: 0, transition: "resume" });
  await controller.advance(child.id);
  const childTask = store.load(child.id, false).queuedInputs[0].task;
  const reply = kind => ({ ...request, eventId: canonicalQueueId(target.taskId, kind), source: endpoint(child, childTask), target: request.source,
    envelope: { kind, logicalId: parentId, replyTo: request.eventId, delegator: request.source, text: kind,
      ...(kind === "blocker" ? { blocker: { owner: "child", action: "wait", resumeConditions: ["response"] } } : {}) } });
  const progress = reply("progress"); store.postQueueEvent(child.id, progress); controller.recoverOutbox(child.id);
  controller.apply(chat.id, progress.eventId, { commandId: "progress", expectedVersion: 1, transition: "progress" });
  const blocker = reply("blocker"); store.postQueueEvent(child.id, blocker); controller.recoverOutbox(child.id);
  controller.reconcileAndApply(chat.id, blocker.eventId, { commandId: "blocker", expectedVersion: 2, transition: "block", blocker: blocker.envelope.blocker });
  const response = reply("response"); store.postQueueEvent(child.id, response); controller.recoverOutbox(child.id);
  assert.throws(() => controller.apply(chat.id, response.eventId, { commandId: "response", expectedVersion: 3, transition: "review" }), /Stale/);
  // Blocked parent can become reviewable after the current child proves completion.
  const callback = reply("callback"); callback.envelope.executionOutcome = "complete";
  controller.finish(callback); controller.recoverOutbox(child.id);
  const command = { commandId: "callback-review", expectedVersion: 3, transition: "review" };
  assert.throws(() => store.applyQueueEvent(chat.id, callback.eventId, { ...command,
    reconciliation: { receiptId: "fake-current", sourceVersion: childTask.workerVersion, sourceAttemptId: "old-attempt" } }), /stale source/);
  const before = store.load(chat.id, false).revision, save = store.saveUnlocked;
  store.saveUnlocked = () => { throw new Error("precommit crash"); };
  assert.throws(() => controller.reconcileAndApply(chat.id, callback.eventId, command), /precommit crash/);
  store.saveUnlocked = save; assert.equal(store.load(chat.id, false).revision, before);
  const applied = controller.reconcileAndApply(chat.id, callback.eventId, command);
  assert.equal(applied.queuedInputs[0].task.status, "awaiting-review");
  const event = applied.taskInbox.find(e => e.eventId === callback.eventId);
  assert.equal(event.target.workerVersion, 1); assert.equal(event.application.workerVersion, 4);
  assert.equal(event.application.reconciliation.receiptId, "live-validation");
  assert.equal(event.application.reviewerAcceptance, "pending");
  assert.equal(controller.reconcileAndApply(chat.id, callback.eventId, command).revision, applied.revision);
  assert.equal(store.load(child.id, false).taskOutbox.at(-1).delivery, "delivered");
  const independent = randomUUID(); store.enqueueInput(chat, { id: independent, text: "independent", mode: "task", executionContext: context });
  await controller.advance(chat.id); assert.equal(dispatched.at(-1)[1], independent);
  allowed = false;
  assert.throws(() => controller.reconcileAndApply(chat.id, response.eventId, { commandId: "revoked", expectedVersion: 4, transition: "review" }), /revoked/);
  assert.equal(store.load(chat.id, false).taskInbox.find(e => e.eventId === response.eventId).audit.at(-1).disposition, "revoked");
});

test("C urgent preemption preserves the active fence until durable quiescence and restores exact continuation", async t => {
  const { root, store, chat } = fixture(t);
  const { CanonicalAgentQueue } = require("../dist/chat/agent-control");
  const context = require("../dist/chat/execution-context").captureExecutionContext(randomUUID(), [], root, true, "ask");
  const id = randomUUID(), urgent = randomUUID();
  store.enqueueInput(chat, { id, text: "first", mode: "task", executionContext: context });
  let safe = false, valid = true, calls = [];
  const runtime = {
    authorize() { if (!valid) throw new Error("inputs/grants changed"); }, authorizeEvent() { return true; },
    requestInput() { return {}; }, reconcile() { throw new Error("unused"); },
    checkpoint(owner, task) {
      if (!safe) return undefined;
      return { schema: "pkm.chat.task-queue-checkpoint/v1", id: "checkpoint", taskId: id, attemptId: task.attemptId,
        workerVersion: task.workerVersion, policy: "safe-checkpoint-auto", createdAt: new Date().toISOString(), executionDigest: context.digest,
        sourceInputIds: [id], continuation: { messageId: "original-message", nextRound: 7 },
        completedToolReceipts: [{ toolCallId: "effect", receiptId: "durable-effect" }], uncertainToolCallIds: [],
        safety: { objective: { inputId: id, revision: 1, digest: context.digest }, inputs: [{ inputId: id, revision: 1, digest: context.digest }],
          grants: { revision: 1, digest: context.digest }, boundaryReceiptId: "verified-boundary", children: [],
          processes: [{ handle: "original-process", state: "suspended", receiptId: "process-receipt" }],
          resources: [{ leaseId: "original-lease", ownerAttemptId: task.attemptId, retention: "retained", receiptId: "lease-receipt" }] } };
    },
    validateRestore(owner, input) {
      const c = input.task.checkpoint;
      return { checkpointId: c.id, previousAttemptId: c.attemptId, attemptId: randomUUID(), restoredAt: new Date().toISOString(),
        validation: { inputsDigest: createHash("sha256").update(JSON.stringify(c.safety.inputs)).digest("hex"),
          grantsDigest: context.digest, grantsRevision: 1, receiptId: "current-restore-validation" } };
    },
    async dispatch(owner, input) { calls.push(structuredClone(input.task)); },
  };
  const controller = new CanonicalAgentQueue(store, runtime);
  await controller.advance(chat.id);
  store.enqueueInput(chat, { id: urgent, text: "urgent", mode: "task", executionContext: context,
    task: { taskId: urgent, agent: store.queueAgent(chat.id), priority: 0, dependencies: [] } });
  await controller.advance(chat.id);
  assert.equal(calls.length, 1);
  assert.equal(controller.projection(chat.id).active.taskId, id);
  assert.equal(controller.projection(chat.id).active.blocker.owner, "runtime");
  safe = true; await controller.advance(chat.id);
  assert.equal(calls.at(-1).taskId, urgent);
  const suspended = controller.projection(chat.id).inputs.find(i => i.id === id).task;
  assert.equal(suspended.status, "suspended");
  const active = calls.at(-1);
  const endpoint = { agent: active.agent, chatId: chat.id, taskId: urgent, attemptId: active.attemptId, workerVersion: active.workerVersion };
  for (const outcome of ["complete"]) controller.finish({ schema: "pkm.chat.task-event/v1", eventId: "urgent-terminal", source: endpoint,
    target: endpoint, receiptId: "urgent-receipt", outcome, createdAt: new Date().toISOString(), delivery: "pending" });
  valid = false; await assert.rejects(controller.advance(chat.id), /inputs\/grants changed/);
  assert.equal(controller.projection(chat.id).inputs.find(i => i.id === id).task.status, "suspended");
  valid = true; await controller.advance(chat.id);
  assert.equal(calls.at(-1).taskId, id); assert.notEqual(calls.at(-1).attemptId, suspended.attemptId);
  assert.deepEqual(calls.at(-1).checkpoint.completedToolReceipts, suspended.checkpoint.completedToolReceipts);
  assert.deepEqual(calls.at(-1).checkpoint.safety.processes, suspended.checkpoint.safety.processes);
  assert.deepEqual(calls.at(-1).checkpoint.safety.resources, suspended.checkpoint.safety.resources);
  assert.equal(calls.at(-1).checkpoint.continuation.nextRound, 7);
  await controller.advance(chat.id); assert.equal(calls.length, 3, "recovery never dispatches a running attempt twice");
});

test("C terminal success/failure/cancel recovery advances sequential tasks and rejects old-attempt reconciliation", async t => {
  const { root, store, chat } = fixture(t);
  const { CanonicalAgentQueue, canonicalQueueId } = require("../dist/chat/agent-control");
  const context = require("../dist/chat/execution-context").captureExecutionContext(randomUUID(), [], root, true, "ask");
  const target = store.create();
  let calls = 0;
  const runtime = { authorize() {}, authorizeEvent() { return true; }, requestInput() { return {}; },
    reconcile(e) { return { receiptId: "current", sourceVersion: e.source.workerVersion, sourceAttemptId: e.source.attemptId }; },
    checkpoint() {}, validateRestore() { throw new Error("unused"); }, async dispatch() { calls++; } };
  const controller = new CanonicalAgentQueue(store, runtime);
  for (const outcome of ["complete", "failed", "cancelled"]) {
    const id = randomUUID(); store.enqueueInput(chat, { id, text: outcome, mode: "task", executionContext: context });
    await controller.advance(chat.id);
    const task = controller.projection(chat.id).active;
    const endpoint = { agent: task.agent, chatId: chat.id, taskId: id, attemptId: task.attemptId, workerVersion: task.workerVersion };
    const event = { schema: "pkm.chat.task-event/v1", eventId: canonicalQueueId(id, task.attemptId, "terminal"), source: endpoint,
      target: { ...endpoint, agent: store.queueAgent(target.id), chatId: target.id }, receiptId: outcome + "-receipt", outcome,
      createdAt: new Date().toISOString(), delivery: "pending" };
    controller.finish(event); controller.finish(event);
    assert.equal(controller.projection(chat.id).outbox.at(-1).delivery, "pending");
    // Crash after durable target enqueue, before source acknowledgement.
    store.receiveQueueEvent(target.id, event);
    const recovered = new CanonicalAgentQueue(store, runtime);
    recovered.recoverOutbox(chat.id); recovered.recoverOutbox(chat.id);
    assert.equal(recovered.projection(chat.id).history.at(-1).status, outcome);
    assert.equal(recovered.projection(chat.id).outbox.at(-1).delivery, "delivered");
    assert.equal(recovered.projection(target.id).inbox.filter(e => e.eventId === event.eventId).length, 1);
    assert.equal(recovered.projection(target.id).inbox.at(-1).delivery, "delivered", "delivery is not application or acceptance");
  }
  assert.equal(calls, 3);
});

test("C admission unlocks while model dispatch is pending without replaying that active attempt", async t => {
  const { root, store, chat } = fixture(t);
  const { CanonicalAgentQueue } = require("../dist/chat/agent-control");
  const context = require("../dist/chat/execution-context").captureExecutionContext(randomUUID(), [], root, true, "ask");
  const id = randomUUID(), urgent = randomUUID();
  store.enqueueInput(chat, { id, text: "pending model", mode: "task", executionContext: context });
  let release, claimed, calls = 0, boundaries = 0;
  const wait = new Promise(resolve => { release = resolve; });
  const controller = new CanonicalAgentQueue(store, { authorize() {}, authorizeEvent() { return true; }, requestInput() { return {}; },
    reconcile() { throw new Error("unused"); }, validateRestore() { throw new Error("unused"); },
    checkpoint() { boundaries++; return undefined; }, async dispatch(c, input) { claimed = structuredClone(input.task); calls++; await wait; } });
  const running = controller.advance(chat.id);
  store.enqueueInput(chat, { id: urgent, text: "urgent", mode: "task", executionContext: context,
    task: { taskId: urgent, agent: store.queueAgent(chat.id), priority: 0, dependencies: [] } });
  await controller.advance(chat.id);
  assert.equal(boundaries, 1); assert.equal(calls, 1);
  assert.equal(controller.projection(chat.id).active.taskId, id);
  assert.equal(controller.projection(chat.id).active.workerVersion, claimed.workerVersion,
    "an unsupported checkpoint request must not invalidate the in-flight worker's terminal callback");
  assert.equal(controller.projection(chat.id).queue.tasks.find(task => task.id === id).state, "checkpoint-needed");
  const revision = controller.projection(chat.id).queue.revision;
  await controller.advance(chat.id);
  assert.equal(controller.projection(chat.id).queue.revision, revision, "repeated missing proof is not a new transition");
  release(); await running;
  const endpoint = { agent: claimed.agent, chatId: chat.id, taskId: id,
    attemptId: claimed.attemptId, workerVersion: claimed.workerVersion };
  const event = { schema: "pkm.chat.task-event/v1", eventId: randomUUID(), source: endpoint, target: endpoint,
    receiptId: "original-worker-terminal", outcome: "complete", createdAt: new Date().toISOString(), delivery: "pending" };
  assert.throws(() => controller.finish({ ...event, eventId: randomUUID(), source: { ...endpoint, workerVersion: endpoint.workerVersion - 1 } }), /Stale terminal/);
  controller.finish(event);
  assert.equal(controller.projection(chat.id).history[0].terminal.receiptId, "original-worker-terminal");
});

function message(content, extra = {}) {
  return { id: randomUUID(), role: "assistant", content, status: "complete", ...extra };
}

test("legacy Host-bound execution hashes remain readable without authorizing new execution", t => {
  const { root, store, chat, file } = fixture(t);
  const { captureExecutionContext, validExecutionContext } = require("../dist/chat/execution-context");
  const current = captureExecutionContext(randomUUID(), [], root, true, "ask");
  const { contextId, digest, permissionMode, ...environment } = current;
  const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const legacy = { ...environment, permissionMode, contextId: hash(environment), digest: hash({ ...environment, permissionMode }) };
  assert.equal(validExecutionContext(legacy), false);
  const input = message("Please fix the historical fixture.", { role: "user", executionContext: legacy });
  chat.messages = [input];
  chat.progress = { startedAt: 1, finishedAt: 2, status: "failed", model: "fixture", steps: [], executionContext: legacy };
  chat.permissionContextId = legacy.contextId;
  chat.permissionGrants = ["non-destructive"];
  chat.queuedInputs = [{ id: randomUUID(), text: "Historical queued input", mode: "task", executionContext: legacy }];
  prepareWorkGoal(chat, input.id, input.content, legacy.digest);
  store.save(chat);
  const before = fs.readFileSync(file);
  assert.equal(store.list().some(item => item.id === chat.id), true);
  const restored = store.load(chat.id, false);
  assert.deepEqual(restored.progress.executionContext, legacy);
  assert.equal(restored.workGoal.executionDigest, legacy.digest);
  assert.deepEqual(restored.permissionGrants, chat.permissionGrants);
  assert.deepEqual(fs.readFileSync(file), before, "reading must not rewrite historical authority or evidence");
  assert.throws(() => store.enqueueInput(restored, {
    id: randomUUID(), text: "New execution", mode: "task", executionContext: legacy,
  }), /execution context/i);
  chat.progress.executionContext = { ...legacy, trusted: false };
  store.save(chat);
  assert.throws(() => store.load(chat.id, false), /Unsupported chat history/);
});

test("Chat-session activity-budget bypass survives reload and rejects invalid values", t => {
  const { store, chat, directory } = fixture(t);
  chat.activityBudgetBypass = "session";
  store.save(chat);
  assert.equal(new ApiChatStore(directory, store.namespace).load(chat.id, false).activityBudgetBypass, "session");

  const broken = store.create();
  broken.activityBudgetBypass = "permanent";
  store.save(broken);
  assert.throws(() => new ApiChatStore(directory, store.namespace).load(broken.id, false), /Unsupported chat history/);
});

test("effectiveness metadata, task contracts and declared worker scopes survive reload with strict optional validation", t => {
  const { store, chat, directory } = fixture(t);
  const input = message("Start a new task: implement the fixture.", { role: "user" });
  chat.includeHistory = true;
  chat.messages = [input];
  prepareWorkGoal(chat, input.id, input.content, "a".repeat(64));
  chat.workGoal.contract = { scope: ["src/fixture.ts"], nonGoals: ["No installation"], stopWhen: "Tests pass" };
  chat.workGoal.phase = "verifying";
  const workerId = randomUUID();
  chat.messages.push(message("Local verification", { inputId: input.id,
    toolCalls: [{ id: "read", name: "read_file", arguments: "{}", result: "data", status: "complete", round: 2, queuedMs: 3, reused: true }],
    delegations: [{ id: randomUUID(), chatId: workerId, chatUrl: `pkm://chats/${store.namespace}/${workerId}`,
      status: "complete", writeScope: ["tests/fixture.js"], resources: ["build-output"] }] }));
  store.save(chat);
  const restored = new ApiChatStore(directory, store.namespace).load(chat.id, false);
  assert.deepEqual(restored.workGoal.contract, chat.workGoal.contract);
  assert.equal(restored.workGoal.phase, "verifying");
  assert.deepEqual(restored.messages.at(-1).toolCalls, chat.messages.at(-1).toolCalls);
  assert.deepEqual(restored.messages.at(-1).delegations, chat.messages.at(-1).delegations);
  const changes = [
    copy => { copy.messages.at(-1).toolCalls[0].round = -1; },
    copy => { copy.messages.at(-1).toolCalls[0].queuedMs = "unknown"; },
    copy => { copy.messages.at(-1).toolCalls[0].reused = 1; },
    copy => { copy.messages.at(-1).delegations[0].writeScope = ["../outside"]; },
    copy => { copy.messages.at(-1).delegations[0].resources = ["build", "build"]; },
    copy => { copy.workGoal.contract.stopWhen = ""; },
    copy => { copy.workGoal.phase = "accepted"; },
  ];
  for (const change of changes) {
    const broken = store.create();
    broken.messages = structuredClone(chat.messages);
    broken.workGoal = structuredClone(chat.workGoal);
    change(broken); store.save(broken);
    assert.throws(() => new ApiChatStore(directory, store.namespace).load(broken.id, false), /Unsupported chat history/);
  }
});

test("host recovery disarms persisted root work and preserves uncertain effects without replay", t => {
  const { store, chat, directory } = fixture(t);
  const input = message("Please fix this broken fixture.", { role:"user" });
  chat.includeHistory = true;
  chat.messages = [input];
  prepareWorkGoal(chat, input.id, input.content, "a".repeat(64));
  const root = structuredClone(chat.workGoal);
  chat.messages.push(message("", { inputId:input.id, status:"streaming",
    toolCalls:[{ id:"unknown-effect", name:"run_process", arguments:"{}", status:"running" }] }));
  store.save(chat);
  const reader = new ApiChatStore(directory, store.namespace);
  assert.equal(reader.load(chat.id, false).workGoal.status, "active", "observation must not claim a running host died");
  const recovered = reader.load(chat.id, true);
  assert.equal(recovered.workGoal.status, "interrupted");
  assert.equal(recovered.workGoal.transitions.at(-1).reason, "host_interrupted");
  assert.equal(recovered.workGoal.id, root.id);
  assert.equal(recovered.workGoal.objective, root.objective);
  assert.equal(recovered.messages.at(-1).toolCalls[0].status, "failed");
  assert.match(recovered.messages.at(-1).toolCalls[0].result, /may already have occurred/);
  prepareWorkGoal(recovered, randomUUID(), "Here is another log.", "a".repeat(64));
  assert.equal(recovered.workGoal.status, "interrupted");
  prepareWorkGoal(recovered, randomUUID(), "Continue", "a".repeat(64));
  assert.equal(recovered.workGoal.status, "active");
  assert.equal(recovered.workGoal.transitions.at(-1).reason, "user_resumed");
  assert.equal(recovered.messages.at(-1).toolCalls.length, 1);
  store.save(recovered);
  assert.equal(reader.load(chat.id, false).workGoal.id, root.id);
});

test("stored goal claims reject missing root acceptance and unverified resolution", t => {
  const { store, chat, directory } = fixture(t);
  const input = message("Please fix this fixture.", { role:"user" });
  chat.messages = [input];
  prepareWorkGoal(chat, input.id, input.content, "a".repeat(64));
  const goal = structuredClone(chat.workGoal);
  for (const acceptance of [[], [{ criterion:"Only a log was read", verified:true, evidenceCallIds:["probe"] }],
    [{ criterion:rootWorkCriterion, verified:false, evidenceCallIds:[] }],
    [{ criterion:rootWorkCriterion, verified:true, evidenceCallIds:[] }]]) {
    const broken = store.create();
    broken.messages = [input];
    broken.workGoal = { ...goal, status:"resolved", acceptance };
    store.save(broken);
    assert.throws(() => new ApiChatStore(directory, store.namespace).load(broken.id, false), /Unsupported chat history/);
  }
});

test("explicit task switches retain validated goal history through durable reload without injecting it", t => {
  const { store, chat, directory } = fixture(t);
  chat.includeHistory = true;
  const first = message("Please fix this original endpoint.", { role:"user" });
  chat.messages.push(first);
  prepareWorkGoal(chat, first.id, first.content, "a".repeat(64));
  const original = structuredClone(chat.workGoal);
  const next = message("Start a new task: Repair another endpoint.", { role:"user" });
  chat.messages.push(next);
  prepareWorkGoal(chat, next.id, next.content, "b".repeat(64));
  store.save(chat);
  const restored = new ApiChatStore(directory, store.namespace).load(chat.id, false);
  assert.equal(restored.workGoal.inputId, next.id);
  assert.equal(restored.workGoalHistory[0].id, original.id);
  assert.equal(restored.workGoalHistory[0].status, "paused");
  assert.deepEqual(restored.workGoalHistory[0].acceptance, original.acceptance);
  for (const history of [[null], [restored.workGoalHistory[0], restored.workGoalHistory[0]], [restored.workGoal]]) {
    const broken = store.create();
    Object.assign(broken, { workGoal:restored.workGoal, workGoalHistory:history });
    store.save(broken);
    assert.throws(() => new ApiChatStore(directory, store.namespace).load(broken.id, false), /Unsupported chat history/);
  }
});

test("typed Activity boundaries survive storage and compact diagnostics while legacy steps remain readable", t => {
  const { store, chat, directory } = fixture(t);
  const progress = { attemptId:"activity-types", model:"fixture", status:"complete", startedAt:100, finishedAt:900, steps:[
    { label:"Memory: understanding the question", at:100, finishedAt:200, status:"complete", category:"llm", operation:"inference" },
    { label:"Counting input tokens", at:300, finishedAt:400, status:"complete", category:"llm", operation:"token-count" },
    { label:"Tool", at:500, finishedAt:600, status:"complete", category:"cmd", operation:"command" },
    { label:"Retrieval", at:600, finishedAt:700, status:"complete", category:"info", operation:"retrieval" },
    { label:"Legacy local display", at:800, status:"complete" },
  ] };
  chat.messages = [message("Fixture", { progress })];
  store.save(chat);
  const restored = new ApiChatStore(directory, store.namespace).load(chat.id, false);
  assert.deepEqual(restored.messages[0].progress.steps, progress.steps);
  const compact = apiChatDiagnostics(restored).attempts[0].progress.steps;
  assert.deepEqual(compact.map(step => [step.category, step.operation, step.finishedAt]),
    progress.steps.map(step => [step.category, step.operation, step.finishedAt]));
  for (const invalid of [{ category:"charged" }, { operation:"unknown" }, { finishedAt:99 }]) {
    const broken = store.create();
    broken.messages = [message("Fixture", { progress:{ ...progress, steps:[{ ...progress.steps[0], ...invalid }] } })];
    store.save(broken);
    assert.throws(() => new ApiChatStore(directory, store.namespace).load(broken.id, false));
  }
});

test("default context diagnostics stay compact and hash-free without altering full local receipts", () => {
  const hash = "abcdef0123456789".repeat(4);
  const receipt = { schema:"pkm.chat.context-plan/v1", inputBudget:456800, estimatedBefore:385406, estimatedAfter:7900,
    refinements:8, stopReason:"selected-subset", omittedIds:Array(100).fill(hash), unresolved:Array(100).fill(hash),
    toolSchemaHash:hash, manifest:Array.from({ length:128 }, () => ({ role:"system", hash, referenceIds:[hash], callIds:[] })),
    automaticKnowledge:{ inputBudget:8000, estimatedBefore:380000, estimatedAfter:7900, countingMethod:"utf8-byte-upper-bound" } };
  const reply = message("Private response", { budgetReceipts:Array.from({ length:30 }, (_, round) => ({
    round, status:"sent", countingMethod:"utf8-byte-estimate", consumed:{ estimatedInputTokens:7900 },
    contextPlan:receipt, selectedReferenceIds:Array(100).fill(hash),
    transport:{ inputTokens:2200, countingMethod:"vscode-countTokens-plus-overhead", messageHashes:Array(128).fill(hash) },
  })), retrieval:{ selectedCount:100, warning:"Private source path",
    candidates:Array.from({ length:100 }, () => ({ selected:true, kind:"script", label:hash, sourceRevision:hash, contentHash:hash })) },
    progress:{ status:"complete", steps:Array.from({ length:600 }, (_, at) => ({ at, label:"Preparing context", status:"complete" })) } });
  const summary = apiChatContextSummary(reply);
  assert.equal(summary.roundCount, 30);
  assert.equal(summary.rounds.length, 5);
  assert.equal(summary.omittedRounds, 25);
  assert.equal(summary.retrieval.selectedKinds.script, 100);
  assert.equal(summary.rounds[0].omittedReferenceCount, 100);
  assert(!JSON.stringify(summary).includes(hash));
  assert(!JSON.stringify(summary).includes("Private source path"));
  assert(Buffer.byteLength(JSON.stringify(summary)) < 3000);
  const diagnostics = apiChatDiagnostics({ id:"fixture", messages:Array(30).fill(reply) });
  assert.equal(diagnostics.attempts.length, 5);
  assert.equal(diagnostics.omittedAttempts, 25);
  assert.equal(diagnostics.attempts[0].progress.steps.length, 12);
  assert.equal(diagnostics.attempts[0].progress.omittedSteps, 588);
  assert(!JSON.stringify(diagnostics).includes(hash));
  assert(Buffer.byteLength(JSON.stringify(diagnostics)) < 25000);
  assert.equal(reply.budgetReceipts[0].contextPlan.manifest.length, 128);
  assert.equal(reply.budgetReceipts[0].contextPlan.manifest[0].hash, hash);
  assert.equal(reply.budgetReceipts.length, 30, "compaction must never rewrite stored evidence");
});

test("read-only diagnostic CLI accepts a Chat URL and returns counts without dumping stored evidence", t => {
  const { root, store, chat, file } = fixture(t);
  chat.messages = [message("Private user content", { role:"user" }), message("Private assistant content")];
  store.save(chat);
  const before = fs.readFileSync(file);
  const command = require("node:child_process").spawnSync(process.execPath, [
    path.join(__dirname, "../scripts/export-chat-diagnostics.js"), root, `pkm://chats/${store.namespace}/${chat.id}`,
  ], { encoding:"utf8" });
  assert.equal(command.status, 0, command.stderr);
  const diagnostics = JSON.parse(command.stdout);
  assert.equal(diagnostics.chatId, chat.id);
  assert.equal(diagnostics.attempts[0].context.roundCount, 0);
  assert(!command.stdout.includes("Private user content") && !command.stdout.includes("Private assistant content"));
  assert(fs.readFileSync(file).equals(before), "diagnostic reads must not recover or rewrite a Chat");
});

test("unchanged selected Chat refresh reuses validated history and detects another window's save", t => {
  const { directory, store, chat } = fixture(t);
  chat.messages = [message("x".repeat(2_000_000))];
  store.save(chat);
  const selected = store.load(chat.id, false);
  const original = fs.readFileSync;
  let segments = 0;
  fs.readFileSync = function (file, ...args) {
    if (String(file).endsWith(".bin")) segments++;
    return original.call(this, file, ...args);
  };
  try {
    assert.equal(store.reloadIfChanged(selected), selected);
    assert.equal(store.reloadIfChanged(selected), selected);
    assert.equal(segments, 0, "publishing unchanged state must not unpack and hash history again");
    const other = new ApiChatStore(directory, store.namespace);
    const updated = other.load(chat.id, false);
    updated.title = "Updated in another window";
    other.save(updated);
    const refreshed = store.reloadIfChanged(selected);
    assert.notEqual(refreshed, selected);
    assert.equal(refreshed.title, updated.title);
    assert(refreshed.revision > selected.revision);
    assert.equal(store.reloadIfChanged(refreshed), refreshed);
  } finally { fs.readFileSync = original; }
});

test("control observations reuse persisted history without trusting mutable streaming state", t => {
  const { directory, store, chat, file } = fixture(t);
  chat.messages = [message("x".repeat(2_000_000), { status: "streaming" })];
  chat.progress = { attemptId: randomUUID(), status: "running", model: "fixture", startedAt: Date.now(),
    ownerPid: process.pid, ownerHost: os.hostname(), steps: [] };
  store.save(chat);
  const observed = store.observe(chat);
  chat.messages[0].content = "Unsaved streaming output";
  chat.paused = true;
  assert.equal(observed.paused, undefined);
  assert.equal(observed.messages[0].content.length, 2_000_000);
  chat.paused = false;
  const read = fs.readFileSync;
  let segmentReads = 0, metadataReads = 0;
  fs.readFileSync = function (target, ...args) {
    if (String(target).endsWith(".bin")) segmentReads++;
    if (target === file) metadataReads++;
    return read.call(this, target, ...args);
  };
  try {
    for (let i = 0; i < 100; i++) {
      assert.equal(store.observe(chat), observed);
      store.assertRunnable(chat, chat.progress.attemptId);
    }
    assert.equal(segmentReads, 0, "unchanged lifecycle checks must not read or parse history segments");
    assert.equal(metadataReads, 0, "unchanged observations need only file-stamp validation");
  } finally { fs.readFileSync = read; }
  const other = new ApiChatStore(directory, store.namespace);
  const changed = other.load(chat.id, false);
  changed.permissionMode = "read-only";
  other.save(changed);
  assert.equal(store.observe(chat).permissionMode, "read-only");
  assert.throws(() => store.assertRunnable(chat, chat.progress.attemptId), /changed in another window/);
  fs.unlinkSync(file);
  assert.throws(() => store.observe(chat), /ENOENT/, "deletion must never return the cached snapshot");
});

test("warm control observations still enforce Trash and stopped Task authority", t => {
  const { directory, store, chat } = fixture(t);
  store.startTask(chat, "Control authority");
  store.observe(chat);
  store.assertRunnable(chat);
  const other = new ApiChatStore(directory, store.namespace);
  other.library.trash(chat.id);
  assert.throws(() => store.assertRunnable(chat), /Trash/);
  other.library.restore(chat.id);
  const file = path.join(directory, "agent-sessions", `${chat.sessionId}.json`);
  const session = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...session, status: "stopped" }));
  assert.throws(() => store.assertRunnable(chat), /stopped/);
  fs.writeFileSync(file, JSON.stringify({ ...session, nativeChat: { ...session.nativeChat, paused: true } }));
  assert.throws(() => store.assertRunnable(chat), /paused/);
});

test("queue fingerprints use committed segment references instead of serializing inflated history", t => {
  const { directory, store, chat } = fixture(t);
  chat.messages = [message("x".repeat(2_000_000), { status: "streaming" })];
  chat.progress = { attemptId: randomUUID(), status: "running", model: "fixture", startedAt: Date.now(),
    ownerPid: process.pid, ownerHost: os.hostname(), steps: [] };
  store.save(chat);
  const stringify = JSON.stringify;
  let fullHistorySerializations = 0;
  JSON.stringify = function (value, ...args) {
    if (value?.messages?.some?.(item => item.content?.length >= 2_000_000)) fullHistorySerializations++;
    return stringify.call(this, value, ...args);
  };
  try { store.load(chat.id, false); }
  finally { JSON.stringify = stringify; }
  assert.equal(fullHistorySerializations, 0, "loading a segmented Chat must not serialize its inflated messages");
  const other = new ApiChatStore(directory, store.namespace);
  const input = { id: randomUUID(), mode: "task", text: "Foreign queued input" };
  const foreign = other.load(chat.id, false);
  foreign.queuedInputs = [input];
  other.save(foreign);
  store.assertRunnable(chat, chat.progress.attemptId);
  assert.deepEqual(chat.queuedInputs, [input]);
  chat.messages[0].content += " more output";
  store.save(chat);
  assert.deepEqual(other.load(chat.id, false).queuedInputs, [input]);
  const changed = other.load(chat.id, false);
  changed.messages[0].content += " changed elsewhere";
  other.save(changed);
  assert.throws(() => store.assertRunnable(chat, chat.progress.attemptId), /changed in another window/,
    "history changes must not be mistaken for queue-only edits");
});

test("large legacy Chat migrates on save without a cumulative limit or lost evidence", t => {
  const { directory, store, chat, file } = fixture(t);
  chat.messages = Array.from({ length: 80 }, (_, index) => message(`Message ${index}`, {
    toolCalls: [{ id: randomUUID(), name: "recorded-tool", arguments: '{"fixture":true}', status: "complete", result: `${index}:` + "\u4e2d".repeat(24_000) }],
  }));
  fs.writeFileSync(file, JSON.stringify(chat));
  assert(fs.statSync(file).size > 5_000_000);
  const legacy = store.load(chat.id, false);
  assert.deepEqual(legacy.messages, chat.messages);
  store.save(legacy);
  const packed = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(packed.version, 2, "Older builds must reject this record rather than overwrite its external history");
  assert.equal(packed.messageHistory.messageCount, 80);
  assert.equal(packed.messages.length, 0);
  assert(fs.statSync(file).size < 30_000);
  assert.deepEqual(store.load(chat.id, false).messages, chat.messages);
  const files = fs.readdirSync(path.join(directory, "api-chat-history", chat.id));
  const before = files.map(name => ({ name, mtime: fs.statSync(path.join(directory, "api-chat-history", chat.id, name)).mtimeMs }));
  store.save(legacy);
  assert.deepEqual(files.map(name => ({ name, mtime: fs.statSync(path.join(directory, "api-chat-history", chat.id, name)).mtimeMs })), before);
  const stale = store.load(chat.id, false);
  legacy.messages.push(message("Continuation, no new Chat required"));
  store.save(legacy);
  assert.throws(() => store.save(stale), /changed in another window/);
  assert.equal(store.load(chat.id, false).messages.length, 81);
  assert.equal(store.list()[0].status, "completed");
});

test("a single large Unicode message spans bounded segments and round-trips exactly", t => {
  const { directory, store, chat } = fixture(t);
  chat.messages = [message("\u{1f680}".repeat(1_400_000))];
  store.save(chat);
  assert.deepEqual(store.load(chat.id, false).messages, chat.messages);
  for (const name of fs.readdirSync(path.join(directory, "api-chat-history", chat.id))) {
    assert(fs.statSync(path.join(directory, "api-chat-history", chat.id, name)).size <= 1024 * 1024);
  }
});

test("history pages load older evidence by identity without changing model context or stored history", t => {
  const { directory, store, chat, file } = fixture(t);
  chat.messages = Array.from({ length: 151 }, (_, index) => message(`${index}:` + "x".repeat(6000)));
  store.save(chat);
  const original = fs.readFileSync(file);
  const tail = chatHistoryPage(chat);
  assert.equal(tail.messages.length, 20); assert.equal(tail.start, 131); assert.equal(tail.total, 151);
  let page = tail; const recovered = [...tail.messages];
  while (page.start) {
    page = chatHistoryPage(chat, page.messages[0].id);
    assert(page.messages.length <= 20);
    recovered.unshift(...page.messages);
  }
  assert.deepEqual(recovered, chat.messages);
  const storage = new ChatHistoryStorage(directory);
  const packed = JSON.parse(original);
  assert.deepEqual(storage.messages(packed, 64, 84), chat.messages.slice(64, 84));
  assert(fs.readFileSync(file).equals(original));
  assert.throws(() => chatHistoryPage(chat, "stale-id"), /cursor is stale/);
});

test("segment corruption or missing segments is explicit and never returns shortened history", t => {
  const { directory, store, chat, file } = fixture(t);
  chat.messages = [message("x".repeat(1_100_000))]; store.save(chat);
  const packed = JSON.parse(fs.readFileSync(file, "utf8"));
  const index = path.join(directory, "api-chat-history", chat.id, `${packed.messageHistory.pages[0].digest}.bin`);
  const saved = fs.readFileSync(index);
  fs.writeFileSync(index, "tampered");
  assert.throws(() => store.load(chat.id, false), /integrity/);
  fs.writeFileSync(index, saved); fs.unlinkSync(index);
  assert.throws(() => store.load(chat.id, false), /ENOENT/);
});

test("failed segment writes preserve the previous committed revision", t => {
  const { store, chat, file } = fixture(t);
  const prior = fs.readFileSync(file);
  chat.messages = [message("x".repeat(800_000))];
  const rename = fs.renameSync;
  try {
    fs.renameSync = (from, to) => { if (to.endsWith(".bin")) throw new Error("fixture segment write failure"); return rename(from, to); };
    assert.throws(() => store.save(chat), /fixture segment write failure/);
  } finally { fs.renameSync = rename; }
  assert(fs.readFileSync(file).equals(prior));
  assert.equal(store.load(chat.id, false).messages.length, 0);
});

test("Task mirrors share segments and diagnostics resolve their exact snapshot after Chat changes", t => {
  const { root, directory, store, chat } = fixture(t);
  store.startTask(chat, "Large Task");
  chat.messages = [message("x".repeat(5_100_000), { error: "Local fixture failure", status: "failed" })];
  store.save(chat);
  const file = path.join(directory, "agent-sessions", `${chat.sessionId}.json`);
  const session = JSON.parse(fs.readFileSync(file, "utf8"));
  assert(fs.statSync(file).size < 30_000);
  assert(session.nativeChat.messageHistory);
  assert.throws(() => apiChatSessionDiagnostics(session, chat.sessionId), /owning state directory/);
  assert.equal(apiChatSessionDiagnostics(session, chat.sessionId, directory).attempts[0].outputCharacters, 5_100_000);
  const snapshot = createAgentSnapshot(root, chat.sessionId);
  const contents = readAgentSnapshotContents(root, snapshot.snapshot.snapshotId);
  assert.deepEqual(contents.session.nativeChat.messages, chat.messages);
  assert.equal(contents.session.nativeChat.messageHistory, undefined, "Snapshots must be self-contained rather than depending on mutable external storage");
  store.completeTask(chat);
  chat.messages.push(message("Next task evidence")); store.save(chat);
  const old = new ChatHistoryStorage(directory).unpack(session.nativeChat);
  assert.equal(old.messages.length, 1);
  assert.equal(old.messages[0].content.length, 5_100_000);
});

test("worker archives above 6 MB retain exact evidence after temporary Chat removal", t => {
  const { store, chat } = fixture(t);
  const receiptId = randomUUID();
  chat.messages = [message("x".repeat(6_100_000))];
  chat.workerActivity = { id: randomUUID(), managerChatId: randomUUID(), treeId: randomUUID(), receiptId, temporary: true, state: "completed" };
  store.save(chat);
  const record = { id: receiptId };
  store.archiveWorker(chat, record);
  assert.deepEqual(store.workerResult(receiptId).chat.messages, chat.messages);
  assert.throws(() => store.load(chat.id, false), /ENOENT/);
});

test("permanent deletion reclaims unowned segments but keeps completed Task evidence", t => {
  const { directory, store, chat } = fixture(t);
  chat.messages = [message("x".repeat(600_000))]; store.save(chat);
  store.trashChat(chat.id); store.deleteChat(chat.id);
  assert(!fs.existsSync(path.join(directory, "api-chat-history", chat.id)));
  const tasked = store.create(); store.startTask(tasked, "Retained Task");
  tasked.messages = [message("y".repeat(600_000))]; store.save(tasked);
  const sessionId = tasked.sessionId;
  store.completeTask(tasked); store.trashChat(tasked.id); store.deleteChat(tasked.id);
  const session = JSON.parse(fs.readFileSync(path.join(directory, "agent-sessions", `${sessionId}.json`)));
  assert.equal(apiChatSessionDiagnostics(session, sessionId, directory).attempts[0].outputCharacters, 600_000);
});

test("journal finalization after reopening preserves completed Task history", async t => {
  const { directory, store, chat } = fixture(t);
  store.startTask(chat, "Retained deletion evidence");
  chat.messages = [message("z".repeat(600_000))];
  store.save(chat);
  const sessionId = chat.sessionId;
  store.completeTask(chat);
  store.trashChat(chat.id);
  assert.equal((await store.prepareLibraryDeletion(chat.id)).retainedHistory, true);
  await store.libraryMutation("delete-prepared", chat.id);
  const reopened = new ApiChatStore(directory, store.namespace);
  assert.equal(reopened.pendingDeletionCleanups()[0].id, chat.id);
  await reopened.libraryMutation("finish-delete", chat.id);
  assert.deepEqual(reopened.pendingDeletionCleanups(), []);
  const session = JSON.parse(fs.readFileSync(path.join(directory, "agent-sessions", `${sessionId}.json`)));
  assert.equal(apiChatSessionDiagnostics(session, sessionId, directory).attempts[0].outputCharacters, 600_000);
});

test("journal finalization preserves a worker archive left before interrupted Chat removal", async t => {
  const { directory, store, chat, file } = fixture(t);
  const receiptId = randomUUID();
  chat.messages = [message("worker evidence ".repeat(50_000))];
  chat.workerActivity = { id:randomUUID(), managerChatId:randomUUID(), treeId:randomUUID(), receiptId, temporary:true, state:"completed" };
  store.save(chat);
  const unlink = fs.unlinkSync;
  fs.unlinkSync = function(target) {
    if (target === file) throw new Error("Injected archive removal interruption");
    return unlink.call(this, target);
  };
  try { assert.throws(() => store.archiveWorker(chat, { id:receiptId }), /archive removal interruption/); }
  finally { fs.unlinkSync = unlink; }
  store.trashChat(chat.id);
  assert.equal((await store.prepareLibraryDeletion(chat.id)).retainedHistory, true);
  await store.libraryMutation("delete-prepared", chat.id);
  const reopened = new ApiChatStore(directory, store.namespace);
  await reopened.libraryMutation("finish-delete", chat.id);
  assert.deepEqual(reopened.workerResult(receiptId).chat.messages, chat.messages);
  assert.deepEqual(reopened.pendingDeletionCleanups(), []);
});

test("controller publishes only a recent page and rejects cross-Chat or stale history requests", async t => {
  const { root, store, chat } = fixture(t);
  chat.messages = Array.from({ length: 151 }, (_, index) => message(`${index}:` + "x".repeat(40_000)));
  store.save(chat);
  const Module = require("node:module");
  const load = Module._load;
  let ApiChatView;
  try {
    Module._load = function(name, ...args) { return name === "vscode" ? { env: { language: "en" }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } } : load.call(this, name, ...args); };
    ({ ApiChatView } = require("../dist/chat/api-chat-view"));
  } finally { Module._load = load; }
  const posts = [];
  const { chatControllerRuntime } = require("./fixtures/chat-controller-runtime");
  const provider = new ApiChatView({ extensionPath: path.resolve(__dirname, ".."), workspaceState: { update: async () => {} } },
    undefined, undefined, undefined, chatControllerRuntime({}, { knowledgeRoot: () => root }));
  provider.store = store; provider.chat = chat; provider.chats.set(chat.id, chat);
  provider.view = { webview: { postMessage: post => { posts.push(post); return Promise.resolve(true); } } };
  provider.initialize = () => {};
  provider.dispatchOwnedInputs = () => {};
  provider.dispatchWorkerEvents = () => {};
  provider.settings = () => ({});
  provider.toolGroups = () => [{ tools: [] }];
  const automatic = new Map();
  provider.requestMessages(chat, "Check the latest dialogue", automatic);
  assert.equal(automatic.size, 8);
  assert([...automatic.values()].every(reference => reference.isCurrent()));
  const loadChat = store.load;
  let candidateReloads = 0;
  store.load = function (...args) { candidateReloads++; return loadChat.apply(this, args); };
  try {
    for (let round = 0; round < 3; round++) {
      assert([...automatic.values()].every(reference => reference.isCurrent()));
    }
    assert.equal(candidateReloads, 0, "actual context candidate checks must share the validated persisted history");
  } finally { store.load = loadChat; }
  provider.requestMessages = () => [];
  provider.workerOverview = () => ({ nodes: [] });
  provider.publish();
  const state = posts.at(-1);
  assert.equal(state.type, "state");
  assert(state.chat.messages.length <= 20);
  assert.equal(state.history.total, 151);
  assert(state.history.start > 0);
  assert.equal(chat.messages.length, 151);
  const read = fs.readFileSync;
  let repeatedSegmentReads = 0;
  fs.readFileSync = function (file, ...args) {
    if (String(file).endsWith(".bin")) repeatedSegmentReads++;
    return read.call(this, file, ...args);
  };
  try { provider.publish(); provider.publish(); }
  finally { fs.readFileSync = read; }
  assert.equal(repeatedSegmentReads, 0, "actual publish and abandoned-owner check must not unpack unchanged idle history");
  const before = state.chat.messages[0].id;
  await provider.handle({ type: "historyPage", chatId: chat.id, id: before });
  const older = posts.at(-1);
  assert.equal(older.type, "historyPage");
  assert.equal(older.beforeId, before);
  assert.deepEqual(older.messages, chat.messages.slice(older.start, state.history.start).map(message => message.role === "assistant"
    ? { ...message, creditUsage:{ source:"provider.copilot_usage.total_nano_aiu", status:"not-reported", reportedCalls:0, totalCalls:1 } }
    : message));
  await assert.rejects(provider.handle({ type: "historyPage", chatId: randomUUID(), id: before }), /selected Chat changed/);
  await assert.rejects(provider.handle({ type: "historyPage", chatId: chat.id, id: randomUUID() }), /cursor is stale/);
  assert.equal(store.load(chat.id, false).revision, chat.revision, "Browsing history must not persist or dispatch an inference");
  const deleted = store.create();
  store.trashChat(deleted.id);
  await store.prepareLibraryDeletion(deleted.id);
  await store.libraryMutation("delete-prepared", deleted.id);
  provider.publish();
  assert.deepEqual(posts.at(-1).library.deletionCleanups.map(item => item.id), [deleted.id]);
  store.trashChat(chat.id);
  provider.publish();
  assert.equal(posts.at(-1).chat, null);
  assert.deepEqual(posts.at(-1).library.deletionCleanups.map(item => item.id), [deleted.id]);
  await store.libraryMutation("finish-delete", deleted.id);
  provider.publish();
  assert.deepEqual(posts.at(-1).library.deletionCleanups, []);
});

test("image safety remains per message rather than imposing a cumulative history cutoff", t => {
  const { store, chat } = fixture(t);
  const image = { label: "fixture.png", mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5wAAAABJRU5ErkJggg==" };
  const count = Math.floor(2 * 1024 * 1024 / Buffer.from(image.dataBase64, "base64").length) + 1;
  chat.messages = Array.from({ length: count }, () => message("Historic image", { images: [image] }));
  assert.doesNotThrow(() => store.validateImages(chat));
  assert.throws(() => store.validateImages({ ...chat, messages: [message("Invalid image count", { images: [image, image, image] })] }), /At most two/);
  assert.throws(() => store.validateImages({ ...chat, messages: [message("Invalid image size", { images: [{ ...image, dataBase64: Buffer.alloc(512 * 1024 + 1).toString("base64") }] })] }), /512 KB/);
});

test("Chat listing reuses unchanged files and still reflects renames and deletes", t => {
  const { directory, store, chat } = fixture(t);
  chat.title = "First"; store.save(chat);
  const other = store.create(); other.title = "Other"; store.save(other);
  assert.deepEqual(store.list().map(item => item.title).sort(), ["First", "Other"]);
  const read = fs.readFileSync, reads = [];
  fs.readFileSync = function (file, ...args) { reads.push(String(file)); return read.call(this, file, ...args); };
  try {
    store.list(); store.list(true);
    assert.deepEqual(reads.filter(file => /api-chats.*\.json$/.test(file) && !file.endsWith("library.json")), [], "unchanged Chat files are not re-read");
  } finally { fs.readFileSync = read; }
  const renamed = store.load(chat.id, false); renamed.title = "Renamed with a much longer title"; store.save(renamed);
  assert(store.list().some(item => item.id === chat.id && item.title === "Renamed with a much longer title"));
  fs.rmSync(path.join(directory, "api-chats", store.namespace, `${other.id}.json`));
  assert.deepEqual(store.list().map(item => item.id), [chat.id]);
});
