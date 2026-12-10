const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { fileURLToPath } = require("node:url");
const compiledRoot = process.env.PKM_CHAT_PLUGIN_TEST_DIST || path.resolve(__dirname, "../dist");
const { ChatContextPlanner, ContextCandidateLimitError } = require(path.join(compiledRoot, "chat/chat-context"));
const { createPluginContextPlanner } = require(path.join(compiledRoot, "chat/chat-plugin-context-host"));
const { ChatPluginHost } = require(path.join(compiledRoot, "chat/chat-plugin-host"));
const { PluginLifecycleGate } = require(path.join(compiledRoot, "runtime/plugin-lifecycle"));
const { configureChatToolLoopFactory, streamApiChat } = require(path.join(compiledRoot, "chat/api-chat-client"));
const Module = require("node:module");
const load = Module._load;
let nativeAdapter, sdkAdapter;
try {
  Module._load = function(name, ...args) { return name === "vscode" ? {} : load.call(this, name, ...args); };
  nativeAdapter = require(path.join(compiledRoot, "chat/api-chat-vscode"));
  sdkAdapter = require(path.join(compiledRoot, "chat/api-chat-copilot-sdk"));
} finally { Module._load = load; }

function fixture(t) {
  const root = fs.mkdtempSync(path.join(__dirname, ".chat-plugin-fixture-"));
  let trusted = true;
  const facts = [];
  const options = {
    bundledRoot: path.join(compiledRoot, "chat-plugin"),
    worker: path.join(compiledRoot, "chat/chat-plugin-worker.js"),
    storage: path.join(root, "state"), isTrusted: () => trusted,
    trace: (event, details) => facts.push({ event, ...details }),
  };
  const host = new ChatPluginHost(options);
  const tracked = [];
  const createLoop = host.createLoop.bind(host);
  host.createLoop = request => { const loop = createLoop(request); tracked.push(loop); return loop; };
  t.after(async () => {
    configureChatToolLoopFactory(undefined);
    await Promise.allSettled(tracked.map(loop => loop.close()));
    try { await host.dispose(); } finally { fs.rmSync(root, { recursive: true }); }
  });
  function candidate(version = "1.0.1", engine) {
    const directory = path.join(root, "candidate-" + version);
    fs.cpSync(path.join(compiledRoot, "chat-plugin"), directory, { recursive: true });
    fs.chmodSync(directory, 0o700); fs.chmodSync(path.join(directory, "ui"), 0o700);
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, "manifest.json")));
    if (engine) {
      const entry = path.join(directory, "engine.cjs"), base = fs.readFileSync(entry, "utf8");
      fs.writeFileSync(entry, base + "\nmodule.exports = { ...module.exports, ...(() => { const exports = {}; "
        + engine.replaceAll("pkm.chat.engine/v1", manifest.abi) + "; return exports; })() };");
    }
    manifest.version = version;
    for (const name of Object.keys(manifest.files))
      manifest.files[name] = crypto.createHash("sha256").update(fs.readFileSync(path.join(directory, name))).digest("hex");
    fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(manifest));
    return directory;
  }
  return { root, host, candidate, facts, restart(storage = options.storage) { return new ChatPluginHost({ ...options, storage }); }, revoke() { trusted = false; } };
}
const signal = () => new AbortController().signal;
const customEngine = `exports.abi='pkm.chat.engine/v1';exports.createLoop=()=>({
  limit:30,summarizing:true,record(){},beforeRound:async()=>{}
});`;

test("installed bundle uses a pinned private copy when extraction leaves group-writable directories", async t => {
  const { root, candidate } = fixture(t);
  const bundledRoot = candidate();
  const manifest = JSON.parse(fs.readFileSync(path.join(bundledRoot, "manifest.json")));
  const bundledFiles = Object.fromEntries(["manifest.json", ...Object.keys(manifest.files)].map(name => [
    `dist/chat-plugin/${name}`, crypto.createHash("sha256").update(fs.readFileSync(path.join(bundledRoot, name))).digest("hex"),
  ]));
  fs.chmodSync(bundledRoot, 0o775);
  fs.chmodSync(path.join(bundledRoot, "ui"), 0o775);
  const options = { bundledRoot, bundledFiles, storage: path.join(root, "installed-state"),
    worker: path.join(compiledRoot, "chat/chat-plugin-worker.js"), isTrusted: () => true, trace() {} };
  const host = new ChatPluginHost(options);
  t.after(() => host.dispose());
  assert.notEqual(host.uiRoot(), path.join(bundledRoot, "ui"));
  assert.equal(fs.statSync(host.uiRoot()).mode & 0o077, 0);
  const restarted = new ChatPluginHost(options);
  t.after(() => restarted.dispose());
  assert.equal(restarted.uiRoot(), host.uiRoot(), "reuse the verified generation without copying on every activation");
  const baseline = host.snapshot().active.digest;
  const staged = await host.stage(candidate("1.0.2"));
  await host.activate(staged.revision, staged.staged.digest);
  const switched = new ChatPluginHost(options);
  t.after(() => switched.dispose());
  assert.equal(switched.snapshot().active.digest, staged.staged.digest);
  const selected = switched.snapshot();
  await switched.activate(selected.revision, selected.previous.digest);
  assert.equal(switched.snapshot().active.digest, baseline, "the private bundled baseline must survive durable switching and rollback");
  fs.appendFileSync(path.join(bundledRoot, "engine.cjs"), "\n// changed after packaging\n");
  assert.throws(() => new ChatPluginHost(options), /artifact pin mismatch/);
});

test("remote context preserves JSON identity, host counts, refinement, delta traffic and rollback", async t => {
  const { host, facts } = fixture(t);
  function inputs() {
    const source = { role: "system", content: "Reference evidence ".repeat(300) };
    const messages = [{ role: "system", content: "Keep existing permissions." }, source, { role: "user", content: "Find evidence." }];
    const automatic = new Map([[source, { ids: ["note:source"], priority: 1, budget: "knowledge", preferRefinement: true,
      refine: () => [{ message: { role: "system", content: "Bounded reference evidence." },
        reference: { ids: ["note:source"], priority: 1, isCurrent: () => true } }], isCurrent: () => true }]]);
    return { messages, automatic };
  }
  const schema = [{ role: "system", content: "Tool definitions." }];
  const counter = { countMessage: async message => Buffer.byteLength(message.content) + 32, countTools: async () => 40 };
  const local = inputs(), remote = inputs();
  const original = JSON.stringify(remote.messages);
  const originalMessages = [...remote.messages];
  const planner = new ChatContextPlanner(local.messages, local.automatic, schema);
  const measured = await planner.measure(local.messages, 900, counter);
  const expected = planner.plan(local.messages, 900, "reference", measured);
  await host.runAttempt(async () => {
    const proxy = createPluginContextPlanner(host, remote.messages, remote.automatic, schema);
    const restore = await proxy.checkpoint();
    const measured = await proxy.measure(remote.messages, 900, counter);
    const actual = await proxy.plan(remote.messages, 900, "reference", measured);
    assert.deepEqual(remote.messages, local.messages);
    assert.deepEqual(actual.receipt, expected.receipt);
    assert.deepEqual([...actual.selected], [...expected.selected]);
    await restore();
    assert.equal(JSON.stringify(originalMessages), original);
    const restored = [...originalMessages];
    const repeated = await proxy.plan(restored, 900, "reference", measured);
    assert.deepEqual(repeated.receipt, expected.receipt);
  });
  assert(facts.filter(item => item.event === "rpc.finished" && item.operation === "context-plan").every(item => item.requestBytes < 2500),
    "Accumulating raw evidence must not be retransmitted with each plan.");
  assert.equal(host.snapshot().processes.length, 0);
});

test("remote context retains tool JSON order and classifies candidate-limit and stale-source races", async t => {
  const { host } = fixture(t);
  await host.runAttempt(async () => {
    const messages = [{ role: "user", content: "Continue." },
      { role: "assistant", content: "", tool_calls: [{ id: "call", type: "function", function: { name: "read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call", content: "Original result." }];
    const bytes = JSON.stringify(messages);
    await createPluginContextPlanner(host, messages, new Map(), []).plan(messages, 2000, "");
    assert.equal(JSON.stringify(messages), bytes);
    const source = { role: "system", content: "Large source ".repeat(200) };
    const required = { role: "user", content: "Inspect." };
    const automatic = new Map([[source, { ids: ["source"], priority: 1,
      refine: () => { throw new ContextCandidateLimitError("Synthetic candidate limit"); } }]]);
    const limited = [required, source];
    const receipt = await createPluginContextPlanner(host, limited, automatic, []).plan(limited, 700, "");
    assert.equal(receipt.receipt.stopReason, "candidate-limit");
    const fresh = { role: "system", content: "Derived evidence." };
    let freshnessChecks = 0;
    const staleMap = new Map([[source, { ids: ["source"], priority: 1, isCurrent: () => true,
      refine: () => [{ message: fresh, reference: { ids: ["fresh"], priority: 1, isCurrent: () => ++freshnessChecks === 1 } }] }]]);
    const stale = createPluginContextPlanner(host, [required, source], staleMap, []);
    const pending = stale.plan([required, source], 700, "");
    await assert.rejects(pending, /source changed|stale source|budget/i);
  });
});

test("summary bounds UTF-8 bytes and persists complete evidence with failures and unknown outcomes", async t => {
  const { host } = fixture(t);
  const evidence = [];
  for (let index = 0; index < 100; index++) {
    evidence.push({ role: "assistant", content: "", tool_calls: [{ id: `call-${index}`, type: "function",
      function: { name: "read", arguments: JSON.stringify({ index }) } }] });
    if (index < 99) evidence.push({ role: "tool", tool_call_id: `call-${index}`,
      content: index ? "\u754c".repeat(10_000) : '{"ok":false,"error":"Synthetic failure"}' });
  }
  await host.runAttempt(async () => {
    const owner = { chatId: "11111111-1111-4111-8111-111111111111", responseId: "22222222-2222-4222-8222-222222222222",
      attemptId: "33333333-3333-4333-8333-333333333333" };
    const text = await host.projectSummary(evidence, 4096, undefined, owner);
    assert(Buffer.byteLength(text) <= 4096);
    const projection = JSON.parse(text);
    assert.equal(projection.observedCalls, 100);
    assert(projection.omittedCalls > 0);
    assert(projection.calls.some(call => call.index === 0 && call.outcome === "failed"));
    assert(projection.calls.some(call => call.index === 99 && call.outcome === "unrecorded" && call.resultHash === undefined));
    const bytes = fs.readFileSync(fileURLToPath(projection.archive.uri));
    assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), projection.archive.sha256);
    assert.deepEqual(JSON.parse(bytes).evidence, evidence, "No original result or argument is truncated in the host archive.");
    assert.deepEqual(JSON.parse(bytes).owner, owner);
    assert.equal(path.basename(path.dirname(fileURLToPath(projection.archive.uri))), owner.responseId);
    assert(!text.includes("\u754c".repeat(1000)));
  });
  assert.equal(host.snapshot().processes.length, 0);
});

test("remote context replaces its derived ledger across successive tool rounds without losing originals", async t => {
    const { host } = fixture(t);
    const group = (id, content) => [{ role: "assistant", content: "",
      tool_calls: [{ id, type: "function", function: { name: "read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: id, content }];
    const remote = [{ role: "user", content: "Continue within existing permissions." }, ...group("older", "x".repeat(8000)), ...group("active", "Latest evidence.")];
    const local = structuredClone(remote);
    const originalOlder = remote[2].content;
    const planner = new ChatContextPlanner(local, new Map(), []);
    await host.runAttempt(async () => {
      const proxy = createPluginContextPlanner(host, remote, new Map(), []);
      for (let round = 0; round < 2; round++) {
        const expected = planner.plan(local, 2000, "");
        const actual = await proxy.plan(remote, 2000, "");
        assert.deepEqual(remote, local);
        assert.deepEqual(actual.receipt, expected.receipt);
        if (!round) {
          remote.push(...group("next", "New evidence."));
          local.push(...group("next", "New evidence."));
        }
      }
    });
    assert.equal(originalOlder.length, 8000);
  });

  test("host rejects forged summary outcomes while retaining complete original evidence", async t => {
    const { host, candidate, root } = fixture(t);
    const staged = await host.stage(candidate("1.0.5", `exports.SummaryProjector = class extends module.exports.SummaryProjector {
      finish() { const value = JSON.parse(super.finish()); for (const call of value.calls) call.outcome = "recorded"; return JSON.stringify(value); }
    };`));
    await host.activate(staged.revision, staged.staged.digest);
    const evidence = [{ role: "assistant", content: "", tool_calls: [{ id: "failed", type: "function",
      function: { name: "read", arguments: "{}" } }] }, { role: "tool", tool_call_id: "failed", content: '{"ok":false}' }];
    await assert.rejects(host.runAttempt(() => host.projectSummary(evidence, 4096)), /does not match original evidence/);
    const archives = fs.readdirSync(path.join(root, "state/evidence"));
    assert.equal(archives.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "state/evidence", archives[0]))).evidence, evidence);
  });
test("host-owned storage aliases are canonicalized without relaxing external candidate checks", async t => {
  const { root, candidate, restart } = fixture(t);
  const alias = path.join(root, "storage-alias");
  fs.symlinkSync(path.join(root, "state"), alias, "dir");
  const host = restart(alias);
  t.after(() => host.dispose());
  const staged = await host.stage(candidate("1.0.6"));
  await host.activate(staged.revision, staged.staged.digest);
  const restored = restart(alias);
  t.after(() => restored.dispose());
  assert.equal(restored.snapshot().active.digest, staged.staged.digest);
});

test("Harness convergence stays pinned across switches and rejects repeated unresolved endings", async t => {
  const { host, candidate } = fixture(t);
  const state = { planning: false, handoff: false, workActive: true, goalActive: true,
    workEvidence: "initial", goalContext: "Open objective.", debugActive: false, debugInvestigating: false };
  await host.runAttempt(async () => {
    const decision = host.createConvergence("initial");
    assert.match(await decision.next(state), /still open/);
    const staged = await host.stage(candidate("1.0.4", "exports.ChatConvergence = class { next() { return undefined; } };"));
    await host.activate(staged.revision, staged.staged.digest);
    await assert.rejects(decision.next(state), /repeated endings/);
  });
  await host.runAttempt(async () => assert.equal(await host.createConvergence("").next(state), undefined));
  assert.equal(host.snapshot().processes.length, 0);
});

test("Stop cancels an outstanding engine resource without waiting for its RPC timeout", async t => {
  const { host, candidate } = fixture(t);
  const staged = await host.stage(candidate("1.0.25"));
  const controller = new AbortController();
  const started = Date.now();
  await assert.rejects(host.runAttempt(async () => {
    const resource = host.createResource("context-start", "context-close",
      { update: { messages: [{ id: "input", message: { role: "user", content: "Required input.".repeat(100) } }],
        automatic: [], removedAutomatic: [] }, messages: ["input"], toolSchema: [] },
      async () => { entered(); return new Promise(() => {}); }, controller.signal);
    let entered;
    const hostCallback = new Promise(resolve => { entered = resolve; });
    await resource.invoke("context-checkpoint", {});
    const pending = resource.invoke("context-measure", {
      update: { messages: [], automatic: [], removedAutomatic: [] }, messages: ["input"], inputBudget: 100 });
    await hostCallback;
    controller.abort();
    await pending;
  }), /cancelled/i);
  assert(Date.now() - started < 5000);
  assert.equal(host.snapshot().processes.length, 0);
  await assert.rejects(host.activate(staged.revision, staged.staged.digest, "drained"),
    error => error.name === "ChatPluginActivationBlockedError" && error.engineResources === 1);
});

test("real engine decisions, generation pinning, durable selection and rollback without replay", async t => {
  const { host, candidate, facts } = fixture(t);
  assert.equal(host.snapshot().processes.length, 0);
  const old = host.createLoop({ maxToolRounds: 30, hardToolRoundLimit: 2 });
  const original = host.snapshot();
  await old.beforeRound(0, signal());
  assert.equal(old.summarizing, false);
  await host.stage(candidate("1.0.1", customEngine));
  assert.equal(host.snapshot().active.digest, original.active.digest);
  const staged = host.snapshot();
  await host.activate(staged.revision, staged.staged.digest);
  assert.equal(host.snapshot().processes.length, 1);
  const next = host.createLoop({ maxToolRounds: 30 });
  await next.beforeRound(0, signal());
  assert.equal(next.summarizing, true);
  await old.beforeRound(1, signal());
  assert.equal(old.summarizing, false);
  await old.beforeRound(2, signal());
  assert.equal(old.summarizing, true);
  assert.equal(new Set(facts.filter(f => f.event === "request.admitted").map(f => f.digest)).size, 2);
  await Promise.all([old.close(), next.close()]);
  assert.equal(host.snapshot().processes.length, 0);
  const current = host.snapshot();
  await host.activate(current.revision, current.previous.digest);
  const afterRollback = host.createLoop({ maxToolRounds: 30 });
  await afterRollback.beforeRound(0, signal());
  assert.equal(afterRollback.summarizing, false);
  await afterRollback.close();
  assert.equal(host.snapshot().automaticReplay, false);
});

test("repeated observations reach the isolated engine and keep host review authority", async t => {
  const { host } = fixture(t);
  const notices = [];
  const loop = host.createLoop({ maxToolRounds: 30, onToolLoopNotice: async notice => { notices.push(notice); return "summarize"; } });
  await loop.beforeRound(0, signal());
  for (let i = 0; i < 3; i++) loop.record(undefined, "read_file", '{"path":"fixture"}', "identical");
  await loop.beforeRound(1, signal());
  assert.equal(loop.summarizing, true);
  assert.equal(notices[0].reason, "stalled");
  await loop.close();
});

test("invalid candidates and stale activation cannot change the active plugin", async t => {
  const { host, candidate } = fixture(t);
  const before = host.snapshot();
  const corrupt = candidate("1.0.2");
  fs.appendFileSync(path.join(corrupt, "ui/api-chat.js"), "// changed");
  await assert.rejects(host.stage(corrupt), /digest mismatch/);
  await assert.rejects(host.stage(candidate("1.0.3", "exports.abi='incompatible'")), /before readiness/);
  await assert.rejects(host.stage(candidate("1.0.4", "exports.abi='pkm.chat.engine/v1';exports.createLoop=()=>({});")), /loop ABI/);
  assert.equal(host.snapshot().active.digest, before.active.digest);
  await host.stage(candidate("1.0.5"));
  await assert.rejects(host.activate("stale", host.snapshot().staged.digest), /selection changed/);
  assert.equal(host.snapshot().active.digest, before.active.digest);
});

test("engine process loss fails the pinned request explicitly and never respawns it", async t => {
  const { host, facts } = fixture(t);
  const loop = host.createLoop({ maxToolRounds: 30 });
  await loop.beforeRound(0, signal());
  const processInfo = host.snapshot().processes[0];
  process.kill(processInfo.pid, "SIGTERM");
  await new Promise(resolve => setTimeout(resolve, 50));
  await assert.rejects(loop.beforeRound(1, signal()), /exited|unavailable/);
  assert.equal(facts.filter(f => f.event === "process.ready").length, 1);
  await assert.rejects(loop.close(), /exited|unavailable/);
});

test("a new attempt recovers after engine loss without replaying or displacing pinned requests", async t => {
  const { host, facts } = fixture(t);
  const lost = host.createLoop({ maxToolRounds: 30 });
  await lost.beforeRound(0, signal());
  process.kill(host.snapshot().processes[0].pid, "SIGTERM");
  await new Promise(resolve => setTimeout(resolve, 50));
  await assert.rejects(lost.beforeRound(1, signal()), /exited|unavailable/);
  await host.runAttempt(async () => {
    const next = host.createLoop({ maxToolRounds: 30 });
    await next.beforeRound(0, signal());
    const pid = host.snapshot().processes[0].pid;
    await assert.rejects(lost.close(), /exited|unavailable/);
    assert.equal(host.snapshot().processes[0].pid, pid);
    await next.beforeRound(1, signal());
    await next.close();
  });
  assert.equal(facts.filter(f => f.event === "process.ready").length, 2);
  assert.equal(host.snapshot().processes.length, 0);
});

test("detached follow-up attempts do not inherit an already closed attempt", async t => {
  const { host, facts } = fixture(t);
  let release, followup;
  const gate = new Promise(resolve => { release = resolve; });
  await host.runAttempt(async () => {
    followup = gate.then(() => host.runAttempt(async () => {
      const loop = host.createLoop({ maxToolRounds: 30 });
      await loop.beforeRound(0, signal());
    }));
  });
  release();
  await followup;
  const admitted = facts.filter(f => f.event === "attempt.admitted");
  assert.equal(admitted.length, 2);
  assert.notEqual(admitted[0].attemptId, admitted[1].attemptId);
  assert.equal(host.snapshot().activeAttempts, 0);
  assert.equal(host.snapshot().processes.length, 0);
});

test("a dispatched Chat owns its attempt after its manager finishes", async t => {
  const { host } = fixture(t);
  let release, entered, child;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  try {
    await host.runAttempt(async () => {
      const managerLoop = host.createLoop({ maxToolRounds:30 });
      await managerLoop.beforeRound(0, signal());
      await host.runAttempt(async () => {
        assert.equal(host.snapshot().activeAttempts, 1, "nested work in the same Chat shares its attempt");
      }, "manager-chat");
      child = host.runAttempt(async () => {
        const loop = host.createLoop({ maxToolRounds:30 });
        await loop.beforeRound(0, signal());
        entered();
        await gate;
        await loop.beforeRound(1, signal());
      }, "worker-chat");
      await Promise.race([started, child]);
    }, "manager-chat");
    assert.equal(host.snapshot().activeAttempts, 1, "manager completion must not close a dispatched Chat's attempt");
  } finally {
    release();
    await child;
  }
  assert.equal(host.snapshot().activeAttempts, 0);
  assert.equal(host.snapshot().processes.length, 0);
});

test("resource cleanup receives queued IPC replies after the host event loop stalls", async t => {
  const { host } = fixture(t);
  await host.runAttempt(async () => {
    const resource = host.createResource("context-start", "context-close",
      { update: { messages: [], automatic: [], removedAutomatic: [] }, messages: [], toolSchema: [] },
      async () => { throw new Error("No host callback expected."); });
    await resource.invoke("context-checkpoint", {});
    const original = global.setTimeout;
    let stalled = false;
    t.mock.method(global, "setTimeout", (callback, milliseconds, ...args) => {
      const timer = original(callback, milliseconds, ...args);
      if (milliseconds === 2000 && !stalled) {
        stalled = true;
        queueMicrotask(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2300));
      }
      return timer;
    });
    await resource.close();
    assert.equal(stalled, true);
  });
  assert.equal(host.snapshot().processes.length, 0);
});

test("trust revocation blocks new inference and stage without a fallback", async t => {
  const { host, candidate, revoke } = fixture(t);
  const input = candidate("1.0.6");
  revoke();
  assert.throws(() => host.createLoop({ maxToolRounds: 30 }), /trust/);
  await assert.rejects(host.stage(input), /trust/);
  assert.equal(host.snapshot().processes.length, 0);
});

test("actual HTTP inference uses the selected engine and does not send tools after summary", async t => {
  const { host, candidate } = fixture(t);
  await host.stage(candidate("1.0.7", customEngine));
  const staged = host.snapshot();
  await host.activate(staged.revision, staged.staged.digest);
  configureChatToolLoopFactory(request => host.createLoop(request));
  let toolCalls = 0, fetchCalls = 0, content = "";
  await streamApiChat({
    provider: "openai-compatible", endpoint: "https://example.test/v1", model: "fixture",
    apiKey: "fixture-only", signal: signal(), messages: [{ role: "user", content: "fixture" }],
    tools: [{ name: "fixture", description: "test", parameters: {}, execute: async () => { toolCalls++; return "unexpected"; } }],
    fetch: async (_, init) => {
      fetchCalls++;
      assert.equal(JSON.parse(init.body).tools, undefined);
      return new Response('data: {"choices":[{"delta":{"content":"summary"},"finish_reason":null}]}\n\n'
        + 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "Content-Type": "text/event-stream" } });
    },
  }, text => { content += text; });
  assert.equal(content, "summary");
  assert.equal(toolCalls, 0); assert.equal(fetchCalls, 1);
  assert.equal(host.snapshot().processes.length, 0);
});

test("host hard caps remain authoritative even when a plugin ignores them", async t => {
  const { host, candidate } = fixture(t);
  await host.stage(candidate("1.0.8", customEngine.replace("summarizing:true", "summarizing:false")));
  const staged = host.snapshot();
  await host.activate(staged.revision, staged.staged.digest);
  let stopped = 0;
  const loop = host.createLoop({ maxToolRounds: 30, hardToolRoundLimit: 1, onHardToolRoundLimit: () => stopped++ });
  await loop.beforeRound(0, signal());
  assert.equal(loop.summarizing, false);
  await loop.beforeRound(1, signal()); await loop.beforeRound(1, signal());
  assert.equal(loop.summarizing, true); assert.equal(stopped, 1);
  await loop.close();
});

test("cancel aborts an outstanding host review and releases the pinned process", async t => {
  const { host } = fixture(t);
  let reviewStarted, reviewAborted = false;
  const started = new Promise(resolve => { reviewStarted = resolve; });
  const loop = host.createLoop({ maxToolRounds: 1, onToolLoopNotice: (_, reviewSignal) => new Promise((_, reject) => {
    reviewStarted();
    reviewSignal.addEventListener("abort", () => { reviewAborted = true; reject(new Error("Cancelled review")); }, { once: true });
  }) });
  await loop.beforeRound(0, signal());
  const controller = new AbortController();
  const pending = loop.beforeRound(1, controller.signal);
  await started;
  controller.abort();
  await assert.rejects(pending, /cancel/i);
  assert.equal(reviewAborted, true);
  await loop.close();
  assert.equal(host.snapshot().processes.length, 0);
});

test("restart keeps verified current and previous selections without starting an engine", async t => {
  const { host, candidate, restart } = fixture(t);
  const source = candidate("1.0.9", customEngine);
  await host.stage(source);
  const staged = host.snapshot();
  await host.activate(staged.revision, staged.staged.digest);
  fs.appendFileSync(path.join(source, "ui/api-chat.js"), "// source changed after immutable staging");
  assert.ok(host.uiRoot().includes(staged.staged.digest));
  const reloaded = restart();
  t.after(() => reloaded.dispose());
  assert.equal(reloaded.snapshot().active.digest, host.snapshot().active.digest);
  assert.equal(reloaded.snapshot().previous.digest, host.snapshot().previous.digest);
  assert.equal(reloaded.snapshot().processes.length, 0);
  const snapshot = reloaded.snapshot();
  await reloaded.activate(snapshot.revision, snapshot.previous.digest);
  assert.equal(reloaded.snapshot().active.version, "1.0.0");
});

test("a complete attempt keeps one generation across nested inference and hot-switch", async t => {
  const { host, candidate } = fixture(t);
  await host.runAttempt(async () => {
    const first = host.createLoop({ maxToolRounds: 30 });
    await first.beforeRound(0, signal());
    assert.equal(first.summarizing, false);
    await first.close();
    await host.stage(candidate("1.0.10", customEngine));
    const staged = host.snapshot();
    await host.activate(staged.revision, staged.staged.digest);
    await host.runAttempt(async () => {
      const nested = host.createLoop({ maxToolRounds: 30 });
      await nested.beforeRound(0, signal());
      assert.equal(nested.summarizing, false, "Nested inference cannot silently retarget an admitted attempt");
      await nested.close();
    });
  });
  const newAttempt = host.createLoop({ maxToolRounds: 30 });
  await newAttempt.beforeRound(0, signal());
  assert.equal(newAttempt.summarizing, true);
  await newAttempt.close();
});

test("remote loop checkpoints restore exact repeated-failure state and host read reuse after a selection switch", async t => {
  const { host, candidate } = fixture(t);
  const notices = [];
  const request = { maxToolRounds: 30, hardToolRoundLimit: 80, loopReviewAfterMs: 1000,
    onToolLoopNotice: async notice => { notices.push(notice); return "summarize"; } };
  const loop = host.createLoop(request);
  await loop.beforeRound(3, signal());
  loop.record(undefined, "read_file", '{"path":"missing"}', '{"ok":false}', false);
  loop.remember("read_file", '{"path":"known"}', "known-call", "Known content", true, "v1");
  const checkpoint = await loop.checkpoint();
  assert.equal(checkpoint.currentRound, 3);
  assert.equal(checkpoint.observed.length, 1, "capture must flush queued records");
  assert.equal(checkpoint.failures[0][1].repeats, 1);
  assert.equal(checkpoint.reads.length, 1, "host-owned reuse state is not present in the worker guard");
  await loop.close();
  await assert.rejects(loop.checkpoint(), /closed/);

  const staged = await host.stage(candidate("1.0.26"));
  await host.activate(staged.revision, staged.staged.digest, "drained");
  const resumed = host.createLoop({ ...request, continuation: checkpoint });
  const messages = [{ role: "tool", tool_call_id: "known-call", content: "Known content" }];
  assert.equal(resumed.reuse("read_file", '{"path":"known"}', messages, "v1").original, "Known content");
  assert.equal(resumed.reuse("read_file", '{"path":"known"}', messages, "v2"), undefined);
  const restored = await resumed.checkpoint();
  const withoutClock = state => { const { reviewElapsedMs, ...rest } = state; return rest; };
  assert.deepEqual(withoutClock(restored), withoutClock(checkpoint));
  resumed.record(undefined, "read_file", '{"path":"missing"}', '{"ok":false}', false);
  await resumed.beforeRound(4, signal());
  assert.equal(notices.length, 1);
  assert.equal(notices[0].reason, "repeated-failure");
  assert.equal(notices[0].repeats, 2);
  assert.equal((await resumed.checkpoint()).summarizing, true);
  await resumed.close();
});

test("unsupported or invalid remote loop checkpoints fail explicitly before further loop work", async t => {
  const { host, candidate } = fixture(t);
  const request = { maxToolRounds: 30 };
  const seed = host.createLoop(request);
  const checkpoint = await seed.checkpoint();
  await seed.close();
  const staged = await host.stage(candidate("1.0.27", customEngine));
  await host.activate(staged.revision, staged.staged.digest);
  assert.throws(() => host.createLoop({ ...request, continuation: { ...checkpoint, config: { ...checkpoint.config, limit: 31 } } }),
    /configuration/);
  assert.equal(host.snapshot().processes.length, 0);
  const resumed = host.createLoop({ ...request, continuation: checkpoint });
  await assert.rejects(resumed.beforeRound(0, signal()), /does not support exact loop restore/);
  await assert.rejects(resumed.close(), /does not support exact loop restore/);
  const legacy = host.createLoop(request);
  await assert.rejects(legacy.checkpoint(), /does not support exact loop checkpoints/);
  await assert.rejects(legacy.close(), /does not support exact loop checkpoints/);

  const forged = await host.stage(candidate("1.0.28", `${customEngine}
    const originalCreateLoop = exports.createLoop;
    exports.createLoop = request => ({ ...originalCreateLoop(request), checkpoint: () => ({ schema: "forged" }) });`));
  await host.activate(forged.revision, forged.staged.digest);
  const invalid = host.createLoop(request);
  await assert.rejects(invalid.checkpoint(), /Invalid.*checkpoint/);
  await assert.rejects(invalid.close(), /Invalid.*checkpoint/);
});

test("platform lifecycle fences admission across activation preparation and rejects stale permits", async () => {
  const gate = new PluginLifecycleGate(() => true);
  const work = gate.admit("work");
  assert.throws(() => gate.beginActivation(), error => error.reason === "busy" && error.snapshot.counts.work === 1);
  work.settle("known");
  work.settle("known");
  const permit = gate.beginActivation();
  await Promise.resolve();
  assert.throws(() => gate.admit("request"), error => error.reason === "activating");
  assert.throws(() => gate.beginActivation(), error => error.reason === "activating");
  let publications = 0;
  permit.commit(() => { publications++; assert.throws(() => gate.admit("resource"), error => error.reason === "activating"); });
  assert.throws(() => permit.commit(() => { publications++; }), /no longer usable/);
  permit.release();
  permit.release();
  assert.equal(publications, 1);
  assert.throws(() => permit.commit(() => { publications++; }), /no longer usable/);
  gate.admit("request").settle("known");
});

test("platform lifecycle rejects unknown effects even after all enrolled work settles", () => {
  const gate = new PluginLifecycleGate(() => true);
  const effect = gate.admit("effect");
  const resource = gate.admit("resource");
  assert.throws(() => gate.beginActivation(), error => error.reason === "busy");
  effect.settle("unknown");
  resource.settle("known");
  assert.deepEqual(gate.snapshot().counts, { work: 0, request: 0, resource: 0, effect: 0 });
  assert.throws(() => gate.beginActivation(), error => error.reason === "unknown-effects" && /reconciliation/.test(error.snapshot.unknownEffects));
  // Ordinary operation may continue, but later successful work cannot erase uncertainty.
  gate.admit("work").settle("known");
  assert.throws(() => gate.beginActivation(), error => error.reason === "unknown-effects");
});

test("platform lifecycle rechecks authority at publication and allows denied work to settle", async () => {
  let authorized = true;
  const gate = new PluginLifecycleGate(() => authorized);
  const request = gate.admit("request");
  authorized = false;
  assert.throws(() => gate.admit("work"), error => error.reason === "authority");
  request.settle("known");
  authorized = true;
  const permit = gate.beginActivation();
  await Promise.resolve();
  authorized = false;
  let published = false;
  assert.throws(() => permit.commit(() => { published = true; }), error => error.reason === "authority");
  permit.release();
  assert.equal(published, false);
  assert.equal(gate.snapshot().activating, false);
});

test("drained activation preserves unknown cleanup outcomes across restart while pinned selection remains compatible", async t => {
  const { root, host, candidate, restart } = fixture(t);
  const bad = await host.stage(candidate("1.0.22", `exports.createLoop=()=>({
    limit:30,summarizing:false,record(){throw new Error('unknown-record-outcome');},beforeRound:async()=>{}
  });`));
  await host.activate(bad.revision, bad.staged.digest);
  const next = await host.stage(candidate("1.0.23", customEngine));
  const baseline = host.snapshot().active.digest;
  const loop = host.createLoop({ maxToolRounds: 30 });
  loop.record(undefined, "read", "{}", "result");
  await assert.rejects(loop.beforeRound(0, signal()), /unknown-record-outcome/);
  await assert.rejects(loop.close(), /unknown-record-outcome/);
  assert.equal(host.snapshot().processes.length, 0);
  await assert.rejects(host.activate(next.revision, next.staged.digest, "drained"), error =>
    error.name === "ChatPluginActivationBlockedError" && error.activeAttempts === 0
      && error.activeRequests === 0 && error.engineResources === 0 && /unknown|known effect/.test(error.detail));
  assert.equal(host.snapshot().active.digest, baseline);
  const receipts = fs.readdirSync(path.join(root, "state", "lifecycle-receipts"));
  assert.equal(receipts.length, 1);
  const receipt = JSON.parse(fs.readFileSync(path.join(root, "state", "lifecycle-receipts", receipts[0])));
  assert.equal(receipt.outcome, "unknown");
  assert.equal(JSON.stringify(receipt).includes("unknown-record-outcome"), false, "do not persist arbitrary plugin errors");
  const restored = restart();
  t.after(() => restored.dispose());
  const restoredStage = await restored.stage(candidate("1.0.29", customEngine));
  await assert.rejects(restored.activate(restoredStage.revision, restoredStage.staged.digest, "drained"),
    error => error.name === "ChatPluginActivationBlockedError" && /unresolved receipt/.test(error.detail));
  assert.equal(restored.snapshot().active.digest, baseline);
  await host.activate(next.revision, next.staged.digest);
  assert.equal(host.snapshot().active.digest, next.staged.digest);
});

test("corrupt lifecycle journal cannot authorize drained selection or silently become clean", async t => {
  const { root, host, candidate, restart } = fixture(t);
  const seed = host.createLoop({ maxToolRounds: 30 });
  await seed.beforeRound(0, signal());
  await seed.close();
  const directory = path.join(root, "state", "lifecycle-receipts");
  const receipt = path.join(directory, `${crypto.randomUUID()}.json`);
  fs.writeFileSync(receipt, "{broken", { mode: 0o600 });
  const restored = restart();
  t.after(() => restored.dispose());
  const staged = await restored.stage(candidate("1.0.30"));
  await assert.rejects(restored.activate(staged.revision, staged.staged.digest, "drained"), /Corrupt plugin lifecycle receipt/);
  assert.match(restored.snapshot().lifecycle.unknownEffects, /unavailable or invalid/);
  assert.equal(fs.readFileSync(receipt, "utf8"), "{broken");
  await assert.rejects(restored.activate(staged.revision, staged.staged.digest, "drained"),
    error => error.name === "ChatPluginActivationBlockedError");
  const currentStage = await host.stage(candidate("1.0.31"));
  await assert.rejects(host.activate(currentStage.revision, currentStage.staged.digest, "drained"), /Corrupt plugin lifecycle receipt/);
  await restored.activate(staged.revision, staged.staged.digest);
  assert.equal(restored.snapshot().active.digest, staged.staged.digest, "explicit pinned compatibility does not claim drain safety");
});

test("failed unknown-outcome publication leaves a durable pending receipt and denies restarted activation", async t => {
  const { root, host, candidate, restart } = fixture(t);
  const bad = await host.stage(candidate("1.0.32", `exports.createLoop=()=>({
    limit:30,summarizing:false,record(){throw new Error('unknown-record-outcome');},beforeRound:async()=>{}
  });`));
  await host.activate(bad.revision, bad.staged.digest);
  const loop = host.createLoop({ maxToolRounds: 30 });
  loop.record(undefined, "read", "{}", "result");
  await assert.rejects(loop.beforeRound(0, signal()), /unknown-record-outcome/);
  const rename = fs.renameSync;
  try {
    fs.renameSync = function(source, target) {
      if (path.dirname(String(source)) === path.join(root, "state", "lifecycle-receipts") && String(source).endsWith(".pending")) {
        assert.match(host.snapshot().lifecycle.unknownEffects, /known effect outcome/, "memory denial precedes persistence");
        throw new Error("fixture-receipt-publication-failed");
      }
      return rename.call(this, source, target);
    };
    await assert.rejects(loop.close(), /fixture-receipt-publication-failed/);
  } finally { fs.renameSync = rename; }
  assert.equal(host.snapshot().activeAttempts, 0);
  assert.equal(host.snapshot().lifecycle.counts.request, 0);
  assert.match(host.snapshot().lifecycle.unknownEffects, /known effect outcome/);
  const entries = fs.readdirSync(path.join(root, "state", "lifecycle-receipts"));
  const pendingReceipt = entries.find(name => name.endsWith(".json"));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "state", "lifecycle-receipts", pendingReceipt))).outcome, "pending");
  const restored = restart();
  t.after(() => restored.dispose());
  const staged = await restored.stage(candidate("1.0.33"));
  await assert.rejects(restored.activate(staged.revision, staged.staged.digest, "drained"), /incomplete or invalid receipt/);
  await assert.rejects(restored.activate(staged.revision, staged.staged.digest, "drained"),
    error => error.name === "ChatPluginActivationBlockedError");
  assert.equal(restored.snapshot().active.digest, bad.staged.digest);
});

test("durable journal identity prevents a replaced receipt directory from appearing clean", async t => {
  const { root, host, candidate, restart } = fixture(t);
  const seed = host.createLoop({ maxToolRounds: 30 });
  await seed.beforeRound(0, signal());
  await seed.close();
  const directory = path.join(root, "state", "lifecycle-receipts");
  fs.renameSync(directory, `${directory}-original`);
  fs.mkdirSync(directory, { mode: 0o700 });
  const restored = restart();
  t.after(() => restored.dispose());
  const staged = await restored.stage(candidate("1.0.35"));
  await assert.rejects(restored.activate(staged.revision, staged.staged.digest, "drained"), /directory identity changed/);
  assert.match(restored.snapshot().lifecycle.unknownEffects, /unavailable or invalid/);
  assert.equal(fs.existsSync(path.join(root, "state", "selection.json")), false);
});

test("durable lifecycle checks remain bound to the current owner storage scope", async t => {
  const { root, host, candidate } = fixture(t);
  const staged = await host.stage(candidate("1.0.34"));
  const storage = path.join(root, "state");
  fs.renameSync(storage, `${storage}-original`);
  fs.mkdirSync(storage, { mode: 0o700 });
  await assert.rejects(host.activate(staged.revision, staged.staged.digest, "drained"), /owner scope changed/);
  assert.match(host.snapshot().lifecycle.unknownEffects, /unavailable or invalid/);
  assert.equal(fs.existsSync(path.join(storage, "selection.json")), false);
});

test("drained activation never switches an active attempt, including between inference calls", async t => {
  const { root, host, candidate } = fixture(t);
  const baseline = host.snapshot().active.digest;
  const staged = await host.stage(candidate("1.0.20", customEngine));
  await host.runAttempt(async () => {
    const loop = host.createLoop({ maxToolRounds: 30 });
    await loop.beforeRound(0, signal());
    await loop.close();
    assert.equal(host.snapshot().processes.length, 0);
    await assert.rejects(host.activate(staged.revision, staged.staged.digest, "drained"),
      error => error.name === "ChatPluginActivationBlockedError" && error.activeAttempts === 1);
    assert.equal(host.snapshot().active.digest, baseline);
    assert.equal(fs.existsSync(path.join(root, "state", "selection.json")), false);
    const followup = host.createLoop({ maxToolRounds: 30 });
    await followup.beforeRound(1, signal());
    assert.equal(followup.summarizing, false);
    await followup.close();
  });
  await host.activate(staged.revision, staged.staged.digest, "drained");
  assert.equal(host.snapshot().active.digest, staged.staged.digest);
});

test("drained activation refuses unscoped engine resources and rechecks after waiting for selection lock", async t => {
  const { root, host, candidate } = fixture(t);
  const baseline = host.snapshot().active.digest;
  const staged = await host.stage(candidate("1.0.21", customEngine));
  const loop = host.createLoop({ maxToolRounds: 30 });
  await loop.beforeRound(0, signal());
  await assert.rejects(host.activate(staged.revision, staged.staged.digest, "drained"),
    error => error.name === "ChatPluginActivationBlockedError" && error.activeRequests === 1);
  assert.equal(host.snapshot().active.digest, baseline);
  await loop.close();
  const resource = host.createResource("convergence-start", "convergence-close", "",
    async () => { throw Error("unexpected host callback"); });
  try {
    await assert.rejects(host.activate(staged.revision, staged.staged.digest, "drained"),
      error => error.name === "ChatPluginActivationBlockedError" && error.engineResources === 1);
    assert.equal(host.snapshot().active.digest, baseline);
  } finally { await resource.close(); }
  const { withCrossProcessLockRejectAbandoned } = require(path.join(compiledRoot, "runtime/cross-process-lock"));
  let releaseLock, enteredLock;
  const entered = new Promise(resolve => { enteredLock = resolve; });
  const lockGate = new Promise(resolve => { releaseLock = resolve; });
  const holding = withCrossProcessLockRejectAbandoned(path.join(root, "state", "selection.lock"),
    "test activation race", 2000, async () => { enteredLock(); await lockGate; });
  await entered;
  const switching = host.activate(staged.revision, staged.staged.digest, "drained");
  let releaseAttempt;
  const attemptGate = new Promise(resolve => { releaseAttempt = resolve; });
  const attempt = host.runAttempt(async () => {
    releaseLock();
    await attemptGate;
  });
  try {
    await assert.rejects(switching, error => error.name === "ChatPluginActivationBlockedError" && error.activeAttempts === 1);
    assert.equal(host.snapshot().active.digest, baseline);
  } finally {
    releaseLock(); releaseAttempt();
    await holding; await attempt;
  }
  await host.activate(staged.revision, staged.staged.digest, "drained");
  assert.equal(host.snapshot().active.digest, staged.staged.digest);
});

test("drained selection waiting for a lock cannot publish after authority revocation", async t => {
  const { root, host, candidate, revoke } = fixture(t);
  const staged = await host.stage(candidate("1.0.24"));
  const baseline = host.snapshot().active.digest;
  const { withCrossProcessLockRejectAbandoned } = require(path.join(compiledRoot, "runtime/cross-process-lock"));
  let entered, release;
  const ready = new Promise(resolve => { entered = resolve; });
  const barrier = new Promise(resolve => { release = resolve; });
  const holder = withCrossProcessLockRejectAbandoned(path.join(root, "state", "selection.lock"),
    "test revoked activation", 2000, async () => { entered(); await barrier; });
  await ready;
  const activation = host.activate(staged.revision, staged.staged.digest, "drained");
  revoke();
  release();
  await holder;
  await assert.rejects(activation, error => error.name === "ChatPluginActivationBlockedError" && /authority/.test(error.detail));
  assert.equal(host.snapshot().active.digest, baseline);
  assert.equal(fs.existsSync(path.join(root, "state", "selection.json")), false);
});

test("two window authorities cannot silently overwrite each other's selection", async t => {
  const { host, candidate, restart } = fixture(t);
  const peer = restart();
  t.after(() => peer.dispose());
  await Promise.all([host.stage(candidate("1.0.11")), peer.stage(candidate("1.0.12"))]);
  const selected = host.snapshot();
  await host.activate(selected.revision, selected.staged.digest);
  const stale = peer.snapshot();
  await assert.rejects(peer.activate(stale.revision, stale.staged.digest), /Another window changed/);
});

test("native and SDK adapters execute the selected engine and surface its failure before provider effects", async t => {
  const { host, candidate } = fixture(t);
  await host.stage(candidate("1.0.13", `exports.abi='pkm.chat.engine/v1';exports.createLoop=()=>({
    limit:30,summarizing:false,record(){},beforeRound:async()=>{throw new Error('plugin-before-round');}
  });`));
  const staged = host.snapshot();
  await host.activate(staged.revision, staged.staged.digest);
  configureChatToolLoopFactory(request => host.createLoop(request));
  let effects = 0;
  const request = { signal: signal(), messages: [{ role: "user", content: "fixture" }], maxOutputTokens: 1024 };
  const model = { id: "fixture", name: "fixture", vendor: "fixture", maxInputTokens: 8192,
    maxOutputTokens: 1024, capabilities: { toolCalling: true },
    sendRequest: async () => { effects++; throw new Error("Provider must not dispatch"); } };
  const hostApi = { CancellationTokenSource: class { token = {}; cancel() {} dispose() {} } };
  await assert.rejects(nativeAdapter.streamVscodeChat(model, request, () => {}, hostApi), /plugin-before-round/);
  await assert.rejects(sdkAdapter.streamCopilotSdkChat({ ...model, vendor: "copilot-sdk", copilotSdk: { routed: false } },
    request, () => {}, {}, {
      client: async () => { effects++; throw new Error("SDK must not dispatch"); },
      token: async () => { effects++; throw new Error("SDK token must not be requested"); },
    }), /plugin-before-round/);
  assert.equal(effects, 0);
  assert.equal(host.snapshot().processes.length, 0);
});

test("invalid admission cannot leak an engine process", async t => {
  const { host } = fixture(t);
  configureChatToolLoopFactory(request => host.createLoop(request));
  assert.throws(() => host.createLoop({ maxToolRounds: 0 }), /round limit/);
  await assert.rejects(streamApiChat({
    provider: "openai-compatible", endpoint: "http://example.test/v1", apiKey: "fixture",
    model: "fixture", signal: signal(), messages: [{ role: "user", content: "fixture" }],
  }, () => {}), /HTTPS/);
  assert.equal(host.snapshot().processes.length, 0);
});

test("waiting for host review does not consume the engine RPC inactivity deadline", async t => {
  const { host } = fixture(t);
  let reviewStarted;
  const started = new Promise(resolve => { reviewStarted = resolve; });
  const loop = host.createLoop({ maxToolRounds: 1, onToolLoopNotice: (_, reviewSignal) => new Promise((_, reject) => {
    reviewStarted();
    reviewSignal.addEventListener("abort", () => reject(new Error("Cancelled review")), { once: true });
  }) });
  await loop.beforeRound(0, signal());
  const setTimeout = global.setTimeout;
  t.mock.method(global, "setTimeout", (callback, milliseconds, ...args) =>
    setTimeout(callback, milliseconds === 180_000 ? 100 : milliseconds, ...args));
  const controller = new AbortController();
  let settled = false;
  const pending = loop.beforeRound(1, controller.signal);
  pending.then(() => { settled = true; }, () => { settled = true; });
  await started;
  await new Promise(resolve => setTimeout(resolve, 220));
  assert.equal(settled, false, "Host input waiting must not be treated as a hung engine");
  controller.abort();
  await assert.rejects(pending, /cancel/i);
  await loop.close();
});
