const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const { BrowserDevelopment, isolatedEnvironment } = require("../scripts/browser-development");
const native = {
  ExtensionMode: { Production: 1, Development: 2, Test: 3 },
  workspace: { isTrusted: true, workspaceFolders: [], async applyEdit() { return true; } },
  commands: { registerCommand(name, handler) { commands.set(name, handler); return { dispose() {} }; } },
  WorkspaceEdit: class { replace(uri, range, text) { this.change = { uri, range, text }; } },
  Range: class { constructor(start, end) { this.start = start; this.end = end; } },
  window: {},
};
const commands = new Map();
const { closeSharedBrowserActivation, registerSharedBrowserActivation, editBrowserDocument, withBrowserHostUi } = (() => {
  const load = Module._load;
  Module._load = function(name, ...args) { return name === "vscode" ? native : load.call(this, name, ...args); };
  try { return { ...require("../dist/runtime/shared-browser-activation"), ...require("../dist/ui/browser-vscode") }; }
  finally { Module._load = load; }
})();

test("local network access selects one adapter and binds only a matching hostname address", async t => {
  const fs = require("node:fs"), os = require("node:os"), dns = require("node:dns").promises;
  const { SharedBrowserHost } = require("../dist/runtime/shared-browser-host");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-browser-network-"));
  const pem = path.join(directory, "fixture.pem");
  fs.writeFileSync(pem, "synthetic certificate fixture", { mode: 0o600 });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const scenario of ["matching", "other-adapter", "removed", "cancel", "no-adapters", "name-not-found", "local"]) {
    await t.test(scenario, async t => {
      const failures = [], picks = [], starts = [];
      let interfacesRead = 0;
      t.mock.method(os, "networkInterfaces", () => {
        interfacesRead++;
        if (scenario === "no-adapters") return { lo: [{ address: "127.0.0.1", internal: true }] };
        return {
          lo: [{ address: "127.0.0.1", internal: true }],
          Ethernet: [{ address: "192.168.10.2", internal: false }],
          VPN: scenario === "removed" && interfacesRead > 1 ? [] : [
            { address: "10.20.30.2", internal: false }, { address: "fd00::2", internal: false },
          ],
        };
      });
      t.mock.method(dns, "lookup", async () => {
        assert.notEqual(scenario, "local", "Local Access must not resolve a network name.");
        if (scenario === "name-not-found") throw Object.assign(new Error("synthetic DNS failure"), { code: "ENOTFOUND" });
        return [
          { address: "192.168.10.2", family: 4 },
          ...(scenario === "other-adapter" ? [] : [{ address: "fd00::2", family: 6 }]),
        ];
      });
      native.window.showWarningMessage = async () => "Allow full browser access";
      native.window.showQuickPick = async (items, options) => {
        picks.push({ items, options });
        if (picks.length === 1) return items.find(item => item.id === (scenario === "local" ? "local" : "tls"));
        return scenario === "cancel" ? undefined : items.find(item => item.label === "VPN");
      };
      native.window.showInputBox = async options => {
        assert(options.validateInput("https://192.168.10.2:8443"));
        assert(options.validateInput("https://[fd00::2]:8443"));
        assert(options.validateInput("http://my-computer:8443"));
        assert(options.validateInput("https://localhost:8443"));
        assert(options.validateInput("https://my-computer:8443/pkm/"));
        assert.equal(options.validateInput("https://my-computer:8443"), undefined);
        return "https://my-computer:8443";
      };
      native.window.showOpenDialog = async () => [{ fsPath: pem }];
      native.window.showErrorMessage = async () => undefined;
      t.mock.method(SharedBrowserHost.prototype, "start", async options => {
        starts.push(options); throw new Error("Synthetic startup boundary");
      });
      const context = { extensionMode: native.ExtensionMode.Production,
        extensionPath: path.resolve(__dirname, ".."), subscriptions: [] };
      registerSharedBrowserActivation(context, {
        root: () => path.resolve(__dirname, ".."), assertAdmission() {},
        createClient: async () => { throw new Error("No business client expected."); },
        report: error => failures.push(error.message),
      });
      try {
        await commands.get("personalKnowledge.openSharedBrowser")();
        assert.deepEqual(picks[0].items.map(({ label, description }) => ({ label, description })), [
          { label: "Local Access", description: "Access only on this machine" },
          { label: "Local Network Access", description: "Access in Local Network" },
        ]);
        if (scenario === "local") {
          assert.equal(picks.length, 1);
          assert.equal(interfacesRead, 0, "Local Access must not enumerate network adapters.");
          assert.deepEqual(starts, [undefined], "Local Access must retain the default loopback-only startup.");
          return;
        }
        if (scenario === "no-adapters") {
          assert.equal(picks.length, 1);
          assert.equal(starts.length, 0);
          assert.match(failures[0], /No network connection is available/);
          return;
        }
        assert.deepEqual(picks[1].items.map(item => item.label), ["Ethernet", "VPN"]);
        if (scenario === "matching") {
          assert.equal(starts.length, 1);
          assert.equal(starts[0].address, "fd00::2");
          assert.equal(starts[0].origin, "https://my-computer:8443");
          assert.equal(starts[0].key.toString(), "synthetic certificate fixture");
        } else {
          assert.equal(starts.length, 0);
          assert.equal(failures.length, scenario === "cancel" ? 0 : 1);
          if (failures.length) assert.match(failures[0], scenario === "name-not-found"
            ? /could not find "my-computer" on your network/ : /does not point to the selected connection/);
        }
      } finally {
        for (const item of context.subscriptions) item.dispose();
        await closeSharedBrowserActivation();
      }
    });
  }
});

test("development entry is absent in production and nonce-gated in source hosts", async t => {
  const previous = process.env.PKM_BROWSER_DEVELOPMENT_NONCE;
  process.env.PKM_BROWSER_DEVELOPMENT_NONCE = "a".repeat(64);
  t.after(() => {
    if (previous === undefined) delete process.env.PKM_BROWSER_DEVELOPMENT_NONCE;
    else process.env.PKM_BROWSER_DEVELOPMENT_NONCE = previous;
  });
  let busy = true, refreshes = 0;
  const options = {
    root: () => path.resolve(__dirname, ".."), assertAdmission() {}, report(error) { throw error; },
    createClient: async () => ({ html: "<html><head></head><body>shared</body></html>", async dispatch() {}, dispose() {} }),
    development: { refreshChat: async () => { refreshes++; }, prepareRestart: async () => !busy },
  };
  for (const mode of [native.ExtensionMode.Production, native.ExtensionMode.Test]) {
    commands.clear();
    const context = { extensionMode: mode, extensionPath: path.resolve(__dirname, ".."), subscriptions: [] };
    registerSharedBrowserActivation(context, options);
    try {
      const development = commands.get("_personalKnowledge.browserDevelopment");
      if (mode === native.ExtensionMode.Production) { assert.equal(development, undefined); continue; }
      await assert.rejects(development({ nonce: "wrong", action: "start" }), /not authorized/);
      const request = action => development({ nonce: process.env.PKM_BROWSER_DEVELOPMENT_NONCE, ...action });
      const connection = await request({ action: "start" });
      assert.equal(new URL(connection.origin).hostname, "127.0.0.1");
      assert.equal((await fetch(connection.origin + "/pkm/")).status, 200);
      await request({ action: "refresh", chat: true });
      assert.equal(refreshes, 1);
      assert.deepEqual(await request({ action: "stop" }), { busy: true });
      assert.equal((await fetch(connection.origin + "/pkm/")).status, 200);
      busy = false;
      assert.deepEqual(await request({ action: "stop" }), { stopped: true });
      await assert.rejects(fetch(connection.origin + "/pkm/"));
    } finally { for (const item of context.subscriptions) item.dispose(); await closeSharedBrowserActivation(); }
  }
});

test("source changes serialize, preserve edits arriving during builds and do not refresh failed builds", async () => {
  const events = [], calls = [];
  const development = new BrowserDevelopment({ onEvent: event => events.push(event) });
  let release;
  development.applyChanges = async files => {
    calls.push(files);
    if (calls.length === 1) await new Promise(resolve => { release = resolve; });
    else throw new Error("compiler rejected the source");
  };
  development.pending.add("src/webview/panel.css");
  const flushing = development.flush();
  development.pending.add("src/chat/api-chat-view.ts");
  await development.flush();
  assert.equal(calls.length, 1);
  release();
  await flushing;
  assert.deepEqual(calls, [["src/webview/panel.css"], ["src/chat/api-chat-view.ts"]]);
  assert(events.some(event => /ERROR: rebuild failed.*compiler rejected/.test(event)));
});

test("backend changes stop the old host before compiling and starting the replacement", async () => {
  const calls = [];
  const development = new BrowserDevelopment({ onEvent() {} });
  development.host = { exitCode: 0 };
  development.stopHost = async () => calls.push("stop");
  development.build = async () => calls.push("build");
  development.syncHost = () => calls.push("sync");
  development.startHost = async () => calls.push("start");
  await development.applyChanges(["src/chat/api-chat-view.ts"]);
  assert.deepEqual(calls, ["stop", "build", "sync", "start"]);
});

test("source and configuration changes share the bounded watcher and dispose its polling resources", async t => {
  const module = require("../dist/runtime/bounded-file-watcher"), listeners = {}, rebuilt = [];
  let watched, options, disposed = false;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(module, "createBoundedFileWatcher", (roots, value) => {
    watched = roots; options = value;
    return {
      onDidCreate: listener => { listeners.create = listener; },
      onDidChange: listener => { listeners.change = listener; },
      onDidDelete: listener => { listeners.delete = listener; },
      dispose: () => { disposed = true; },
    };
  });
  const development = new BrowserDevelopment({ onEvent() {} });
  development.flush = () => { rebuilt.push([...development.pending]); development.pending.clear(); };
  try {
    development.watch();
    const root = path.resolve(__dirname, ".."), filename = path.join(root, "package.json");
    const coreFile = path.join(path.dirname(root), "tsconfig.json");
    assert(watched.includes(filename) && watched.includes(coreFile));
    assert(!watched.includes(root) && !watched.includes(path.dirname(root)), "do not recurse into workspace roots or dependency trees");
    listeners.change(options.toEvent(filename));
    listeners.create(options.toEvent(coreFile));
    listeners.delete(options.toEvent(path.join(root, "src/webview/api-chat.css")));
    t.mock.timers.tick(250);
    assert.deepEqual(rebuilt, [["package.json", path.join("..", "tsconfig.json"), path.join("src", "webview", "api-chat.css")]]);
  } finally {
    for (const watcher of development.watchers) watcher.close();
    clearTimeout(development.debounce);
  }
  assert.equal(disposed, true);
});

test("browser document saves use the canonical provider and refuse concurrent changes or rejected saves", async t => {
  let saved = 0, applied;
  const document = { uri: { path: "/note.md" }, version: 1, getText: () => "old text", isClosed: false,
    positionAt: offset => offset, async save() { saved++; return true; } };
  t.mock.method(native.workspace, "applyEdit", async edit => { applied = edit.change; return true; });
  assert.equal(await editBrowserDocument(document), false, "Native editing remains unchanged.");
  assert.equal(await withBrowserHostUi({ request: async () => "new text" }, () => editBrowserDocument(document)), true);
  assert.equal(applied.text, "new text");
  assert.equal(saved, 1);
  await assert.rejects(withBrowserHostUi({ request: async () => { document.version++; return "concurrent edit"; } },
    () => editBrowserDocument(document)), /changed while editing/);
  assert.equal(saved, 1);
  t.mock.method(document, "save", async () => false);
  await assert.rejects(withBrowserHostUi({ request: async () => "new text" }, () => editBrowserDocument(document)), /saving failed/);
  await assert.rejects(withBrowserHostUi({ request: async () => ({ invalid: true }) }, () => editBrowserDocument(document)), /requires text/);
});

test("development children inherit OS/network settings but not production authority, provider credentials or Git routing", () => {
  const old = { ...process.env };
  try {
    process.env.PKM_MANAGED_WRITER_SESSION = "must-not-inherit";
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.VSCODE_IPC_HOOK_CLI = "must-not-inherit";
    process.env.OPENAI_API_KEY = "must-not-inherit";
    process.env.GITHUB_TOKEN = "must-not-inherit";
    process.env.SSH_AUTH_SOCK = "must-not-inherit";
    const env = isolatedEnvironment("/private/development", "nonce", ":123", false);
    assert.equal(env.PKM_MANAGED_WRITER_SESSION, undefined);
    assert.equal(env.GIT_CONFIG_COUNT, undefined);
    assert.equal(env.VSCODE_IPC_HOOK_CLI, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.GITHUB_TOKEN, undefined);
    assert.equal(env.SSH_AUTH_SOCK, undefined);
    assert.equal(env.PATH, process.env.PATH);
    assert.equal(env.HOME, "/private/development/home");
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in old)) delete process.env[name];
    Object.assign(process.env, old);
  }
});
