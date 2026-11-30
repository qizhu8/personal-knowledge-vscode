const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { fileURLToPath } = require("node:url");
const { ChatContextPlanner, ContextCandidateLimitError } = require("../dist/chat/chat-context");
const { createPluginContextPlanner } = require("../dist/chat/chat-plugin-context-host");
const { ChatPluginHost } = require("../dist/chat/chat-plugin-host");
const { configureChatToolLoopFactory, streamApiChat } = require("../dist/chat/api-chat-client");
const Module = require("node:module");
const load = Module._load;
let nativeAdapter, sdkAdapter;
try {
  Module._load = function(name, ...args) { return name === "vscode" ? {} : load.call(this, name, ...args); };
  nativeAdapter = require("../dist/chat/api-chat-vscode");
  sdkAdapter = require("../dist/chat/api-chat-copilot-sdk");
} finally { Module._load = load; }

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-chat-plugin-test-"));
  let trusted = true;
  const facts = [];
  const options = {
    bundledRoot: path.resolve(__dirname, "../dist/chat-plugin"),
    worker: path.resolve(__dirname, "../dist/chat/chat-plugin-worker.js"),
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
    fs.cpSync(path.resolve(__dirname, "../dist/chat-plugin"), directory, { recursive: true });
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
  const { host } = fixture(t);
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
