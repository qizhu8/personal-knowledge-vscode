const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const vm = require("node:vm");
const Module = require("node:module");
const { execFile } = require("node:child_process");
const ts = require("typescript");
const { fileURLToPath, pathToFileURL } = require("node:url");
const root = path.resolve(__dirname, ".."), assets = path.join(root, "dist/webview");
const uri = value => ({ fsPath: value, scheme: "file", toString: () => pathToFileURL(value).href });
const vscode = { Uri: {
  file: uri, joinPath: (base, ...parts) => uri(path.join(base.fsPath, ...parts)),
  parse: value => value.startsWith("file:") ? uri(fileURLToPath(value)) : { toString: () => value },
}, window: {}, commands: {}, env: { language: "en" },
workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
extensions: { getExtension: () => ({ extensionPath: root }) } };
const originalLoad = Module._load;
let BrowserPanel, BrowserChatView, renderApiChat, pluginUi, hostUi, localization, initializeApplicationCenter;
try {
  Module._load = function(name, ...args) { return name === "vscode" ? vscode : originalLoad.call(this, name, ...args); };
  ({ BrowserPanel, BrowserChatView } = require("../dist/ui/browser-webview"));
  ({ renderApiChat } = require("../dist/chat/api-chat-shell"));
  pluginUi = require("../dist/chat/chat-plugin-ui");
  hostUi = require("../dist/ui/browser-vscode");
  localization = require("../dist/ui/localization");
  ({ initializeApplicationCenter } = require("../dist/ui/application-center"));
} finally { Module._load = originalLoad; }
const { startSharedBrowserServer } = require("../dist/runtime/shared-browser-server");
const source = fs.readFileSync(path.join(root, "src/extension.ts"), "utf8");
const ast = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true);

test("native Chat adapter preserves remote extension resource URIs while sharing the host-neutral renderer", t => {
  const mapped = [];
  t.mock.method(vscode.Uri, "joinPath", (base, ...parts) => ({ ...uri(path.join(base.fsPath, ...parts)), scheme: base.scheme }));
  pluginUi.configureChatPluginUi(() => path.join(root, "dist/chat-plugin/ui"));
  t.after(() => pluginUi.configureChatPluginUi(undefined));
  const view = { webview: { cspSource: "'self'", asWebviewUri(value) { mapped.push(value); return value; } } };
  renderApiChat(view, { extensionUri: { ...uri(root), scheme: "vscode-remote" } });
  assert.equal(mapped.find(value => value.fsPath.endsWith("/host-health.js")).scheme, "vscode-remote");
  assert(mapped.some(value => value.fsPath === path.join(root, "dist/chat-plugin/ui/api-chat.js")));
  assert.match(view.webview.html, /id="composer"/);
});

test("real shared panel and selected Chat assets render and interact through authenticated browser transport", { timeout: 90_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-shared-ui-"));
  const subscriptions = path.join(directory, "subscriptions/cache");
  fs.mkdirSync(subscriptions, { recursive: true });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const context = { extensionPath: root, extensionUri: uri(root), globalStorageUri: uri(directory), extension: { packageJSON: { version: "fixture" } },
    subscriptions: [], globalState: { get: (_key, fallback) => fallback, async update() {} } };
  vscode.workspace.getConfiguration = () => ({ get: (_key, fallback) => fallback, inspect: () => ({ globalValue: [] }) });
  vscode.workspace.onDidChangeConfiguration = () => ({ dispose() {} });
  vscode.commands = { registerCommand: () => ({ dispose() {} }) };
  const applications = await initializeApplicationCenter(context);
  t.after(() => context.subscriptions.forEach(subscription => subscription.dispose()));
  const renderer = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "getWebviewHtml");
  assert(renderer);
  const renderPanel = vm.runInNewContext(ts.transpileModule(`(${renderer.getText(ast)})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText, { fs, path, Buffer, vscode, OPTIONAL_APPLICATIONS: [], applicationEnabled: () => true,
    renderPanelPage: require(path.join(process.env.PKM_TEST_DIST || path.join(root, "dist"), "host/panel-renderer")).renderPanelPage,
    localizedText: () => "", getStorePath: () => directory, uiLanguageSetting: () => "en", ...localization });
  pluginUi.configureChatPluginUi(() => path.join(root, "dist/chat-plugin/ui"));
  t.after(() => pluginUi.configureChatPluginUi(undefined));
  const received = [], errors = [];
  const server = await startSharedBrowserServer({ assets, assertCurrent() {}, report: error => errors.push(error.message),
    async createClient(surface, binding) {
      if (surface === "applications") {
        const panel = new BrowserPanel("personalKnowledge.applications", "Applications", binding);
        applications.attachPanel(panel);
        return { html: panel.webview.html, dispose: () => panel.dispose(),
          dispatch: async message => hostUi.withBrowserHostUi(binding, () => panel.webview.receive(message)) };
      }
      if (surface === "panel") {
        const panel = new BrowserPanel("personalKnowledge", "PKM", binding);
        panel.webview.options = { localResourceRoots: [uri(assets), uri(directory)] };
        const snapshot = Buffer.from(JSON.stringify({ tab: "skills", workspace: "knowledge" })).toString("base64");
        panel.webview.html = renderPanel(panel.webview, context).replace("<head>", `<head><meta name="pkm-panel-snapshot" content="${snapshot}">`);
        return { html: panel.webview.html, dispose: () => panel.dispose(), async dispatch(message) {
          received.push({ surface, ...message });
          if (message.command === "hostHealth") binding.postMessage({ command: "hostHealth", id: message.id });
          if (message.command === "list") binding.postMessage({ command: "list", tab: message.tab, data: [], folders: [] });
        } };
      }
      const view = new BrowserChatView(binding);
      renderApiChat(view, context, true);
      const state = { type: "state", busy: false, chats: [], toolGroups: [], tools: [],
        chat: { id: "shared_fixture", title: "Shared fixture", context: [],
          messages: [{ id: "retained-history", role: "assistant", status: "complete",
            content: Array.from({ length: 100 }, (_, index) => `Retained history paragraph ${index}.`).join("\n\n") }],
          includeHistory: true, permissionMode: "read-only", permissionGrants: [] },
        settings: { provider: "vscode", contextWindow: 8192, maxOutputTokens: 1024, activityCreditLimitDefault: 200,
          selectedProfile: { id: "fixture", label: "Fixture", status: "active", contextWindow: 8192, maxOutputTokens: 1024 } } };
      let timer;
      return { html: view.webview.html, dispose() { clearTimeout(timer); view.dispose(); },
        dispatch: message => hostUi.withBrowserHostUi(binding, async () => {
          received.push({ surface, ...message });
          if (message.type === "hostHealth") binding.postMessage({ type: "hostHealth", id: message.id });
          if (message.type === "ready") { binding.postMessage(state); binding.postMessage({ type: "showChat" }); }
          if (message.type === "chooseModel") {
            await hostUi.window.showQuickPick(["Fixture model"], { title: "Choose model" });
            binding.postMessage({ type: "modelPickerClosed" });
          }
          if (message.type === "send") {
            state.busy = true;
            state.chat.messages = [{ id: "fixture-user", role: "user", content: message.text },
              { id: "fixture-reply", role: "assistant", content: "Streaming fixture", status: "streaming" }];
            binding.postMessage({ type: "sendAccepted", chatId: state.chat.id, submissionId: message.submissionId });
            binding.postMessage(state);
            timer = setTimeout(() => binding.postMessage({ type: "delta", chatId: state.chat.id, id: "fixture-reply", text: " delta" }), 50);
          }
          if (message.type === "cancel") {
            state.busy = false; state.chat.messages[1].status = "cancelled";
            binding.postMessage(state);
          }
        }),
      };
    },
  });
  t.after(() => server.close());
  assert.equal((await fetch(server.origin + "/pkm/")).status, 200);
  const result = await new Promise((resolve, reject) => execFile("python", [path.join(__dirname, "shared_browser_ui.py")], {
    env: { ...process.env, PKM_TEST_ORIGIN: server.origin, PKM_TEST_TOKEN: server.token },
    timeout: 75_000,
  }, (error, stdout, stderr) => error ? reject(new Error(`${error.message}\n${stdout}\n${stderr}\nReceived: ${JSON.stringify(received.slice(0, 20))}\nHost errors: ${JSON.stringify(errors)}`)) : resolve(stdout)));
  assert.match(result, /shared browser UI verified/);
  assert.equal(received.filter(message => message.type === "send").length, 1);
  assert.equal(received.filter(message => message.type === "cancel").length, 1);
  assert(received.some(message => message.command === "list" && message.tab === "notes"));
  assert.deepEqual(errors, []);
});
