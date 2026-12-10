const { test } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
function loadSource(relative, dependencies = {}) {
  const filename = path.join(__dirname, "..", relative);
  const source = new Module(filename, module);
  source.filename = filename;
  source.paths = Module._nodeModulePaths(path.dirname(filename));
  source.require = name => Object.hasOwn(dependencies, name) ? dependencies[name] : require(name);
  source._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, filename);
  return source.exports;
}
const policy = loadSource("src/runtime/application-policy.ts");
const originalLoad = Module._load;
let currentHost;
let initializeApplicationCenter, applicationCenterHtml;
let initializeFeaturePlugins;
try {
  Module._load = function(name, ...args) { return name === "vscode" ? currentHost : originalLoad.call(this, name, ...args); };
  currentHost = { ConfigurationTarget: { Global: 1 }, ViewColumn: { Active: 1 },
    commands: {}, window: {}, env: { language: "en" }, extensions: { getExtension: () => undefined },
    workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  ({ initializeApplicationCenter, applicationCenterHtml } = loadSource("src/ui/application-center.ts", {
    "./browser-vscode": currentHost,
    "../runtime/application-policy": policy,
    "./localization": require("../dist/ui/localization"),
  }));
  ({ initializeFeaturePlugins } = require("../dist/plugins/vscode"));
} finally { Module._load = originalLoad; }

function fixture(state = {}, explicit) {
  const commands = new Map(), writes = [], posts = [], errors = [], executions = [];
  let selected = explicit, listener;
  const context = { extensionPath: path.join(__dirname, ".."), subscriptions: [],
    globalState: { get: (key, fallback) => state[key] ?? fallback, update: async (key, value) => { state[key] = value; } } };
  const configuration = {
    inspect: () => ({ globalValue: selected }),
    get: (key, fallback) => key === "enabledApplications" ? selected ?? fallback : fallback,
    update: async (_key, value) => { selected = value; writes.push(value); },
  };
  Object.assign(currentHost, {
    ConfigurationTarget: { Global: 1 }, ViewColumn: { Active: 1 },
    commands: {
      registerCommand: (name, handler) => { commands.set(name, handler); return { dispose() {} }; },
      executeCommand: async name => { executions.push(name); },
    },
    workspace: { getConfiguration: () => configuration, onDidChangeConfiguration: () => ({ dispose() {} }) },
    window: {
      showErrorMessage: async error => { errors.push(error); },
      createWebviewPanel: () => ({
        reveal() {}, dispose() {}, onDidDispose() {},
        webview: { postMessage: async message => { posts.push(message); },
          onDidReceiveMessage: handler => { listener = handler; return { dispose() {} }; } },
      }),
    },
  });
  return { context, writes, posts, errors, executions, commands, selection: () => selected,
    message: value => listener(value), replaceSelection: value => { selected = value; } };
}

test("new profiles include platform and system apps; existing profiles preserve optional applications once", async t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  const fresh = fixture();
  await initializeApplicationCenter(fresh.context);
  assert(policy.APPLICATION_IDS.every(id => !policy.applicationEnabled(id)));
  assert.equal(fresh.writes.length, 0);
  for (const id of ["automation", "collaboration", "developer-tools"])
    assert.doesNotThrow(() => policy.assertApplicationEnabled(id), `${id} must not depend on marketplace selection.`);
  assert.throws(() => policy.assertApplicationEnabled("projects"), /disabled.*No application was started/);
  const existing = fixture({ setupComplete: true });
  await initializeApplicationCenter(existing.context);
  assert.deepEqual(existing.selection(), policy.APPLICATION_IDS);
  assert(policy.APPLICATION_IDS.every(id => policy.applicationEnabled(id)));
  existing.replaceSelection(undefined);
  await initializeApplicationCenter(existing.context);
  assert(policy.APPLICATION_IDS.every(id => !policy.applicationEnabled(id)), "Resetting Settings must not rerun legacy-preservation migration.");
  assert.equal(existing.writes.length, 1);
});

test("legacy grouped switches normalize without enabling unrelated optional apps or rewriting repeatedly", async t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  const f = fixture({ "pkm.applications.initialized.v1": true },
    ["automation", "collaboration", "developer-tools", "knowledge-tools"]);
  await initializeApplicationCenter(f.context);
  assert.deepEqual(f.selection(), ["research", "retrieval", "knowledge-tools"]);
  assert.equal(policy.applicationEnabled("knowledge-tools"), true);
  assert.equal(policy.applicationEnabled("skill-router"), false);
  assert.equal(policy.applicationEnabled("projects"), false);
  for (const id of ["automation", "collaboration", "developer-tools"])
    assert.equal(policy.applicationEnabled(id), true);
  await initializeApplicationCenter(f.context);
  assert.equal(f.writes.length, 1);
});

test("application changes are persisted but require explicit guarded reload; stale and core toggles are rejected", async t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  const f = fixture({ setupComplete: true, "pkm.applications.runtime-boundary.v1": true }, ["subscriptions"]);
  await initializeApplicationCenter(f.context);
  f.commands.get("personalKnowledge.openApplications")();
  await f.message({ type: "ready" });
  const before = f.posts.at(-1);
  assert(before.core.some(item => item.title === "Servers, ports & process lifecycle"));
  await f.message({ type: "toggle", id: "subscriptions", enabled: false, revision: before.revision });
  assert.deepEqual(f.selection(), []);
  assert.equal(policy.applicationEnabled("subscriptions"), true, "Saving preferences does not abort or unload running work.");
  assert.equal(f.posts.at(-1).applications.find(app => app.id === "subscriptions").enabled, false);
  assert.equal(f.posts.at(-1).applications.find(app => app.id === "subscriptions").active, true);
  assert.deepEqual(f.executions, []);
  await f.message({ type: "toggle", id: "projects", enabled: true, revision: before.revision });
  assert.match(f.errors.at(-1), /changed in another window/);
  assert.equal(f.writes.length, 1);
  for (const id of ["chat", "scripts", "automation", "collaboration", "developer-tools", "servers"]) {
    await f.message({ type: "toggle", id, enabled: false, revision: f.posts.at(-1).revision });
    assert.match(f.errors.at(-1), /supported optional application/);
  }
  assert.equal(f.writes.length, 1);
  await f.message({ type: "reload" });
  assert.deepEqual(f.executions, ["personalKnowledge.drainAndReloadCurrentHost"]);
});

test("explicit choices and disabled application boundaries preserve core knowledge and Chat operations", async t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  assert.deepEqual(policy.initialApplicationSelection(["projects"], true), ["projects"]);
  assert.throws(() => policy.parseApplicationSelection(["projects", "projects"]), /unique list/);
  assert.throws(() => policy.parseApplicationSelection(["unknown"]), /supported optional/);
  policy.configureApplicationPolicy([]);
  assert.equal(policy.applicationForMessage("openApiChat"), undefined);
  for (const tab of policy.OPTIONAL_APPLICATIONS.flatMap(app => [...app.tabs])) {
    for (const command of ["openApiChat", "openApplications", "hostHealth", "ready", "panelViewState", "setPanelTitle",
      "accountBackend", "personalKnowledge.accountBackend"]) {
      assert.equal(policy.applicationForMessage(command, tab), undefined, `${command} remains core on ${tab}`);
    }
    assert.equal(policy.applicationForMessage("subscriptionState", tab), "subscriptions", "Command ownership must not depend on whichever tab is selected.");
  }
  assert.equal(policy.applicationForMessage("saveNote"), undefined);
  assert.equal(policy.applicationForMessage("list", "notes"), undefined);
  for (const tab of ["notes", "skills"]) {
    assert.equal(policy.applicationForMessage("knowledgeSearch", tab), undefined,
      `Ordinary ${tab} search must not require optional full Retrieval.`);
    assert.equal(policy.applicationForMessage("list", tab), undefined);
  }
  assert.equal(policy.applicationForMessage("knowledgeSearch", "papers"), "research");
  for (const tab of ["projects", "prompts", "subscriptions"]) {
    for (const command of ["envCreate", "serverStart", "portalConnections", "peerConnect", "scriptRun", "recipeRun", "actionRequest"])
      assert.equal(policy.applicationForMessage(command, tab), undefined, `${command} is not owned by optional ${tab}.`);
  }
  for (const tab of ["skills", "notes", "scripts", "environments", "servers", "portalConnections", "recipes", "actions"])
    assert.equal(policy.applicationForTab(tab), undefined, `${tab} is not optional.`);
  assert.equal(policy.applicationForTab("prompts"), "knowledge-tools");
  assert.equal(policy.applicationForTab("papers"), "research");
  assert.equal(policy.applicationForMessage("paperFacets", "notes"), "research");
  assert.equal(policy.applicationForMessage("retrievalSolutions", "skills"), "retrieval");
  assert.equal(policy.applicationForMessage("skillRouterStatus"), "skill-router");
  assert.equal(policy.applicationForMessage("subscriptionState"), "subscriptions");
  assert.equal(policy.applicationForMessage("list", "recipes"), undefined);
  assert.equal(policy.applicationForMessage("projectState", "recipes"), undefined);
  assert.equal(policy.applicationForMessage("paperGraph", "papers"), "visualization");
  assert.equal(policy.applicationForMessage("portalConnections"), undefined);
  assert.equal(policy.applicationForMessage("githubSyncState"), "github-sync");
  assert(applicationCenterHtml("fixture-nonce").includes("script-src 'nonce-fixture-nonce'"));
});

test("runtime boundary migration preserves formerly unconditional apps once, including explicit empty legacy profiles", async t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  const state = { "pkm.applications.initialized.v1": true };
  const legacy = fixture(state, []);
  await initializeApplicationCenter(legacy.context);
  assert.deepEqual(legacy.selection(), ["research", "retrieval"]);
  assert.equal(state["pkm.applications.runtime-boundary.v1"], true);
  legacy.replaceSelection([]);
  await initializeApplicationCenter(legacy.context);
  assert.deepEqual(legacy.selection(), []);
  assert.equal(legacy.writes.length, 1, "Explicit disable after migration must survive subsequent activation.");
  assert.equal(policy.applicationEnabled("research"), false);
  assert.equal(policy.applicationEnabled("retrieval"), false);
  const fresh = fixture({}, []);
  await initializeApplicationCenter(fresh.context);
  assert.deepEqual(fresh.selection(), []);
  assert.equal(fresh.writes.length, 0);
});

test("core Chat registration and visibility survive the legacy disabled setting", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/extension.ts"), "utf8");
  const ast = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true);
  let registration;
  const visit = node => {
    if (ts.isTryStatement(node) && node.tryBlock.getText(ast).includes("apiChat = registerApiChatShell(context"))
      registration = node;
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert(registration);
  let registered = 0;
  const errors = [];
  const scope = {
    apiChatEnabled: false, gatewayRoute: undefined, context: { subscriptions: [] },
    log: { startup() {}, error: error => errors.push(error) },
    vscode: { window: { showErrorMessage: error => errors.push(error) } },
    require: () => ({ registerChatPluginRuntime() {} }),
    registerApiChatShell: () => { registered++; return { isBusy: false }; },
  };
  for (const name of ["apiChat", "portalChatContext", "portalInteraction", "portalChooseContext",
    "todoBoardConversionChat", "portalChatBindingsReader", "remoteChatExecutor", "remoteTaskAttemptsReader",
    "portalProfileReview", "portalReviewReceiver", "portalCommandRecorder", "portalMutationGuard",
    "portalMutationPolicy", "portalTransferRecorder"]) scope[name] = undefined;
  await vm.runInNewContext(ts.transpileModule(`(async () => { ${registration.getText(ast)} })()`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, scope);
  assert.equal(registered, 1);
  assert.deepEqual(errors, []);
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));
  const chat = manifest.contributes.views.personalKnowledgeChat.find(view => view.id === "personalKnowledge.apiChat");
  assert.equal(chat.when, undefined, "Core Chat must remain visible even when the legacy setting is false.");
});

function evaluateFunction(relative, name, scope) {
  const source = fs.readFileSync(path.join(__dirname, "..", relative), "utf8");
  const ast = ts.createSourceFile(relative, source, ts.ScriptTarget.Latest, true);
  const node = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert(node, name);
  return vm.runInNewContext(ts.transpileModule(`(${node.getText(ast).replace(/^export\s+/, "")})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText, scope);
}

test("disabled applications skip gateway/scheduler work and direct entrypoints; MCP domains respect both switches", async t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  policy.configureApplicationPolicy([]);
  let opened = 0, admitted = 0;
  const scope = {
    ...policy, compatibilityRoute: { assertLaunchAdmission() { admitted++; throw new Error("fixture stop"); } },
    log: { warn() {} },
    getOrCreatePanel: () => { opened++; return { reveal() {} }; }, panelSession: () => ({}),
    vscode: { ViewColumn: { One: 1 } },
  };
  const openTab = evaluateFunction("src/extension.ts", "openPanelTab", scope);
  assert.throws(() => openTab({}, "projects"), /disabled/);
  assert.equal(opened, 0);
  for (const tab of ["skills", "scripts", "environments", "servers", "portalConnections", "recipes"])
    openTab({}, tab);
  assert.equal(opened, 6);
  const configureSync = evaluateFunction("src/extension.ts", "configureGitHubSyncScheduler", scope);
  configureSync({});
  assert.equal(admitted, 0);
  await evaluateFunction("src/extension.ts", "ensurePublicContentGateway", scope)({});
  assert.throws(() => evaluateFunction("src/extension.ts", "getSharedMarket", scope)(), /disabled/);
  const manager = {};
  assert.equal(evaluateFunction("src/extension.ts", "getChatMgr", { ...policy, chatMgr: manager })(), manager);
  policy.configureApplicationPolicy(["github-sync"]);
  configureSync({});
  assert.equal(admitted, 1);
  let domains = ["knowledge", "automation", "skillRouter"];
  const configuredDomains = evaluateFunction("src/mcp/mcp.ts", "configuredMcpFeatureDomains", {
    ...policy, MCP_FEATURE_DOMAINS: ["knowledge", "automation", "skillRouter"],
    vscode: { workspace: { getConfiguration: () => ({ get: () => domains }) } },
  });
  assert.deepEqual(Array.from(configuredDomains()), ["knowledge", "automation"]);
  policy.configureApplicationPolicy([]);
  assert.deepEqual(Array.from(configuredDomains()), ["knowledge", "automation"]);
  domains = ["knowledge"];
  policy.configureApplicationPolicy(policy.APPLICATION_IDS);
  assert.deepEqual(Array.from(configuredDomains()), ["knowledge"], "Enabling an app must not enable an explicitly disabled MCP domain.");
  domains = [];
  assert.deepEqual(Array.from(configuredDomains()), []);
});

function chromium() {
  return require(process.env.PKM_PLAYWRIGHT_PATH || "playwright").chromium.launch({
    headless: true,
    ...(process.env.PKM_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PKM_CHROMIUM_EXECUTABLE } : {}),
  });
}

test("rendered application center searches, toggles and labels pending reload without hot-unloading", async t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  const f = fixture({}, []);
  await initializeApplicationCenter(f.context);
  f.commands.get("personalKnowledge.openApplications")();
  await f.message({ type: "ready" });
  const browser = await chromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const bridge = `<script nonce="browser-fixture">window.__posts=[];window.acquireVsCodeApi=()=>({postMessage:message=>window.__posts.push(message)});</script>`;
  await page.setContent(applicationCenterHtml("browser-fixture").replace("<head>", "<head>" + bridge));
  await page.evaluate(data => window.dispatchEvent(new MessageEvent("message", { data })), f.posts.at(-1));
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator("#core").getByText("Connections, Portal & SSH", { exact: true }).count(), 1);
  assert.equal(await page.locator("#core button").count(), 0, "Core services cannot be changed through marketplace actions.");
  assert.equal(await page.locator("#reload").isDisabled(), true);
  await page.locator("#search").fill("GitHub");
  assert.equal(await page.locator("article").count(), 1);
  await page.getByRole("button", { name: /Enable GitHub/ }).click();
  assert.equal(await page.getByRole("button", { name: /Enable GitHub/ }).isDisabled(), true);
  await f.message(await page.evaluate(() => __posts.at(-1)));
  await page.evaluate(data => window.dispatchEvent(new MessageEvent("message", { data })), f.posts.at(-1));
  assert.equal(policy.applicationEnabled("github-sync"), false);
  assert.equal(await page.locator("#reload").isEnabled(), true);
  assert.match(await page.locator(".status").textContent(), /reload/i);
  await page.locator("#reload").click();
  assert.deepEqual(await page.evaluate(() => __posts.at(-1)), { type: "reload" });
  await page.locator("#search").fill("nonexistent application");
  assert.equal(await page.locator("#empty").isVisible(), true);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
});

test("plugin marketplace routes explicit management actions and renders third-party metadata as text", async t => {
  const f = fixture({}, []), actions = [], opened = [];
  const external = {
    revision: "plugins-revision",
    items: [{ id: "example.widget", title: "<img src=x onerror=alert(1)>", description: "Independent extension",
      version: "2.0.0", digest: "a".repeat(64), enabled: true, active: true, pending: false, previous: true, installed: true,
      commands: [{ id: "hello", title: "Say hello" }] }],
  };
  await initializeApplicationCenter(f.context, {
    snapshot: () => external, isBusy: false, subscribe: () => ({ dispose() {} }),
    action: async (...args) => { actions.push(args); },
  }, async id => { opened.push(id); });
  f.commands.get("personalKnowledge.openApplications")();
  await f.message({ type: "ready" });
  const browser = await chromium();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const bridge = `<script nonce="plugin-fixture">window.__posts=[];window.acquireVsCodeApi=()=>({postMessage:message=>window.__posts.push(message)});</script>`;
  await page.setContent(applicationCenterHtml("plugin-fixture").replace("<head>", "<head>" + bridge));
  const publish = () => page.evaluate(data => window.dispatchEvent(new MessageEvent("message", { data })), f.posts.at(-1));
  await publish();
  await page.waitForLoadState("networkidle");
  assert((await page.locator("#search").boundingBox()).width >= 260, "Narrow layouts keep search on its own usable row.");
  assert.equal(await page.locator("#bundled-apps article").count(), 6);
  assert.equal(await page.locator("#bundled-apps").getByRole("heading", { name: "Automation", exact: true }).count(), 1);
  assert.equal(await page.locator("#bundled-apps").getByRole("heading", { name: "Servers", exact: true }).count(), 0);
  assert.equal(await page.locator("#bundled-apps").getByRole("heading", { name: "Retrieval Models", exact: true }).count(), 0);
  assert.equal(await page.locator("#bundled-apps button").count(), 6, "System cards offer management, not removal or toggles.");
  assert.equal(await page.locator("#apps").getByRole("heading", { name: "Automation", exact: true }).count(), 0);
  assert.equal(await page.locator("#external-apps img").count(), 0);
  assert.match(await page.locator("#external-apps h3").textContent(), /<img/);
  await page.locator("#bundled-apps article").filter({ has: page.getByRole("heading", { name: "PKM Chat", exact: true }) }).getByRole("button").click();
  await f.message(await page.evaluate(() => __posts.at(-1)));
  assert.deepEqual(opened, ["chat"]);
  await page.locator("#bundled-apps article").filter({ has: page.getByRole("heading", { name: "Scripts", exact: true }) }).getByRole("button").click();
  await f.message(await page.evaluate(() => __posts.at(-1)));
  assert.deepEqual(opened, ["chat", "scripts"], "Disabled optional Prompt tools must not disable Scripts.");
  await f.message({ type: "bundled.open", id: "servers" });
  assert.deepEqual(opened, ["chat", "scripts"], "Platform services are not bundled market applications.");
  assert.match(f.errors.at(-1), /supported optional application/);
  await page.locator("#filter").selectOption("local");
  assert.equal(await page.locator("#apps article").count(), 0);
  assert.equal(await page.locator("#bundled-apps article").count(), 0);
  const invoke = async name => {
    await page.getByRole("button", { name, exact: true }).click();
    await f.message(await page.evaluate(() => __posts.at(-1)));
    await publish();
    return actions.at(-1);
  };
  assert.deepEqual(await invoke("Run: Say hello"), ["plugin.run", "example.widget", "plugins-revision", "hello", undefined]);
  assert.deepEqual(await invoke("Update from directory"), ["plugin.update", "example.widget", "plugins-revision", undefined, undefined]);
  assert.deepEqual(await invoke("Roll back"), ["plugin.rollback", "example.widget", "plugins-revision", undefined, undefined]);
  assert.deepEqual(await invoke("Install local plugin"), ["plugin.install", undefined, "plugins-revision", undefined, undefined]);
  assert.deepEqual(await invoke("Create plugin project"), ["plugin.create", undefined, "plugins-revision", undefined, undefined]);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  external.items[0].pending = true;
  await f.message({ type: "ready" }); await publish();
  assert.equal(await page.getByRole("button", { name: "Run: Say hello" }).count(), 0);
  assert.equal(await page.locator("#reload").isEnabled(), true);
  const count = actions.length;
  await f.message({ type: "plugin.remove", id: "example.widget", revision: "stale", pluginRevision: external.revision });
  assert.equal(actions.length, count);
  assert.match(f.errors.at(-1), /changed in another window/);
  assert.deepEqual(errors, []);
});

test("VS Code adapter installs without execution and executes enabled commands only after restart", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-plugin-vscode-"));
  const candidate = path.join(root, "candidate");
  fs.cpSync(path.resolve(__dirname, "../resources/plugin-sdk/template"), candidate, { recursive: true });
  const { pack } = require("../resources/plugin-sdk/bin/pkm-plugin.cjs");
  pack(candidate);
  const f = fixture({}, []), views = [], controllers = [], contexts = [];
  f.context.globalStorageUri = { fsPath: path.join(root, "profile") };
  let trusted = true, consent = true;
  Object.defineProperty(currentHost.workspace, "isTrusted", { get: () => trusted, configurable: true });
  Object.assign(currentHost.window, {
    createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
    showOpenDialog: async () => [{ scheme: "file", fsPath: candidate }],
    showSaveDialog: async () => ({ scheme: "file", fsPath: path.join(root, "generated") }),
    showWarningMessage: async (_message, _options, approve) => consent ? approve : undefined,
    showInformationMessage: async () => undefined,
    createWebviewPanel: () => {
      const panel = { webview: { html: "" }, dispose() {}, onDidDispose() {} };
      views.push(panel); return panel;
    },
  });
  t.after(async () => {
    await Promise.all(controllers.map(controller => controller.dispose()));
    for (const context of contexts) for (const disposable of context.subscriptions) disposable.dispose();
    fs.rmSync(root, { recursive: true });
  });
  const plugin = initializeFeaturePlugins(f.context); controllers.push(plugin); contexts.push(f.context);
  await plugin.action("plugin.create", undefined, plugin.snapshot().revision);
  const generated = require("../dist/plugins/registry").inspectPlugin(path.join(root, "generated"));
  assert.equal(generated.manifest.id, "example.hello");
  await assert.rejects(plugin.action("plugin.create", undefined, plugin.snapshot().revision), /EEXIST/);
  assert.equal(views.length, 0, "Scaffolding must not activate or install the plugin.");
  consent = false;
  await plugin.action("plugin.install", undefined, plugin.snapshot().revision);
  assert.equal(plugin.snapshot().items.length, 0);
  consent = true;
  await plugin.action("plugin.install", undefined, plugin.snapshot().revision);
  assert.equal(plugin.snapshot().items[0].enabled, false);
  assert.equal(views.length, 0);
  await plugin.action("plugin.toggle", "example.hello", plugin.snapshot().revision, undefined, true);
  assert.equal(plugin.snapshot().items[0].pending, true);
  await assert.rejects(plugin.action("plugin.run", "example.hello", plugin.snapshot().revision, "hello"), /not enabled/);
  const restartedContext = { ...f.context, subscriptions: [] };
  const restarted = initializeFeaturePlugins(restartedContext); controllers.push(restarted); contexts.push(restartedContext);
  await restarted.action("plugin.run", "example.hello", restarted.snapshot().revision, "hello");
  assert.match(views.at(-1).webview.html, /Greetings: 1/);
  assert.equal(restarted.snapshot().items[0].pending, false);
  const register = currentHost.commands.registerCommand;
  currentHost.commands.registerCommand = (id, handler) => {
    if (id.startsWith("pkm.plugin.example.hello.")) throw new Error("Command already registered by another extension.");
    return register(id, handler);
  };
  const collisionContext = { ...f.context, subscriptions: [] };
  const collision = initializeFeaturePlugins(collisionContext); controllers.push(collision); contexts.push(collisionContext);
  assert.match(collision.snapshot().items[0].error, /already registered/);
  await assert.rejects(collision.action("plugin.run", "example.hello", collision.snapshot().revision, "hello"), /already registered/);
  await restarted.action("plugin.run", "example.hello", restarted.snapshot().revision, "hello");
  assert.match(views.at(-1).webview.html, /Greetings: 2/, "A registration fault must not poison another admitted runtime.");
  trusted = false;
  await assert.rejects(restarted.action("plugin.remove", "example.hello", restarted.snapshot().revision), /trusted/);
  assert.equal(restarted.snapshot().items.length, 1);
});

test("disabled Prompt restores to Scripts while system Profile and platform Portal stay reachable", async t => {
  const browser = await chromium();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const root = path.join(__dirname, ".."), webview = path.join(root, "dist/webview");
  let html = fs.readFileSync(path.join(webview, "panel.html"), "utf8").replaceAll("%%CSP_SOURCE%%", "'self'");
  for (const [key, file] of Object.entries({
    PANEL_JS: "panel.js", PANEL_CSS: "panel.css", CODICON_CSS: "codicon.css", AGENT_HARNESS_CSS: "agent-harness.css",
    HOST_HEALTH_JS: "host-health.js", MARKED_SRC: "marked.umd.js", HLJS_SRC: "hljs.js", HLJS_CSS: "hljs.css",
    KATEX_SRC: "katex.js", KATEX_CSS: "katex.css", CYTOSCAPE_SRC: "cytoscape.js", MERMAID_SRC: "mermaid.js", FORCEGRAPH3D_SRC: "forcegraph3d.js",
  })) html = html.replaceAll(`%%${key}%%`, `http://pkm.test/${file}`);
  html = html.replaceAll("%%I18N_PAYLOAD_B64%%", Buffer.from(JSON.stringify({
    setting: "en", resolved: "en", catalogs: { en: { strings: {} } },
  })).toString("base64")).replace(/%%[A-Z_]+%%/g, "");
  const disabledTabs = policy.OPTIONAL_APPLICATIONS.flatMap(app => [...app.tabs]);
  const metadata = Buffer.from(JSON.stringify({ disabledTabs, visualization: false, disabledMessage: "请先启用应用" })).toString("base64");
  html = html.replace("<head>", `<head><meta name="pkm-applications" content="${metadata}">`);
  await page.route("http://pkm.test/**", route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
    const file = path.join(webview, pathname);
    return fs.existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404, body: "" });
  });
  await page.addInitScript(() => {
    window.__posts = [];
    let saved = { tab: "prompts", workspace: "tools" };
    window.acquireVsCodeApi = () => ({
      getState: () => saved, setState: value => { saved = value; },
      postMessage: message => window.__posts.push(message),
    });
  });
  await page.goto("http://pkm.test/");
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator('.tab[data-tab="scripts"]').getAttribute("aria-selected"), "true");
  assert.equal(await page.locator('.tab[data-tab="prompts"]').isDisabled(), true);
  assert.equal(await page.locator('.tab[data-tab="projects"]').isDisabled(), true);
  assert.equal(await page.locator('.tab[data-tab="projects"]').getAttribute("title"), "请先启用应用");
  assert.equal(await page.locator("#open-pkm-chat-button").isEnabled(), true);
  assert(!await page.evaluate(() => __posts.some(message => message.command === "projectState")));
  await page.evaluate(() => window.dispatchEvent(new MessageEvent("message", {
    data: { command: "list", tab: "scripts", data: [], folders: [] },
  })));
  await page.locator("#loading-banner").waitFor({ state: "hidden" });
  await page.locator('.workspace-button[data-workspace="automation"]').click();
  assert.equal(await page.locator('.tab[data-tab="userProfile"]').getAttribute("aria-selected"), "true");
  await page.locator('.workspace-button[data-workspace="projects"]').click();
  assert.equal(await page.locator('.tab[data-tab="chatroom"]').getAttribute("aria-selected"), "true");
  await page.locator('.tab[data-tab="portalConnections"]').click();
  assert.equal(await page.evaluate(() => __posts.at(-1).command), "portalConnections");
  await page.locator("#open-pkm-chat-button").click();
  assert.equal(await page.evaluate(() => __posts.at(-1).command), "openApiChat");
  assert.deepEqual(errors, []);
});
