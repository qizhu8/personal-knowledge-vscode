const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { PluginStore, inspectPlugin, pluginStorage } = require("../dist/plugins/registry");
const { FeaturePluginHost } = require("../dist/plugins/host");
const { pack } = require("../resources/plugin-sdk/bin/pkm-plugin.cjs");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-feature-plugin-"));
  const store = new PluginStore(path.join(root, "store"));
  const hosts = [], views = [], messages = [], errors = [], busy = [];
  let trusted = true;
  t.after(async () => {
    await Promise.all(hosts.map(host => host.dispose()));
    fs.rmSync(root, { recursive: true });
  });
  return {
    root, store, views, messages, errors, busy,
    revoke() { trusted = false; },
    candidate(id = "example.hello", source) {
      const directory = path.join(root, `${id}-${fs.readdirSync(root).length}`);
      fs.mkdirSync(directory);
      fs.copyFileSync(path.resolve(__dirname, "../resources/plugin-sdk/template/pkm-plugin.json"), path.join(directory, "pkm-plugin.json"));
      fs.copyFileSync(path.resolve(__dirname, "../resources/plugin-sdk/template/plugin.cjs"), path.join(directory, "plugin.cjs"));
      const manifest = JSON.parse(fs.readFileSync(path.join(directory, "pkm-plugin.json"), "utf8"));
      manifest.id = id;
      fs.writeFileSync(path.join(directory, "pkm-plugin.json"), JSON.stringify(manifest));
      if (source) fs.writeFileSync(path.join(directory, "plugin.cjs"), source);
      pack(directory);
      return inspectPlugin(directory);
    },
    host(timeoutMs, overrides = {}) {
      const host = new FeaturePluginHost({
        store, worker: path.resolve(__dirname, "../dist/plugins/worker.js"), timeoutMs,
        isTrusted: () => trusted, report: (id, error) => errors.push({ id, message: error.message }),
        showMessage: async (selection, text) => { messages.push({ id: selection.manifest.id, text }); },
        openView: async (selection, title, content) => { views.push({ id: selection.manifest.id, title, content }); },
        onBusyChange: value => busy.push(value),
        ...overrides,
      });
      hosts.push(host);
      return host;
    },
    async install(candidate, enabled = true) {
      await store.install(candidate, store.snapshot().revision);
      if (enabled) await store.toggle(candidate.manifest.id, true, store.snapshot().revision);
    },
  };
}

test("SDK-created plugin installs inertly, runs after enable/reload, and preserves namespaced state", async t => {
  const f = fixture(t);
  const directory = path.join(f.root, "sdk-example");
  execFileSync(process.execPath, [path.resolve(__dirname, "../resources/plugin-sdk/bin/pkm-plugin.cjs"), "init", directory]);
  const before = f.host();
  await f.store.install(inspectPlugin(directory), f.store.snapshot().revision);
  assert.equal(f.store.snapshot().registry.plugins[0].enabled, false);
  assert.equal(f.views.length, 0, "Reviewing and installing never executes plugin code.");
  await f.store.toggle("example.hello", true, f.store.snapshot().revision);
  await assert.rejects(before.invoke("example.hello", "hello"), /not enabled/);
  const enabled = f.host();
  assert.deepEqual(await enabled.invoke("example.hello", "hello"), { greetings: 1 });
  assert.match(f.views[0].content, /Greetings: 1/);
  assert.deepEqual(f.busy, [true, false]);
  assert.equal(enabled.isBusy, false);
  await enabled.dispose();
  const restarted = f.host();
  assert.deepEqual(await restarted.invoke("example.hello", "hello"), { greetings: 2 });
  assert.equal(pluginStorage(f.store.root, { id: "another.plugin" }).get("greetings"), null);
});

test("reviewed inventory, API and path validation reject tampering without publishing selections", async t => {
  const f = fixture(t), candidate = f.candidate();
  const revision = f.store.snapshot().revision;
  fs.appendFileSync(path.join(candidate.root, "plugin.cjs"), "\n// changed after review\n");
  await assert.rejects(f.store.install(candidate, revision), /verification failed/);
  assert.equal(f.store.snapshot().registry.plugins.length, 0);
  const manifestPath = path.join(candidate.root, "pkm-plugin.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath));
  manifest.apiVersion = 2;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => inspectPlugin(candidate.root), /unsupported plugin API/);
  manifest.apiVersion = 1;
  manifest.files["../escape.cjs"] = manifest.files["plugin.cjs"];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => inspectPlugin(candidate.root), /safe, unique relative paths/);
  delete manifest.files["../escape.cjs"];
  manifest.id = "pkm.notes";
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.throws(() => inspectPlugin(candidate.root), /reserved/);
});

test("symlinked package assets and unreviewed sources cannot enter installed generations", async t => {
  const f = fixture(t), candidate = f.candidate();
  const entry = path.join(candidate.root, "plugin.cjs"), moved = path.join(f.root, "outside.cjs");
  fs.renameSync(entry, moved);
  fs.symlinkSync(moved, entry);
  assert.throws(() => inspectPlugin(candidate.root), /regular file/);
  assert.throws(() => pack(candidate.root), /Symbolic links/);
});

test("updates and rollback retain running generations; stale writers and data rollback are rejected", async t => {
  const f = fixture(t), candidate = f.candidate("example.version",
    `exports.activate=context=>({commands:{hello:async()=>({version:context.version})}});`);
  await f.install(candidate);
  const original = f.host();
  assert.deepEqual(await original.invoke("example.version", "hello"), { version: "1.0.0" });
  const stale = f.store.snapshot().revision;
  const filename = path.join(candidate.root, "pkm-plugin.json");
  const manifest = JSON.parse(fs.readFileSync(filename)); manifest.version = "1.1.0";
  fs.writeFileSync(filename, JSON.stringify(manifest)); pack(candidate.root);
  await f.store.install(inspectPlugin(candidate.root), stale);
  await assert.rejects(f.store.remove("example.version", stale), /changed in another window/);
  assert.deepEqual(await original.invoke("example.version", "hello"), { version: "1.0.0" });
  assert.deepEqual(await f.host().invoke("example.version", "hello"), { version: "1.1.0" });
  await pluginStorage(f.store.root, manifest).update("keep", "new user data");
  await f.store.rollback("example.version", f.store.snapshot().revision);
  assert.deepEqual(await f.host().invoke("example.version", "hello"), { version: "1.0.0" });
  assert.equal(pluginStorage(f.store.root, manifest).get("keep"), "new user data");
  await f.store.remove("example.version", f.store.snapshot().revision);
  await assert.rejects(f.host().invoke("example.version", "hello"), /not enabled/);
  assert.deepEqual(await original.invoke("example.version", "hello"), { version: "1.0.0" }, "Saved removal does not hot-unload an active generation.");
  assert.equal(pluginStorage(f.store.root, manifest).get("keep"), "new user data");
});

test("plugin faults and trust denial do not execute or poison unrelated plugins", async t => {
  const f = fixture(t);
  await f.install(f.candidate("example.broken", `throw new Error("broken activation");`));
  await f.install(f.candidate("example.working"));
  const host = f.host();
  await assert.rejects(host.invoke("example.broken", "hello"), /broken activation/);
  assert.deepEqual(await host.invoke("example.working", "hello"), { greetings: 1 });
  f.revoke();
  await assert.rejects(host.invoke("example.working", "hello"), /trusted/);
  assert.equal(f.views.length, 1);
  assert.equal(host.isBusy, false);
  assert(f.errors.some(error => error.id === "example.broken"));
});

test("timed-out effects are not replayed; busy commands block duplicates and guarded reload", async t => {
  const f = fixture(t);
  await f.install(f.candidate("example.slow", `exports.activate=context=>({commands:{hello:async()=>{
    await context.storage.update("attempts",1);await new Promise(()=>{});}}});`));
  const host = f.host(1000);
  const pending = host.invoke("example.slow", "hello");
  assert.equal(host.isBusy, true);
  await assert.rejects(host.invoke("example.slow", "hello"), /already executing/);
  await assert.rejects(pending, /timed out/);
  assert.equal(host.isBusy, false);
  await assert.rejects(host.invoke("example.slow", "hello"), /timed out/);
  assert.equal(pluginStorage(f.store.root, { id: "example.slow" }).get("attempts"), 1);
});

test("damaged installed packages and registry surface failures without loading code", async t => {
  const f = fixture(t), candidate = f.candidate();
  await f.install(candidate);
  const record = f.store.snapshot().registry.plugins[0];
  fs.appendFileSync(path.join(f.store.selection(record.id, record.digest).root, "plugin.cjs"), "\n// tampered");
  const host = f.host();
  await assert.rejects(host.invoke(record.id, "hello"), /not enabled/);
  assert.equal(f.views.length, 0);
  assert(host.errors.has(record.id));
  fs.writeFileSync(path.join(f.store.root, "registry.json"), "{bad");
  const damaged = f.host();
  assert(damaged.errors.has("registry"));
  assert.equal(damaged.active.size, 0);
  await assert.rejects(f.store.toggle(record.id, false, "stale"), /JSON|property name/i);
});

test("storage rejects prototype keys and over-quota updates without losing existing data", async t => {
  const f = fixture(t), storage = pluginStorage(f.store.root, { id: "example.storage" });
  await storage.update("safe", { value: 1 });
  await assert.rejects(storage.update("__proto__", {}), /Invalid plugin storage key/);
  await assert.rejects(storage.update("large", "a".repeat(256 * 1024)), /exceeds/);
  assert.deepEqual(storage.get("safe"), { value: 1 });
  assert.equal(storage.get("large"), null);
});

test("plugin shutdown is bounded even when its cleanup and SIGTERM handler do not cooperate", { timeout: 8000 }, async t => {
  const f = fixture(t);
  await f.install(f.candidate("example.cleanup", `process.on("SIGTERM",()=>{});
    exports.activate=()=>({commands:{hello:()=>({ready:true})},deactivate:()=>new Promise(()=>{})});`));
  const host = f.host();
  assert.deepEqual(await host.invoke("example.cleanup", "hello"), { ready: true });
  await host.dispose();
  await assert.rejects(host.invoke("example.cleanup", "hello"), /active plugin Host/);
});

test("host drain fences new plugin work and lets an enrolled command finish before closing its process", async t => {
  const f = fixture(t);
  await f.install(f.candidate("example.drain", `exports.activate=context=>({commands:{hello:async()=>{
    await context.ui.showMessage("ready");await context.storage.update("finished",true);return "done";}}});`));
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  const host = f.host(undefined, { showMessage: async () => {
    await new Promise(resolve => { release = resolve; started(); });
  } });
  const running = host.invoke("example.drain", "hello");
  await entered;
  const draining = host.drain();
  await assert.rejects(host.invoke("example.drain", "hello"), /draining/);
  assert.equal(host.isBusy, true);
  assert.equal(pluginStorage(f.store.root, { id: "example.drain" }).get("finished"), null);
  release();
  assert.equal(await running, "done");
  await draining;
  assert.equal(pluginStorage(f.store.root, { id: "example.drain" }).get("finished"), true);
  assert.equal(host.isBusy, false);
});
