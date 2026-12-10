const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { randomUUID, createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const { spawnSync } = require("node:child_process");
const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
const runtimePlugin = path.join(dist, "chat-runtime-plugin");

const modules = new Map();
function sourceModule(filename) {
  assert.notEqual(path.basename(filename), "api-chat-view.ts", "portable Host must not load or construct the business controller from Host Chat code");
  if (modules.has(filename)) return modules.get(filename).exports;
  const ts = require("typescript"), module = { exports: {} }, nativeRequire = createRequire(filename);
  modules.set(filename, module);
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "module", "exports", "__filename", "__dirname", code)(name => {
    assert.notEqual(name, "vscode", "the independent controller must never load VS Code");
    const dependency = path.resolve(path.dirname(filename), `${name.replace(/\.js$/, "")}.ts`);
    return name.startsWith(".") && fs.existsSync(dependency) ? sourceModule(dependency) : nativeRequire(name);
  }, module, module.exports, filename, path.dirname(filename));
  return module.exports;
}
const load = name => sourceModule(path.resolve(__dirname, "../src", `${name}.ts`));
const { createPortableApiChat, preparePortableUiStaging, transferPortableUiRetirement } = load("chat/portable-api-chat");
const { renderChatPage } = load("host/chat-renderer");
const { HostEventSource } = load("host/webview");
const { createAccountChatMcp } = load("runtime/account-chat-mcp");
const { createAccountNativeCapabilities } = load("runtime/account-native-capabilities");

function state() {
  const entries = new Map();
  return { get: (name, fallback) => entries.has(name) ? entries.get(name) : fallback,
    update: async (name, value) => { entries.set(name, value); } };
}
function fixture(directory, endpoint) {
  const root = path.join(directory, "root"), storage = path.join(directory, "global"), assets = path.join(directory, "assets");
  for (const folder of [root, storage, assets]) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const name of ["api-chat.html", "api-chat.js", "api-chat.css", "api-chat-library.js", "host-health.js"])
    fs.copyFileSync(path.resolve(__dirname, "../src/webview", name), path.join(assets, name));
  for (const name of ["codicon.css", "codicon.ttf"])
    fs.copyFileSync(path.resolve(__dirname, "../node_modules/@vscode/codicons/dist", name), path.join(assets, name));
  const workspaceState = state(), globalState = state();
  const context = { extensionPath: path.resolve(__dirname, ".."), globalStorageUri: { fsPath: storage },
    workspaceState, globalState, subscriptions: [],
    secrets: { get: async () => "synthetic-local-http-key", store: async () => {}, delete: async () => {} } };
  const configuration = {
    aiModel: "gpt-4o-mini", apiChatProvider: "openai-compatible", aiEndpoint: endpoint,
    apiChatCapabilityProfile: "legacy", apiChatActivityCreditLimit: -1,
    apiChatModelProfiles: [{ id: "gpt-4o-mini", model: "gpt-4o-mini", status: "active",
      contextWindow: 128_000, maxOutputTokens: 4096 }],
  };
  const config = { get: (key, fallback) => key in configuration ? configuration[key] : fallback,
    update: async (key, value) => { configuration[key] = value; } };
  const notifications = [];
  const dialogs = Object.fromEntries(["showQuickPick", "showWarningMessage", "showInformationMessage", "showErrorMessage", "showInputBox"]
    .map(name => [name, async (...args) => { notifications.push({ name, args }); return undefined; }]));
  let authorized = true;
  const options = { runtimePlugin: { directory: runtimePlugin }, context, authorization: { root, assertCurrent: () => { if (!authorized) throw new Error("Synthetic custody revoked"); } },
    workspacePaths: [root], isTrusted: () => true, configuration: () => config, dialogs,
    retrieval: async () => [],
    render: (view, _context, restoreNavigation) => {
      view.webview.html = renderChatPage({ assets, pluginUi: path.join(options.runtimePlugin.directory, "ui"), cspSource: "'self'", restoreNavigation,
        resource: filename => `http://127.0.0.1/synthetic-assets/${path.basename(filename)}` });
    } };
  const disposed = new HostEventSource(), visibility = new HostEventSource(), messages = [];
  const view = { visible: true, onDidDispose: disposed.event, onDidChangeVisibility: visibility.event,
    webview: { html: "", options: {}, postMessage: async message => { messages.push(structuredClone(message)); return true; } } };
  return { options, view, messages, notifications, detach: () => disposed.fire(),
    revoke: () => { authorized = false; } };
}

test("Manager owner refuses an older business artifact before any role port or model is called", async () => {
  const directory = fs.mkdtempSync(path.join(__dirname, ".pkm-manager-protocol-"));
  try {
    const setup = fixture(directory, "http://127.0.0.1:1/no-inference"), older = path.join(directory, "older-plugin");
    await require("../scripts/build-chat-runtime-plugin").buildChatRuntimePlugin(older);
    const entry = path.join(older, "controller.cjs"), manifestPath = path.join(older, "manifest.json");
    fs.appendFileSync(entry, "\nmodule.exports = { ...module.exports, managerRoleProtocol: undefined };\n");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.files["controller.cjs"] = createHash("sha256").update(fs.readFileSync(entry)).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    setup.options.runtimePlugin = { directory: older };
    let calls = 0;
    setup.options.manager = Object.fromEntries(["projects", "inspect", "bind", "checkpoint", "tree", "enqueue", "assertExecution"]
      .map(name => [name, () => { calls++; throw new Error("Unadmitted Manager port"); }]));
    assert.throws(() => createPortableApiChat(setup.options), /explicit Manager role enforcement in this older runtime artifact/);
    assert.equal(calls, 0);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("private retirement transfers the exact held business permit while known stable UI custody stays durable and admission stays fenced", async () => {
  for (const mode of ["commit", "pending-control", "scope-drift", "unknown-control"]) {
    const directory = fs.mkdtempSync(path.join(__dirname, ".pkm-retirement-transfer-"));
    let controller, preparation, transferred, pending;
    try {
      const setup = fixture(directory, "http://127.0.0.1:1/no-inference");
      controller = createPortableApiChat(setup.options);
      let prepares = 0, commits = 0, current = true;
      const prepare = controller.prepareRetirement.bind(controller);
      controller.prepareRetirement = () => {
        prepares++;
        const held = prepare();
        return { commit() { commits++; held.commit(); }, release: held.release };
      };
      const scope = Object.freeze({ assertCurrent() {
        setup.options.authorization.assertCurrent();
        if (!current) throw Error("Original private census/source scope changed");
      } });
      preparation = preparePortableUiStaging(controller, scope);
      await assert.rejects(controller.agentControl("list", {}), /preparing retirement/);
      assert.throws(() => transferPortableUiRetirement(controller, preparation, {}), /original controller/);
      assert.throws(() => transferPortableUiRetirement({ ...controller }, preparation, scope), /original controller/);
      assert.throws(() => transferPortableUiRetirement(controller, {}, scope), /original controller/);
      if (mode.endsWith("control")) {
        pending = preparation.enroll();
        const { PluginLifecycleJournal } = load("runtime/plugin-lifecycle");
        const { createPresentationLifecycle } = load("runtime/presentation-lifecycle");
        const storage = setup.options.context.globalStorageUri.fsPath;
        const uiJournal = new PluginLifecycleJournal(path.join(storage, "presentation-custody"));
        assert.equal(new PluginLifecycleJournal(storage).hasUncertainty(), false);
        assert.equal(uiJournal.hasUncertainty(), true);
        assert.throws(() => createPresentationLifecycle(storage, setup.options.authorization.root, () => {}), /unresolved receipts/);
        if (mode === "unknown-control") {
          pending.settle("unknown"); pending = undefined;
          assert.throws(() => transferPortableUiRetirement(controller, preparation, scope), /unknown effects/);
          assert.throws(() => preparation.release(), /unknown-effects/);
          assert.equal(uiJournal.hasUncertainty(), true);
          assert.equal(commits, 0);
        } else {
          transferred = transferPortableUiRetirement(controller, preparation, scope);
          transferred.commit();
          assert.equal(commits, 1);
          assert.equal(uiJournal.hasUncertainty(), true, "Business retirement must not settle or reparent the original UI lease.");
          await assert.rejects(controller.agentControl("list", {}), /closed/);
          pending.settle("known"); pending = undefined;
          assert.equal(uiJournal.hasUncertainty(), false);
          createPresentationLifecycle(storage, setup.options.authorization.root, () => {}).assertSettled();
          transferred.release();
          assert.throws(() => transferPortableUiRetirement(controller, preparation, scope), /one-use/);
        }
        assert.equal(prepares, 1);
        continue;
      }
      transferred = transferPortableUiRetirement(controller, preparation, scope);
      assert.throws(() => transferPortableUiRetirement(controller, preparation, scope), /one-use/);
      assert.throws(() => preparation.release(), /publication coordinator/);
      assert.throws(() => preparation.enroll(), /transferred/);
      await assert.rejects(controller.agentControl("list", {}), /preparing retirement/);
      if (mode === "scope-drift") {
        current = false;
        assert.throws(() => transferred.commit(), /scope changed/);
        assert.throws(() => transferred.commit(), /no longer usable/);
        assert.equal(commits, 0);
      } else {
        transferred.commit();
        assert.equal(commits, 1);
        assert.throws(() => transferred.commit(), /no longer usable/);
      }
      transferred.release(); transferred.release();
      assert.equal(prepares, 1, "The original held permit was transferred, never reacquired.");
      if (mode === "scope-drift") { preparation.release(); await controller.agentControl("list", {}); }
      else await assert.rejects(controller.agentControl("list", {}), /closed/);
    } finally {
      pending?.settle("unknown");
      transferred?.release();
      controller?.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("independently versioned full runtime generations preserve real Chat storage and reject ABI, digest and payload drift", { timeout: 30000 }, async () => {
  const directory = path.resolve(`.test-chat-runtime-artifact-${randomUUID()}`);
  const second = path.join(directory, "runtime-v2");
  const { buildChatRuntimePlugin } = require("../scripts/build-chat-runtime-plugin");
  let controller, next;
  try {
    await buildChatRuntimePlugin(second, "2.4.1");
    const oldHtml = path.join(second, "ui/api-chat.html"), oldManifest = path.join(second, "manifest.json");
    fs.writeFileSync(oldHtml, fs.readFileSync(oldHtml, "utf8")
      .replace('  <meta name="pkm-application-producers" content="pkm.presentation.application-sources/v1:state,delta">\n', "")
      .replace('  <meta name="pkm-state-projection-producer" content="pkm.presentation.state-replacement/v1">\n', "")
      .replace('  <meta name="pkm-text-append-producer" content="pkm.presentation.text-coverage/v1">\n', "")
      .replace('  <meta name="pkm-terminal-text-producer" content="pkm.presentation.terminal-text/v1">\n', "")
      .replace('  <meta name="pkm-host-dialog-producer" content="pkm.presentation.host-dialog/v1">\n', "")
      .replace('  <meta name="pkm-ui-state-producer" content="pkm.presentation.ui-state/v1">\n', "")
      .replace('  <meta name="pkm-ui-input-recovery-producer" content="pkm.presentation.ui-input-recovery/v1">\n', "")
      .replace('  <meta name="pkm-ui-transfer-producer" content="pkm.presentation.ui-transfer/v1">\n', "")
      .replace('  <meta name="pkm-ui-staging-producer" content="pkm.presentation.ui-staging/v1">\n', "")
      .replace('  <meta name="pkm-ui-retirement-producer" content="pkm.presentation.ui-retirement/v1">\n', "")
      .replace('  <meta name="pkm-production-adoption-producer" content="pkm.presentation.production-adoption/v1:plain-text">\n', "")
      .replace('  <meta name="pkm-candidate-readonly-producer" content="pkm.presentation.candidate-readonly/v1:plain-text">\n', "")
      .replace('  <meta name="pkm-presentation-only-producer" content="pkm.presentation.render-only/v1:plain-text">\n', "")
      .replace('  <meta name="pkm-candidate-dom-producer" content="pkm.presentation.candidate-dom/v1:plain-text">\n', "")
      .replace('  <meta name="pkm-candidate-ui-custody-producer" content="pkm.presentation.candidate-ui-custody/v1:plain-text">\n', ""));
    const oldPin = JSON.parse(fs.readFileSync(oldManifest, "utf8"));
    oldPin.files["ui/api-chat.html"] = createHash("sha256").update(fs.readFileSync(oldHtml)).digest("hex");
    fs.writeFileSync(oldManifest, JSON.stringify(oldPin));
    const setup = fixture(directory, "http://127.0.0.1:1/no-inference");
    controller = createPortableApiChat(setup.options);
    const created = await controller.agentControl("create", { title: "Artifact-owned durable conversation" });
    const original = controller.runtimePlugin;
    controller.dispose(); controller = undefined;
    setup.options.runtimePlugin = { directory: second };
    next = createPortableApiChat(setup.options);
    assert.equal(next.runtimePlugin.version, "2.4.1");
    assert.notEqual(next.runtimePlugin.digest, original.digest);
    assert.deepEqual([...next.runtimePlugin.presentationApplications], []);
    const persisted = await next.agentControl("list", {});
    assert.match(JSON.stringify(persisted), /Artifact-owned durable conversation/);
    assert.match(JSON.stringify(persisted), new RegExp(created.chatId));
    const receive = next.attachBrowserView(setup.view);
    await receive({ type: "ready" });
    assert.match(setup.view.webview.html, /pkm-chat-loading/);
    fs.appendFileSync(path.join(second, "ui/api-chat.css"), "\n/* altered after admission */\n");
    await assert.rejects(next.agentControl("list", {}), /generation changed/);
    next.dispose(); next = undefined;
    assert.throws(() => createPortableApiChat(setup.options), /digest mismatch/);
    await buildChatRuntimePlugin(second, "2.4.1");
    const manifestPath = path.join(second, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.abi = "pkm.chat.controller/v999";
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => createPortableApiChat(setup.options), /ABI.*incompatible/);
    await buildChatRuntimePlugin(second, "2.4.1");
    setup.options.runtimePlugin.assertResource = () => { throw new Error("Synthetic reviewed account payload rejected plugin"); };
    assert.throws(() => createPortableApiChat(setup.options), /reviewed account payload rejected/);
  } finally { controller?.dispose(); next?.dispose(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test("reviewed transfer, staging and retirement producers require exact unique declarations and finite recovery dependencies", async t => {
  const directory = fs.mkdtempSync(path.join(__dirname, ".pkm-transfer-producer-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const { buildChatRuntimePlugin } = require("../scripts/build-chat-runtime-plugin");
  const { verifyChatRuntimePlugin } = load("chat/chat-runtime-plugin-loader");
  await buildChatRuntimePlugin(directory);
  const htmlPath = path.join(directory, "ui/api-chat.html"), manifestPath = path.join(directory, "manifest.json");
  const html = fs.readFileSync(htmlPath, "utf8"), manifest = JSON.parse(fs.readFileSync(manifestPath));
  const declaration = '  <meta name="pkm-ui-transfer-producer" content="pkm.presentation.ui-transfer/v1">\n';
  for (const changed of [html.replace(declaration, declaration + declaration),
    html.replace(declaration, declaration.replace("/v1", "/v999")),
    html.replace('  <meta name="pkm-ui-input-recovery-producer" content="pkm.presentation.ui-input-recovery/v1">\n', "")]) {
    fs.writeFileSync(htmlPath, changed);
    manifest.files["ui/api-chat.html"] = createHash("sha256").update(changed).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => verifyChatRuntimePlugin(directory), /transfer declaration is incompatible/);
  }
  const staging = '  <meta name="pkm-ui-staging-producer" content="pkm.presentation.ui-staging/v1">\n';
  for (const changed of [html.replace(staging, staging + staging), html.replace(staging, staging.replace("/v1", "/v999")),
    html.replace('  <meta name="pkm-application-producers" content="pkm.presentation.application-sources/v1:state,delta">\n', "")]) {
    fs.writeFileSync(htmlPath, changed);
    manifest.files["ui/api-chat.html"] = createHash("sha256").update(changed).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => verifyChatRuntimePlugin(directory), /staging declaration|state replacement producer/);
  }
  const candidate = '  <meta name="pkm-candidate-readonly-producer" content="pkm.presentation.candidate-readonly/v1:plain-text">\n';
  const retirement = '  <meta name="pkm-ui-retirement-producer" content="pkm.presentation.ui-retirement/v1">\n';
  for (const changed of [html.replace(retirement, retirement + retirement),
    html.replace(retirement, retirement.replace("/v1", "/v999")), html.replace(staging, "")]) {
    fs.writeFileSync(htmlPath, changed);
    manifest.files["ui/api-chat.html"] = createHash("sha256").update(changed).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => verifyChatRuntimePlugin(directory), /source retirement declaration is incompatible/);
  }
  const adoption = '  <meta name="pkm-production-adoption-producer" content="pkm.presentation.production-adoption/v1:plain-text">\n';
  for (const changed of [html.replace(adoption, adoption + adoption),
    html.replace(adoption, adoption.replace("/v1", "/v999")), html.replace(retirement, "")]) {
    fs.writeFileSync(htmlPath, changed);
    manifest.files["ui/api-chat.html"] = createHash("sha256").update(changed).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => verifyChatRuntimePlugin(directory), /production adoption declaration is incompatible/);
  }
  for (const changed of [html.replace(candidate, candidate + candidate), html.replace(candidate, candidate.replace("/v1", "/v999"))]) {
    fs.writeFileSync(htmlPath, changed);
    manifest.files["ui/api-chat.html"] = createHash("sha256").update(changed).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => verifyChatRuntimePlugin(directory), /read-only candidate declaration/);
  }
  const render = '  <meta name="pkm-presentation-only-producer" content="pkm.presentation.render-only/v1:plain-text">\n';
  for (const changed of [html.replace(render, render + render), html.replace(render, render.replace("/v1", "/v999"))]) {
    fs.writeFileSync(htmlPath, changed);
    manifest.files["ui/api-chat.html"] = createHash("sha256").update(changed).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => verifyChatRuntimePlugin(directory), /presentation-only declaration/);
  }
  const dom = '  <meta name="pkm-candidate-dom-producer" content="pkm.presentation.candidate-dom/v1:plain-text">\n';
  for (const changed of [html.replace(dom, dom + dom), html.replace(dom, dom.replace("/v1", "/v999")), html.replace(render, "")]) {
    fs.writeFileSync(htmlPath, changed);
    manifest.files["ui/api-chat.html"] = createHash("sha256").update(changed).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => verifyChatRuntimePlugin(directory), /candidate DOM declaration/);
  }
  const custody = '  <meta name="pkm-candidate-ui-custody-producer" content="pkm.presentation.candidate-ui-custody/v1:plain-text">\n';
  for (const changed of [html.replace(custody, custody + custody), html.replace(custody, custody.replace("/v1", "/v999")), html.replace(dom, "")]) {
    fs.writeFileSync(htmlPath, changed);
    manifest.files["ui/api-chat.html"] = createHash("sha256").update(changed).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => verifyChatRuntimePlugin(directory), /candidate UI custody declaration/);
  }
});

test("actual artifact full-state producer binds complete stored projections without accepting caller replacement authority", async () => {
  const directory = path.resolve(`.test-chat-projection-producer-${randomUUID()}`);
  let controller;
  try {
    const setup = fixture(directory, "http://127.0.0.1:1/no-inference");
    controller = createPortableApiChat(setup.options);
    const created = await controller.agentControl("create", { title: "Persisted authoritative projection" });
    const { PresentationFrame, stateReplacementProtocol } = load("runtime/presentation-frame");
    const frame = new PresentationFrame({ owner: "real-artifact-owner", generation: controller.runtimePlugin.digest, revision: 1 },
      { assertCurrent: setup.options.authorization.assertCurrent, applicationKinds: controller.runtimePlugin.presentationApplications,
        stateReplacement: controller.runtimePlugin.stateReplacementSupported,
        enroll: kind => controller.enrollPresentationReceipt(kind), hasOutstandingReceipts: () => controller.hasPresentationReceipts() });
    frame.receipt({ ...frame.identity, operation: "hello", replacementProtocol: stateReplacementProtocol });
    const publications = [];
    setup.view.webview.postFullState = async (message, projection) => {
      publications.push(frame.fullState(message, projection)); return true;
    };
    const receive = controller.attachBrowserView(setup.view);
    await receive({ type: "ready" });
    const first = publications.at(-1);
    assert.equal(first.message.chat.id, created.chatId);
    assert.equal(first.message.chat.title, "Persisted authoritative projection");
    assert.equal(first.message.history.start, 0);
    assert.equal(first.message.history.total, first.message.chat.messages.length);
    assert(first.projection.id.endsWith(":" + created.chatId));
    await receive({ type: "select", id: created.chatId });
    const second = publications.at(-1);
    assert(second.projection.revision > first.projection.revision);
    assert.equal(second.projection.id, first.projection.id);
    assert(second.replacement.older.some(item => item.sequence === first.sequence && item.hash === first.hash));
    const count = publications.length;
    await receive({ type: "state", authoritative: true, projection: first.projection, resolvedThrough: second.sequence });
    assert.equal(publications.length, count, "A business command cannot invoke or invent the full-state producer port.");
    assert.equal((await controller.agentControl("get", { chatId: created.chatId })).title, first.message.chat.title);
    frame.close();
    assert.equal(controller.hasPresentationReceipts(), true, "Untested UI application is not fabricated by producer provenance.");
    setup.detach();
  } finally { controller?.dispose(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test("actual canonical model append preserves surrogate code units and issues matching inline coverage before finalization", { timeout: 30000 }, async () => {
  const directory = path.resolve(`.test-canonical-text-${randomUUID()}`), publications = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const server = http.createServer(async (_request, response) => {
    for await (const _chunk of _request) {}
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const content of ["Hello", " 世界", "\ud83d", "\ude42"])
      response.write(`data: ${JSON.stringify({ id: "canonical-text", choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`);
    await held;
    response.end(`data: ${JSON.stringify({ id: "canonical-text", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let controller, work, frame;
  try {
    const setup = fixture(directory, `http://127.0.0.1:${server.address().port}/v1`);
    setup.options.initialBuiltinTools = [];
    controller = createPortableApiChat(setup.options);
    const created = await controller.agentControl("create", { title: "Canonical UTF-16 text" });
    const { PresentationFrame, stateReplacementProtocol } = load("runtime/presentation-frame");
    const { textCoverageProtocol, textHash } = load("chat/chat-text-projection");
    frame = new PresentationFrame({ owner: "real-text-owner", generation: controller.runtimePlugin.digest, revision: 1 },
      { assertCurrent: setup.options.authorization.assertCurrent, stateReplacement: true, textCoverage: true, terminalText: true,
        applicationKinds: ["state", "delta"], enroll: kind => controller.enrollPresentationReceipt(kind),
        hasOutstandingReceipts: () => controller.hasPresentationReceipts() });
    frame.receipt({ ...frame.identity, operation: "hello", replacementProtocol: stateReplacementProtocol, textProtocol: textCoverageProtocol,
      terminalProtocol: "pkm.presentation.terminal-text/v1" });
    setup.view.webview.acceptsTextProjection = () => frame.acceptsTextProjection;
    setup.view.webview.acceptsTerminalText = () => frame.acceptsTerminalText;
    setup.view.webview.sealTextCheckpoint = async value => { frame.sealTextCheckpoint(value); return true; };
    setup.view.webview.postTextAppend = async (message, cursor, prefix) => {
      publications.push(frame.textAppend(message, cursor, prefix)); return true;
    };
    setup.view.webview.postFullState = async (message, projection, coverage) => {
      publications.push(frame.fullState(message, projection, coverage)); return true;
    };
    const receive = controller.attachBrowserView(setup.view);
    await receive({ type: "ready" });
    await receive({ type: "permissionMode", value: "read-only" });
    await receive({ type: "history", value: false });
    work = receive({ type: "send", chatId: created.chatId, text: "Return plain public text.", submissionId: randomUUID() });
    void work.catch(() => {});
    const deadline = Date.now() + 15000;
    while (publications.filter(value => value.textCursor).length < 4 && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 10));
    const deltas = publications.filter(value => value.textCursor);
    assert.equal(deltas.length, 4);
    assert.equal(deltas[2].textCursor.after, textHash("Hello 世界\ud83d"));
    assert.equal(deltas[3].textCursor.end, "Hello 世界🙂".length);
    const snapshot = publications.findLast(value => value.textCoverage?.length);
    assert(snapshot, "Only a matching, current inline canonical snapshot grants text coverage.");
    assert.equal(snapshot.textCoverage[0].hash, textHash("Hello 世界🙂"));
    assert(snapshot.replacement.text.some(item => item.sequence === deltas[2].sequence));
    const identity = deltas[0].textCursor.identity;
    assert(deltas.every(value => JSON.stringify(value.textCursor.identity) === JSON.stringify(identity)));
    assert(deltas.every(value => snapshot.replacement.text.some(item => item.sequence === value.sequence)));
    assert.equal(identity.chat, created.chatId);
    assert.equal(identity.attempt, snapshot.message.chat.messages.find(message => message.id === identity.message).progress.attemptId);
    assert.equal(identity.policy, "markdown-single-literal/v1");
    release(); await work; work = undefined;
    while (controller.isBusy && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    const finalized = publications.at(-1);
    assert.equal(finalized.textCoverage[0].checkpoint.protocol, "pkm.presentation.terminal-text/v1");
    assert.notEqual(finalized.textCoverage[0].checkpoint.finalMetadata, identity.metadata);
    assert.equal(finalized.textCoverage[0].hash, textHash("Hello 世界🙂"));
    assert(deltas.every(value => finalized.replacement.text.some(item => item.sequence === value.sequence)));
    assert.throws(() => frame.receipt({ ...frame.identity, operation: "replaced", relation: snapshot.replacement.id }), /stale|unproven/);
    frame.close(); setup.detach();
  } finally {
    release(); await work?.catch(() => {}); frame?.close(); controller?.dispose();
    server.closeIdleConnections();
    await new Promise(resolve => server.close(resolve)); fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("actual terminal text producer excludes provider truncation, caller cancellation and uncertain owner publication", { timeout: 30000 }, async () => {
  for (const kind of ["length", "cancel", "seal-failure"]) {
    const directory = path.resolve(`.test-terminal-rejection-${randomUUID()}`), publications = [];
    let release;
    const held = new Promise(resolve => { release = resolve; });
    const server = http.createServer(async (request, response) => {
      for await (const _chunk of request) {}
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Unsealed text 🙂" }, finish_reason: null }] })}\n\n`);
      if (kind === "cancel") await held;
      response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: kind === "length" ? "length" : "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    let controller, frame, work;
    try {
      const setup = fixture(directory, `http://127.0.0.1:${server.address().port}/v1`);
      setup.options.initialBuiltinTools = [];
      controller = createPortableApiChat(setup.options);
      const created = await controller.agentControl("create", { title: "Rejected terminal proof" });
      const { PresentationFrame } = load("runtime/presentation-frame");
      frame = new PresentationFrame({ owner: "rejected-owner", generation: controller.runtimePlugin.digest, revision: 1 },
        { assertCurrent: setup.options.authorization.assertCurrent, stateReplacement: true, textCoverage: true, terminalText: true,
          applicationKinds: ["state", "delta"], enroll: value => controller.enrollPresentationReceipt(value),
          hasOutstandingReceipts: () => controller.hasPresentationReceipts() });
      frame.receipt({ ...frame.identity, operation: "hello", replacementProtocol: "pkm.presentation.state-replacement/v1",
        textProtocol: "pkm.presentation.text-coverage/v1", terminalProtocol: "pkm.presentation.terminal-text/v1" });
      setup.view.webview.acceptsTextProjection = () => frame.acceptsTextProjection;
      setup.view.webview.acceptsTerminalText = () => frame.acceptsTerminalText;
      setup.view.webview.postTextAppend = async (value, cursor, prefix) => { publications.push(frame.textAppend(value, cursor, prefix)); return true; };
      setup.view.webview.postFullState = async (value, projection, coverage) => { publications.push(frame.fullState(value, projection, coverage)); return true; };
      setup.view.webview.sealTextCheckpoint = async () => {
        throw new Error(kind === "seal-failure" ? "Terminal checkpoint owner publication failed."
          : "A failed or cancelled provider must never call the terminal seal port.");
      };
      const receive = controller.attachBrowserView(setup.view);
      await receive({ type: "ready" }); await receive({ type: "permissionMode", value: "read-only" });
      work = receive({ type: "send", chatId: created.chatId, text: "Return literal text." });
      void work.catch(() => {});
      if (kind === "cancel") {
        const deadline = Date.now() + 10000;
        while (!publications.some(value => value.textCursor) && Date.now() < deadline)
          await new Promise(resolve => setTimeout(resolve, 10));
        assert(publications.some(value => value.textCursor));
        await controller.agentControl("cancel", { chatId: created.chatId });
        release();
      }
      if (kind === "seal-failure") await assert.rejects(work, /owner publication failed/);
      else await work;
      work = undefined;
      assert(!publications.some(value => value.textCoverage?.some(item => item.checkpoint)));
      if (kind === "seal-failure") {
        assert.equal(publications.at(-1).message.chat.messages.at(-1).status, "complete");
        for (const publication of publications) frame.receipt({ ...frame.identity, operation: "applied",
          sequence: publication.sequence, hash: publication.hash });
        assert.equal(controller.hasPresentationReceipts(), true, "Failed owner acceptance must retain its lifecycle uncertainty after UI publications settle.");
        setup.detach();
        assert.throws(() => controller.prepareRetirement(), /uncertain|unknown|receipt|callback/i);
      } else {
        const result = await controller.agentControl("get", { chatId: created.chatId });
        assert.equal(result.reply.status, kind === "cancel" ? "cancelled" : "failed");
      }
      frame.close(); setup.detach();
    } finally {
      release(); await work?.catch(() => {}); frame?.close(); controller?.dispose();
      server.closeIdleConnections(); await new Promise(resolve => server.close(resolve));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("unavailable notification preflight does not enroll effects, while admitted dialog failure remains uncertain", { timeout: 30000 }, async t => {
  const { portableChatDialogs } = load("host/portable-dialogs");
  const { withHostUi } = load("host/ui-context");
  const { PluginLifecycleJournal } = load("runtime/plugin-lifecycle");
  const failures = [];
  t.mock.method(console, "error", (...args) => failures.push(args));
  const server = http.createServer(async (request, response) => {
    for await (const chunk of request) {}
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0,
      delta: { role: "assistant", content: "NOTIFICATION_PREFLIGHT_REPLY" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    for (const available of [false, true]) {
      const directory = fs.mkdtempSync(path.join(__dirname, ".pkm-notification-preflight-"));
      let controller, requests = 0;
      try {
        const setup = fixture(directory, `http://127.0.0.1:${server.address().port}/v1`);
        setup.options.dialogs = portableChatDialogs();
        controller = createPortableApiChat(setup.options);
        const receive = controller.attachBrowserView(setup.view);
        await receive({ type: "ready" });
        await receive({ type: "new" });
        await receive({ type: "history", value: false });
        await receive({ type: "permissionMode", value: "read-only" });
        const chatId = [...setup.messages].reverse().find(message => message.type === "state" && message.chat).chat.id;
        const send = () => controller.runHostWriter(() => controller.agentControl("send", { chatId, prompt: "Reply once." }));
        const result = await (available
          ? withHostUi({ request: async () => { requests++; throw Error("Admitted dialog transport failed"); } }, send)
          : send());
        assert.equal(result.reply.content, "NOTIFICATION_PREFLIGHT_REPLY");
        const expected = available ? /Admitted dialog transport failed/ : /attached browser decision surface/;
        const deadline = Date.now() + 5000;
        while (!failures.some(([message, error]) => /PKM Chat notification failed/.test(message) && expected.test(error?.message))) {
          if (Date.now() > deadline) assert.fail("Notification failure was not explicitly reported");
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(requests, available ? 1 : 0);
        assert.equal(new PluginLifecycleJournal(setup.options.context.globalStorageUri.fsPath).hasUncertainty(), available);
      } finally {
        controller?.dispose();
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test("artifact retirement refuses a completed turn's unresolved callback, fences reversibly, and preserves the accepting authority owner", { timeout: 30000 }, async () => {
  const directory = path.resolve(`.test-chat-retirement-${randomUUID()}`);
  const second = path.join(directory, "runtime-v2");
  const { buildChatRuntimePlugin } = require("../scripts/build-chat-runtime-plugin");
  const { createHash } = require("node:crypto");
  const { HostWriterAdmission } = load("runtime/host-writer-admission");
  const hashFile = filename => createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
  const bundledPin = hashFile(path.join(runtimePlugin, "controller.cjs"));
  const packagePin = hashFile(path.resolve(__dirname, "../package.json"));
  let controller, next, notification, oldCommands = 0, requests = 0;
  const server = http.createServer(async (request, response) => {
    for await (const chunk of request) {}
    requests++;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ id: "retirement-proof", choices: [{ index: 0,
      delta: { role: "assistant", content: "DURABLE_RETIREMENT_REPLY" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const setup = fixture(directory, `http://127.0.0.1:${server.address().port}/v1`);
    const admission = new HostWriterAdmission(setup.options.authorization.root, () => setup.options.authorization.root);
    setup.options.authorization.assertCurrent = () => admission.assertCurrentRoot(setup.options.authorization.root);
    setup.options.dialogs.showInformationMessage = (...args) => /response completed/.test(String(args[0]))
      ? new Promise(resolve => { notification = { resolve, choice: args[1] }; }) : Promise.resolve(undefined);
    setup.options.nativeClient = { toolsAvailable: false, native: () => ({
      commands: { executeCommand: async () => { oldCommands++; } },
    }) };
    controller = createPortableApiChat(setup.options);
    controller.setHostWriterObserver(work => admission.run("chat", work));
    const receive = controller.attachBrowserView(setup.view);
    await receive({ type: "ready" });
    await receive({ type: "new" });
    await receive({ type: "history", value: false });
    await receive({ type: "permissionMode", value: "read-only" });
    const chatId = [...setup.messages].reverse().find(message => message.type === "state" && message.chat).chat.id;
    const sent = await controller.runHostWriter(() => controller.agentControl("send", { chatId, prompt: "Reply once." }));
    assert.equal(sent.reply.content, "DURABLE_RETIREMENT_REPLY");
    assert.equal(controller.isBusy, false);
    assert.equal(admission.status().inFlight, 0);
    assert(notification);
    assert.throws(() => controller.prepareRetirement(), /callbacks|scheduled work/);
    await controller.drainManagedWriter();
    assert.throws(() => controller.prepareRetirement(), /callbacks|scheduled work/);
    notification.resolve(notification.choice);
    const deadline = Date.now() + 5000;
    let retirement;
    while (!retirement) {
      try { retirement = controller.prepareRetirement(); }
      catch (error) { if (Date.now() > deadline) throw error; await new Promise(resolve => setTimeout(resolve, 25)); }
    }
    assert.equal(oldCommands, 1, "The admitted callback must settle before retirement, not be cancelled or detached.");
    await assert.rejects(controller.agentControl("create", { title: "Must not enter fenced generation" }), /preparing retirement/);
    retirement.release();
    assert.equal((await controller.agentControl("get", { chatId })).reply.content, sent.reply.content);
    await buildChatRuntimePlugin(second, "2.4.1");
    const entry = path.join(second, "controller.cjs");
    fs.appendFileSync(entry, `
      const originalCreate = module.exports.create;
      module.exports = { ...module.exports, create(ports) {
        const controller = originalCreate(ports), control = controller.agentControl.bind(controller);
        controller.agentControl = (operation, args) => control(operation,
          operation === "create" ? { ...args, title: args.title + " [V2 artifact behavior]" } : args);
        return controller;
      } };
    `);
    const manifestPath = path.join(second, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.files["controller.cjs"] = createHash("sha256").update(fs.readFileSync(entry)).digest("hex");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const pins = Object.fromEntries(["manifest.json", ...Object.keys(manifest.files)].map(name =>
      [path.join(second, name), createHash("sha256").update(fs.readFileSync(path.join(second, name))).digest("hex")]));
    setup.options.runtimePlugin = { directory: second, assertResource: filename => {
      assert.equal(createHash("sha256").update(fs.readFileSync(filename)).digest("hex"), pins[filename], "Only this exact independently reviewed artifact is admitted.");
    } };
    const owner = admission.status().ownerId, pid = process.pid;
    const oldQueue = controller.createCanonicalQueueController({
      authorize() {}, authorizeEvent() { return true; }, requestInput() { return {}; },
      reconcile() {}, checkpoint() {}, validateRestore() {}, async dispatch() {},
    });
    const oldProjection = oldQueue.projection;
    next = createPortableApiChat(setup.options);
    retirement = controller.prepareRetirement();
    retirement.commit(); retirement.release();
    await assert.rejects(controller.agentControl("get", { chatId }), /closed/);
    assert.throws(() => oldProjection(chatId), /retired/);
    const restored = await next.agentControl("get", { chatId });
    assert.equal(restored.reply.content, sent.reply.content);
    const created = await next.agentControl("create", { title: "New behavior" });
    assert.equal(created.title, "New behavior [V2 artifact behavior]");
    assert.equal((await next.agentControl("get", { chatId: created.chatId })).title, created.title);
    assert.equal(admission.status().ownerId, owner);
    assert.equal(admission.status().state, "accepting");
    assert.equal(process.pid, pid);
    assert.equal(oldCommands, 1);
    assert.equal(requests, 1, "History restoration and retirement must not replay inference.");
    assert.equal(hashFile(path.join(runtimePlugin, "controller.cjs")), bundledPin, "The bundled runtime bytes must not change during independently staged construction.");
    assert.equal(hashFile(path.resolve(__dirname, "../package.json")), packagePin, "The extension identity must remain unchanged.");
  } finally {
    notification?.resolve(undefined);
    controller?.dispose(); next?.dispose();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("retirement preserves real background process evidence instead of treating an idle controller as resource closure", { timeout: 15000 }, async () => {
  const directory = path.resolve(`.test-chat-process-retirement-${randomUUID()}`);
  const { launchChatProcess, getChatProcess } = require(path.join(dist, "chat/chat-process-runtime"));
  let controller;
  try {
    const setup = fixture(directory, "http://127.0.0.1:1/no-inference");
    controller = createPortableApiChat(setup.options);
    const created = await controller.agentControl("create", { title: "Real process evidence" });
    const processRoot = path.join(setup.options.authorization.root, ".pkm/state/api-chat-tool-results", created.chatId);
    const effect = path.join(directory, "actual-process-effect");
    const record = await launchChatProcess(processRoot, randomUUID(), {
      program: process.execPath, arguments: ["-e", `require('node:fs').writeFileSync(${JSON.stringify(effect)}, 'REAL_PROCESS_EFFECT')`],
      cwd: setup.options.authorization.root, timeoutSeconds: 5,
    });
    const deadline = Date.now() + 10000;
    while (getChatProcess(processRoot, record.handle).state !== "complete") {
      if (Date.now() > deadline) throw new Error("Real process fixture did not settle.");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(fs.readFileSync(effect, "utf8"), "REAL_PROCESS_EFFECT");
    assert.equal(controller.isBusy, false);
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.throws(() => controller.prepareRetirement(), /background process.*reconciliation is unsupported/);
    assert.equal(getChatProcess(processRoot, record.handle).state, "complete");
    assert.equal((await controller.agentControl("get", { chatId: created.chatId })).title, created.title,
      "Refused retirement must leave the current generation usable, without stopping or replaying the process.");
  } finally { controller?.dispose(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test("controller retirement refuses durable SDK lifetime evidence and does not clear unknown lifecycle receipts on reconstruction", async () => {
  const directory = path.resolve(`.test-chat-retirement-uncertainty-${randomUUID()}`);
  const { ApiChatStore } = load("chat/api-chat-store");
  const { PluginLifecycleJournal } = load("runtime/plugin-lifecycle");
  let controller, reconstructed;
  try {
    const setup = fixture(directory, "http://127.0.0.1:1/no-inference");
    setup.options.storageNamespace = "0123456789abcdef";
    controller = createPortableApiChat(setup.options);
    const created = await controller.agentControl("create", { title: "Retained managed-session evidence" });
    const store = new ApiChatStore(path.join(setup.options.authorization.root, ".pkm/state"), setup.options.storageNamespace);
    const chat = store.load(created.chatId, false);
    chat.vscodeModelId = "vscode:copilot-sdk:fixture-managed-session";
    store.save(chat);
    await new Promise(resolve => setTimeout(resolve, 250));
    assert.throws(() => controller.prepareRetirement(), /SDK managed-session lifetime/);
    delete chat.vscodeModelId; store.save(chat);
    await new Promise(resolve => setTimeout(resolve, 250));
    const journal = new PluginLifecycleJournal(setup.options.context.globalStorageUri.fsPath);
    const effect = journal.enroll("effect");
    effect.settle("unknown");
    assert.throws(() => controller.prepareRetirement(), /unknown-effects/);
    controller.dispose(); controller = undefined;
    reconstructed = createPortableApiChat(setup.options);
    assert.throws(() => reconstructed.prepareRetirement(), /unknown-effects/);
    assert.equal(journal.hasUncertainty(), true, "A reconstructed business controller must not clear or reacquire an unknown owner receipt.");
  } finally { controller?.dispose(); reconstructed?.dispose(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test("canonical portable Chat discovers and invokes its account MCP gateway without any native tool host", { timeout: 30000 }, async () => {
  const directory = path.resolve(`.test-portable-account-mcp-${randomUUID()}`);
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let raw = ""; for await (const chunk of request) raw += chunk;
    requests.push(JSON.parse(raw));
    const round = requests.length;
    const call = round === 1 ? { name: "find_vscode_tools", arguments: '{"query":"mcp_pkm_get_note"}' }
      : { name: "invoke_vscode_tool", arguments: '{"name":"mcp_pkm_get_note","input":{"key":"owner-proof"}}' };
    const delta = round < 3 ? { role: "assistant", tool_calls: [{ index: 0, id: `mcp-round-${round}`,
      type: "function", function: call }] } : { role: "assistant", content: "Account MCP canonical reply." };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ id: "account-mcp-proof", choices: [{ index: 0, delta,
      finish_reason: round < 3 ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let controller, gateway;
  try {
    const setup = fixture(directory, `http://127.0.0.1:${server.address().port}/v1`);
    const calls = [];
    gateway = createAccountChatMcp({ assertCurrent() {}, observe: work => work(), system: async () => [],
      knowledge: async (operation, args) => { calls.push({ operation, args }); return { content: "OWNER_MCP_CANONICAL_CONTENT" }; } });
    setup.options.connectMcp = signal => gateway.connect(signal);
    setup.options.builtinTools = () => [];
    controller = createPortableApiChat(setup.options);
    assert.equal(controller.runtimePlugin.id, "pkm.first-party.chat-runtime");
    const receive = controller.attachBrowserView(setup.view);
    await receive({ type: "ready" });
    await receive({ type: "new" });
    await receive({ type: "history", value: false });
    await receive({ type: "permissionMode", value: "allow-all" });
    const catalog = await controller.agentControl("tools", { start: true });
    assert.equal(catalog.startupError, undefined);
    assert(catalog.pkmTools.includes("mcp_pkm_get_note"));
    const latest = [...setup.messages].reverse().find(message => message.type === "state" && message.chat);
    const group = latest.toolGroups.find(item => item.tools.some(tool => tool.name === "mcp_pkm_get_note"));
    assert(group);
    await receive({ type: "toolSelection", id: group.id, value: true });
    const result = await controller.agentControl("send", { chatId: latest.chat.id, prompt: "Read the owner proof note through MCP." });
    assert.equal(result.reply.status, "complete", JSON.stringify(result.reply));
    assert.equal(result.reply.content, "Account MCP canonical reply.");
    assert.equal(requests.length, 3);
    assert.deepEqual(calls, [{ operation: "note-get", args: { key: "owner-proof" } }]);
    assert.match(JSON.stringify(requests[2].messages), /OWNER_MCP_CANONICAL_CONTENT/);
    await controller.drainManagedWriter();
    assert.equal(gateway.status().connections, 0);
  } finally {
    controller?.dispose(); await gateway?.close();
    await new Promise(resolve => server.close(resolve)); fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("the canonical portable controller uses only an attached reviewed native model, with no hidden native owner or HTTP fallback", { timeout: 20000 }, async () => {
  const directory = path.resolve(`.test-portable-native-model-${randomUUID()}`);
  const setup = fixture(directory, "http://127.0.0.1:1/no-fallback");
  const clientId = randomUUID(), events = [];
  let bridge, controller;
  bridge = createAccountNativeCapabilities({ root: setup.options.authorization.root, workspacePaths: [setup.options.authorization.root],
    assertCurrent: setup.options.authorization.assertCurrent, markUncertain() { assert.fail("Completed fixture inference is not uncertain"); },
    send(event) {
      events.push(event);
      queueMicrotask(() => { void (async () => {
        let value;
        if (event.operation === "review") value = true;
        else if (event.operation === "models.discover") value = [{
          id: "portable-native-fixture", vendor: "copilot", name: "Reviewed native fixture", maxInputTokens: 32768,
          capabilities: { toolCalling: true, imageInput: false },
        }];
        else if (event.operation === "models.countTokens") value = 5;
        else if (event.operation === "models.infer") {
          assert.equal(event.arguments.stream, true);
          await bridge.control(clientId, "stream", { requestId: event.requestId, sequence: 0,
            parts: [{ kind: "text", value: "PORTABLE_CANONICAL_NATIVE_REPLY" }] });
          value = { completed: true, sequence: 1 };
        } else throw new Error(`Unexpected fixture operation ${event.operation}`);
        await bridge.control(clientId, "reply", { requestId: event.requestId, ok: true, value });
      })(); });
    } });
  try {
    setup.options.nativeClient = bridge;
    setup.options.builtinTools = () => [];
    await bridge.control(clientId, "attach", { capabilities: ["models"] });
    controller = createPortableApiChat(setup.options);
    const receive = controller.attachBrowserView(setup.view);
    await receive({ type: "ready" });
    const catalog = await controller.agentControl("models", {});
    assert.equal(catalog.models.length, 1);
    const chat = await controller.agentControl("create", { title: "Native model under account ownership", modelId: catalog.models[0].id });
    await receive({ type: "history", value: false });
    await receive({ type: "permissionMode", value: "allow-all" });
    const result = await controller.agentControl("send", { chatId: chat.chatId, prompt: "Reply through the explicitly reviewed native model." });
    assert.equal(result.reply.status, "complete", JSON.stringify(result.reply));
    assert.equal(result.reply.content, "PORTABLE_CANONICAL_NATIVE_REPLY");
    assert.equal(events.filter(event => event.operation === "models.infer").length, 1);
    bridge.detach(clientId);
    await assert.rejects(controller.agentControl("send", { chatId: chat.chatId,
      prompt: "A detached client must not become an HTTP fallback." }), /reviewed attached native models/);
    assert.equal(events.filter(event => event.operation === "models.infer").length, 1);
    await controller.drainManagedWriter();
  } finally { controller?.dispose(); bridge.dispose(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test("canonical Chat performs HTTP tool inference, browser rendering and durable reload under Node without VS Code", { timeout: 30_000 }, async () => {
  const directory = path.resolve(`.test-portable-chat-${randomUUID()}`);
  const requests = [];
  let onInitialInference = async () => {};
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const input = JSON.parse(body); requests.push(input);
    if (requests.length === 1) await onInitialInference();
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta, finish_reason = null) => response.write(`data: ${JSON.stringify({
      id: "synthetic-completion", object: "chat.completion.chunk", model: input.model,
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`);
    if (requests.length === 1) {
      send({ role: "assistant", tool_calls: [{ index: 0, id: "synthetic-session-info", type: "function",
        function: { name: "session_info", arguments: "{}" } }] });
      send({}, "tool_calls");
    } else {
      send({ role: "assistant", content: "Portable canonical Chat persisted this synthetic reply." });
      send({}, "stop");
    }
    response.end("data: [DONE]\n\n");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let controller, reloaded;
  try {
    const setup = fixture(directory, `http://127.0.0.1:${server.address().port}/v1`);
    const queries = [];
    setup.options.retrieval = Object.assign(async query => {
      queries.push(query);
      const source = query.includes("plot") ? "PLOT_SOLUTION_SENTINEL" : "TABLE_SOLUTION_SENTINEL";
      return [{ id: source, sourceId: source, kind: "note", label: source, content: source,
        sourceUri: `pkm://notes/${source}`, sourceRevision: "1", score: 1, method: "synthetic:local",
        selected: false, reason: "Synthetic evidence for the current request." }];
    }, { sourceIsCurrent: () => true });
    controller = createPortableApiChat(setup.options);
    const receive = controller.attachBrowserView(setup.view);
    await receive({ type: "ready" });
    await receive({ type: "new" });
    const created = [...setup.messages].reverse().find(message => message.type === "state" && message.chat)?.chat;
    assert(created?.id);
    await receive({ type: "history", value: false });
    await receive({ type: "permissionMode", value: "read-only" });
    onInitialInference = () => receive({ type: "send", chatId: created.id, mode: "steer", submissionId: randomUUID(),
      text: "Instead show the synthetic results as a plot." });
    const result = await controller.agentControl("send", { chatId: created.id, prompt: "Describe this synthetic session using session_info." });
    assert.equal(result.reply.status, "complete");
    assert.equal(result.reply.content, "Portable canonical Chat persisted this synthetic reply.");
    assert.deepEqual(result.reply.tools.map(tool => [tool.name, tool.status]), [["session_info", "complete"]]);
    assert.equal(requests.length, 2);
    assert.equal(queries.length, 2, "new steering recalls once, not once per model round");
    assert.match(queries[1], /^Instead show/);
    assert.match(JSON.stringify(requests[0].messages), /TABLE_SOLUTION_SENTINEL/);
    assert.match(JSON.stringify(requests[1].messages), /PLOT_SOLUTION_SENTINEL/);
    assert(!JSON.stringify(requests[1].messages).includes("TABLE_SOLUTION_SENTINEL"),
      "new steering invalidates old automatic knowledge rather than retaining stale shortlist context");
    assert.equal(requests[1].messages.find(message => message.role === "tool")?.tool_call_id, "synthetic-session-info");
    assert.match(requests[1].messages.find(message => message.role === "tool").content, new RegExp(created.id));
    assert.match(setup.view.webview.html, /pkm-chat-loading/);
    assert.match(setup.view.webview.html, /synthetic-assets\/api-chat.js/);
    assert(setup.messages.some(message => message.type === "state" && message.chat?.messages.some(item => item.role === "assistant" && item.status === "complete")));
    const completed = [...setup.messages].reverse().find(message => message.type === "state" && message.chat)?.chat.messages
      .find(message => message.role === "assistant" && message.status === "complete");
    assert.equal(completed.retrievalActivity.attempts.filter(attempt => attempt.kind === "knowledge").length, 2);
    assert.match(completed.retrieval.query, /^Instead show/);
    assert(!setup.notifications.some(message => message.name === "showErrorMessage"), JSON.stringify(setup.notifications));
    setup.detach();
    const detached = await controller.agentControl("send", { chatId: created.id,
      prompt: "Keep describing the synthetic plot after its browser client has disconnected." });
    assert.equal(detached.reply.status, "complete");
    assert.equal(requests.length, 3, "the owner continues real inference after the browser client exits");
    controller.dispose(); controller = undefined;
    const child = spawnSync(process.execPath, ["-e", `
      const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
      const { createRequire } = require("node:module"), modules = new Map();
      ${sourceModule.toString()}
      const { createPortableApiChat } = sourceModule(${JSON.stringify(path.resolve(__dirname, "../src/chat/portable-api-chat.ts"))});
      const root = ${JSON.stringify(setup.options.authorization.root)};
      const state = { get: (_name, fallback) => fallback, update: async () => {} };
      const controller = createPortableApiChat({
        runtimePlugin: { directory: ${JSON.stringify(runtimePlugin)} },
        context: { extensionPath: ${JSON.stringify(setup.options.context.extensionPath)},
          globalStorageUri: { fsPath: ${JSON.stringify(setup.options.context.globalStorageUri.fsPath)} },
          workspaceState: state, globalState: state, subscriptions: [],
          secrets: { get: async () => undefined, store: async () => {}, delete: async () => {} } },
        authorization: { root, assertCurrent() {} }, workspacePaths: [root], isTrusted: () => true,
        configuration: () => ({ get: (_key, fallback) => fallback, update: async () => {} }),
        dialogs: {}, render() {}, retrieval: async () => [],
      });
      controller.agentControl("get", { chatId: ${JSON.stringify(created.id)} }).then(result => {
        console.log(JSON.stringify(result.reply)); controller.dispose();
      }, error => { console.error(error); controller.dispose(); process.exitCode = 1; });
    `], { cwd: path.resolve(__dirname, ".."), encoding: "utf8", timeout: 15_000 });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(JSON.parse(child.stdout).content, detached.reply.content,
      "a fresh Node process reads the canonical durable reply after client and previous controller exit");
    reloaded = createPortableApiChat(setup.options);
    const persisted = await reloaded.agentControl("get", { chatId: created.id });
    assert.equal(persisted.reply.content, result.reply.content);
    assert.deepEqual(persisted.reply.tools, detached.reply.tools);
    assert.equal((await reloaded.agentControl("tools", {})).toolsApiAvailable, false);
    await assert.rejects(reloaded.agentControl("models", {}), /does not support native model discovery/);
    setup.revoke();
    await assert.rejects(reloaded.agentControl("list", {}), /custody revoked/);
  } finally {
    controller?.dispose(); reloaded?.dispose();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
