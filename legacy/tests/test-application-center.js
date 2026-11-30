const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const policy = require("../dist/runtime/application-policy");
const originalLoad = Module._load;
let currentHost;
let initializeApplicationCenter, applicationCenterHtml;
try {
  Module._load = function(name, ...args) { return name === "vscode" ? currentHost : originalLoad.call(this, name, ...args); };
  currentHost = { ConfigurationTarget: { Global: 1 }, ViewColumn: { Active: 1 },
    commands: {}, window: {}, env: { language: "en" }, extensions: { getExtension: () => undefined },
    workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
  ({ initializeApplicationCenter, applicationCenterHtml } = require("../dist/ui/application-center"));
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

test("new profiles activate only core; existing profiles preserve optional applications once", async t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  const fresh = fixture();
  await initializeApplicationCenter(fresh.context);
  assert(policy.APPLICATION_IDS.every(id => !policy.applicationEnabled(id)));
  assert.equal(fresh.writes.length, 0);
  assert.throws(() => policy.assertApplicationEnabled("collaboration"), /disabled.*No application was started/);
  const existing = fixture({ setupComplete: true });
  await initializeApplicationCenter(existing.context);
  assert.deepEqual(existing.selection(), policy.APPLICATION_IDS);
  assert(policy.APPLICATION_IDS.every(id => policy.applicationEnabled(id)));
  existing.replaceSelection(undefined);
  await initializeApplicationCenter(existing.context);
  assert(policy.APPLICATION_IDS.every(id => !policy.applicationEnabled(id)), "Resetting Settings must not rerun legacy-preservation migration.");
  assert.equal(existing.writes.length, 1);
});

test("application changes are persisted but require explicit guarded reload; stale and core toggles are rejected", async t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  const f = fixture({ setupComplete: true }, ["subscriptions"]);
  await initializeApplicationCenter(f.context);
  f.commands.get("personalKnowledge.openApplications")();
  await f.message({ type: "ready" });
  const before = f.posts.at(-1);
  assert(before.core.some(item => item.title === "PKM Chat"));
  await f.message({ type: "toggle", id: "subscriptions", enabled: false, revision: before.revision });
  assert.deepEqual(f.selection(), []);
  assert.equal(policy.applicationEnabled("subscriptions"), true, "Saving preferences does not abort or unload running work.");
  assert.equal(f.posts.at(-1).applications.find(app => app.id === "subscriptions").enabled, false);
  assert.equal(f.posts.at(-1).applications.find(app => app.id === "subscriptions").active, true);
  assert.deepEqual(f.executions, []);
  await f.message({ type: "toggle", id: "automation", enabled: true, revision: before.revision });
  assert.match(f.errors.at(-1), /changed in another window/);
  assert.equal(f.writes.length, 1);
  await f.message({ type: "toggle", id: "chat", enabled: false, revision: f.posts.at(-1).revision });
  assert.match(f.errors.at(-1), /supported optional application/);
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
    for (const command of ["openApiChat", "openApplications", "hostHealth", "ready", "panelViewState", "setPanelTitle"]) {
      assert.equal(policy.applicationForMessage(command, tab), undefined, `${command} remains core on ${tab}`);
    }
    assert.equal(policy.applicationForMessage("subscriptionState", tab), "subscriptions", "Command ownership must not depend on whichever tab is selected.");
  }
  assert.equal(policy.applicationForMessage("saveNote"), undefined);
  assert.equal(policy.applicationForMessage("list", "notes"), undefined);
  assert.equal(policy.applicationForMessage("envCreate"), "developer-tools");
  assert.equal(policy.applicationForMessage("subscriptionState"), "subscriptions");
  assert.equal(policy.applicationForMessage("list", "recipes"), "automation");
  assert.equal(policy.applicationForMessage("projectState", "recipes"), "automation");
  assert.equal(policy.applicationForMessage("paperGraph", "papers"), "visualization");
  assert.equal(policy.applicationForMessage("portalConnections"), "collaboration");
  assert.equal(policy.applicationForMessage("githubSyncState"), "github-sync");
  assert(applicationCenterHtml("fixture-nonce").includes("script-src 'nonce-fixture-nonce'"));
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
  assert.throws(() => openTab({}, "servers"), /disabled/);
  assert.equal(opened, 0);
  openTab({}, "skills");
  assert.equal(opened, 1);
  const configureSync = evaluateFunction("src/extension.ts", "configureGitHubSyncScheduler", scope);
  configureSync({});
  assert.equal(admitted, 0);
  await evaluateFunction("src/extension.ts", "ensurePublicContentGateway", scope)({});
  assert.throws(() => evaluateFunction("src/extension.ts", "getSharedMarket", scope)(), /disabled/);
  assert.throws(() => evaluateFunction("src/extension.ts", "getChatMgr", scope)(), /disabled/);
  policy.configureApplicationPolicy(["github-sync"]);
  configureSync({});
  assert.equal(admitted, 1);
  let domains = ["knowledge", "automation", "skillRouter"];
  const configuredDomains = evaluateFunction("src/mcp/mcp.ts", "configuredMcpFeatureDomains", {
    ...policy, MCP_FEATURE_DOMAINS: ["knowledge", "automation", "skillRouter"],
    vscode: { workspace: { getConfiguration: () => ({ get: () => domains }) } },
  });
  assert.deepEqual(Array.from(configuredDomains()), ["knowledge"]);
  policy.configureApplicationPolicy(["automation"]);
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
  assert.equal(await page.locator("#core").getByText("PKM Chat", { exact: true }).count(), 1);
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

test("restoring a disabled project surface falls back to knowledge and keeps core Chat/Profile reachable", async t => {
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
    let saved = { tab: "projects", workspace: "projects" };
    window.acquireVsCodeApi = () => ({
      getState: () => saved, setState: value => { saved = value; },
      postMessage: message => window.__posts.push(message),
    });
  });
  await page.goto("http://pkm.test/");
  await page.waitForLoadState("networkidle");
  assert.equal(await page.locator('.tab[data-tab="skills"]').getAttribute("aria-selected"), "true");
  assert.equal(await page.locator('.tab[data-tab="projects"]').isDisabled(), true);
  assert.equal(await page.locator('.tab[data-tab="projects"]').getAttribute("title"), "请先启用应用");
  assert.equal(await page.locator("#open-pkm-chat-button").isEnabled(), true);
  assert(!await page.evaluate(() => __posts.some(message => message.command === "projectState")));
  await page.evaluate(() => window.dispatchEvent(new MessageEvent("message", {
    data: { command: "list", tab: "skills", data: [], folders: [] },
  })));
  await page.locator("#loading-banner").waitFor({ state: "hidden" });
  await page.locator('.workspace-button[data-workspace="automation"]').click();
  assert.equal(await page.locator('.tab[data-tab="userProfile"]').getAttribute("aria-selected"), "true");
  await page.locator('.workspace-button[data-workspace="projects"]').click();
  assert.equal(await page.evaluate(() => __posts.at(-1).command), "openApplications");
  await page.locator("#open-pkm-chat-button").click();
  assert.equal(await page.evaluate(() => __posts.at(-1).command), "openApiChat");
  assert.deepEqual(errors, []);
});
