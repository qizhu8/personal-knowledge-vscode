const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const { randomUUID, createHash } = require("node:crypto");
const path = require("node:path");
const Module = require("node:module");
const esbuild = require("esbuild");
const sources = new Map();

// Compile only current source in memory: never consume or rewrite the shared business artifact.
function source(name) {
  if (sources.has(name)) return sources.get(name);
  const filename = path.resolve(__dirname, "../src/chat", `${name}.ts`);
  const output = esbuild.buildSync({ entryPoints: [filename], bundle: true, write: false,
    platform: "node", format: "cjs", packages: "external", logLevel: "silent" }).outputFiles[0].text;
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = name => name === "vscode" ? {} : original(name);
  mod._compile(output, filename);
  sources.set(name, mod.exports);
  return mod.exports;
}
const { createDevelopmentTaskHarness, developmentTaskInputDigest,
  admitDevelopmentTaskChatInput, observeDevelopmentTaskChatSettlement, startDevelopmentTaskChild } = source("development-task-harness");
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const complete = { outcome: "complete", evidence: ["adapter settled"] };

// An interface fixture, not an alternative implementation of the source/ledger state machine.
function fixture() {
  let current = true, valid = true, failClaim = false, failSettle = false;
  const claims = [], settlements = [], reports = [], working = new Set();
  const ledger = {
    claim(command) {
      if (failClaim) throw Error("claim persistence failed");
      if (working.has(command.chatId)) throw Error("ledger chat already working across projects");
      working.add(command.chatId);
      const binding = { projectId: command.projectId, workItemId: command.workItemId,
        chatId: command.chatId, agentId: command.agentId, inputDigest: command.inputDigest,
        attemptId: `attempt-${claims.length}`, specificationDigest: "source-v1" };
      claims.push(binding);
      return binding;
    },
    assertAttempt(binding) {
      if (!valid || !working.has(binding.chatId)) throw Error("stale ledger input/specification");
    },
    settle(binding, result) {
      if (failSettle) throw Error("settlement persistence failed");
      settlements.push({ binding, result });
      working.delete(binding.chatId);
    },
  };
  const options = { ledger, assertCurrent() { if (!current) throw Error("Root/grants authority changed"); },
    report: error => reports.push(error) };
  return { ledger, options, harness: createDevelopmentTaskHarness(options), claims, settlements, reports,
    command: { projectId: "project", workItemId: "task", expectedRevision: 1, expectedVersion: 1,
      chatId: "chat", agentId: "manager", inputDigest: developmentTaskInputDigest("exact text") },
    stale: () => { valid = false; }, revoke: () => { current = false; },
    failClaim: () => { failClaim = true; }, failSettle: () => { failSettle = true; } };
}

test("private scope rejects before claim, foreign chat, copied binding and after actual settlement", async () => {
  const f = fixture();
  assert.throws(() => f.harness.assertChatExecution("chat"), /private/);
  let nested;
  const hold = deferred();
  const execution = f.harness.execute(f.command, binding => {
    assert.equal(f.claims.length, 1, "working claim precedes starter effects");
    f.harness.assertChatExecution("chat");
    assert.throws(() => f.harness.assertChatExecution("other"), /private/);
    nested = async () => { await hold.promise; f.harness.assertChatExecution("chat"); };
    const result = nested();
    return { result, settled: result.then(() => complete) };
  });
  assert.throws(() => f.harness.assertChatExecution(execution.binding.chatId), /private/);
  assert.throws(() => createDevelopmentTaskHarness(f.options).assertChatExecution("chat"), /private/);
  assert(Object.isFrozen(execution.binding));
  hold.resolve();
  await execution.result;
  assert.equal((await execution.settled).outcome, "complete");
  await assert.rejects(nested(), /private/);
});

for (const publicOutcome of ["resolved", "failed", "cancelled"]) test(`public result ${publicOutcome} never releases actual custody`, async () => {
  const f = fixture(), result = deferred(), actual = deferred(), work = deferred();
  let nested;
  const execution = f.harness.execute(f.command, () => {
    nested = work.promise.then(() => f.harness.assertChatExecution("chat"));
    return { result: result.promise, settled: actual.promise };
  });
  if (publicOutcome === "resolved") { result.resolve("answer"); assert.equal(await execution.result, "answer"); }
  else { result.reject(Error(publicOutcome)); await assert.rejects(execution.result, new RegExp(publicOutcome)); }
  assert.equal(f.settlements.length, 0);
  assert.throws(() => f.harness.execute(f.command, () => assert.fail("duplicate started")), /active/);
  work.resolve(); await nested;
  actual.resolve({ outcome: publicOutcome === "resolved" ? "complete" : publicOutcome === "cancelled" ? "cancelled" : "failed", evidence: [] });
  await execution.settled;
  assert.equal(f.settlements.length, 1);
  assert.equal(await execution.stoppedCheckpoint, undefined, "Public completion/cancellation is not stopped-checkpoint authority.");
});

test("private input admission binds exact text once, never a JSON grant", async () => {
  const f = fixture();
  const execution = f.harness.execute(f.command, () => {
    assert.throws(() => admitDevelopmentTaskChatInput(f.harness, "chat", "changed", "context-v1"), /input changed/);
    admitDevelopmentTaskChatInput(f.harness, "chat", "exact text", "context-v1");
    assert.throws(() => admitDevelopmentTaskChatInput(f.harness, "chat", "exact text", "context-v1"), /already admitted/);
    assert.throws(() => admitDevelopmentTaskChatInput({ assertChatExecution() {} }, "chat", "exact text", "context-v1"), /private input/);
    return { result: Promise.resolve(), settled: Promise.resolve(complete) };
  });
  await execution.settled;
});

test("fenced business admission still persists actual unknown under the exact bookkeeping owner", async () => {
  const f = fixture(), actual = deferred();
  let accepting = true, checkLate;
  const harness = createDevelopmentTaskHarness({ ...f.options,
    assertCurrent() { if (!accepting) throw Error("business admission fenced"); },
    assertSettlementCurrent: f.options.assertCurrent,
  });
  const execution = harness.execute(f.command, () => {
    checkLate = () => harness.assertChatExecution("chat");
    return { result: Promise.resolve("public reply"), settled: actual.promise };
  });
  accepting = false;
  assert.throws(checkLate, /business admission fenced/);
  actual.resolve({ outcome: "unknown", evidence: [], reason: "Authenticated terminal witness was lost." });
  assert.equal((await execution.settled).outcome, "unknown");
  assert.equal(f.settlements.length, 1);
  assert.equal(f.settlements[0].binding.attemptId, execution.binding.attemptId);
  assert.equal(f.settlements[0].result.outcome, "unknown");
  assert.throws(() => harness.execute(f.command, () => assert.fail("fenced effects started")), /business admission fenced/);
});

test("terminal bookkeeping cannot cross a retired owner even when business admission is already fenced", async () => {
  const f = fixture(), actual = deferred();
  const harness = createDevelopmentTaskHarness({ ...f.options, assertSettlementCurrent: f.options.assertCurrent });
  const execution = harness.execute(f.command, () => ({ result: Promise.resolve(), settled: actual.promise }));
  f.revoke();
  actual.resolve({ outcome: "unknown", evidence: [], reason: "Terminal witness lost." });
  assert.equal((await execution.settled).outcome, "unknown");
  assert.equal(f.settlements.length, 0);
  assert(f.reports.some(error => /authority changed/.test(error.message)));
});

test("actual HTTP child settlement outlives public cancellation and an early root settlement", async () => {
  const f = fixture(), actual = deferred();
  const execution = f.harness.execute(f.command, () => {
    admitDevelopmentTaskChatInput(f.harness, "chat", "exact text", "context-v1");
    observeDevelopmentTaskChatSettlement(f.harness, "chat", actual.promise);
    return { result: Promise.reject(Error("cancelled")), settled: Promise.resolve({ outcome: "cancelled", evidence: [] }) };
  });
  await assert.rejects(execution.result, /cancelled/);
  let released = false;
  void execution.settled.then(() => { released = true; });
  await tick();
  assert.equal(released, false);
  assert.equal(f.settlements.length, 0);
  actual.resolve({ status: "failed", error: Error("transport cancelled") });
  assert.equal((await execution.settled).outcome, "cancelled");
});

const childIdentity=(operationId="tool-one")=>({kind:"tool",operationId,inputDigest:"a".repeat(64),executionContextDigest:"context-v1"});

function stoppedHttpAttempt(f, { childSettlement = Promise.resolve(complete), rootOutcome = "cancelled" } = {}) {
  const { startNativeChatModelDispatch } = source("native-chat-model-dispatch");
  let consumed;
  const context = "b".repeat(64);
  const execution = f.harness.execute({ ...f.command, previousAttemptId: "untrusted-extra-field" }, () => {
    admitDevelopmentTaskChatInput(f.harness, "chat", "exact text", context);
    const model = startNativeChatModelDispatch({ provider: "openai-compatible" }, {
      endpoint: "https://synthetic.invalid/v1", model: "fixture", apiKey: "synthetic-only",
      messages: [{ role: "user", content: "exact text" }], signal: new AbortController().signal,
      timeoutMs: 30000, loopReviewClock: () => 0,
      tools: [{ name: "effect", description: "Actual tracked effect", parameters: {}, execute: async () => {
        const child = startDevelopmentTaskChild(f.harness, "chat", {
          ...childIdentity(), executionContextDigest: context,
        }, () => ({ result: Promise.resolve("actual tool result"), settled: childSettlement }));
        return child.result;
      } }],
      fetch: async () => new Response('data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"effect-1","type":"function","function":{"name":"effect","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } }),
      onContinuationBoundary: async state => state.nextRound ? "suspend" : "continue",
    }, () => {}, f.harness.stoppedCheckpointScope("chat"));
    consumed = f.harness.registerStoppedCheckpointProducer("chat", model.stoppedCheckpoint);
    observeDevelopmentTaskChatSettlement(f.harness, "chat", model.settled);
    const result = model.result.catch(async error => {
      if (!await consumed) throw error;
      return "stopped";
    });
    return { result, settled: result.then(() => ({ outcome: rootOutcome, evidence: ["Whole producer stopped"],
      reason: "Intentional stopped continuation" })) };
  });
  return { execution, consumed };
}

test("genuine stopped producer seals only after child drain and restores once into a linked new attempt", async () => {
  const f = fixture(), child = deferred(), commands = [];
  const claim = f.ledger.claim.bind(f.ledger);
  f.ledger.claim = command => { commands.push({ ...command }); return claim(command); };
  const { execution, consumed } = stoppedHttpAttempt(f, { childSettlement: child.promise });
  try {
    assert.equal(await execution.result, "stopped");
    const receipt = await consumed;
    assert.equal(receipt.continuation.nextRound, 1);
    assert.equal(commands[0].previousAttemptId, undefined, "Fresh execution strips an injected restore selector.");
    let sealed = false;
    void execution.stoppedCheckpoint.then(() => { sealed = true; });
    await tick();
    assert.equal(sealed, false);
    assert.equal(f.settlements.length, 0);
    child.resolve(complete);
    assert.equal((await execution.settled).outcome, "cancelled");
    const checkpoint = await execution.stoppedCheckpoint;
    assert(checkpoint);
    assert.throws(() => JSON.stringify(checkpoint), /nonpersisted/);
    for (const fake of [{ ...checkpoint }, new Proxy(checkpoint, {}), { binding: checkpoint.binding, receipt }])
      assert.throws(() => f.harness.restore(fake, f.command, () => assert.fail("copied seal started")), /original unused/);
    assert.throws(() => createDevelopmentTaskHarness(f.options).restore(checkpoint, f.command,
      () => assert.fail("foreign owner started")), /original unused/);
    assert.throws(() => f.harness.restore(checkpoint, { ...f.command, inputDigest: "changed" },
      () => assert.fail("changed input started")), /exact input/);
    checkpoint.receipt.continuation.messages.at(-1).content = "tampered inspection copy";
    const restored = f.harness.restore(checkpoint, f.command, (binding, original) => {
      assert.notEqual(binding.attemptId, execution.binding.attemptId);
      assert.equal(original.continuation.messages.at(-1).content, "actual tool result");
      admitDevelopmentTaskChatInput(f.harness, "chat", "exact text", "c".repeat(64));
      return { result: Promise.resolve("continued"), settled: Promise.resolve(complete) };
    });
    assert.equal(commands[1].previousAttemptId, execution.binding.attemptId);
    assert.equal(await restored.result, "continued");
    assert.equal((await restored.settled).outcome, "complete");
    assert.throws(() => f.harness.restore(checkpoint, f.command, () => assert.fail("replayed")), /unused/);
  } finally { child.resolve(complete); await execution.settled; }
});

test("unknown children, failed root cleanup and unpersisted cancellation cannot mint a stopped seal", async () => {
  for (const mode of ["unknown-child", "failed-root", "persist-failed", "retired-owner"]) {
    const f = fixture(), child = deferred();
    const { execution, consumed } = stoppedHttpAttempt(f, {
      childSettlement: child.promise, rootOutcome: mode === "failed-root" ? "failed" : "cancelled",
    });
    await execution.result;
    assert(await consumed);
    if (mode === "persist-failed") f.failSettle();
    if (mode === "retired-owner") f.revoke();
    child.resolve(mode === "unknown-child" ? { outcome: "unknown", evidence: [], reason: "Lost actual effect receipt" } : complete);
    await execution.settled;
    assert.equal(await execution.stoppedCheckpoint, undefined, mode);
  }
});

test("a stopped producer persists need-input without acceptance, then restores the same durable Work Item into a new linked attempt", async t => {
  const { DevelopmentTaskStore } = source("development-task-ledger");
  const directory = fs.mkdtempSync(path.join(__dirname, ".development-stopped-owner-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, "root"), owner = path.join(directory, "owner");
  fs.mkdirSync(root, { mode: 0o700 }); fs.mkdirSync(owner, { mode: 0o700 });
  const definition = { projectId: "project", workItemId: "task", kind: "task", dependencies: [],
    title: "Owner checkpoint", goal: "Continue the original work", acceptance: ["Independent verification"],
    specificationDigest: "source-v1" };
  const options = { root, directory: owner, assertCurrent() {},
    source: { list: () => [structuredClone(definition)], read: () => structuredClone(definition) } };
  const ledger = new DevelopmentTaskStore(options), errors = [];
  let state = ledger.enable("project", 0);
  state = ledger.register("project", "task", state.revision);
  state = ledger.transition({ projectId: "project", workItemId: "task", expectedRevision: state.revision,
    expectedVersion: state.items[0].version, status: "todo" });
  const harnessOptions = { ledger, assertCurrent() {}, report: error => errors.push(error) };
  const harness = createDevelopmentTaskHarness(harnessOptions);
  const command = { projectId: "project", workItemId: "task", expectedRevision: state.revision,
    expectedVersion: state.items[0].version, chatId: "chat", agentId: "worker",
    inputDigest: developmentTaskInputDigest("exact text") };
  const { execution } = stoppedHttpAttempt({ harness, command });
  await execution.result;
  assert.equal((await execution.settled).outcome, "cancelled");
  const checkpoint = await execution.stoppedCheckpoint;
  assert(checkpoint);
  state = new DevelopmentTaskStore(options).snapshot("project");
  assert.equal(state.items[0].status, "need-input");
  assert.equal(state.items[0].attempts[0].outcome, "cancelled");
  assert.throws(() => ledger.review({ ...command, expectedRevision: state.revision,
    expectedVersion: state.items[0].version, decision: "accept", evidence: ["Not goal completion"] }), /known complete/);
  assert.throws(() => createDevelopmentTaskHarness(harnessOptions).restore(checkpoint, command,
    () => assert.fail("Restart adopted private checkpoint authority")), /original unused/);
  const restored = harness.restore(checkpoint, { ...command, expectedRevision: state.revision,
    expectedVersion: state.items[0].version }, () => ({ result: Promise.resolve("continued"),
    settled: Promise.resolve({ outcome: "failed", evidence: ["Focused verification failed"], reason: "Goal still incomplete" }) }));
  await restored.settled;
  state = new DevelopmentTaskStore(options).snapshot("project");
  assert.equal(state.items[0].status, "failed");
  assert.equal(state.items[0].attempts[1].previousAttemptId, execution.binding.attemptId);
  assert.notEqual(state.items[0].attempts[1].binding.attemptId, execution.binding.attemptId);
  assert.equal(state.items[0].attempts[1].binding.workItemId, execution.binding.workItemId);
  assert.equal(state.items[0].review, undefined);
  assert.deepEqual(errors, []);
});

test("private tool custody is enrolled before effects and outlives public cancellation and root completion",async()=>{
  const f=fixture(),actual=deferred();
  let child;
  const execution=f.harness.execute(f.command,()=>{
    admitDevelopmentTaskChatInput(f.harness,"chat","exact text","context-v1");
    child=startDevelopmentTaskChild(f.harness,"chat",childIdentity(),capability=>{
      capability.assertCurrent();
      assert.equal(capability.binding.attemptId,f.claims[0].attemptId);
      return {result:Promise.reject(Error("public timeout")),settled:actual.promise};
    });
    return {result:Promise.resolve("model returned"),settled:Promise.resolve(complete)};
  });
  await assert.rejects(child.result,/public timeout/);
  let finished=false;void execution.settled.then(()=>{finished=true});
  await tick();assert.equal(finished,false);assert.equal(f.settlements.length,0);
  actual.resolve({outcome:"complete",evidence:["raw filesystem operation finished"]});
  const receipt=await execution.settled;
  assert.equal(receipt.outcome,"complete");
  assert.match(receipt.evidence.at(-1),/Actual child settlements \(1\): sha256:[a-f0-9]{64}/);
});

test("nested raw operations retain the parent lifetime, then revoke late inherited callbacks while the root is still running",async()=>{
  const f=fixture(),rootActual=deferred(),nestedActual=deferred(),late=deferred();
  let parent,nested,assertParent,assertNested,lateCallback;
  const execution=f.harness.execute(f.command,()=>{
    admitDevelopmentTaskChatInput(f.harness,"chat","exact text","context-v1");
    parent=startDevelopmentTaskChild(f.harness,"chat",childIdentity(),outer=>{
      assertParent=()=>outer.assertCurrent();
      nested=startDevelopmentTaskChild(f.harness,"chat",childIdentity("nested"),inner=>{
        assertNested=()=>inner.assertCurrent();
        return {result:Promise.resolve(),settled:nestedActual.promise};
      });
      lateCallback=late.promise.then(()=>f.harness.assertChatExecution("chat"));
      return {result:Promise.resolve(),settled:Promise.resolve(complete)};
    });
    return {result:Promise.resolve(),settled:rootActual.promise};
  });
  assert.throws(assertParent,/not current/);
  assert.throws(assertNested,/not current/);
  let parentDone=false;void parent.settled.then(()=>{parentDone=true});
  await tick();assert.equal(parentDone,false);
  nestedActual.resolve(complete);await nested.settled;await parent.settled;
  assert.equal(f.settlements.length,0,"root remains genuinely active independently");
  late.resolve();await assert.rejects(lateCallback,/Child execution/);
  rootActual.resolve(complete);await execution.settled;
});

test("child admission rejects changed contexts, repeated operations and JSON impostors before effects",async()=>{
  const f=fixture();
  assert.throws(()=>startDevelopmentTaskChild({assertChatExecution(){}},"chat",childIdentity(),()=>assert.fail("effect started")),/private raw/);
  assert.throws(()=>startDevelopmentTaskChild(f.harness,"chat",childIdentity(),()=>assert.fail("effect started")),/private/);
  const execution=f.harness.execute(f.command,()=>{
    assert.throws(()=>startDevelopmentTaskChild(f.harness,"chat",childIdentity(),()=>assert.fail("effect started")),/exact current/);
    admitDevelopmentTaskChatInput(f.harness,"chat","exact text","context-v1");
    assert.throws(()=>startDevelopmentTaskChild(f.harness,"chat",{...childIdentity(),executionContextDigest:"changed"},()=>assert.fail("effect started")),/exact current/);
    const child=startDevelopmentTaskChild(f.harness,"chat",childIdentity(),()=>({result:Promise.resolve(),settled:Promise.resolve(complete)}));
    assert.throws(()=>startDevelopmentTaskChild(f.harness,"chat",childIdentity(),()=>assert.fail("duplicate started")),/unique private/);
    return {result:child.result,settled:Promise.resolve(complete)};
  });
  await execution.settled;
});

test("unknown nested effects propagate to the immediate parent receipt as well as the root",async()=>{
  const f=fixture();
  let parent;
  const execution=f.harness.execute(f.command,()=>{
    admitDevelopmentTaskChatInput(f.harness,"chat","exact text","context-v1");
    parent=startDevelopmentTaskChild(f.harness,"chat",childIdentity(),()=>{
      startDevelopmentTaskChild(f.harness,"chat",childIdentity("nested"),()=>({
        result:Promise.resolve("public success"),
        settled:Promise.resolve({outcome:"unknown",evidence:[],reason:"Descendant receipt lost"}),
      }));
      return {result:Promise.resolve(),settled:Promise.resolve(complete)};
    });
    return {result:Promise.resolve(),settled:Promise.resolve(complete)};
  });
  assert.equal((await parent.settled).outcome,"unknown");
  assert.equal((await execution.settled).outcome,"unknown");
});

for(const outcome of ["failed","cancelled","unknown","rejected","throw"])
  test(`raw child ${outcome} cannot turn a successful model response into accepted execution`,async()=>{
    const f=fixture();
    const execution=f.harness.execute(f.command,()=>{
      admitDevelopmentTaskChatInput(f.harness,"chat","exact text","context-v1");
      startDevelopmentTaskChild(f.harness,"chat",childIdentity(),()=>{
        if(outcome==="throw")throw Error("spawn happened but receipt was lost");
        return {result:Promise.resolve("public success"),settled:outcome==="rejected"?Promise.reject(Error("raw settlement lost"))
          :Promise.resolve({outcome,evidence:["raw effect receipt"],reason:`raw effect ${outcome}`})};
      });
      return {result:Promise.resolve("model success"),settled:Promise.resolve(complete)};
    });
    const receipt=await execution.settled;
    assert.equal(receipt.outcome,["throw","rejected"].includes(outcome)?"unknown":outcome);
    assert.match(receipt.reason,/child/i);
    assert.equal(f.settlements.length,1);
    if(["throw","rejected"].includes(outcome))assert.equal(f.reports.length,1);
  });

test("a held public result is not execution authority after actual settlement", async () => {
  const f = fixture(), result = deferred(), actual = deferred(), late = deferred();
  let nested;
  const execution = f.harness.execute(f.command, () => {
    nested = late.promise.then(() => f.harness.assertChatExecution("chat"));
    return { result: result.promise, settled: actual.promise };
  });
  actual.resolve(complete); await execution.settled;
  late.resolve(); await assert.rejects(nested, /private/);
  result.resolve("delayed public answer");
  assert.equal(await execution.result, "delayed public answer");
});

for (const drift of ["stale", "revoke"]) test(`${drift} rejects nested authority and prevents late ledger writes`, async () => {
  const f = fixture(), actual = deferred(), resume = deferred();
  let nested;
  const execution = f.harness.execute(f.command, () => {
    nested = resume.promise.then(() => f.harness.assertChatExecution("chat"));
    return { result: Promise.resolve(), settled: actual.promise };
  });
  f[drift](); resume.resolve();
  await assert.rejects(nested, /stale|authority/);
  actual.resolve(complete);
  assert.equal((await execution.settled).outcome, "unknown");
  assert.equal(f.settlements.length, 0);
  assert.equal(f.reports.length, 1);
});

test("different harnesses cannot claim one active chat across projects", async () => {
  const f = fixture(), actual = deferred();
  const execution = f.harness.execute(f.command, () => ({ result: Promise.resolve(), settled: actual.promise }));
  const other = createDevelopmentTaskHarness(f.options);
  assert.throws(() => other.execute({ ...f.command, projectId: "other-project" }, () => assert.fail("started")), /across projects/);
  actual.resolve(complete); await execution.settled;
});

test("failed claim prevents starter; failed settlement reports and quarantines instead of clearing custody", async () => {
  const first = fixture(); first.failClaim();
  assert.throws(() => first.harness.execute(first.command, () => assert.fail("started")), /claim persistence/);
  assert.equal(first.reports.length, 1);
  const f = fixture(); f.failSettle();
  const execution = f.harness.execute(f.command, () => ({ result: Promise.resolve(), settled: Promise.resolve(complete) }));
  assert.equal((await execution.settled).outcome, "unknown");
  assert.equal(f.reports.length, 1);
  assert.throws(() => f.harness.execute(f.command, () => assert.fail("replayed")), /unreconciled/);
});

test("throwing starter and rejecting actual settlements persist unknown and never leak rejections", async () => {
  const unhandled = [];
  const listener = error => unhandled.push(error);
  process.on("unhandledRejection", listener);
  try {
    for (const mode of ["throw", "reject", "child-reject"]) {
      const f = fixture();
      const execution = f.harness.execute(f.command, () => {
        if (mode === "throw") throw Error("effects may have started");
        if (mode === "child-reject") {
          admitDevelopmentTaskChatInput(f.harness, "chat", "exact text", "context-v1");
          observeDevelopmentTaskChatSettlement(f.harness, "chat", Promise.reject(Error("child lost")));
        }
        return { result: Promise.reject(Error("public error")), settled: mode === "reject"
          ? Promise.reject(Error("actual lost")) : Promise.resolve(complete) };
      });
      assert.equal((await execution.settled).outcome, "unknown");
      assert.equal(f.settlements[0].result.outcome, "unknown");
      assert(f.reports.length);
    }
    await tick(); await tick();
    assert.deepEqual(unhandled, []);
  } finally { process.off("unhandledRejection", listener); }
});

test("actual source ApiChatView send refuses unbound enrollment before discovery; disabled follows legacy preflight", async () => {
  const { ApiChatView } = source("api-chat-view");
  const { chatControllerRuntime } = require("./fixtures/chat-controller-runtime");
  const f = fixture();
  const context = { subscriptions: [] };
  const runtime = chatControllerRuntime({}, { taskTree: f.harness });
  const backend = new ApiChatView(context, undefined, undefined, undefined, runtime);
  let discovered = 0, observed = 0;
  backend.setHostWriterObserver(work => { observed++; return work(); });
  backend.availableVscodeModels = async () => { discovered++; throw Error("must not discover"); };
  await assert.rejects(backend.sendObserved("exact text", { id: "chat" }), /private/);
  await assert.rejects(backend.agentControl("send", { chatId: "chat", prompt: "exact text" }), /private/);
  await assert.rejects(backend.send("exact text", { id: "chat" }), /private/);
  await assert.rejects(backend.sendBrowserChatTurn("root", "chat", "exact text", {}), /browser\/detached/);
  await assert.rejects(backend.agentControl("models", {}), /native discovery/);
  assert.equal(discovered, 0);
  assert.equal(observed, 0, "denied enrollment must not enter or poison the owner's writer observer");
  const execution = f.harness.execute(f.command, () => {
    const result = backend.sendObserved("exact text", { id: "chat", messages: [],
      queuedInputs: [{ id: "canonical", task: { status: "running" } }] });
    return { result, settled: result.then(() => complete, () => ({ outcome: "failed", evidence: [] })) };
  });
  await assert.rejects(execution.result, /Canonical Agent tasks require/);
  await execution.settled;
  await assert.rejects(backend.runMemoryModel({ id: "chat" }), /auxiliary Memory/);
  await assert.rejects(backend.wakeWorker("chat"), /worker continuation/);
  await assert.rejects(backend.executeRemoteTask(), /Portal\/remote/);
  assert.throws(() => backend.browserChatTurnTarget(), /browser\/detached/);
  assert.throws(() => backend.createCanonicalQueueController(), /canonical queue continuation/);
  let notifications = 0;
  context.extensionPath = path.resolve(__dirname, "..");
  runtime.dialogs = { showInformationMessage: async () => { notifications++; } };
  backend.notifyChat({ id: "chat", title: "Headless qualification" }, "bound-completion", "responseComplete");
  assert.equal(notifications, 0);
  assert.equal(backend.generationCallbacks.size, 0, "unsupported optional headless dialogs must not enroll a receipt");
  delete runtime.taskTree;
  backend.notifyChat({ id: "chat", title: "Headless qualification" }, "legacy-completion", "responseComplete");
  await tick();
  assert.equal(notifications, 1, "disabled legacy notification behavior is unchanged");
  const controller = new AbortController(); controller.abort();
  await assert.rejects(backend.sendObserved("exact text", { id: "chat" }, { signal: controller.signal }), /cancelled before dispatch/);
  for (const subscription of context.subscriptions) subscription.dispose();
});

test("real source HTTP flow: unbound refuses before inference, disabled and fresh privately bound sends work", async () => {
  const { ApiChatView } = source("api-chat-view");
  const { PluginLifecycleGate } = source("../runtime/plugin-lifecycle");
  const { chatControllerRuntime } = require("./fixtures/chat-controller-runtime");
  const directory = path.resolve(__dirname, `.development-task-harness-${randomUUID()}`);
  fs.mkdirSync(directory);
  let requests = 0;
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* Consume the local fixture request. */ }
    requests++;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0,
      delta: { role: "assistant", content: "HTTP_BOUND_REPLY" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const f = fixture();
  const config = { aiModel: "gpt-4o-mini", apiChatProvider: "openai-compatible",
    aiEndpoint: `http://127.0.0.1:${server.address().port}/v1`, apiChatCapabilityProfile: "legacy",
    apiChatActivityCreditLimit: -1,
    apiChatModelProfiles: [{ id: "gpt-4o-mini", model: "gpt-4o-mini", status: "active",
      contextWindow: 128000, maxOutputTokens: 4096 }] };
  const context = { extensionPath: path.resolve(__dirname, ".."), globalStorageUri: { fsPath: directory },
    subscriptions: [], workspaceState: { get: (_key, fallback) => fallback, update: async () => {} },
    globalState: { get: (_key, fallback) => fallback, update: async () => {} },
    secrets: { get: async () => "synthetic-local-only-key" } };
  const runtime = chatControllerRuntime({}, { taskTree: f.harness, knowledgeRoot: () => directory,
    storageNamespace: "0123456789abcdef", lifecycle: new PluginLifecycleGate(() => true),
    configuration: () => ({ get: (key, fallback) => config[key] ?? fallback }),
    nativeMcp: false, nativeToolsAvailable: false, builtinTools: () => [],
    dialogs: Object.fromEntries(["showWarningMessage", "showInformationMessage", "showErrorMessage"]
      .map(name => [name, async () => undefined])) });
  const backend = new ApiChatView(context, async () => [], undefined, undefined, runtime);
  try {
    const store = backend.openStore(false);
    const fresh = () => {
      const chat = store.create();
      Object.assign(chat, { includeHistory: false, permissionMode: "read-only", builtinTools: [], vscodeTools: [] });
      store.save(chat);
      return chat;
    };
    const disabledChat = fresh();
    await assert.rejects(backend.send("exact text", disabledChat), /private/);
    assert.equal(requests, 0);
    delete runtime.taskTree;
    await backend.send("exact text", disabledChat);
    assert.equal(disabledChat.messages.at(-1).status, "complete");
    assert.equal(disabledChat.messages.at(-1).content, "HTTP_BOUND_REPLY");
    assert.equal(requests, 1);
    runtime.taskTree = f.harness;
    const boundChat = fresh();
    const execution = f.harness.execute({ ...f.command, chatId: boundChat.id }, () => {
      const result = backend.send("exact text", boundChat);
      return { result, settled: result.then(() => ({ outcome: "complete", evidence: ["local HTTP response"] }),
        () => ({ outcome: "failed", evidence: [] })) };
    });
    await execution.result;
    assert.equal((await execution.settled).outcome, "complete");
    assert.equal(boundChat.messages.at(-1).content, "HTTP_BOUND_REPLY");
    assert.equal(requests, 2);
  } finally {
    backend.dispose();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("built portable business artifact accepts the exact separately loaded owner harness, never JSON bindings", {
  skip: !fs.existsSync(path.resolve(process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist"),
    "chat-runtime-plugin/controller.cjs")),
}, async () => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const ownerModule = require(path.join(dist, "chat/development-task-harness.js"));
  const { createPortableApiChat } = require(path.join(dist, "chat/portable-api-chat.js"));
  const directory = path.resolve(__dirname, `.development-task-harness-${randomUUID()}`);
  const storage = path.join(directory, "global");
  fs.mkdirSync(directory, { mode: 0o700 });
  fs.mkdirSync(storage, { mode: 0o700 });
  let requests = 0, controller;
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) {}
    requests++;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0,
      delta: { role: "assistant", content: "CROSS_ARTIFACT_REPLY" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const f = fixture();
  const harness = ownerModule.createDevelopmentTaskHarness(f.options);
  const config = { aiModel: "gpt-4o-mini", apiChatProvider: "openai-compatible",
    aiEndpoint: `http://127.0.0.1:${server.address().port}/v1`, apiChatCapabilityProfile: "legacy",
    apiChatActivityCreditLimit: -1,
    apiChatModelProfiles: [{ id: "gpt-4o-mini", model: "gpt-4o-mini", status: "active",
      contextWindow: 128000, maxOutputTokens: 4096 }] };
  try {
    const options = {
      runtimePlugin: { directory: path.join(dist, "chat-runtime-plugin") },
      context: { extensionPath: path.resolve(__dirname, ".."), globalStorageUri: { fsPath: storage },
        subscriptions: [], workspaceState: { get: (_key, fallback) => fallback, update: async () => {} },
        globalState: { get: (_key, fallback) => fallback, update: async () => {} },
        secrets: { get: async () => "synthetic-local-only-key" } },
      authorization: { root: directory, assertCurrent() {} }, taskTree: harness,
      workspacePaths: [directory], storageNamespace: "0123456789abcdef", isTrusted: () => true,
      configuration: () => ({ get: (key, fallback) => config[key] ?? fallback }),
      dialogs: Object.fromEntries(["showWarningMessage", "showInformationMessage", "showErrorMessage"]
        .map(name => [name, async () => undefined])),
      render() {}, retrieval: async () => [], builtinTools: () => [], initialBuiltinTools: [],
    };
    controller = createPortableApiChat(options);
    assert.equal(controller.runtimePlugin.id, "pkm.first-party.chat-runtime");
    const created = await controller.agentControl("create", { title: "Built boundary qualification" });
    const chat = controller.store.load(created.chatId, false);
    Object.assign(chat, { includeHistory: false, permissionMode: "read-only" });
    controller.store.save(chat);
    await assert.rejects(controller.agentControl("send", { chatId: chat.id, prompt: "exact text" }), /private/);
    assert.equal(requests, 0);
    const execution = harness.execute({ ...f.command, chatId: chat.id,
      inputDigest: ownerModule.developmentTaskInputDigest("exact text") }, () => {
      const result = controller.agentControl("send", { chatId: chat.id, prompt: "exact text" });
      return { result, settled: result.then(value => ({
        outcome: value.reply?.status === "complete" ? "complete" : "unknown", evidence: [],
      }), () => ({ outcome: "unknown", evidence: [] })) };
    });
    assert.equal((await execution.result).reply.content, "CROSS_ARTIFACT_REPLY");
    assert.equal((await execution.settled).outcome, "complete");
    assert.equal(requests, 1);
    assert.equal(f.settlements.length, 1);
    assert.equal(f.reports.length, 0);
    await assert.rejects(controller.agentControl("send", { chatId: chat.id, prompt: "exact text",
      binding: JSON.parse(JSON.stringify(execution.binding)) }), /private/);
    assert.equal(requests, 1);
    const oldPlugin = path.join(directory, "old-runtime"), oldStorage = path.join(directory, "old-global");
    fs.cpSync(path.join(dist, "chat-runtime-plugin"), oldPlugin, { recursive: true });
    fs.chmodSync(oldPlugin, 0o700);
    fs.chmodSync(path.join(oldPlugin, "ui"), 0o700);
    fs.mkdirSync(oldStorage, { mode: 0o700 });
    const entry = path.join(oldPlugin, "controller.cjs"), manifestPath = path.join(oldPlugin, "manifest.json");
    fs.appendFileSync(entry, "\nmodule.exports = { ...module.exports, developmentTaskProtocol: undefined };\n");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.files["controller.cjs"] = createHash("sha256").update(fs.readFileSync(entry)).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const sourceFactory = source("portable-api-chat").createPortableApiChat;
    const oldOptions = { ...options, runtimePlugin: { directory: oldPlugin },
      context: { ...options.context, globalStorageUri: { fsPath: oldStorage } } };
    assert.throws(() => sourceFactory(oldOptions), /development task execution in this older runtime artifact/);
    const disabledOld = sourceFactory({ ...oldOptions, taskTree: undefined });
    disabledOld.dispose();
  } finally {
    controller?.dispose();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
