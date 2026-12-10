"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict"), { test } = require("node:test");
const { fork } = require("node:child_process"), ts = require("typescript");

const sourceRoot = path.resolve(__dirname, "../src"), modules = new Map();
function load(filename) {
  filename = path.resolve(filename);
  if (modules.has(filename)) return modules.get(filename).exports;
  const module = { exports: {} }; modules.set(filename, module);
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  new Function("require", "module", "exports", output.outputText)(name =>
    name.startsWith(".") ? load(path.resolve(path.dirname(filename), `${name}.ts`)) : require(name), module, module.exports);
  return module.exports;
}
const { DevelopmentTaskStore } = load(path.join(sourceRoot, "chat/development-task-ledger.ts"));

function definition(workItemId, overrides = {}) {
  return { projectId: "project", workItemId, kind: "task", dependencies: [], title: workItemId,
    goal: `Implement ${workItemId}`, acceptance: ["Focused tests pass"], specificationDigest: `spec-${workItemId}-v1`, ...overrides };
}
function makeSource(definitions) {
  return {
    list(projectId) { return structuredClone(definitions.filter(value => value.projectId === projectId)); },
    read(projectId, workItemId) {
      const value = definitions.find(value => value.projectId === projectId && value.workItemId === workItemId);
      if (!value) throw new Error("Missing authoritative source item");
      return structuredClone(value);
    },
  };
}
function fixture(t, definitions = [definition("task")]) {
  const base = path.resolve(".migration-test-work", `development-ledger-${crypto.randomUUID()}`);
  const root = path.join(base, "root"), directory = path.join(base, "owner");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 }); fs.mkdirSync(directory, { mode: 0o700 });
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  let current = true;
  const options = { root, directory, source: makeSource(definitions),
    assertCurrent() { if (!current) throw new Error("Owner revoked"); } };
  const store = new DevelopmentTaskStore(options);
  const snapshot = (projectId = "project") => store.snapshot(projectId);
  const version = (workItemId = "task", projectId = "project") => {
    const state = snapshot(projectId);
    return { projectId, workItemId, expectedRevision: state.revision,
      expectedVersion: state.items.find(value => value.workItemId === workItemId).version };
  };
  const register = (workItemId = "task", projectId = "project") =>
    store.register(projectId, workItemId, snapshot(projectId).revision);
  const transition = (status, workItemId = "task", reason, projectId = "project") =>
    store.transition({ ...version(workItemId, projectId), status, ...(reason === undefined ? {} : { reason }) });
  const enable = (projectId = "project") => store.enable(projectId, snapshot(projectId).revision);
  const claim = (workItemId = "task", chatId = crypto.randomUUID(), projectId = "project") =>
    store.claim({ ...version(workItemId, projectId), chatId, agentId: "worker", inputDigest: "input-digest" });
  const ready = (workItemId = "task", projectId = "project") => {
    if (!snapshot(projectId).enabled) enable(projectId);
    register(workItemId, projectId); transition("todo", workItemId, undefined, projectId);
  };
  const complete = (workItemId = "task", projectId = "project") => {
    const binding = claim(workItemId, crypto.randomUUID(), projectId);
    store.settle(binding, { outcome: "complete", evidence: ["Worker command and result"] });
    store.review({ ...version(workItemId, projectId), decision: "accept", evidence: ["Reviewer reran the focused tests"] });
    return binding;
  };
  return { base, root, directory, definitions, options, store, snapshot, version, register, transition, enable, claim, ready, complete,
    revoke() { current = false; }, filename: path.join(directory, "development-task-ledger/state.json") };
}

if (process.argv[2] === "claim-worker") {
  const config = JSON.parse(process.env.DEVELOPMENT_LEDGER_FIXTURE);
  const store = new DevelopmentTaskStore({ ...config.options, source: makeSource(config.definitions), assertCurrent() {} });
  process.on("message", () => {
    try { process.send({ binding: store.claim(config.command) }); }
    catch (error) { process.send({ error: error.message }); }
    process.disconnect();
  });
  process.send({ ready: true });
} else {
  test("absent project is explicitly disabled, opt-in and registration are revision fenced", t => {
    const f = fixture(t);
    assert.deepEqual(f.snapshot(), { schema: "pkm.development-task-ledger/v1", projectId: "project",
      revision: 0, enabled: false, items: [], events: [] });
    assert.equal(fs.existsSync(f.filename), false);
    assert.equal(f.store.hasEnabledProjects(), false);
    f.register();
    assert.equal(f.snapshot().items[0].status, "planning");
    f.transition("todo");
    assert.throws(() => f.claim(), /not enabled/);
    assert.throws(() => f.store.enable("project", 0), /revision conflict/);
    f.enable(); assert.equal(f.snapshot().enabled, true);
    assert.equal(new DevelopmentTaskStore(f.options).hasEnabledProjects(), true);
    assert.throws(() => f.enable(), /duplicate enable/);
    assert.throws(() => f.register(), /duplicate/);
    assert.equal(f.snapshot().revision, 3);
  });

  test("claims are exact CAS, durable before return, and pending across stores and restart", t => {
    const f = fixture(t); f.ready();
    const command = { ...f.version(), chatId: "chat", agentId: "worker", inputDigest: "input" };
    const other = new DevelopmentTaskStore(f.options);
    const binding = f.store.claim(command);
    assert.throws(() => other.claim(command), /revision conflict/);
    const staleVersion = { ...command, expectedRevision: f.snapshot().revision };
    assert.throws(() => other.claim(staleVersion), /version conflict/);
    other.assertAttempt(binding);
    const restored = new DevelopmentTaskStore(f.options);
    restored.assertAttempt(binding);
    assert.equal(restored.snapshot("project").items[0].status, "working");
    assert.throws(() => f.transition("todo"), /unresolved/);
    for (const key of ["projectId", "workItemId", "attemptId", "chatId", "agentId", "specificationDigest", "inputDigest"]) {
      const changed = { ...binding, [key]: key === "attemptId" ? crypto.randomUUID() : `other-${binding[key]}` };
      assert.throws(() => restored.assertAttempt(changed));
      assert.throws(() => restored.settle(changed, { outcome: "failed", reason: "Wrong binding", evidence: [] }));
    }
    assert.equal(f.snapshot().items[0].attempts.length, 1);
  });

  test("linked restore atomically claims a new attempt without changing or accepting the stopped attempt", t => {
    const f = fixture(t); f.ready();
    const previous = f.claim("task", "chat");
    f.store.settle(previous, { outcome: "cancelled", evidence: ["Producer stopped and children drained"],
      reason: "Stopped at an owner-verified continuation boundary" });
    const command = { ...f.version(), chatId: previous.chatId, agentId: previous.agentId,
      inputDigest: previous.inputDigest, previousAttemptId: previous.attemptId };
    const restored = f.store.claim(command);
    assert.notEqual(restored.attemptId, previous.attemptId);
    const snapshot = new DevelopmentTaskStore(f.options).snapshot("project");
    assert.equal(snapshot.items[0].status, "working");
    assert.equal(snapshot.items[0].attempts[0].outcome, "cancelled");
    assert.equal(snapshot.items[0].attempts[1].previousAttemptId, previous.attemptId);
    assert.equal(snapshot.items[0].review, undefined);
    assert.throws(() => f.store.claim(command), /revision conflict/);
    assert.throws(() => f.store.assertAttempt(previous), /not current and open/);
  });

  test("linked restore rejects unknown, noncancelled, stale and changed source/input bindings", t => {
    for (const outcome of [undefined, "unknown", "failed", "complete", "cancelled"]) {
      const f = fixture(t); f.ready();
      const previous = f.claim("task", "chat");
      if (outcome) f.store.settle(previous, { outcome, evidence: ["Actual settlement"], reason: "Actual producer outcome" });
      const command = { ...f.version(), chatId: previous.chatId, agentId: previous.agentId,
        inputDigest: previous.inputDigest, previousAttemptId: previous.attemptId };
      if (outcome !== "cancelled") {
        assert.throws(() => f.store.claim(command), /linked restore/);
      } else {
        for (const key of ["previousAttemptId", "chatId", "agentId", "inputDigest"])
          assert.throws(() => f.store.claim({ ...command, [key]: "other" }), /linked restore/);
        f.definitions[0].specificationDigest = "changed-specification";
        assert.throws(() => f.store.claim(command), /drift/);
      }
      assert.equal(f.snapshot().items[0].attempts.length, 1);
    }
  });

  test("activation cannot migrate around an unresolved attempt in another project",t=>{
    for(const outcome of [undefined,"unknown"]){
      const f=fixture(t,[definition("task"),definition("other",{projectId:"another-project"})]);
      f.ready();
      const binding=f.claim();
      if(outcome)f.store.settle(binding,{outcome,evidence:[],reason:"Actual effects unconfirmed"});
      const restored=new DevelopmentTaskStore(f.options);
      assert.throws(()=>restored.enable("another-project",0),/unresolved attempt blocks/);
      assert.equal(restored.snapshot("another-project").enabled,false);
      assert.equal(restored.snapshot("project").items[0].attempts[0].binding.attemptId,binding.attemptId);
    }
  });

  test("known complete requires independent review; rejected work explicitly replans without history loss", t => {
    const f = fixture(t); f.ready();
    const binding = f.claim(), working = f.snapshot();
    assert.throws(() => f.store.review({ ...f.version(), decision: "accept", evidence: ["Review"] }), /review/);
    assert.throws(() => f.store.settle(binding, { outcome: "complete", evidence: [] }), /evidence/);
    f.store.settle(binding, { outcome: "complete", evidence: ["Worker test"] });
    assert.equal(f.snapshot().items[0].status, "need-input");
    assert.throws(() => f.transition("todo"), /text/);
    assert.throws(() => f.store.review({ ...f.version(), decision: "accept", evidence: ["Worker test"] }), /independent/);
    f.store.review({ ...f.version(), decision: "reject", evidence: ["Independent failure reproduction"] });
    assert.equal(f.snapshot().items[0].status, "failed");
    assert.throws(() => f.transition("todo"), /text/);
    f.transition("planning", "task", "Repair the observed failure");
    f.transition("todo");
    const next = f.claim();
    assert.notEqual(next.attemptId, binding.attemptId);
    f.store.settle(next, { outcome: "complete", evidence: ["Corrected worker test"] });
    f.store.review({ ...f.version(), decision: "accept", evidence: ["Independent rerun"] });
    const done = f.snapshot();
    assert.equal(done.items[0].status, "done");
    assert.equal(done.items[0].review.scope, "attempt");
    assert.equal(done.items[0].attempts.length, 2);
    assert.deepEqual(done.events.slice(0, working.events.length), working.events);
    assert.deepEqual(done.items[0].attempts[0].binding, binding);
    assert.throws(() => f.transition("todo"), /text/);
    f.definitions[0].specificationDigest = "accepted-spec-revised";
    f.transition("planning", "task", "Explicitly invalidate prior acceptance for the changed specification");
    const replanned = f.snapshot();
    assert.equal(replanned.items[0].specificationDigest, "accepted-spec-revised");
    assert.equal(replanned.items[0].review, undefined);
    assert.deepEqual(replanned.items[0].attempts, done.items[0].attempts);
    assert.deepEqual(replanned.events.slice(0, done.events.length), done.events);
  });

  test("unknown never releases item or Chat, even after restart or source refresh", t => {
    const f = fixture(t, [definition("task"), definition("other")]); f.ready(); f.ready("other");
    const binding = f.claim("task", "uncertain-chat");
    assert.throws(() => f.store.settle(binding, { outcome: "unknown", evidence: [] }), /text/);
    f.store.settle(binding, { outcome: "unknown", evidence: ["Transport lost"], reason: "Outcome cannot be proven" });
    const restarted = new DevelopmentTaskStore(f.options);
    assert.equal(restarted.snapshot("project").items[0].status, "blocked");
    assert.throws(() => restarted.assertAttempt(binding), /not current and open/);
    assert.throws(() => f.transition("todo", "task", "Time passed"), /unresolved/);
    assert.throws(() => f.transition("ignored", "task", "Discard"), /unresolved/);
    assert.throws(() => f.claim("other", "uncertain-chat"), /Chat already/);
    f.definitions[0].specificationDigest = "revised";
    assert.throws(() => f.transition("planning", "task", "New source"), /unresolved/);
    assert.equal(f.snapshot().items[0].attempts[0].outcome, "unknown");
  });

  test("settlement deduplicates only exact latest payload and refuses stale/conflicting events", t => {
    const f = fixture(t); f.ready();
    const binding = f.claim();
    const result = { outcome: "failed", reason: "Compiler failed", evidence: ["Error output"] };
    f.store.settle(binding, result);
    const settled = f.snapshot();
    assert.deepEqual(f.store.settle({ ...binding }, structuredClone(result)), settled);
    for (const changed of [{ ...result, outcome: "complete" }, { ...result, evidence: ["Different"] }, { ...result, reason: "Other" }])
      assert.throws(() => f.store.settle(binding, changed), /conflicting/);
    f.transition("todo", "task", "Retry repaired input");
    const next = f.claim();
    assert.throws(() => f.store.settle(binding, result), /stale/);
    f.store.settle(next, { outcome: "cancelled", evidence: [], reason: "Owner explicitly cancelled" });
    assert.equal(f.snapshot().items[0].status, "need-input");
    f.transition("todo");
  });

  test("source drift denies claims, active attempts and reviews; only explicit safe refresh adopts it", t => {
    const f = fixture(t); f.ready();
    f.definitions[0].specificationDigest = "spec-v2";
    assert.equal(f.snapshot().items[0].specificationDigest, "spec-task-v1");
    assert.throws(() => f.claim(), /drift/);
    assert.throws(() => f.transition("blocked", "task", "Changed source"), /refresh|replanning/);
    f.transition("planning");
    f.transition("todo");
    const binding = f.claim();
    f.definitions[0].specificationDigest = "spec-v3";
    assert.throws(() => f.store.assertAttempt(binding), /drift/);
    assert.throws(() => f.store.settle(binding, { outcome: "complete", evidence: ["Test"] }), /drift/);
    assert.throws(() => f.transition("todo"), /unresolved/);
    f.definitions[0].specificationDigest = "spec-v2";
    f.store.settle(binding, { outcome: "complete", evidence: ["Test"] });
    f.definitions[0].specificationDigest = "spec-v3";
    assert.throws(() => f.store.review({ ...f.version(), decision: "accept", evidence: ["Review"] }), /drift/);
    assert.throws(() => f.transition("planning"), /text/);
    f.transition("planning", "task", "Supersede the old known completion without accepting it");
    assert.equal(f.snapshot().items[0].specificationDigest, "spec-v3");
    assert.equal(f.snapshot().items[0].attempts[0].outcome, "complete");
    assert.throws(() => f.store.settle(binding, { outcome: "complete", evidence: ["Test"] }), /stale/);
  });

  test("parent registration, closed-world leaf gating and explicit aggregate review never infer completion", t => {
    const f = fixture(t, [
      definition("parent", { kind: "feature" }), definition("child", { parentId: "parent" }),
      definition("omitted", { parentId: "parent" }),
    ]);
    f.enable();
    assert.throws(() => f.register("child"), /not registered/);
    f.register("parent"); f.transition("todo", "parent");
    assert.throws(() => f.claim("parent"), /leaves/);
    f.ready("child"); const childBinding = f.complete("child");
    assert.equal(f.snapshot().items[0].status, "todo");
    assert.throws(() => f.store.review({ ...f.version("parent"), decision: "accept", evidence: ["Aggregate review"] }), /not registered/);
    f.register("omitted");
    assert.throws(() => f.transition("ignored", "omitted"), /text/);
    f.transition("ignored", "omitted", "Out of scope with owner approval");
    f.store.review({ ...f.version("parent"), decision: "accept", evidence: ["Reviewed full child and ignored scope"] });
    const parent = f.snapshot().items[0];
    assert.equal(parent.status, "done");
    assert.deepEqual(parent.attempts, []);
    assert.equal(parent.review.scope, "aggregate");
    assert.equal(parent.review.attemptId, undefined);
    const accepted = f.snapshot();
    assert.deepEqual(f.store.settle(childBinding, { outcome: "complete", evidence: ["Worker command and result"] }), accepted);
  });

  test("aggregate closure includes ignored descendants, all nested children, and live source drift", t => {
    const f = fixture(t, [
      definition("root", { kind: "direction" }), definition("branch", { kind: "feature", parentId: "root" }),
      definition("leaf", { parentId: "branch" }),
    ]);
    f.enable(); f.register("root"); f.register("branch");
    f.transition("ignored", "branch", "Explicit branch exclusion");
    assert.throws(() => f.store.review({ ...f.version("root"), decision: "accept", evidence: ["Review"] }), /not registered/);
    f.transition("planning", "branch", "Reopen excluded branch"); f.register("leaf");
    f.transition("ignored", "leaf", "Explicit leaf exclusion");
    f.transition("ignored", "branch", "Explicit branch exclusion");
    f.definitions[2].specificationDigest = "changed-leaf";
    assert.throws(() => f.store.review({ ...f.version("root"), decision: "accept", evidence: ["Review"] }), /current/);
    f.definitions[2].specificationDigest = "spec-leaf-v1";
    f.store.review({ ...f.version("root"), decision: "reject", evidence: ["Independent aggregate rejection"] });
    assert.equal(f.snapshot().items[0].status, "failed");
  });

  test("dependencies can register late but must be current reviewed completion before dispatch", t => {
    const f = fixture(t, [definition("task", { dependencies: ["dep"] }), definition("dep")]);
    f.ready();
    assert.throws(() => f.claim(), /not registered/);
    f.ready("dep");
    const depBinding = f.claim("dep");
    f.store.settle(depBinding, { outcome: "complete", evidence: ["Worker completion"] });
    assert.throws(() => f.claim(), /accepted completion/);
    f.store.review({ ...f.version("dep"), decision: "accept", evidence: ["Independent dependency review"] });
    f.definitions[1].specificationDigest = "changed-dependency";
    assert.throws(() => f.claim(), /accepted completion/);
    f.definitions[1].specificationDigest = "spec-dep-v1";
    f.store.assertAttempt(f.claim());
  });

  test("accepted aggregate dependency revalidates every ignored descendant rather than trusting old counts", t => {
    const f = fixture(t, [
      definition("aggregate", { kind: "feature" }), definition("branch", { kind: "feature", parentId: "aggregate" }),
      definition("nested", { parentId: "branch" }), definition("task", { dependencies: ["aggregate"] }),
    ]);
    f.enable(); f.register("aggregate"); f.register("branch"); f.register("nested");
    f.transition("ignored", "nested", "Nested scope excluded"); f.transition("ignored", "branch", "Branch excluded");
    f.store.review({ ...f.version("aggregate"), decision: "accept", evidence: ["Independent aggregate scope review"] });
    f.ready();
    f.definitions[2].specificationDigest = "nested-spec-v2";
    assert.throws(() => f.claim(), /current accepted completion/);
    f.definitions[2].specificationDigest = "spec-nested-v1";
    f.store.assertAttempt(f.claim());
  });

  test("current registered parent chain fences children and cannot abandon an unresolved descendant", t => {
    const f = fixture(t, [definition("parent", { kind: "feature" }), definition("task", { parentId: "parent" })]);
    f.enable(); f.register("parent"); f.ready();
    f.definitions[0].specificationDigest = "parent-v2";
    assert.throws(() => f.claim(), /drift/);
    f.transition("planning", "parent"); f.transition("todo", "task");
    const binding = f.claim();
    assert.throws(() => f.transition("ignored", "parent", "Abandon"), /descendant/);
    f.store.settle(binding, { outcome: "unknown", evidence: [], reason: "Lost outcome" });
    assert.throws(() => f.transition("planning", "parent"), /descendant/);
  });

  test("complete source graph validation rejects cycles, missing prerequisites and dishonest census", t => {
    const cases = [
      [definition("task", { dependencies: ["task"] })],
      [definition("task", { parentId: "task" })],
      [definition("task", { dependencies: ["missing"] })],
      [definition("task", { dependencies: ["b"] }), definition("b", { dependencies: ["task"] })],
      [definition("task", { parentId: "b" }), definition("b", { parentId: "task" })],
      [definition("task", { dependencies: ["b"] }), definition("b", { parentId: "task" })],
    ];
    for (const definitions of cases) {
      const f = fixture(t, definitions);
      assert.throws(() => f.register(), /self|cycle|missing/);
      assert.equal(f.snapshot().revision, 0);
    }
    const f = fixture(t);
    f.options.source.list = () => [definition("task"), definition("task")];
    assert.throws(() => f.register(), /duplicate/);
    f.options.source.list = () => [definition("task", { goal: "Not what read returned" })];
    assert.throws(() => f.register(), /inconsistent/);
    let active = false;
    f.options.source.withCensus = (projectId, action) => {
      assert.equal(projectId, "project");
      active = true;
      try { return action(); } finally { active = false; }
    };
    const read = f.options.source.read;
    f.options.source.read = (...args) => { assert.equal(active, true); return read(...args); };
    assert.throws(() => f.register(), /inconsistent/,
      "coherent census capability must not bypass dishonest list/read refusal");
    f.options.source.list = () => [definition("task"), definition("task")];
    assert.throws(() => f.register(), /duplicate/);
    f.options.source.list = () => [];
    assert.throws(() => f.register(), /missing/);
    assert.equal(f.snapshot().revision, 0);
    assert.equal(fs.existsSync(f.filename), false);
    assert.equal(active, false, "refusal releases operation scope");
  });

  test("bounded exact source identities, acceptance and metadata are validated without writes", t => {
    for (const overrides of [
      { kind: "other" }, { acceptance: [] }, { acceptance: [" "] }, { goal: "" }, { specificationDigest: "" },
      { dependencies: ["dep", "dep"] }, { workItemId: "../escape" }, { projectId: "wrong-project" },
    ]) {
      const f = fixture(t, [definition("task", overrides)]);
      assert.throws(() => f.register());
      assert.equal(f.snapshot().revision, 0);
    }
    const f = fixture(t);
    for (const invalid of ["../project", "", "a".repeat(81), "a.b"]) {
      assert.throws(() => f.store.snapshot(invalid), /ID/);
      assert.throws(() => f.store.register("project", invalid, 0), /ID/);
    }
    f.options.source.list = undefined;
    assert.throws(() => f.register(), /complete source census/);
  });

  test("project state is scoped, but Chat reservations are global to the root owner store", t => {
    const f = fixture(t, [definition("task"), definition("task", { projectId: "second" })]);
    f.ready(); f.ready("task", "second");
    const binding = f.claim("task", "shared-chat");
    assert.throws(() => f.claim("task", "shared-chat", "second"), /Chat already/);
    const other = f.claim("task", "different-chat", "second");
    assert.equal(f.snapshot("second").items[0].attempts[0].binding.projectId, "second");
    assert.equal(f.snapshot().items[0].attempts[0].binding.projectId, "project");
    f.store.settle(binding, { outcome: "cancelled", reason: "Owner cancellation", evidence: [] });
    f.store.assertAttempt(other);
    assert.deepEqual(f.snapshot("unregistered").items, []);
    assert.equal(f.snapshot("unregistered").enabled, false);
  });

  test("real competing processes cannot bind the same Chat across projects", { timeout: 15000 }, async t => {
    const f = fixture(t, [definition("task"), definition("task", { projectId: "second" })]);
    f.ready(); f.ready("task", "second");
    const workers = ["project", "second"].map(projectId => {
      const child = fork(__filename, ["claim-worker"], { stdio: ["ignore", "ignore", "inherit", "ipc"],
        env: { ...process.env, DEVELOPMENT_LEDGER_FIXTURE: JSON.stringify({
          options: { root: f.root, directory: f.directory }, definitions: f.definitions,
          command: { ...f.version("task", projectId), chatId: "racing-chat", agentId: "worker", inputDigest: "input" },
        }) } });
      t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM"); });
      let resolveReady, resolveResult;
      const ready = new Promise(resolve => { resolveReady = resolve; }), result = new Promise(resolve => { resolveResult = resolve; });
      child.on("message", message => message.ready ? resolveReady() : resolveResult(message));
      return { child, ready, result };
    });
    await Promise.all(workers.map(worker => worker.ready));
    workers.forEach(worker => worker.child.send("claim"));
    const results = await Promise.all(workers.map(worker => worker.result));
    assert.equal(results.filter(value => value.binding).length, 1);
    assert.equal(results.filter(value => /Chat already/.test(value.error)).length, 1);
    const winner = results.find(value => value.binding).binding;
    new DevelopmentTaskStore(f.options).assertAttempt(winner);
  });

  test("all public reads and mutations reject owner revocation or Root replacement", t => {
    const f = fixture(t); f.ready();
    const binding = f.claim();
    f.revoke();
    for (const call of [
      () => f.snapshot(), () => f.enable(), () => f.register(), () => f.transition("todo"), () => f.claim(),
      () => f.store.assertAttempt(binding), () => f.store.settle(binding, { outcome: "unknown", evidence: [], reason: "Lost" }),
      () => f.store.review({ projectId: "project", workItemId: "task", expectedRevision: 4, expectedVersion: 3,
        decision: "accept", evidence: ["Review"] }),
    ]) assert.throws(call, /Owner revoked/);
    const g = fixture(t); g.ready();
    fs.renameSync(g.root, `${g.root}-old`); fs.mkdirSync(g.root, { mode: 0o700 });
    assert.throws(() => g.snapshot(), /identity changed/);
    assert.throws(() => new DevelopmentTaskStore(g.options).snapshot("project"), /Root binding/);
    fs.rmdirSync(g.root); fs.symlinkSync(`${g.root}-old`, g.root);
    assert.throws(() => g.snapshot(), /canonical/);
  });

  test("private directory replacement, public permissions, symlink and cross-Root state substitution refuse", t => {
    const f = fixture(t); f.ready();
    fs.renameSync(path.dirname(f.filename), `${path.dirname(f.filename)}-old`);
    fs.mkdirSync(path.dirname(f.filename), { mode: 0o700 });
    assert.throws(() => f.snapshot(), /identity changed/);
    const g = fixture(t); g.ready();
    fs.chmodSync(g.filename, 0o644);
    assert.throws(() => g.snapshot(), /private regular/);
    fs.chmodSync(g.filename, 0o600);
    fs.renameSync(g.filename, `${g.filename}-real`); fs.symlinkSync(`${g.filename}-real`, g.filename);
    assert.throws(() => g.snapshot(), /symbolic link/);
    const h = fixture(t); h.ready();
    const j = fixture(t); j.ready();
    fs.copyFileSync(h.filename, j.filename);
    assert.throws(() => j.snapshot(), /Root binding/);
    fs.chmodSync(h.directory, 0o755);
    assert.throws(() => h.snapshot(), /private owner/);
    const k = fixture(t); k.ready();
    fs.chmodSync(path.dirname(k.filename), 0o755);
    assert.throws(() => new DevelopmentTaskStore(k.options), /private owner/);
    assert.equal(fs.statSync(path.dirname(k.filename)).mode & 0o777, 0o755);
  });

  test("corrupt, oversized and causally impossible records are never reported as missing or disabled", t => {
    const f = fixture(t); f.ready();
    const original = fs.readFileSync(f.filename, "utf8");
    const cases = [
      "{",
      JSON.stringify({ ...JSON.parse(original), extra: true }),
      JSON.stringify({ ...JSON.parse(original), events: [{ projectId: "project", sequence: 9, at: new Date().toISOString(), action: "enable" }] }),
      JSON.stringify({ ...JSON.parse(original), events: [{ projectId: "project", sequence: 1, at: new Date().toISOString(), action: "invented" }] }),
      JSON.stringify({ ...JSON.parse(original), events: Array(2001).fill({}) }),
      " ".repeat(1024 * 1024 + 1),
    ];
    for (const content of cases) {
      fs.writeFileSync(f.filename, content);
      assert.throws(() => f.snapshot());
      assert.throws(() => f.store.snapshot("nonexistent-project"));
    }
    fs.writeFileSync(f.filename, original);
    const binding = f.claim();
    f.store.settle(binding, { outcome: "failed", evidence: [], reason: "Failure" });
    const state = JSON.parse(fs.readFileSync(f.filename, "utf8"));
    state.events.push({ ...state.events.at(-1), sequence: state.events.at(-1).sequence + 1 });
    fs.writeFileSync(f.filename, JSON.stringify(state));
    assert.throws(() => f.snapshot(), /stale or conflicting/);
  });

  test("event capacity exhaustion is explicit and leaves the durable journal unchanged", t => {
    const f = fixture(t); f.ready();
    const state = JSON.parse(fs.readFileSync(f.filename, "utf8"));
    for (let count = 0; count < 1997; count++) state.events.push({
      projectId: "project", workItemId: "task", sequence: count + 4, action: "transition",
      status: count % 2 ? "todo" : "planning", specificationDigest: "spec-task-v1", at: new Date().toISOString(),
    });
    fs.writeFileSync(f.filename, JSON.stringify(state));
    const prior = fs.readFileSync(f.filename, "utf8");
    assert.equal(f.snapshot().events.length, 2000);
    assert.throws(() => f.transition("todo"), /budget exhausted/);
    assert.equal(fs.readFileSync(f.filename, "utf8"), prior);
  });
}
