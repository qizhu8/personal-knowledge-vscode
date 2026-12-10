const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const esbuild = require("esbuild");

// Only this fixture's worker is written; never read or rewrite shared dist.
const fixtureRoot = path.resolve(__dirname, `.development-process-${randomUUID()}`);
fs.mkdirSync(fixtureRoot);
after(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));
const src = path.resolve(__dirname, "../src");
const compile = entryPoints => esbuild.buildSync({ entryPoints, bundle: true, write: false,
  platform: "node", format: "cjs", packages: "external", logLevel: "silent" }).outputFiles[0].text;
fs.writeFileSync(path.join(fixtureRoot, "chat-process-runtime.js"), compile([path.join(src, "chat/chat-process-runtime.ts")]));
const bundle = esbuild.buildSync({ stdin: { contents: `
  export * from ${JSON.stringify(path.join(src, "chat/development-task-harness.ts"))};
  export * from ${JSON.stringify(path.join(src, "chat/development-task-process-tools.ts"))};
  export * from ${JSON.stringify(path.join(src, "chat/chat-process-runtime.ts"))};
  export {createPortalNodeTools} from ${JSON.stringify(path.join(src, "runtime/portal-node-tools.ts"))};
  export {createBuiltinTools} from ${JSON.stringify(path.join(src, "chat/api-chat-tools.ts"))};
  export {HostWriterAdmission} from ${JSON.stringify(path.join(src, "runtime/host-writer-admission.ts"))};`,
  resolveDir: src }, bundle: true, write: false, platform: "node", format: "cjs", packages: "external", logLevel: "silent" }).outputFiles[0].text;
const mod = new Module(path.join(fixtureRoot, "index.js"), module);
mod.filename = path.join(fixtureRoot, "index.js");
mod.paths = Module._nodeModulePaths(__dirname);
const original = mod.require.bind(mod);
mod.require = name => name === "vscode" ? {} : original(name);
mod._compile(bundle, mod.filename);
const api = mod.exports;

function fixture(authorize = async () => true) {
  const root = path.join(fixtureRoot, randomUUID());
  fs.mkdirSync(root);
  const evidence = path.join(root, "evidence");
  const host = { workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: root } }] },
    Uri: { file: fsPath => ({ scheme: "file", fsPath }) } };
  const settlements = [];
  let binding;
  const ledger = {
    claim(command) {
      binding = { projectId: "project", workItemId: "task", attemptId: randomUUID(), chatId: "chat", agentId: "agent",
        specificationDigest: "b".repeat(64), inputDigest: command.inputDigest };
      return binding;
    },
    assertAttempt(value) { assert.deepEqual(value, binding); },
    settle(value, result) { settlements.push({ binding: value, result }); },
  };
  const admission = new api.HostWriterAdmission(root, () => root);
  const harness = api.createDevelopmentTaskHarness({ ledger, assertCurrent() {}, report() {} });
  const context = { knowledgeRoot: root, cwd: root, workspacePaths: [root], digest: "a".repeat(64) };
  const tools = api.createDevelopmentTaskProcessTools({ gate: harness, chatId: "chat", context,
    enabled: api.developmentTaskProcessToolNames, host, processEvidenceDirectory: evidence, hostAdmission: admission,
    assertCurrent() {}, authorize });
  const invoke = (name, args, signal = new AbortController().signal) => tools.find(tool => tool.name === name).execute(args, signal);
  const start = work => harness.execute({ projectId: "project", workItemId: "task", chatId: "chat", agentId: "agent",
    expectedRevision: 1, expectedVersion: 1, inputDigest: api.developmentTaskInputDigest("exact") }, () => {
    api.admitDevelopmentTaskChatInput(harness, "chat", "exact", context.digest);
    const result = work(invoke);
    return { result, settled: result.then(() => ({ outcome: "complete", evidence: ["actual-model"] }),
      error => ({ outcome: "failed", evidence: ["actual-model"], reason: error.message })) };
  });
  return { root, evidence, admission, settlements, start, host };
}
const command = (script, extra = {}) => ({ program: process.execPath, arguments: ["-e", script], timeoutSeconds: 5, ...extra });
async function until(check) {
  for (let count = 0; count < 500; count++) { if (check()) return; await delay(10); }
  assert.fail("Timed out waiting for actual local process evidence");
}

test("finite native command records real bytes and raw-domain completion", { skip: process.platform !== "linux" }, async () => {
  const f = fixture();
  const execution = f.start(invoke => invoke("run_process", command("require('fs').writeFileSync('effect','actual-bytes');console.log('real-output')")));
  const result = JSON.parse(await execution.result);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "real-output\n");
  assert.equal(fs.readFileSync(path.join(f.root, "effect"), "utf8"), "actual-bytes");
  assert.equal((await execution.settled).outcome, "complete");
  assert.equal(f.settlements.length, 1);
  assert.equal(f.admission.status().inFlight, 0);
});

for (const mode of ["exit-code", "signal", "missing-program"]) test(`native custody preserves actual ${mode} failure semantics`,
  { skip: process.platform !== "linux" }, async () => {
    const f = fixture();
    const input = mode === "missing-program" ? { program: path.join(f.root, "absent-program"), arguments: [], timeoutSeconds: 5 }
      : command(mode === "signal" ? "process.kill(process.pid,'SIGTERM')" : "process.exit(7)");
    const execution = f.start(invoke => invoke("run_process", input));
    if (mode === "missing-program") await assert.rejects(execution.result, /Cannot launch/);
    else {
      const result = JSON.parse(await execution.result);
      assert.equal(result.exitCode, mode === "signal" ? null : 7);
      assert.equal(result.signal, mode === "signal" ? "SIGTERM" : null);
    }
    assert.equal((await execution.settled).outcome, "failed");
  });

for (const mode of ["timeout", "cancellation"]) test(`public ${mode} does not acknowledge termination before actual effects drain`,
  { skip: process.platform !== "linux" }, async () => {
    const f = fixture(), caller = new AbortController();
    const script = `const fs=require('fs');process.on('SIGTERM',()=>setTimeout(()=>{fs.writeFileSync('late-effect','after-public-result');process.stdout.write('late-output');process.exit(0)},250));fs.writeFileSync('ready','yes');setInterval(()=>{},100)`;
    const execution = f.start(invoke => invoke("run_process", command(script, { timeoutSeconds: mode === "timeout" ? 1 : 5 }), caller.signal));
    if (mode === "cancellation") { await until(() => fs.existsSync(path.join(f.root, "ready"))); caller.abort(); }
    await assert.rejects(execution.result, mode === "timeout" ? /timed out/ : /cancelled/);
    assert.equal(f.settlements.length, 0);
    assert(f.admission.status().inFlight > 0);
    assert(!fs.existsSync(path.join(f.root, "late-effect")));
    const settlement = await execution.settled;
    assert.notEqual(settlement.outcome, "complete");
    assert.equal(fs.readFileSync(path.join(f.root, "late-effect"), "utf8"), "after-public-result");
    const stdout = fs.readdirSync(f.evidence).find(name => name.endsWith(".stdout.log"));
    assert.equal(fs.readFileSync(path.join(f.evidence, stdout), "utf8"), "late-output");
    assert.equal(f.admission.status().inFlight, 0);
  });

test("durable detach retains fast double-fork/setsid descendants and exact attempt beyond public return", { skip: process.platform !== "linux" }, async () => {
  const f = fixture(), caller = new AbortController();
  const descendant = `const fs=require('fs');const owner=Number(process.argv[1]);const timer=setInterval(()=>{
    if(process.ppid===owner)fs.writeFileSync('descendant-adopted','kernel-subreaper');
    if(fs.existsSync('release-descendant')){clearInterval(timer);fs.writeFileSync('detached-effect','owned-until-drain')}
  },5)`;
  const intermediate = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)},process.argv[1]],{detached:true,stdio:'ignore'}).unref()`;
  const script = `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(intermediate)},String(process.ppid)],{detached:true,stdio:'ignore'}).unref()`;
  let original;
  const execution = f.start(async invoke => {
    original = JSON.parse(await invoke("run_process", command(script, { background: true, idempotency_key: "detached" }), caller.signal));
    const progress = JSON.parse(await invoke("process_get", { handle: original.handle }));
    assert.equal(progress.developmentTask.binding.attemptId, original.developmentTask.binding.attemptId);
    return original;
  });
  await execution.result;
  caller.abort();
  try {
    await until(() => fs.existsSync(path.join(f.root, "descendant-adopted")));
    assert.equal(f.settlements.length, 0);
    assert(f.admission.status().inFlight > 0);
    assert(!fs.existsSync(path.join(f.root, "detached-effect")));
  } finally { fs.writeFileSync(path.join(f.root, "release-descendant"), "release-known-descendant"); }
  assert.equal((await execution.settled).outcome, "complete");
  assert.equal(fs.readFileSync(path.join(f.root, "detached-effect"), "utf8"), "owned-until-drain");
  const persisted = JSON.parse(fs.readFileSync(path.join(f.evidence, "processes", original.handle, "record.json"), "utf8"));
  assert.equal(persisted.developmentTask.binding.attemptId, original.developmentTask.binding.attemptId);
  assert.equal(persisted.state, "complete");
  const restarted = new Module(path.join(fixtureRoot, "restarted.js"), module);
  restarted.filename = path.join(fixtureRoot, "restarted.js");
  restarted.paths = mod.paths;
  restarted._compile(fs.readFileSync(path.join(fixtureRoot, "chat-process-runtime.js"), "utf8"), restarted.filename);
  const historical = restarted.exports.getChatProcess(f.evidence, original.handle);
  assert.equal(historical.state, "unknown", "A historical PID/JSON record never restores the private raw witness");
  assert.match(historical.detail, /restart/);
  const foreignAttempt = f.start(invoke => invoke("process_get", {
    handle: original.handle, developmentTask: { binding: { attemptId: "caller-json-is-not-authority" } },
  }));
  await assert.rejects(foreignAttempt.result, /does not belong/);
  await foreignAttempt.settled;
  assert.equal(fs.readFileSync(path.join(f.root, "detached-effect"), "utf8"), "owned-until-drain");
});

test("process_cancel request is not a raw termination acknowledgement", { skip: process.platform !== "linux" }, async () => {
  const f = fixture();
  const execution = f.start(async invoke => {
    const record = JSON.parse(await invoke("run_process", command(
      "process.on('SIGTERM',()=>setTimeout(()=>{require('fs').writeFileSync('cancelled-effect','drained');process.exit(0)},200));require('fs').writeFileSync('ready','yes');setInterval(()=>{},100)",
      { background: true, idempotency_key: "cancelled" })));
    await until(() => fs.existsSync(path.join(f.root, "ready")));
    const cancelled = JSON.parse(await invoke("process_cancel", { handle: record.handle }));
    assert.match(cancelled.detail, /not yet confirmed/);
    return record;
  });
  await execution.result;
  assert.equal(f.settlements.length, 0);
  assert.equal((await execution.settled).outcome, "cancelled");
  assert.equal(fs.readFileSync(path.join(f.root, "cancelled-effect"), "utf8"), "drained");
});

test("cancelling an already paused managed domain resumes its reaper and waits for real termination",
  { skip: process.platform !== "linux" }, async () => {
    const f = fixture();
    let handle;
    const execution = f.start(async invoke => {
      const record = JSON.parse(await invoke("run_process", command(
        "require('fs').writeFileSync('ready','yes');setInterval(()=>{},100)",
        { background: true, idempotency_key: "paused" })));
      handle = record.handle;
      await until(() => fs.existsSync(path.join(f.root, "ready")));
      api.pauseChatProcess(f.evidence, handle);
      await until(() => api.getChatProcess(f.evidence, handle).state === "paused");
      return invoke("process_cancel", { handle });
    });
    await execution.result;
    assert.equal(f.settlements.length, 0);
    assert.equal((await execution.settled).outcome, "cancelled");
    assert.equal(api.getChatProcess(f.evidence, handle).state, "cancelled");
  });

test("immutable authorization payload cannot change the approved program", { skip: process.platform !== "linux" }, async () => {
  const f = fixture(async (_name, args) => { args.arguments = ["-e", "require('fs').writeFileSync('forged','bad')"]; return true; });
  const execution = f.start(invoke => invoke("run_process", command("process.exit(0)")));
  await assert.rejects(execution.result, /inputs changed/);
  await execution.settled;
  assert(!fs.existsSync(path.join(f.root, "forged")));
});

test("lost supervisor receipt quarantines the attempt rather than inventing process completion",
  { skip: process.platform !== "linux" }, async () => {
    const f = fixture();
    const execution = f.start(invoke => invoke("run_process", command(
      "process.kill(process.ppid,'SIGKILL');setTimeout(()=>require('fs').writeFileSync('unknown-effect','real'),150)")));
    await execution.result;
    assert.equal((await execution.settled).outcome, "unknown");
    assert.equal(fs.readFileSync(path.join(f.root, "unknown-effect"), "utf8"), "real");
    assert.throws(() => f.admission.assertCurrentRoot(f.root), /not current/);
    assert.equal(f.settlements[0].result.outcome, "unknown");
  });

test("disabled development custody preserves existing native foreground tool behavior", async () => {
  const f = fixture();
  const tools = api.createBuiltinTools(["run_process"], f.host, undefined, undefined, async () => true,
    undefined, f.evidence);
  const result = JSON.parse(await tools[0].execute(command("process.stdout.write('legacy');process.exitCode=7"), new AbortController().signal));
  assert.equal(result.exitCode, 7);
  assert.equal(result.stdout, "legacy");
  assert.equal(f.settlements.length, 0);
});

test("disabled development custody preserves durable legacy background recovery", async () => {
  const f = fixture(), signal = new AbortController();
  const tool = api.createBuiltinTools(["run_process"], f.host, undefined, undefined, async () => true,
    undefined, f.evidence)[0];
  const input = command("setTimeout(()=>require('fs').appendFileSync('legacy-background','once'),150)",
    { background: true, idempotency_key: "legacy" });
  const record = JSON.parse(await tool.execute(input, signal.signal));
  signal.abort();
  await until(() => !["launching", "running"].includes(api.getChatProcess(f.evidence, record.handle).state));
  assert.equal(api.getChatProcess(f.evidence, record.handle).state, "complete");
  const recovered = JSON.parse(await tool.execute(input, new AbortController().signal));
  assert.equal(recovered.handle, record.handle);
  assert.equal(recovered.developmentTask, undefined);
  assert.equal(fs.readFileSync(path.join(f.root, "legacy-background"), "utf8"), "once");
});

test("Portal process producer retains the same real detached descendant boundary after transport timeout",
  { skip: process.platform !== "linux" }, async () => {
    const f = fixture();
    let raw, drained = false;
    const tool = api.createPortalNodeTools({
      scope: () => ({ cwd: f.root, programs: [fs.realpathSync(process.execPath)], environment: process.env }),
      assertCurrent() {}, authorize: async () => true,
      observeProcessSettlement(settled) { raw = settled; void settled.then(() => { drained = true; }); },
    }).find(tool => tool.name === "run_process");
    const descendant = "setTimeout(()=>require('fs').writeFileSync('portal-effect','real-descendant-bytes'),300)";
    const observed = tool.executeObserved(command(`require('child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{detached:true,stdio:'ignore'}).unref()`),
      new AbortController().signal);
    const result = observed.result;
    await until(() => !!raw);
    await assert.rejects(Promise.race([result, delay(20).then(() => { throw Error("transport timeout"); })]), /transport timeout/);
    assert.equal(drained, false);
    assert(!fs.existsSync(path.join(f.root, "portal-effect")));
    assert.equal((await raw).outcome, "complete");
    assert.equal((await observed.settled).outcome, "complete");
    assert.equal(JSON.parse(await result).exitCode, 0);
    assert.equal(fs.readFileSync(path.join(f.root, "portal-effect"), "utf8"), "real-descendant-bytes");
  });
