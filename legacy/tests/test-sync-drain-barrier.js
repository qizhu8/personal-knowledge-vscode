const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = process.env.PKM_STABILITY_EXTENSION_ROOT || path.resolve(__dirname, "..");
const { PkmServiceClient, pkmServiceIdentity } = require(path.join(root, "dist/runtime/pkm-service"));
const { GitHubSyncScheduler } = require(path.join(root, "dist/sync/github-sync-scheduler"));

for (const gate of ["shouldExecute", "beforeExecute"]) test(`disposal fences work still awaiting ${gate}`, async () => {
  let release, entered;
  const ready = new Promise(resolve => { entered = resolve; });
  let calls = 0;
  const scheduler = new GitHubSyncScheduler({
    [gate]:async () => { entered(); return new Promise(resolve => { release = resolve; }); },
    execute:async () => { calls++; },
  });
  try {
    scheduler.configure([{ id:"target", enabled:true, intervalMinutes:7, syncOnChange:false }]);
    await ready;
    scheduler.dispose();
    release(true);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 0, "late admission must not start execution after safe-idle service disposal");
  } finally { release?.(true); scheduler.dispose(); }
});

test("stale persisted syncing display cannot block an idle independent service drain", { timeout:10000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sd-"));
  const home = path.join(directory, "home");
  fs.mkdirSync(home, { mode: 0o700 });
  const previousHome = process.env.HOME, previousProfile = process.env.USERPROFILE;
  process.env.HOME = process.env.USERPROFILE = home;
  const options = {
    knowledgeRoot:path.join(directory, "knowledge"), globalStoragePath:path.join(directory, "storage"),
    extensionVersion:require(path.join(root, "package.json")).version,
    serviceEntryPath:path.join(root, "dist/runtime/pkm-service-entry.js"), onError() {},
  };
  fs.mkdirSync(options.knowledgeRoot); fs.mkdirSync(options.globalStoragePath);
  const identity = pkmServiceIdentity(options);
  fs.mkdirSync(identity.stateDirectory, { recursive:true });
  fs.writeFileSync(path.join(identity.stateDirectory, "coordinator.json"), JSON.stringify({
    schema:1, configurationRevision:0, nextFencingToken:0, nextIntentSequence:0, targets:{}, intents:{}, claims:{}, blocked:{},
    runtime:{ previous:{ status:"syncing", phase:"authenticating", detail:"Historical display only" } },
  }));
  const endpoint = path.join(identity.serviceDirectory, "endpoint.json");
  let client, metadata, timer;
  t.after(async () => {
    try {
      clearTimeout(timer); client?.dispose();
      if (metadata && fs.existsSync(endpoint)) {
        const current = JSON.parse(fs.readFileSync(endpoint, "utf8"));
        assert.equal(current.pid, metadata.pid);
        assert.equal(current.nonce, metadata.nonce);
      }
      await require("../scripts/stop-fixture-services").stopFixtureServices({
        fixtureRoot: directory, extensionRoot: root, knowledge: options.knowledgeRoot, storage: options.globalStoragePath, home,
      });
      fs.rmSync(directory, { recursive:true, force:true });
    } finally {
      if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
      if (previousProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previousProfile;
    }
  });
  client = await PkmServiceClient.connect(options);
  metadata = JSON.parse(fs.readFileSync(endpoint, "utf8"));
  assert.equal(client.snapshot().previous?.status, "syncing", "fixture must contain a stale display state");
  await Promise.race([
    client.drain(),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Idle drain was blocked by persisted display state")), 2000); }),
  ]);
  clearTimeout(timer);
  for (let i = 0; i < 100 && fs.existsSync(endpoint); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(fs.existsSync(endpoint), false, "successful drain removes its owned endpoint");
  const state = JSON.parse(fs.readFileSync(path.join(identity.stateDirectory, "coordinator.json"), "utf8"));
  assert.deepEqual(state.intents, {}); assert.deepEqual(state.claims, {});
});

test("a failed account-owned Sync child surfaces its exit without waiting for startup timeout", { timeout:10000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sf-"));
  const home = path.join(directory, "home"), knowledge = path.join(directory, "knowledge"), storage = path.join(directory, "storage");
  for (const target of [home, knowledge, storage]) fs.mkdirSync(target, { mode:0o700 });
  const previousHome = process.env.HOME, previousProfile = process.env.USERPROFILE;
  process.env.HOME = process.env.USERPROFILE = home;
  t.after(async () => {
    try {
      await require("../scripts/stop-fixture-services").stopFixtureServices({
        fixtureRoot:directory, extensionRoot:root, knowledge, storage, home,
      });
      fs.rmSync(directory, { recursive:true, force:true });
    } finally {
      if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
      if (previousProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previousProfile;
    }
  });
  const entry = path.join(directory, "failed-entry.cjs");
  fs.writeFileSync(entry, "process.exit(19);\n", { mode:0o600 });
  await assert.rejects(PkmServiceClient.connect({
    knowledgeRoot:knowledge, globalStoragePath:storage,
    extensionVersion:require(path.join(root, "package.json")).version,
    serviceEntryPath:entry, onError() {},
  }), /PKM service failed to start; inspect the private service log/);
});
