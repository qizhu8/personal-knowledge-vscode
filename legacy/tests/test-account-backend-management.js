const assert = require("node:assert/strict");
const Module = require("node:module");
const { test } = require("node:test");

function fixture(options = {}) {
  const calls = [];
  let command;
  const current = { id: "account-a", pid: 123, roots: options.roots || [] };
  const native = {
    workspace: { isTrusted: options.trusted !== false },
    commands: { registerCommand: (id, callback) => { command = callback; return { dispose() {} }; } },
    window: {
      showInformationMessage: async message => { calls.push(["info", message]); },
      showErrorMessage: async message => { calls.push(["error", message]); },
      showWarningMessage: async (_message, _options, confirm) => {
        if (options.untrustDuringReview) native.workspace.isTrusted = false;
        return options.cancel ? undefined : confirm;
      },
      showQuickPick: async choices => choices.find(item => options.review ? item.record?.state === "action-required" : item.stop),
      showInputBox: async () => "Reviewed the exited launch; business outcome is still unknown.",
    },
  };
  const backend = {
    inspectAccountBackend: async (...args) => { calls.push(["inspect", ...args]); return options.absent ? undefined : current; },
    stopAccountBackend: async selected => {
      calls.push(["stop", selected]);
      if (options.changed) throw new Error("Account Backend changed during review.");
      return current;
    },
    reconcileAccountBackendLaunch: async selected => { calls.push(["review", selected]); return current; },
  };
  const filename = require.resolve("../dist/runtime/account-backend-management");
  delete require.cache[filename];
  const load = Module._load;
  Module._load = function (name, ...args) {
    if (name === "../ui/browser-vscode") return native;
    if (name === "./account-backend") return backend;
    return load.call(this, name, ...args);
  };
  try { require(filename).registerAccountBackendManagement({ subscriptions: [] }); }
  finally { Module._load = load; delete require.cache[filename]; }
  return { calls, current, run: () => command() };
}

test("account management denies untrusted clients and inspection never starts a Backend", async () => {
  const untrusted = fixture({ trusted: false });
  const log = console.error;
  console.error = () => {};
  try { await untrusted.run(); } finally { console.error = log; }
  assert.deepEqual(untrusted.calls.map(call => call[0]), ["error"]);
  const absent = fixture({ absent: true });
  await absent.run();
  assert.deepEqual(absent.calls.map(call => call[0]), ["inspect", "info"]);
  assert.match(absent.calls[1][1], /did not start one/);
});

test("account idle stop carries the reviewed coordinator identity and reports changed state as failure", async () => {
  const changed = fixture({ changed: true });
  const log = console.error;
  console.error = () => {};
  try { await changed.run(); } finally { console.error = log; }
  assert.deepEqual(changed.calls.map(call => call[0]), ["inspect", "stop", "error"]);
  assert.equal(changed.calls[1][1], changed.current);
  assert.match(changed.calls[2][1], /changed during review/);
});

test("process-exit review binds the selected receipt and cancellation never changes it", async () => {
  const roots = [{ root: "/reviewed-root", subsystem: "sync", requestId: "receipt-a", state: "action-required", pid: 456 }];
  const reviewed = fixture({ roots, review: true });
  await reviewed.run();
  const action = reviewed.calls.find(call => call[0] === "review")[1];
  assert.deepEqual(action, { backendId: "account-a", backendPid: 123, root: "/reviewed-root",
    subsystem: "sync", requestId: "receipt-a", reason: "Reviewed the exited launch; business outcome is still unknown." });
  assert.match(reviewed.calls.at(-1)[1], /no business success or replay/);
  const cancelled = fixture({ roots, review: true, cancel: true });
  await cancelled.run();
  assert.deepEqual(cancelled.calls.map(call => call[0]), ["inspect"]);
  const revoked = fixture({ roots, review: true, untrustDuringReview: true });
  const log = console.error;
  console.error = () => {};
  try { await revoked.run(); } finally { console.error = log; }
  assert.deepEqual(revoked.calls.map(call => call[0]), ["inspect", "error"]);
});
