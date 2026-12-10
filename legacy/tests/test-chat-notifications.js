const assert = require("assert");
const fs = require("fs");
const path = require("path");

const settle = () => new Promise(resolve => setImmediate(resolve));

exports.testCatalogs = () => {
  const root = path.resolve(__dirname, "../resources/locales");
  const { locales } = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const keys = ["apiChat.allowOnce", "apiChat.refuse", ...["permission", "input", "responseComplete", "taskComplete", "failed", "memoryFailed"]
    .map(kind => `apiChat.notification.${kind}`)];
  const english = JSON.parse(fs.readFileSync(path.join(root, "en.json"), "utf8")).strings;
  for (const { id } of locales) {
    const strings = JSON.parse(fs.readFileSync(path.join(root, `${id}.json`), "utf8")).strings;
    for (const key of keys) {
      assert(strings[key]?.trim(), `${id}: ${key}`);
      const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
      assert.deepStrictEqual(placeholders(strings[key]), placeholders(english[key]), `${id}: ${key}`);
    }
  }
  console.log(`Chat notification catalogs: ${keys.length} keys verified across ${locales.length} locales.`);
};

exports.testPermissions = async (provider, notifications, owner) => {
  const chat = provider.chat;
  const request = (signal = owner.signal, once = false) => provider.requestPermission(chat, "notification-fixture",
    "Notification permission", "Inspect this exact action before deciding.", signal, false, once, owner.signal);
  const openPkmChat = provider.openPkmChat;
  const opened = [];
  provider.openPkmChat = async url => { opened.push(url); };
  try {
    const before = notifications.length;
    const allowed = request();
    const notice = notifications.at(-1);
    assert.strictEqual(notifications.length, before + 1);
    assert.deepStrictEqual(notice.actions, ["Open Chat"]);
    assert.match(notice.title, /needs authorization/);
    provider.publish(); provider.publish();
    assert.strictEqual(notifications.length, before + 1, "Publishing state must not duplicate a pending notification");
    const selected = provider.chat;
    provider.chat = provider.store.create();
    notice.resolve("Allow once");
    await settle();
    const allowedId = [...provider.approvals.keys()][0];
    assert(provider.approvals.has(allowedId), "A notification must not authorize tools");
    provider.resolveApproval(allowedId, "approve-once");
    assert.strictEqual(await allowed, true, "A toast resolves its owning Chat, not the selected Chat");
    provider.chat = selected;
    assert(!chat.permissionGrants.includes("notification-fixture"), "Allow once must not remember a grant");
    assert(!provider.store.load(chat.id, false).permissionGrants.includes("notification-fixture"));

    const { withCrossProcessLock } = require("../dist/runtime/cross-process-lock");
    const lockPath = path.join(provider.store.stateDirectory, "api-chats", "chats.lock");
    const pendingSave = request();
    const pendingSaveId = [...provider.approvals.keys()][0];
    let release, acquired;
    const ready = new Promise(resolve => { acquired = resolve; });
    const held = withCrossProcessLock(lockPath, "approval responsiveness fixture", 2000, async () => {
      acquired(); await new Promise(resolve => { release = resolve; });
    });
    await ready;
    const saving = provider.handle({ type:"approval", chatId:chat.id, id:pendingSaveId, value:"approve-once",
      requestId:"approval-save-fixture", params:{ attemptId:chat.progress?.attemptId } });
    try {
      await settle();
      assert(provider.approvals.has(pendingSaveId), "The card remains pending until durable save");
      let responsive = false;
      await Promise.race([
        provider.handle({ type:"hostHealth", id:"approval-heartbeat" }).then(() => { responsive = true; }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Approval lock blocked Host heartbeat")), 500)),
      ]);
      assert(responsive, "Waiting on the history lock must not block Host messages");
    } finally { release(); await held; }
    await saving;
    assert.strictEqual(await pendingSave, true);

    const abortDuringSave = new AbortController();
    const abortedSave = request(abortDuringSave.signal);
    const abortedSaveId = [...provider.approvals.keys()][0];
    let releaseAbort, acquiredAbort;
    const readyAbort = new Promise(resolve => { acquiredAbort = resolve; });
    const heldAbort = withCrossProcessLock(lockPath, "cancelled approval fixture", 2000, async () => {
      acquiredAbort(); await new Promise(resolve => { releaseAbort = resolve; });
    });
    await readyAbort;
    const cancelledSave = provider.resolveApproval(abortedSaveId, "allow-all");
    const rejectedSave = assert.rejects(cancelledSave, /no longer pending/);
    try {
      abortDuringSave.abort();
      await assert.rejects(abortedSave, /cancelled/);
    } finally { releaseAbort(); await heldAbort; }
    await rejectedSave;
    assert.strictEqual(chat.permissionMode, "ask", "Cancellation during lock wait must invalidate the grant");

    const saveAsync = provider.store.saveAsync;
    const failedSave = request();
    const failedSaveId = [...provider.approvals.keys()][0];
    try {
      provider.store.saveAsync = async (_chat, beforeSave) => { beforeSave(); throw new Error("Approval disk fixture failed"); };
      await assert.rejects(provider.resolveApproval(failedSaveId, "allow-all"), /disk fixture failed/);
      assert.strictEqual(chat.permissionMode, "ask", "Failed persistence cannot retain Allow All in memory");
      assert(provider.approvals.has(failedSaveId), "Failed save leaves the decision available for retry");
    } finally { provider.store.saveAsync = saveAsync; }
    await provider.resolveApproval(failedSaveId, "deny");
    assert.strictEqual(await failedSave, false);

    const openPending = request();
    const openId = [...provider.approvals.keys()][0];
    notifications.at(-1).resolve("Open Chat");
    await settle();
    assert.match(opened.at(-1), new RegExp(`${chat.id}$`));
    assert(provider.approvals.has(openId), "Open Chat must not grant or refuse permission");
    provider.resolveApproval(openId, "deny");
    assert.strictEqual(await openPending, false);

    const failedOpen = request();
    const failedOpenId = [...provider.approvals.keys()][0];
    const openFixture = provider.openPkmChat;
    provider.openPkmChat = async () => { throw new Error("Notification navigation fixture failed."); };
    notifications.at(-1).resolve("Open Chat"); await settle();
    assert.strictEqual(notifications.at(-1).kind, "error");
    assert.match(notifications.at(-1).title, /Notification navigation fixture failed/);
    assert(provider.approvals.has(failedOpenId), "Failed navigation must not resolve authorization");
    provider.openPkmChat = openFixture;
    provider.resolveApproval(failedOpenId, "deny"); assert.strictEqual(await failedOpen, false);

    const dismissed = request();
    const dismissedId = [...provider.approvals.keys()][0];
    notifications.at(-1).resolve(undefined);
    await settle();
    assert(provider.approvals.has(dismissedId), "Dismissing a notification leaves the decision pending");
    provider.resolveApproval(dismissedId, "deny"); assert.strictEqual(await dismissed, false);

    const denied = request();
    notifications.at(-1).resolve("Refuse");
    await settle();
    provider.resolveApproval([...provider.approvals.keys()][0], "deny");
    assert.strictEqual(await denied, false);

    const all = request();
    notifications.at(-1).resolve("Allow All");
    await settle();
    assert.notStrictEqual(chat.permissionMode, "allow-all", "Only the Chat's inline approval can grant Allow All");
    provider.resolveApproval([...provider.approvals.keys()][0], "allow-all");
    assert.strictEqual(await all, true);
    assert.strictEqual(chat.permissionMode, "allow-all");
    assert.strictEqual(provider.store.load(chat.id, false).permissionMode, "allow-all");
    await provider.handle({ type: "permissionMode", value: "ask" });

    const batch = request(owner.signal, true);
    const batchId = [...provider.approvals.keys()][0];
    assert.deepStrictEqual(notifications.at(-1).actions, ["Open Chat"], "Special batch/quota safeguards stay in Chat");
    notifications.at(-1).resolve("Allow All"); await settle();
    assert(provider.approvals.has(batchId));
    provider.resolveApproval(batchId, "deny"); assert.strictEqual(await batch, false);

    const cancelled = new AbortController();
    const stale = request(cancelled.signal);
    const staleNotice = notifications.at(-1);
    cancelled.abort(); await assert.rejects(stale, /cancelled/);
    const stored = JSON.stringify(provider.store.load(chat.id, false));
    staleNotice.resolve("Allow All"); await settle();
    assert.strictEqual(JSON.stringify(provider.store.load(chat.id, false)), stored, "A cancelled notification must not mutate permissions");

    const replacedSignal = new AbortController();
    const replaced = request(replacedSignal.signal);
    const replacedNotice = notifications.at(-1);
    provider.running.set(chat.id, new AbortController());
    replacedNotice.resolve("Allow All"); await settle();
    assert.strictEqual(chat.permissionMode, "ask", "An approval cannot transfer to a replacement request");
    replacedSignal.abort(); await assert.rejects(replaced, /cancelled/);
    provider.running.set(chat.id, owner);

    const question = provider.requestDecision(chat, "Choose the next step", "A user answer is required.",
      [{ value: "yes", label: "Yes" }, { value: "no", label: "No" }], owner.signal);
    const decisionId = [...provider.decisions.keys()][0];
    assert.match(notifications.at(-1).title, /waiting for your input/);
    assert.deepStrictEqual(notifications.at(-1).actions, ["Open Chat"]);
    notifications.at(-1).resolve("Open Chat"); await settle();
    assert(provider.decisions.has(decisionId), "Opening a question must not answer it");
    await provider.handle({ type: "decision", id: decisionId, value: "no" });
    assert.strictEqual(await question, "no");

    const disposalSignal = new AbortController();
    const disposal = request(disposalSignal.signal);
    const disposalNotice = notifications.at(-1);
    provider.disposed = true;
    disposalNotice.resolve("Allow All"); await settle();
    assert.strictEqual(chat.permissionMode, "ask", "Disposed hosts must ignore late actions");
    provider.disposed = false;
    disposalSignal.abort(); await assert.rejects(disposal, /cancelled/);

    const oneTimeInline = request();
    await provider.handle({ type: "approval", id: [...provider.approvals.keys()][0], value: "approve-once" });
    assert.strictEqual(await oneTimeInline, true);
    assert(!chat.permissionGrants.includes("notification-fixture"));
  } finally {
    provider.openPkmChat = openPkmChat;
    provider.chat = chat;
    provider.disposed = false;
  }
};

exports.testTerminal = async (provider, notifications) => {
  const chat = provider.chat;
  const count = notifications.length;
  provider.notifyChat(chat, "terminal-fixture", "responseComplete");
  provider.notifyChat(chat, "terminal-fixture", "responseComplete");
  assert.strictEqual(notifications.length, count + 1, "An event identity is notified only once");
  assert.match(notifications.at(-1).title, /response completed/);
  provider.notifyChat(chat, "task-fixture", "taskComplete");
  assert.match(notifications.at(-1).title, /Task completed/);
  assert.strictEqual(notifications.at(-1).kind, "info");
  provider.notifyChat(chat, "failed-fixture", "failed", "Provider refused the request.");
  assert.match(notifications.at(-1).title, /Provider refused/);
  assert.strictEqual(notifications.at(-1).kind, "error");
  provider.notifyChat(chat, "memory-fixture", "memoryFailed", "Extraction budget exceeded.");
  assert.match(notifications.at(-1).title, /response saved, but memory organization failed/);
  assert.strictEqual(notifications.at(-1).kind, "error");
  await exports.testFailureReporting();
};

exports.testFailureReporting = async () => {
  const { ApiChatView } = require(path.join(process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist"), "chat/api-chat-view"));
  const diagnostics = [], originalError = console.error;
  console.error = (...args) => { diagnostics.push(args); };
  const fixture = () => {
    const provider = Object.create(ApiChatView.prototype);
    provider.disposed = false;
    provider.notificationKeys = new Set();
    provider.extension = { extensionPath: path.resolve(__dirname, "..") };
    provider.chat = { id: "notification-lifecycle", title: "Unknown owner" };
    provider.chats = new Map([[provider.chat.id, provider.chat]]);
    provider.runtime = { language: "en", configuration: () => ({ get: (_name, fallback) => fallback }),
      dialogs: { showErrorMessage: async () => undefined } };
    return provider;
  };
  try {
    const repeated = fixture(), inline = [], notices = [];
    repeated.chat.progress = { attemptId:"notification-attempt-one" };
    repeated.view = { webview:{ postMessage:message => { inline.push(message); return Promise.resolve(true); } } };
    repeated.runtime.dialogs.showErrorMessage = message => { notices.push(message); return Promise.resolve(undefined); };
    repeated.notify(new Error("Repeated discovery failure"), {chatId:repeated.chat.id});
    repeated.notify(new Error("Repeated discovery failure"), {chatId:repeated.chat.id});
    await settle();
    assert.equal(notices.length,1,"identical failures in one attempt show one toast");
    assert.equal(inline.length,2,"every failure remains visible inline");
    repeated.notify(new Error("A different failure"), {chatId:repeated.chat.id});
    repeated.chat.progress.attemptId="notification-attempt-two";
    repeated.notify(new Error("Repeated discovery failure"), {chatId:repeated.chat.id});
    await settle();
    assert.equal(notices.length,3,"new failure or new attempt is not hidden by deduplication");

    const fenced = fixture(), delivered = [];
    let configurationReads = 0, dialogCalls = 0;
    fenced.runtime.configuration = () => {
      configurationReads++;
      throw new Error("Host writer scope is not current and accepting.");
    };
    fenced.runtime.dialogs.showErrorMessage = () => { dialogCalls++; throw new Error("No fallback authority"); };
    fenced.view = { webview: { postMessage: message => { delivered.push(message); return Promise.resolve(true); } } };
    assert.doesNotThrow(() => fenced.notify(new Error("Interrupted receiver"), { chatId: fenced.chat.id }));
    await settle();
    assert(delivered.some(message => message.message === "Interrupted receiver"), "The original cancellation remains observable");
    assert.equal(configurationReads, 1, "Error reporting must not retry fenced configuration");
    assert.equal(dialogCalls, 0, "A failed Root must not gain a fallback dialog or execution authority");
    assert(diagnostics.some(args => /writer scope/.test(String(args[1]))));

    const synchronous = fixture();
    synchronous.runtime.dialogs.showErrorMessage = () => { throw new Error("Detached notification surface"); };
    assert.doesNotThrow(() => synchronous.notifyChat(synchronous.chat, "sync-dialog", "failed", "Cancelled"));
    synchronous.view = { webview: { postMessage: () => { throw new Error("Detached browser"); } } };
    assert.doesNotThrow(() => synchronous.notify(new Error("Cancelled")));
    synchronous.chat = undefined;
    synchronous.view = undefined;
    assert.doesNotThrow(() => synchronous.notify(new Error("Cancelled without a selected Chat")));

    const asynchronous = fixture();
    let deliveries = 0;
    asynchronous.view = { webview: { postMessage: () => {
      deliveries++;
      return Promise.reject(new Error("Disconnected browser"));
    } } };
    asynchronous.runtime.dialogs.showErrorMessage = () => Promise.reject(new Error("Disconnected notification surface"));
    assert.doesNotThrow(() => asynchronous.notify(new Error("Worker supervisor cancellation")));
    await settle(); await settle();
    assert.equal(deliveries, 3, "Rejected delivery is logged once, never recursively reported");
    assert(diagnostics.some(args => /Detached notification surface/.test(String(args[1]))));
    assert(diagnostics.some(args => /Disconnected notification surface/.test(String(args[1]))));
  } finally { console.error = originalError; }
};

if (require.main === module) {
  exports.testFailureReporting().then(() => console.log("Chat notification lifecycle regressions passed."),
    error => { console.error(error); process.exitCode = 1; });
}

if (require.main === module) exports.testCatalogs();
