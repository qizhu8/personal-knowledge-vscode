const assert = require("node:assert/strict");
const { test } = require("node:test");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const Module = require("node:module");
const { CaffeinateLeases, protection, LEASE_MS } = require("../../clients/caffeinate-host/policy.cjs");
const { LocalCaffeinate, startInhibitor } = require("../../clients/caffeinate-host/power.cjs");
const id = n => `0123456789abcdef/00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const chat = (n, working, parent) => ({ id: id(n), label: `Chat ${n}`, working, ...(parent ? { parentId: id(parent) } : {}) });
const snapshot = (n, sequence, chats) => ({ schema: "pkm.caffeinate/v1",
  sourceId: `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`, sequence, chats });

test("selected Caffeinate cascades through current descendants, deduplicates overlapping roots and excludes unrelated work", () => {
  const chats = [chat(1, false), chat(2, false, 1), chat(3, true, 2), chat(4, true)];
  assert.deepEqual(protection("selected", [id(1), id(2)], chats), { desired: true, active: [id(3)] });
  assert.deepEqual(protection("working", [], chats).active, [id(3), id(4)]);
  assert.equal(protection("off", [id(1)], chats).desired, false);
  assert.equal(protection("infinite", [], []).desired, true);
  assert.equal(protection("selected", [id(1)], [chat(1, false), chat(2, false), chat(3, true, 2)]).desired, false);
  assert.equal(protection("selected", [id(1)], [chat(1, false), chat(2, false, 1), chat(3, false, 2)]).desired, false);
});

test("cascade cycles are finite and one working Chat holds only one protection identity", () => {
  assert.deepEqual(protection("selected", [id(1), id(2), id(1)],
    [chat(1, false, 2), chat(2, true, 1), chat(2, true, 1), chat(3, true)]).active, [id(2)]);
});

test("lost working snapshots remain visibly unknown until fresh reconciliation or explicit Off", () => {
  let now = 0;
  const leases = new CaffeinateLeases(() => now);
  leases.accept(snapshot(1, 0, [chat(1, false), chat(2, true, 1)]));
  now = LEASE_MS;
  assert.equal(protection("selected", [id(1)], leases.chats()).desired, true);
  assert.deepEqual(leases.unknown(), [id(2)]);
  leases.accept(snapshot(2, 0, [chat(1, false), chat(2, false)]));
  assert.equal(protection("selected", [id(1)], leases.chats()).desired, false);
  assert.deepEqual(leases.unknown(), []);
  now += LEASE_MS;
  leases.clearStale();
  assert.deepEqual(leases.chats(), []);
  assert.equal(protection("infinite", [], leases.chats()).desired, true);
});

test("snapshot validation and sequence fences reject duplicates without corrupting live protection", () => {
  const leases = new CaffeinateLeases(() => 0);
  leases.accept(snapshot(1, 2, [chat(1, true)]));
  assert.throws(() => leases.accept(snapshot(1, 1, [chat(1, false)])), /Stale/);
  assert.throws(() => leases.accept(snapshot(2, 0, [chat(2, true), chat(2, false)])), /duplicate/);
  assert.throws(() => leases.accept(snapshot(3, 0, [{ ...chat(3, true), parentId: "wrong" }])), /Invalid/);
  assert.equal(protection("working", [], leases.chats()).desired, true);
});

test("local inhibitor acquisition is confirmed before held state and stdin closure releases it", async () => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
    stderr: new PassThrough(), kill() { assert.fail("normal release must not kill"); } });
  const pending = startInhibitor(error => assert.fail(error.message), "linux", (file, args, options) => {
    assert.equal(file, "systemd-inhibit");
    assert(args.includes("--what=idle:sleep"));
    assert.equal(options.windowsHide, true);
    return child;
  });
  let acquired = false;
  pending.then(() => { acquired = true; });
  await Promise.resolve();
  assert.equal(acquired, false);
  child.stdout.write("PKM_CAFFEINATE_READY\n");
  const holder = await pending;
  const release = holder.release();
  assert.equal(child.stdin.writableEnded, true);
  child.emit("exit", 0, null);
  await release;
});

test("failed acquisition surfaces the platform error and is not silently retried on heartbeats", async () => {
  let starts = 0;
  const errors = [];
  const local = new LocalCaffeinate(error => errors.push(error.message), () => {},
    async () => { starts++; throw new Error("logind denied sleep inhibition"); });
  await local.request(true);
  await local.request(true);
  assert.equal(starts, 1);
  assert.deepEqual(errors, ["logind denied sleep inhibition"]);
  await local.request(true, true);
  assert.equal(starts, 2);
  await local.dispose();
});

test("turning Off during acquisition releases the eventual holder without losing the latest desired state", async () => {
  let admit, released = 0;
  const states = [];
  const local = new LocalCaffeinate(error => assert.fail(error.message), state => states.push(state),
    () => new Promise(resolve => { admit = resolve; }));
  const pending = local.request(true);
  await Promise.resolve();
  local.request(false);
  admit({ async release() { released++; } });
  await pending;
  assert.equal(released, 1);
  assert.deepEqual(states, [true, false]);
  assert.equal(local.holder, undefined);
});

test("Remote SSH companion runs on UI host and protects only the selected current branch", async t => {
  const commands = new Map(), requests = [], subscriptions = [];
  const config = { get(key, fallback) { return key === "mode" ? "selected" : key === "selectedChats" ? [id(1)] : fallback; } };
  const native = {
    env: { remoteName: "ssh-remote" }, ExtensionKind: { UI: 1 }, StatusBarAlignment: { Left: 1 },
    window: { createStatusBarItem() { return { show() {}, dispose() {} }; },
      showErrorMessage(message) { assert.fail(message); }, showWarningMessage() { return Promise.resolve(); } },
    commands: { registerCommand(name, handler) { commands.set(name, handler); return { dispose() {} }; } },
    workspace: { getConfiguration() { return config; }, onDidChangeConfiguration() { return { dispose() {} }; } },
  };
  const file = require.resolve("../../clients/caffeinate-host/extension.cjs");
  const load = Module._load;
  delete require.cache[file];
  Module._load = function (name, ...args) {
    if (name === "vscode") return native;
    if (name === "./power.cjs" && args[0]?.filename === file) return { LocalCaffeinate: class {
      constructor(_report, changed) { this.changed = changed; }
      async request(desired) { requests.push(desired); this.changed(desired); }
      async dispose() { requests.push(false); }
    } };
    return load.call(this, name, ...args);
  };
  let extension;
  try { extension = require(file); } finally { Module._load = load; }
  t.after(async () => { for (const sub of subscriptions) sub.dispose(); await extension.deactivate(); delete require.cache[file]; });
  extension.activate({ extension: { extensionKind: 1 }, subscriptions });
  const receive = commands.get("personalKnowledge.caffeinate.accept");
  const ack = receive(snapshot(1, 0, [chat(1, false), chat(2, false, 1), chat(3, true, 2), chat(4, true)]));
  assert.equal(ack.local, true);
  assert.equal(requests.at(-1), true);
  receive(snapshot(1, 1, [chat(1, false), chat(2, false), chat(3, true, 2), chat(4, true)]));
  assert.equal(requests.at(-1), false);
});

test("native Chat bridge coalesces working changes and requires the exact local acknowledgement", async t => {
  let changed, admit;
  let chats = [chat(1, true)];
  const sent = [], errors = [], subscriptions = [];
  const native = { commands: { async getCommands() { return ["personalKnowledge.caffeinate.accept"]; },
    executeCommand(_command, value) {
      sent.push(value);
      if (sent.length === 1) return new Promise(resolve => { admit = () => resolve({
        schema: "pkm.caffeinate.ack/v1", sourceId: value.sourceId, sequence: value.sequence, local: true,
      }); });
      return Promise.resolve({ schema: "pkm.caffeinate.ack/v1", sourceId: value.sourceId, sequence: value.sequence, local: false });
    } } };
  const file = require.resolve("../dist/runtime/chat-caffeinate");
  const load = Module._load;
  delete require.cache[file];
  Module._load = function (name, ...args) { return name === "vscode" ? native : load.call(this, name, ...args); };
  let bridge;
  try { bridge = require(file); } finally { Module._load = load; }
  t.after(() => { for (const sub of subscriptions) sub.dispose(); delete require.cache[file]; });
  bridge.registerChatCaffeinate({ subscriptions }, {
    caffeinateChats() { return chats; }, onDidChangeRecords(listener) { changed = listener; return { dispose() {} }; },
  }, message => errors.push(message));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 1);
  chats = [chat(1, false)]; changed(); changed();
  admit();
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].chats[0].working, false);
  assert.equal(sent[1].sequence, sent[0].sequence + 1);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /local.*did not acknowledge/);
});
