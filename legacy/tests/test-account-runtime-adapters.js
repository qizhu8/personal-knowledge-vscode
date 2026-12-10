"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const { execFileSync } = require("node:child_process");
const modules = new Map();
function sourceModule(filename) {
  if (modules.has(filename)) return modules.get(filename).exports;
  const ts = require("typescript"), module = { exports: {} }, nativeRequire = createRequire(filename);
  modules.set(filename, module);
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "module", "exports", "__filename", "__dirname", code)(name => {
    assert.notEqual(name, "vscode", "account adapters must never evaluate a hidden native owner");
    const dependency = path.resolve(path.dirname(filename), `${name.replace(/\.js$/, "")}.ts`);
    return name.startsWith(".") && fs.existsSync(dependency) ? sourceModule(dependency) : nativeRequire(name);
  }, module, module.exports, filename, path.dirname(filename));
  return module.exports;
}
const load = name => sourceModule(path.resolve(__dirname, "../src", `${name}.ts`));
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test("private account MCP uses real protocol discovery, canonical CAS writes and a physical request drain", async () => {
  const directory = path.resolve(`.test-account-mcp-${randomUUID()}`);
  fs.mkdirSync(directory, { mode: 0o700 });
  const store = load("knowledge/filestore");
  store.setStorePath(directory);
  let allowed = true, started, release;
  const gateway = load("runtime/account-chat-mcp").createAccountChatMcp({
    assertCurrent() { if (!allowed) throw new Error("Custody revoked"); },
    observe: work => work(),
    async knowledge(operation, args) {
      if (operation === "note-list") {
        started?.resolve(); await release?.promise;
        return { items: store.noteList(), total: store.noteList().length };
      }
      const value = store.noteGet(args.key);
      if (operation === "note-get") return { value, digest: value ? digest(value) : "absent" };
      if (operation === "note-upsert") {
        if (args.expectedDigest !== (value ? digest(value) : "absent")) throw new Error("CAS conflict");
        return store.noteUpsert({ slug: args.key, content: args.content, title: args.key });
      }
      throw new Error("Unavailable fixture API");
    },
    system: async () => [],
  });
  let connection;
  try {
    connection = await gateway.connect(new AbortController().signal);
    assert(connection.catalog.some(item => item.name === "mcp_pkm_get_note" && item.hints.readOnlyHint));
    assert(connection.catalog.some(item => item.name === "mcp_pkm_save_note" && !item.hints.readOnlyHint));
    await connection.invoke("mcp_pkm_save_note", { key: "reviewed", content: "MCP_CANONICAL_OWNER", expectedDigest: "absent" },
      new AbortController().signal);
    assert.equal(store.noteGet("reviewed").content, "MCP_CANONICAL_OWNER");
    await assert.rejects(connection.invoke("mcp_pkm_save_note", {
      key: "reviewed", content: "NO_REPLAY", expectedDigest: "absent",
    }, new AbortController().signal), /No automatic replay/);
    assert.equal(store.noteGet("reviewed").content, "MCP_CANONICAL_OWNER");
    await assert.rejects(connection.invoke("mcp_pkm_execute_command", {}, new AbortController().signal), /not available/);
    started = deferred(); release = deferred();
    const pending = connection.invoke("mcp_pkm_list_notes", {}, new AbortController().signal);
    await started.promise;
    let drained = false;
    const close = gateway.close().then(() => { drained = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(drained, false);
    assert.equal(gateway.status().phase, "draining");
    await assert.rejects(connection.invoke("mcp_pkm_get_note", { key: "reviewed" }, new AbortController().signal), /draining/);
    release.resolve(); await pending; await close;
    assert.equal(gateway.status().phase, "drained");
    assert.equal(gateway.status().connections, 0);
    allowed = false;
    await assert.rejects(gateway.connect(new AbortController().signal), /Custody revoked/);
  } finally { release?.resolve(); await gateway.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test("account recall includes canonical Scripts, Research and Recipes without claiming a model invocation", async () => {
  const directory = path.resolve(`.test-account-recall-${randomUUID()}`), root = path.join(directory, "root");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const store = load("knowledge/filestore"), scripts = load("knowledge/storage");
  store.setStorePath(root); scripts.setStorePath(root);
  scripts.scriptSave("fractal.py", "print('fractal chromatography protocol')", { create: true, expectedDigest: "absent" });
  store.paperUpsert({ slug: "fractal", title: "Fractal chromatography", content: "Fractal chromatography research protocol." });
  const definition = load("workflows/workflow-contracts").compileWorkflowDefinitionV1({
    schema: "pkm.workflow.definition/v1", spec: { inputs: {}, outputs: {},
      nodes: [{ nodeId: "work", kind: "pkm.step.noop/v1", config: {}, dependsOn: [] }],
      completion: { requiredNodes: ["work"] } },
  });
  assert(definition.ok);
  new (load("workflows/recipe-filesystem-store").RecipeFilesystemStore)(path.join(root, ".pkm/state")).put({
    recipeId: "recipe_fractal", scope: "global", name: "Fractal chromatography",
    description: "Fractal chromatography procedure", definition: definition.model,
    executableDigest: definition.executableDigest, revision: 1,
  });
  const { HostWriterAdmission } = load("runtime/host-writer-admission");
  const admission = new HostWriterAdmission(root, () => root);
  const make = applications => load("runtime/account-chat-retrieval").createAccountChatRetrieval({
    directory, root, extensionPath: path.resolve(__dirname, ".."), applications,
    assertCurrent() {}, python() { throw new Error("No reviewed Python"); }, admission,
  });
  const full = make(["research"]);
  try {
    const result = await full.retrieval("fractal chromatography", new AbortController().signal);
    assert.deepEqual(new Set(result.candidates.map(item => item.kind)), new Set(["script", "research", "recipe"]));
    assert.equal(result.invocation.modelInvoked, false);
    assert.equal(result.invocation.servedRoute, "lexical");
    full.retrieval.refreshSourceValidation();
    assert(result.candidates.every(item => full.retrieval.sourceIsCurrent(item)));
    scripts.scriptSave("fractal.py", "print('changed')", { expectedDigest: createHash("sha256").update("print('fractal chromatography protocol')").digest("hex") });
    full.retrieval.refreshSourceValidation();
    assert.equal(full.retrieval.sourceIsCurrent(result.candidates.find(item => item.kind === "script")), false);
    const disabled = make([]);
    assert(!disabled.snapshot().documents.some(item => item.content_type === "research"));
    await assert.rejects(disabled.refresh(), /disabled/);
    await disabled.close();
  } finally { await full.close(); await admission.drain(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test("optional account retrieval runs the canonical worker and proves its last-owner shutdown", { timeout: 60000 }, async () => {
  const directory = path.resolve(`.test-account-worker-${randomUUID()}`), root = path.join(directory, "root");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const sourcePython = fs.realpathSync(process.env.PKM_TEST_PYTHON || execFileSync("which", ["python3"], { encoding: "utf8" }).trim());
  const home = path.join(directory, "python"), program = path.join(home, "bin/python3");
  fs.mkdirSync(path.dirname(program), { recursive: true, mode: 0o700 });
  fs.symlinkSync(path.join(path.dirname(path.dirname(sourcePython)), "lib"), path.join(home, "lib"), "dir");
  fs.copyFileSync(sourcePython, program); fs.chmodSync(program, 0o700);
  const store = load("knowledge/filestore");
  store.setStorePath(root);
  store.noteUpsert({ slug: "chromatography", title: "Chromatography protocol", content: "Fractal chromatography elution protocol." });
  const admission = new (load("runtime/host-writer-admission").HostWriterAdmission)(root, () => root);
  const system = load("runtime/account-system-applications").createAccountSystemApplications({
    directory, root, extensionPath: path.resolve(__dirname, ".."), sessionId: randomUUID(), assertCurrent() {}, admission,
  });
  let retrieval, worker;
  try {
    await system.review("configure-python", { program }, async () => true);
    retrieval = load("runtime/account-chat-retrieval").createAccountChatRetrieval({
      directory, root, extensionPath: path.resolve(__dirname, ".."), applications: ["retrieval"],
      assertCurrent() {}, python: system.python, admission,
    });
    await retrieval.refresh();
    const result = await retrieval.retrieval("chromatography elution", new AbortController().signal);
    assert.equal(result.invocation.requestedRoute, "dual");
    assert(result.invocation.readyGeneration > 0);
    assert.equal(result.invocation.modelInvoked, false, "an unconfigured embedding model must not be reported as invoked");
    assert(result.candidates.some(item => item.kind === "note" && item.content.includes("elution")));
    assert.equal(retrieval.status().workerCreated, true);
    worker = JSON.parse(fs.readFileSync(path.join(directory, "retrieval/worker.json"), "utf8"));
    await retrieval.close();
    assert(!fs.existsSync(path.join(directory, "retrieval/worker.json")));
    try { process.kill(worker.pid, 0); assert.match(fs.readFileSync(`/proc/${worker.pid}/stat`, "utf8"), /\) [ZX] /); }
    catch (error) { if (error.code !== "ESRCH" && error.code !== "ENOENT") throw error; }
    await admission.drain();
  } finally { await retrieval?.close(); system.dispose(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test("account Memory launches the explicitly reviewed Python and persists only private storage", { timeout: 30000 }, async () => {
  const directory = path.resolve(`.test-account-memory-${randomUUID()}`);
  fs.mkdirSync(directory, { mode: 0o700 });
  const python = fs.realpathSync(["/usr/bin/python3.11", "/usr/bin/python3.10",
    execFileSync("which", ["python3"], { encoding: "utf8" }).trim()].find(filename =>
      fs.existsSync(filename) && !(fs.statSync(filename).mode & 0o022)));
  const { createAccountSystemApplications } = load("runtime/account-system-applications");
  const { HostWriterAdmission } = load("runtime/host-writer-admission");
  const admission = new HostWriterAdmission(directory, () => directory);
  const system = createAccountSystemApplications({ directory, root: directory, extensionPath: path.resolve(__dirname, ".."),
    sessionId: randomUUID(), assertCurrent() {}, admission });
  let memory;
  try {
    assert.throws(() => system.python(), /Review an exact Python/);
    await assert.rejects(system.api("configure-python", { program: python, reviewed: true }), /review/i);
    await system.review("configure-python", { program: python }, async () => true);
    const pinned = system.python();
    assert.equal(pinned, python);
    memory = new (load("memory/chat-memory-service").ChatMemoryService)({
      python: pinned, extensionRoot: path.resolve(__dirname, ".."), database: path.join(directory, "private/memory.sqlite3"),
      identity: "account-runtime-proof",
    });
    const snapshot = await memory.inspect("account-proof/chat-proof");
    assert(snapshot && typeof snapshot === "object");
    assert(fs.existsSync(path.join(directory, "private/memory.sqlite3")));
  } finally { await memory?.close(); system.dispose(); await admission.drain(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test("reviewed native capabilities are client-scoped and drive the canonical model transport without native command forwarding", async () => {
      const { createAccountNativeCapabilities } = load("runtime/account-native-capabilities");
      const events = [], uncertain = [], clientId = randomUUID(), outsider = randomUUID();
      let automatic = false, bridge;
      bridge = createAccountNativeCapabilities({ root: __dirname, workspacePaths: [__dirname], assertCurrent() {},
        markUncertain: detail => uncertain.push(detail),
        send(event) {
          events.push(event);
          if (!automatic || event.operation === "cancel") return;
          if (event.operation === "models.infer") {
            queueMicrotask(() => { void (async () => {
              await bridge.control(clientId, "stream", { requestId: event.requestId, sequence: 0,
                parts: [{ kind: "text", value: "CANONICAL_REVIEWED_NATIVE_REPLY" }] });
              await bridge.control(clientId, "reply", { requestId: event.requestId, ok: true, value: { completed: true, sequence: 1 } });
            })(); });
            return;
          }
          const value = event.operation === "models.discover" ? [{
            id: "fixture-native", vendor: "copilot", name: "Reviewed fixture", maxInputTokens: 32768,
            capabilities: { toolCalling: true, imageInput: false },
          }] : event.operation === "models.countTokens" ? 5 : { document: "Scoped editor fixture" };
          queueMicrotask(() => { void bridge.control(clientId, "reply", { requestId: event.requestId, ok: true, value }); });
        } });
      try {
        assert.throws(() => bridge.native("native model discovery"), /reviewed attached native models/);
        const attaching = bridge.control(clientId, "attach", { capabilities: ["models", "editor-context", "debug-inspection"] });
        assert.equal(events[0].operation, "review");
        await assert.rejects(bridge.control(outsider, "reply", { requestId: events[0].requestId, ok: true, value: true }), /another client/);
        assert.equal(bridge.status().attached, false);
        await bridge.control(clientId, "reply", { requestId: events[0].requestId, ok: true, value: true });
        await attaching;
        automatic = true;
        const host = bridge.native("native model discovery"), models = await host.lm.selectChatModels();
        assert.equal(models.length, 1);
        let reply = "";
        await load("chat/api-chat-vscode").streamVscodeChat(models[0], {
          messages: [{ role: "user", content: "Use the reviewed synthetic model." }],
          signal: new AbortController().signal, maxOutputTokens: 8,
        }, text => { reply += text; }, bridge.native("native model inference"));
        assert.equal(reply, "CANONICAL_REVIEWED_NATIVE_REPLY");
        assert(events.some(event => event.operation === "models.countTokens"));
        assert(events.some(event => event.operation === "models.infer"));
        assert(bridge.toolsAvailable);
        const tools = bridge.native("native tools").lm.tools;
        assert.deepEqual(tools.map(tool => tool.name), ["account_editor_context", "account_debug_inspect"]);
        assert.throws(() => bridge.native("native commands"), /does not support native commands/);
        automatic = false;
        const token = new host.CancellationTokenSource();
        const response = await models[0].sendRequest([host.LanguageModelChatMessage.User("Accepted provider request")], {}, token.token);
        const infer = events.at(-1), iterator = response.stream[Symbol.asyncIterator]();
        await assert.rejects(bridge.control(outsider, "stream", { requestId: infer.requestId, sequence: 0,
          parts: [{ kind: "text", value: "Wrong client" }] }), /another client/);
        await bridge.control(clientId, "stream", { requestId: infer.requestId, sequence: 0,
          parts: [{ kind: "text", value: "FIRST_TOKEN_BEFORE_FINAL" }] });
        assert.equal((await iterator.next()).value.value, "FIRST_TOKEN_BEFORE_FINAL");
        assert.equal(bridge.status().inFlight, 1, "first token is observable before provider completion");
        const pending = iterator.next();
        await assert.rejects(bridge.control(clientId, "stream", { requestId: infer.requestId, sequence: 0,
          parts: [{ kind: "text", value: "DUPLICATE_MUST_NOT_BE_REPLAYED" }] }), /sequence changed/);
        await assert.rejects(pending, /cancelled/);
        const detached = await models[0].sendRequest([host.LanguageModelChatMessage.User("Provider request on disconnect")], {}, token.token);
        const pendingDetach = detached.stream[Symbol.asyncIterator]().next();
        bridge.detach(clientId);
        await assert.rejects(pendingDetach, /detached/);
        assert(uncertain.some(detail => /detached/.test(detail)));
        assert.equal(bridge.toolsAvailable, false);
        assert.throws(() => bridge.native("native model inference"), /reviewed attached/);
        const late = bridge.control(clientId, "attach", { capabilities: ["models"] });
        const review = events.at(-1);
        const replied = bridge.control(clientId, "reply", { requestId: review.requestId, ok: true, value: true });
        bridge.detach(clientId);
        await replied;
        await assert.rejects(late, /review was detached/);
        assert.equal(bridge.status().attached, false);
      } finally { bridge.dispose(); }
    });
