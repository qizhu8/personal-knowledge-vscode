const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const Module = require("node:module");
const esbuild = require("esbuild");
const { chatControllerRuntime } = require("./fixtures/chat-controller-runtime");

// One in-memory source graph preserves the exact owner/Harness identity without shared dist writes.
const filename = path.resolve(__dirname, "../src/chat/.development-queue-tests.cjs");
const compiled = esbuild.buildSync({
  stdin: { contents: [
    'export {ApiChatView} from "./api-chat-view";',
    'export {createDevelopmentTaskQueue} from "./development-task-queue";',
    'export {createDevelopmentTaskHarness} from "./development-task-harness";',
    'export {DevelopmentTaskStore} from "./development-task-ledger";',
    'export {createNoteDevelopmentTaskSource} from "./note-development-task-source";',
    'export {noteDevelopmentTaskInput} from "./note-development-task-input";',
    'export {PluginLifecycleGate} from "../runtime/plugin-lifecycle";',
    'export {controlAccountDevelopmentTask} from "../runtime/account-development-task-control";',
    'export {createAccountChatManager} from "../runtime/account-chat-manager";',
    'export * as notes from "../knowledge/filestore";',
  ].join("\n"), resolveDir: path.dirname(filename), sourcefile: filename, loader: "ts" },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external", logLevel: "silent",
}).outputFiles[0].text;
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
const originalRequire = loaded.require.bind(loaded);
loaded.require = name => name === "vscode" ? {} : originalRequire(name);
loaded._compile(compiled, filename);
const { ApiChatView, createDevelopmentTaskQueue, createDevelopmentTaskHarness, DevelopmentTaskStore,
  createNoteDevelopmentTaskSource, noteDevelopmentTaskInput, PluginLifecycleGate, controlAccountDevelopmentTask, createAccountChatManager, notes } = loaded.exports;

const deferred = () => {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
};
async function fixture(t, items = [{ id: "task" }], hold = false, options = {}) {
  const directory = path.resolve(__dirname, `.development-task-queue-${randomUUID()}`);
  const root = path.join(directory, "root"), owner = path.join(directory, "owner");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.mkdirSync(owner, { mode: 0o700 });
  notes.setStorePath(root);
  notes.noteUpsert({ slug: "Plan", title: "Plan", content: "Authoritative task definitions", type: "todo", tags: [] });
  for (const item of items) notes.noteWorkItemUpsert("Plan", notes.noteWorkItemsRead("Plan").digest, {
    title: item.id, projectId: "project-one", goal: `Execute exact ${item.id}`, scope: "Synthetic loopback HTTP only",
    acceptance: ["Actual HTTP response evidence"], state: "Planning", evidence: [], ...item,
  });
  const source = createNoteDevelopmentTaskSource({ root, assertCurrent() {} });
  const ledger = new DevelopmentTaskStore({ directory: owner, root, source, assertCurrent() {} });
  let snapshot = ledger.enable("project-one", 0);
  const definitions = source.list("project-one");
  for (const definition of definitions) snapshot = ledger.register("project-one", definition.workItemId, snapshot.revision);
  for (const definition of definitions) snapshot = ledger.transition({
    projectId: "project-one", workItemId: definition.workItemId, expectedRevision: snapshot.revision,
    expectedVersion: snapshot.items.find(value => value.workItemId === definition.workItemId).version, status: "todo",
  });
  const entered = deferred(), release = deferred(), bodies = [], reports = [];
  const server = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    bodies.push(JSON.parse(body));
    entered.resolve();
    if (hold) await release.promise;
    if (options.respond) return options.respond(bodies.at(-1), response, bodies.length);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "CANONICAL_HTTP_REPLY" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const harness = createDevelopmentTaskHarness({ ledger, assertCurrent() {}, report: error => reports.push(error) });
  const config = {
    aiModel: "gpt-4o-mini", apiChatProvider: "openai-compatible",
    aiEndpoint: `http://127.0.0.1:${server.address().port}/v1`, apiChatCapabilityProfile: "legacy",
    apiChatActivityCreditLimit: -1, apiChatModelProfiles: [{ id: "gpt-4o-mini", model: "gpt-4o-mini",
      status: "active", contextWindow: 128000, maxOutputTokens: 4096 }],
  };
  const backends = [];
  const makeBackend = (View = ApiChatView, taskGate = harness) => {
    const context = {
      extensionPath: path.resolve(__dirname, ".."), globalStorageUri: { fsPath: owner }, subscriptions: [],
      workspaceState: { get: (_key, fallback) => fallback, update: async () => {} },
      globalState: { get: (_key, fallback) => fallback, update: async () => {} },
      secrets: { get: async () => "synthetic-loopback-only" },
    };
    const runtime = chatControllerRuntime({}, {
      taskTree: taskGate, knowledgeRoot: () => root, storageNamespace: "0123456789abcdef",
      workspaceFolders: () => [{ uri: { scheme: "file", fsPath: root, toString: () => pathToFileURL(root).href } }],
      lifecycle: new PluginLifecycleGate(() => true), nativeMcp: false, nativeToolsAvailable: false,
      builtinTools: () => [], configuration: () => ({ get: (key, fallback) => config[key] ?? fallback }),
      dialogs: Object.fromEntries(["showWarningMessage", "showInformationMessage", "showErrorMessage"].map(name => [name, async () => undefined])),
      ...(options.runtime || {}),
    });
    const backend = new View(context, async () => [], undefined, undefined, runtime);
    backends.push(backend);
    return backend;
  };
  const backend = makeBackend(), store = backend.openStore(false);
  const input = definition => noteDevelopmentTaskInput(source, definition);
  const adapter = createDevelopmentTaskQueue({ ledger, source, harness, input, assertCurrent() {} });
  const manager = options.manager ? createAccountChatManager({ assertCurrent() {}, ledger, source, harness,
    queue: () => adapter, projects: () => [{ projectId: "project-one", name: "Qualification project" }] }) : undefined;
  if (manager) backend.runtime.manager = manager;
  const queue = backend.createCanonicalQueueController(adapter.runtime);
  t.after(async () => {
    release.resolve();
    for (const backend of backends) backend.dispose();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const enqueue = () => adapter.enqueue({ projectId: "project-one", expectedRevision: ledger.snapshot("project-one").revision });
  const attempts = () => ledger.snapshot("project-one").items.flatMap(value => value.attempts);
  return { directory, root, owner, source, ledger, definitions, snapshot, harness, adapter, backend, store, queue,
    enqueue, attempts, entered: entered.promise, release: release.resolve, bodies, reports, makeBackend, input, manager };
}

test("Manager commands require no model, preserve workflow and block unbound input without an ordinary fallback", async t => {
  const f = await fixture(t, undefined, false, { manager: true });
  const chat = f.store.create();
  Object.assign(chat, { modelProvider: "vscode", vscodeModelId: undefined, workflowMode: "plan" });
  f.store.save(chat); f.backend.chat = chat; f.backend.chats.set(chat.id, chat);
  const command = { type: "send", chatId: chat.id, text: "/manager", submissionId: randomUUID(), managerRevision: 0 };
  await f.backend.handle(command);
  await f.backend.handle(command);
  let saved = f.store.load(chat.id, false);
  assert.equal(saved.managerSession.mode, "manager"); assert.equal(saved.managerSession.revision, 1);
  assert.equal(saved.workflowMode, "plan"); assert.equal(saved.messages.length, 0);
  await assert.rejects(f.backend.handle({ type: "send", chatId: chat.id, text: "Implement the task", managerRevision: 1 }), /Manager mode is blocked/);
  assert.equal(f.bodies.length, 0); assert.equal(f.attempts().length, 0);
  await f.backend.handle({ type: "managerProject", chatId: chat.id, value: "project-one", managerRevision: 1 });
  saved = f.store.load(chat.id, false);
  assert(f.manager.inspect(chat.id, saved.managerSession).sessionMemory);
  assert.throws(() => f.manager.assertExecution(chat.id, saved.managerSession), /attempt|Harness|bound|authority/i);
  const tree = f.manager.tree(chat.id, saved.managerSession);
  assert.throws(() => f.manager.tree(chat.id, saved.managerSession, { operation: "transition",
    workItemId: f.definitions[0].workItemId, expectedRevision: tree.snapshot.revision,
    expectedVersion: tree.snapshot.items.find(item => item.workItemId === f.definitions[0].workItemId).version,
    status: "planning", reason: "A copied session must not grant a tree mutation." }), /attempt|Harness|bound|authority/i);
  await f.backend.handle({ type: "send", chatId: chat.id, text: "/normal", submissionId: randomUUID(), managerRevision: 1 });
  saved = f.store.load(chat.id, false);
  assert.equal(saved.managerSession.mode, "normal"); assert.equal(saved.workflowMode, "plan");
  assert(saved.managerSession.binding); assert(saved.managerSession.memory);
  await assert.rejects(f.backend.handle(command), /role changed/i);
  assert.equal(f.store.load(chat.id, false).managerSession.mode, "normal", "late commands cannot undo a later role selection");
  assert.equal(f.bodies.length, 0); assert.equal(f.attempts().length, 0);
});

test("Manager user turns claim actual coordination and child attempts, retain memory, and never advertise direct writes", async t => {
  let childDefinition;
  const f = await fixture(t, [{ id: "implementation" }], false, { manager: true,
    respond(body, response) {
      const manager = body.messages[0].content.includes("persistent PKM Manager mode");
      if (!manager) return modelResponse(response, { content: "GENUINE_MANAGER_CHILD_RESULT" });
      if (body.messages.some(message => message.role === "user" && message.content === "Clarify the pending independent review.")) {
        assert.match(body.messages[0].content, /Actual child result awaits independent review/);
        return modelResponse(response, { content: "Independent review is still pending. No new worker was needed for clarification." });
      }
      const names = body.tools.map(tool => tool.function.name);
      assert(!names.includes("save_file")); assert(!names.includes("replace_text")); assert(names.includes("spawn_workers"));
      const results = body.messages.filter(message => message.role === "tool");
      if (!results.length) return modelTool(response, "manager_tree", {});
      if (results.length === 1) {
        const tree = JSON.parse(results[0].content), item = tree.snapshot.items.find(item => item.workItemId === childDefinition.workItemId);
        assert.equal(item.status, "planning");
        return modelTool(response, "manager_tree", { operation: "transition", workItemId: item.workItemId,
          expectedRevision: tree.snapshot.revision, expectedVersion: item.version, status: "todo",
          reason: "Allocate this existing project Work Item to a genuine canonical worker." });
      }
      if (results.length === 2) {
        const tree = JSON.parse(results[1].content);
        assert.deepEqual(tree.ready.map(task => task.workItemId), [childDefinition.workItemId]);
        return modelTool(response, "spawn_workers", { expectedRevision: tree.snapshot.revision, workItemIds: [childDefinition.workItemId] });
      }
      return modelResponse(response, { content: "Actual child result awaits independent review; project completion was not claimed." });
    } });
  childDefinition = f.definitions[0];
  const state = f.ledger.snapshot("project-one"), item = state.items[0];
  f.ledger.transition({ projectId: "project-one", workItemId: item.workItemId,
    expectedRevision: state.revision, expectedVersion: item.version, status: "planning", reason: "Manager must explicitly allocate this source task." });
  const chat = f.store.create();
  Object.assign(chat, { permissionMode: "protective", includeHistory: false,
    builtinTools: ["read_file", "list_directory", "replace_text", "save_file", "spawn_workers"], vscodeTools: [] });
  f.store.save(chat); f.backend.chat = chat; f.backend.chats.set(chat.id, chat);
  await f.backend.handle({ type: "send", chatId: chat.id, text: "/manager", submissionId: randomUUID(), managerRevision: 0 });
  await f.backend.handle({ type: "managerProject", chatId: chat.id, value: "project-one", managerRevision: 1 });
  const submissionId = randomUUID(), instruction = { type: "send", chatId: chat.id,
    text: "Coordinate the ready Work Item and hand off its result for independent review.", submissionId, managerRevision: 1 };
  await f.backend.handle(instruction);
  const saved = f.store.load(chat.id, false), snapshot = f.ledger.snapshot("project-one");
  assert.equal(f.bodies.length, 5);
  assert.equal(snapshot.items.length, 2);
  assert(snapshot.items.every(item => item.status === "need-input" && !item.review));
  const coordination = snapshot.items.find(item => item.workItemId === saved.managerSession.binding.workItemId);
  const child = snapshot.items.find(item => item.workItemId === childDefinition.workItemId);
  assert.equal(coordination.attempts[0].binding.chatId, chat.id);
  assert.notEqual(child.attempts[0].binding.chatId, chat.id);
  assert.equal(f.store.load(child.attempts[0].binding.chatId, false).managerSession, undefined);
  assert(saved.messages.some(message => message.submissionId === submissionId && message.content === instruction.text));
  assert.equal(saved.managerSession.memory.receiptIds.length, 2);
  assert(saved.managerSession.memory.reviewWorkItemIds.includes(childDefinition.workItemId));
  await f.backend.handle(instruction);
  assert.equal(f.bodies.length, 5, "a retransmitted acknowledged instruction must not run again");
  await f.backend.handle({ type: "send", chatId: chat.id, text: "Clarify the pending independent review.", submissionId: randomUUID(), managerRevision: 1 });
  assert.equal(f.bodies.length, 6, "clarification does not start an empty worker");
  const resumed = f.store.load(chat.id, false);
  assert.equal(resumed.managerSession.id, saved.managerSession.id);
  assert.equal(resumed.managerSession.memory.receiptIds.length, 3);
  assert.equal(f.ledger.snapshot("project-one").items.find(item => item.workItemId === childDefinition.workItemId).attempts.length, 1);
});

function modelResponse(response, delta, finish = "stop") {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`);
}
function modelTool(response, name, args) {
  modelResponse(response, { tool_calls: [{ index: 0, id: randomUUID(), type: "function",
    function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");
}
function toolChat(f, names) {
  const chat = f.store.create();
  Object.assign(chat, { permissionMode: "protective", includeHistory: false, builtinTools: names,
    vscodeTools: [], toolSelection: { disabledTools: ["read_file", "list_directory", "replace_text", "save_file", "spawn_workers"]
      .filter(name => !names.includes(name)).map(name => `builtin:${name}`), disabledSources: [] } });
  f.store.save(chat);
  return f.adapter.enqueue({ projectId: "project-one", expectedRevision: f.ledger.snapshot("project-one").revision, chatId: chat.id });
}

function nativeFixture(options = {}) {
  class TextPart { constructor(value) { this.value = value; } }
  const calls = [];
  const model = {
    vendor: "copilot", id: "fixture-native", name: "Fixture native", family: "fixture", version: "1",
    maxInputTokens: 128000, maxOutputTokens: 4096, capabilities: { toolCalling: true, imageInput: false },
    countTokens: async value => Math.max(1, Math.ceil(JSON.stringify(value).length / 4)),
    sendRequest: async (...args) => {
      calls.push(args);
      if (options.send) return options.send(...args);
      return { stream: (async function* () { yield new TextPart("ACTUAL_NATIVE_PROVIDER_REPLY"); })() };
    },
  };
  const host = {
    lm: { selectChatModels: async () => [model] },
    LanguageModelChatMessage: {
      User: (content, name) => ({ role: 1, content, name }),
      Assistant: (content, name) => ({ role: 2, content, name }),
    },
    LanguageModelTextPart: TextPart,
    CancellationTokenSource: class {
      constructor() { this.token = { isCancellationRequested: false }; }
      cancel() { this.token.isCancellationRequested = true; }
      dispose() {}
    },
  };
  return { host, model, calls, TextPart };
}
function nativeChat(f, modelId = "vscode:copilot:fixture-native") {
  const chat = f.store.create();
  Object.assign(chat, { modelProvider: "vscode", vscodeModelId: modelId,
    permissionMode: "read-only", includeHistory: false, builtinTools: [], vscodeTools: [],
    toolSelection: { disabledTools: [], disabledSources: ["builtin", "vscode", "mcp"] } });
  f.store.save(chat);
  return f.adapter.enqueue({ projectId: "project-one", expectedRevision: f.snapshot.revision, chatId: chat.id });
}

test("real canonical HTTP stopped checkpoint restores a linked attempt without replaying completed tools", async t => {
  const f = await fixture(t, undefined, true, { respond(_body, response, round) {
    if (round === 1) return modelTool(response, "list_directory", { path: "." });
    modelResponse(response, { content: "Restored exact completed tool evidence." });
  } });
  const selected = toolChat(f, ["list_directory"]);
  const running = f.queue.advance(selected.chatId);
  await f.entered;
  f.adapter.requestCheckpoint(selected.chatId);
  f.release();
  await running;
  assert.equal(f.attempts().length, 1);
  assert.equal(f.attempts()[0].outcome, "cancelled");
  assert.equal(f.ledger.snapshot("project-one").items[0].status, "need-input");
  const suspended = f.queue.projection(selected.chatId).inputs[0];
  assert.equal(suspended.task.status, "suspended");
  assert.equal(f.bodies.length, 1);
  try { await f.queue.advance(selected.chatId); }
  catch (error) {
    assert.fail(`${error.message}; ${JSON.stringify({ reports: f.reports.map(value => value.message),
      attempts: f.attempts(), replies: f.store.load(selected.chatId, false).messages.filter(value => value.role === "assistant")
        .map(value => ({ status: value.status, error: value.error })) })}`);
  }
  const attempts = f.attempts();
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[1].binding.attemptId, attempts[0].binding.attemptId);
  assert.equal(attempts[1].previousAttemptId, attempts[0].binding.attemptId);
  assert.equal(attempts[1].outcome, "complete");
  assert.equal(f.bodies.length, 2);
  assert(f.bodies[1].messages.some(message => message.role === "tool"), "actual completed tool evidence is restored");
  const chat = f.store.load(selected.chatId, false);
  assert.equal(chat.messages.filter(message => message.role === "user").length, 1);
  assert.equal(chat.messages.flatMap(message => message.toolCalls || []).length, 1);
  assert.equal(f.ledger.snapshot("project-one").items[0].status, "need-input", "restored completion is never acceptance");
  let state = f.ledger.snapshot("project-one"), item = state.items[0];
  state = f.ledger.transition({ projectId: "project-one", workItemId: item.workItemId, expectedRevision: state.revision,
    expectedVersion: item.version, status: "todo", reason: "Explicit reviewed follow-up after known restored settlement" });
  const latest = chat.messages.at(-1);
  const continued = f.adapter.enqueue({ projectId: "project-one", expectedRevision: state.revision, chatId: chat.id,
    execution: { kind: "continue", previousAttemptId: attempts[1].binding.attemptId, replyId: latest.id, inputId: latest.inputId } });
  await f.queue.advance(continued.chatId);
  assert.equal(f.attempts()[2].outcome, "complete", "verified stopped history stays usable for later explicit settled continuation");
});

test("owner-private stopped seal survives only a verified cross-bundle controller retirement handoff", async t => {
  const f = await fixture(t, undefined, true, { respond(_body, response, round) {
    if (round === 1) return modelTool(response, "list_directory", { path: "." });
    modelResponse(response, { content: "Continued after private generation handoff." });
  } });
  const selected = toolChat(f, ["list_directory"]), running = f.queue.advance(selected.chatId);
  await f.entered; f.adapter.requestCheckpoint(selected.chatId); f.release(); await running;
  assert.throws(() => f.makeBackend().createCanonicalQueueController(f.adapter.runtime), /private verified retirement/);
  const retirement = f.backend.prepareRetirement();
  const foreign = new Module(filename + ".foreign", module);
  foreign.filename = filename; foreign.paths = Module._nodeModulePaths(path.dirname(filename));
  foreign.require = loaded.require;
  foreign._compile(compiled, filename + ".foreign");
  const replacement = f.makeBackend(foreign.exports.ApiChatView);
  const receiver = replacement.prepareBrowserAdoption({ visible: false,
    webview: { postMessage: async () => true }, onDidDispose: () => ({ dispose() {} }) }, selected.chatId);
  const next = replacement.prepareBrowserQueueAdoption(f.adapter.runtime);
  retirement.commit(); retirement.release();
  receiver.commit();
  await assert.rejects(async () => f.queue.advance(selected.chatId), /retired/);
  await next.advance(selected.chatId);
  assert.equal(f.attempts().length, 2);
  assert.equal(f.attempts()[1].outcome, "complete");
  assert.equal(f.attempts()[1].previousAttemptId, f.attempts()[0].binding.attemptId);
  assert.equal(f.bodies.length, 2);
});

test("aborting a staged private retirement leaves the original stopped owner usable", async t => {
  const f = await fixture(t, undefined, true, { respond(_body, response, round) {
    if (round === 1) return modelTool(response, "list_directory", { path: "." });
    modelResponse(response, { content: "Original owner restored after aborted staging." });
  } });
  const selected = toolChat(f, ["list_directory"]), running = f.queue.advance(selected.chatId);
  await f.entered; f.adapter.requestCheckpoint(selected.chatId); f.release(); await running;
  const retirement = f.backend.prepareRetirement(), candidate = f.makeBackend();
  candidate.prepareBrowserQueueAdoption(f.adapter.runtime);
  retirement.release(); candidate.dispose();
  await f.queue.advance(selected.chatId);
  assert.equal(f.attempts()[1].outcome, "complete");
  assert.equal(f.bodies.length, 2);
});

for (const edit of ["input", "grants", "history"]) test(`paused stopped tasks do not restore and changed ${edit} cannot claim a linked attempt`, async t => {
  const f = await fixture(t, undefined, true, { respond(_body, response) {
    modelTool(response, "list_directory", { path: "." });
  } });
  const selected = toolChat(f, ["list_directory"]), running = f.queue.advance(selected.chatId);
  await f.entered; f.adapter.requestCheckpoint(selected.chatId); f.release(); await running;
  let chat = f.store.load(selected.chatId, false);
  f.queue.control(chat.id, { operation: "pause", expectedRevision: chat.revision });
  await f.queue.advance(chat.id);
  assert.equal(f.attempts().length, 1);
  chat = f.store.load(chat.id, false);
  f.queue.control(chat.id, { operation: "resume", expectedRevision: chat.revision });
  chat = f.store.load(chat.id, false);
  if (edit === "input") chat.queuedInputs[0].text += " changed";
  else if (edit === "grants") chat.permissionMode = "read-only";
  else chat.messages.find(message => message.role === "user").content += " changed";
  f.store.save(chat);
  await f.queue.advance(chat.id);
  assert.equal(f.attempts().length, 1);
  assert.equal(f.bodies.length, 1);
  assert.equal(f.queue.projection(chat.id).inputs[0].task.status, "blocked");
});

test("serialized genuine checkpoints cannot reconstruct a stopped seal after owner restart", async t => {
  const f = await fixture(t, undefined, true, { respond(_body, response) {
    modelTool(response, "list_directory", { path: "." });
  } });
  const selected = toolChat(f, ["list_directory"]), running = f.queue.advance(selected.chatId);
  await f.entered; f.adapter.requestCheckpoint(selected.chatId); f.release(); await running;
  const restartedHarness = createDevelopmentTaskHarness({ ledger: f.ledger, assertCurrent() {}, report() {} });
  const restarted = createDevelopmentTaskQueue({ ledger: f.ledger, source: f.source, harness: restartedHarness,
    input: f.input, assertCurrent() {} });
  const next = f.makeBackend(ApiChatView, restartedHarness).createCanonicalQueueController(restarted.runtime);
  await next.advance(selected.chatId);
  assert.equal(f.attempts().length, 1);
  assert.equal(f.bodies.length, 1);
  assert.equal(next.projection(selected.chatId).inputs[0].task.status, "blocked");
});

test("private canonical model preparation performs no catalog or auth effects before exact claim", async t => {
  let catalogs = 0;
  const native = nativeFixture();
  native.host.lm.selectChatModels = async () => { catalogs++; return [native.model]; };
  const f = await fixture(t, undefined, false, { runtime: { native: () => native.host } });
  const chat = f.store.create();
  Object.assign(chat, { permissionMode: "read-only", includeHistory: false, builtinTools: [], vscodeTools: [],
    toolSelection: { disabledTools: [], disabledSources: ["builtin", "vscode", "mcp"] } });
  f.store.save(chat);
  f.adapter.prepareModel(chat.id, "vscode:copilot:fixture-native");
  assert.equal(catalogs, 0); assert.equal(native.calls.length, 0); assert.equal(f.attempts().length, 0);
  const selected = f.adapter.enqueue({ projectId: "project-one", expectedRevision: f.snapshot.revision, chatId: chat.id });
  assert.equal(catalogs, 0);
  await f.queue.advance(selected.chatId);
  assert.equal(catalogs, 1);
  assert.equal(native.calls.length, 1);
  assert.equal(f.attempts()[0].outcome, "complete");
});

test("public and actual browser model controls prepare reviewed identifiers without unclaimed native discovery", async t => {
  let catalogs = 0, prompts = 0;
  const native = nativeFixture();
  native.host.lm.selectChatModels = async () => { catalogs++; return [native.model]; };
  const f = await fixture(t, undefined, false, { runtime: { native: () => native.host,
    dialogs: { showInputBox: async () => { prompts++; return "vscode:copilot:fixture-native"; } } } });
  const chat = f.store.create();
  Object.assign(chat, { permissionMode: "read-only", includeHistory: false, builtinTools: [], vscodeTools: [],
    toolSelection: { disabledTools: [], disabledSources: ["builtin", "vscode", "mcp"] } });
  f.store.save(chat);
  f.backend.chat = chat; f.backend.chats.set(chat.id, chat);
  const service = { developmentTasks: { manager: { prepareModel(chatId, modelId, selection) {
    f.adapter.assertControlSelection(chatId, selection, "prepareModel");
    f.adapter.prepareModel(chatId, modelId);
  } } } };
  const arguments_ = { projectId: "project-one", expectedRevision: f.snapshot.revision, chatId: chat.id,
    modelId: "vscode:copilot:fixture-native" };
  for (const changed of [{ expectedRevision: arguments_.expectedRevision - 1 }, { projectId: "foreign" }, { chatId: randomUUID() }])
    await assert.rejects(controlAccountDevelopmentTask(service, { operation: "prepareModel", arguments: { ...arguments_, ...changed } }));
  const acknowledgment = await controlAccountDevelopmentTask(service, { operation: "prepareModel", arguments: arguments_ });
  assert.equal(acknowledgment.modelId, arguments_.modelId);
  await assert.rejects(f.backend.handle({ type: "model", chatId: randomUUID(), value: "vscode:copilot:fixture-native" }),
    /intended Chat/);
  await f.backend.handle({ type: "chooseModel", chatId: chat.id });
  assert.equal(prompts, 1);
  await f.backend.handle({ type: "model", chatId: chat.id, value: "__vscode__" });
  assert.equal(prompts, 2);
  await f.backend.handle({ type: "model", chatId: chat.id, value: "vscode:copilot:fixture-native" });
  assert.equal(f.store.load(chat.id, false).vscodeModelId, "vscode:copilot:fixture-native");
  assert.equal(catalogs, 0); assert.equal(native.calls.length, 0); assert.equal(f.attempts().length, 0);
  const selected = f.adapter.enqueue({ projectId: "project-one", expectedRevision: f.snapshot.revision, chatId: chat.id });
  await assert.rejects(f.backend.handle({ type: "model", chatId: chat.id, value: "vscode:copilot:other" }), /idle Chat/);
  await f.backend.handle({ type: "runQueued", chatId: selected.chatId });
  assert.equal(catalogs, 1); assert.equal(native.calls.length, 1);
  assert.equal(f.attempts()[0].outcome, "complete");
});

test("actual browser checkpoint and restore require exact task attempts and retain genuine linked custody", async t => {
  const f = await fixture(t, undefined, true, { respond(_body, response, round) {
    if (round === 1) return modelTool(response, "list_directory", { path: "." });
    modelResponse(response, { content: "Browser restored without replay." });
  } });
  const selected = toolChat(f, ["list_directory"]), running = f.queue.advance(selected.chatId);
  await f.entered;
  const chat = f.backend.chats.get(selected.chatId);
  f.backend.chat = chat;
  const active = f.queue.projection(chat.id).active;
  await assert.rejects(f.backend.handle({ type: "requestCheckpoint", chatId: chat.id, id: active.taskId,
    params: { attemptId: randomUUID() } }), /exact currently running/);
  await f.backend.handle({ type: "requestCheckpoint", chatId: chat.id, id: active.taskId,
    params: { attemptId: active.attemptId } });
  f.release(); await running;
  assert.equal(f.attempts()[0].outcome, "cancelled");
  await assert.rejects(f.backend.handle({ type: "restoreTask", chatId: chat.id, id: active.taskId,
    params: { attemptId: randomUUID() } }), /exact suspended attempt/);
  assert.equal(f.attempts().length, 1);
  f.queue.control(chat.id, { operation: "pause", expectedRevision: f.queue.projection(chat.id).queue.revision });
  await assert.rejects(f.backend.handle({ type: "restoreTask", chatId: chat.id, id: active.taskId,
    params: { attemptId: active.attemptId } }), /unpaused queue/);
  assert.equal(f.attempts().length, 1);
  f.queue.control(chat.id, { operation: "resume", expectedRevision: f.queue.projection(chat.id).queue.revision });
  await f.backend.handle({ type: "restoreTask", chatId: chat.id, id: active.taskId,
    params: { attemptId: active.attemptId } });
  assert.equal(f.attempts().length, 2);
  assert.equal(f.attempts()[1].previousAttemptId, active.attemptId);
  assert.equal(f.attempts()[1].outcome, "complete");
  assert.equal(f.bodies.length, 2);
  assert.equal(f.store.load(chat.id, false).messages.flatMap(message => message.toolCalls || []).length, 1);
});

test("public JSON selectors are checked against the real current private canonical frame before stop and restore", async t => {
  const f = await fixture(t, undefined, true, { respond(_body, response, round) {
    if (round === 1) return modelTool(response, "list_directory", { path: "." });
    modelResponse(response, { content: "Public selectors restored original custody." });
  } });
  const service = { developmentTasks: { manager: {
    requestCheckpoint(chatId, selection) {
      f.adapter.assertControlSelection(chatId, selection, "requestCheckpoint");
      f.adapter.requestCheckpoint(chatId);
    },
    restore(chatId, selection) {
      f.adapter.assertControlSelection(chatId, selection, "restore");
      return f.adapter.restore(chatId);
    },
  } } };
  const selected = toolChat(f, ["list_directory"]), running = f.queue.advance(selected.chatId);
  await f.entered;
  const binding = f.attempts()[0].binding;
  const arguments_ = { projectId: binding.projectId, expectedRevision: f.ledger.snapshot(binding.projectId).revision,
    workItemId: binding.workItemId, chatId: binding.chatId, attemptId: binding.attemptId };
  for (const changed of [{ expectedRevision: arguments_.expectedRevision - 1 }, { workItemId: "foreign" },
    { attemptId: randomUUID() }, { projectId: "foreign" }, { chatId: randomUUID() }]) {
    await assert.rejects(controlAccountDevelopmentTask(service, { operation: "requestCheckpoint",
      arguments: { ...arguments_, ...changed } }));
  }
  await controlAccountDevelopmentTask(service, { operation: "requestCheckpoint", arguments: arguments_ });
  f.release(); await running;
  await assert.rejects(controlAccountDevelopmentTask(service, { operation: "restore", arguments: arguments_ }), /Stale/);
  assert.equal(f.attempts().length, 1);
  await controlAccountDevelopmentTask(service, { operation: "restore", arguments: { ...arguments_,
    expectedRevision: f.ledger.snapshot(binding.projectId).revision } });
  assert.equal(f.attempts().length, 2);
  assert.equal(f.attempts()[1].previousAttemptId, binding.attemptId);
  assert.equal(f.attempts()[1].outcome, "complete");
});

test("canonical native stopped checkpoint retains raw custody and resumes only its exact tool continuation", async t => {
  const entered = deferred(), release = deferred();
  class Call { constructor(callId, name, input) { Object.assign(this, { callId, name, input }); } }
  class Result { constructor(callId, content) { Object.assign(this, { callId, content }); } }
  const native = nativeFixture({ async send() {
    if (native.calls.length === 1) {
      entered.resolve(); await release.promise;
      return { stream: (async function* () { yield new Call("original-native-call", "list_directory", { path: "." }); })() };
    }
    return { stream: (async function* () { yield new native.TextPart("Native continued without replay."); })() };
  } });
  native.host.LanguageModelToolCallPart = Call; native.host.LanguageModelToolResultPart = Result;
  const f = await fixture(t, undefined, false, { runtime: { native: () => native.host } });
  t.after(() => release.resolve());
  const chat = f.store.create();
  Object.assign(chat, { permissionMode: "read-only", includeHistory: false, builtinTools: ["list_directory"], vscodeTools: [],
    toolSelection: { disabledTools: [], disabledSources: ["vscode", "mcp"] } });
  f.store.save(chat);
  f.adapter.prepareModel(chat.id, "vscode:copilot:fixture-native");
  const selected = f.adapter.enqueue({ projectId: "project-one", expectedRevision: f.snapshot.revision, chatId: chat.id });
  const running = f.queue.advance(chat.id);
  await entered.promise;
  f.adapter.requestCheckpoint(chat.id);
  release.resolve(); await running;
  assert.equal(f.attempts()[0].outcome, "cancelled");
  assert.equal(f.queue.projection(chat.id).inputs[0].task.status, "suspended");
  await f.queue.advance(selected.chatId);
  assert.equal(f.attempts()[1].outcome, "complete");
  assert.equal(f.attempts()[1].previousAttemptId, f.attempts()[0].binding.attemptId);
  assert.equal(native.calls.length, 2);
  assert.equal(f.store.load(chat.id, false).messages.flatMap(message => message.toolCalls || []).length, 1);
});

test("stopped restore revalidates accepted prerequisite source before any linked claim", async t => {
  const entered = deferred(), release = deferred();
  const f = await fixture(t, [{ id: "prerequisite" }, { id: "task", dependsOn: ["prerequisite"] }], false,
    { async respond(_body, response, round) {
      if (round === 1) return modelResponse(response, { content: "Prerequisite genuinely complete." });
      entered.resolve(); await release.promise;
      modelTool(response, "list_directory", { path: "." });
    } });
  t.after(() => release.resolve());
  const first = f.enqueue(); await f.queue.advance(first.chatId);
  let state = f.ledger.snapshot("project-one"), prerequisite = state.items.find(value => value.workItemId === first.input.developmentTask.workItemId);
  f.ledger.review({ projectId: "project-one", workItemId: prerequisite.workItemId, expectedRevision: state.revision,
    expectedVersion: prerequisite.version, decision: "accept", evidence: ["independent-prerequisite-review"] });
  const selected = toolChat(f, ["list_directory"]), running = f.queue.advance(selected.chatId);
  await entered.promise; f.adapter.requestCheckpoint(selected.chatId); release.resolve(); await running;
  const read = notes.noteWorkItemsRead("Plan");
  notes.noteWorkItemUpsert("Plan", read.digest, { ...read.items.find(value => value.id === "prerequisite"), scope: "Changed after stopped checkpoint" });
  await f.queue.advance(selected.chatId);
  assert.equal(f.attempts().length, 2);
  assert.equal(f.bodies.length, 2);
  assert.equal(f.queue.projection(selected.chatId).inputs[0].task.blocker.kind, "dependency");
});

test("the actual supervisor timer contains synchronous Root-fence rejection without entering new business work", async t => {
  const timers = new Map(), realInterval = global.setInterval;
  t.mock.method(global, "setInterval", (callback, delay, ...args) => {
    const timer = realInterval(callback, delay, ...args);
    timers.set(timer, () => callback(...args));
    return timer;
  });
  const f = await fixture(t);
  f.backend.openStore(true);
  const supervise = timers.get(f.backend.supervisor);
  assert(supervise, "The actual controller supervisor must be registered");
  let effects = 0;
  f.backend.superviseWorkers = async () => { effects++; };
  const original = f.backend.runtime.knowledgeRoot;
  f.backend.runtime.knowledgeRoot = () => { throw new Error("Accepting business admission was fenced"); };
  try {
    assert.doesNotThrow(supervise);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(effects, 0);
  } finally { f.backend.runtime.knowledgeRoot = original; }
});

test("a real queued library refresh cannot escape after its inherited Root writer scope is fenced", async t => {
  const f = await fixture(t);
  let deferredPublish, current = true, publications = 0;
  const realTimeout = global.setTimeout;
  t.mock.method(global, "setTimeout", (callback, delay, ...args) => {
    if (delay === 150) { deferredPublish = () => callback(...args); return { unref() {} }; }
    return realTimeout(callback, delay, ...args);
  });
  const diagnostics = [];
  t.mock.method(console, "error", (...args) => diagnostics.push(args));
  f.backend.runtime.knowledgeRoot = () => {
    if (!current) throw new Error("Exact inherited Root writer scope was fenced");
    return f.root;
  };
  f.backend.publishCurrent = () => { publications++; };
  f.backend.openStore(true);
  const chat = f.store.create();
  const deadline = Date.now() + 2000;
  while (!deferredPublish && Date.now() < deadline) {
    await new Promise(resolve => realTimeout(resolve, 100));
    chat.title = `Watch an actual saved revision ${Date.now()}`;
    f.store.save(chat);
  }
  assert(deferredPublish, "The actual library watcher must queue the refresh under test");
  try {
    current = false;
    assert.doesNotThrow(deferredPublish);
    assert.equal(publications, 0);
    assert.equal(diagnostics.length, 1);
    assert.match(String(diagnostics[0][1]), /Root writer scope was fenced/);
  } finally { current = true; }
  f.backend.refresh();
  assert.equal(publications, 1, "A still-current owner can publish; this does not disable normal projection");
});

test("canonical native execution uses the exact real adapter and actual model/catalog settlement", async t => {
  const native = nativeFixture();
  const f = await fixture(t, undefined, false, { runtime: { native: () => native.host } });
  const selection = nativeChat(f);
  await f.queue.advance(selection.chatId);
  assert.equal(f.bodies.length, 0, "native execution never falls back to HTTP");
  assert.equal(native.calls.length, 1);
  assert(JSON.stringify(native.calls[0][0]).includes("Execute exact task"));
  const reply = f.store.load(selection.chatId, false).messages.at(-1), record = f.ledger.snapshot("project-one").items[0];
  assert.equal(reply.content, "ACTUAL_NATIVE_PROVIDER_REPLY");
  assert.equal(reply.progress.attemptId, record.attempts[0].binding.attemptId);
  assert.equal(record.status, "need-input");
  assert.equal(record.attempts[0].outcome, "complete");
  assert(record.attempts[0].evidence.some(value => /Actual child settlements/.test(value)));
  assert.equal(f.queue.projection(selection.chatId).history.length, 1);
});

test("canonical SDK execution owns separate real catalog/session runtimes and drains both before review", async t => {
  const calls = [], host = { authentication: { async getSession() { return { accessToken: "synthetic-owned-sdk-token" }; } } };
  const f = await fixture(t, undefined, false, { runtime: { native: () => host } });
  host.env = { appRoot: f.directory };
  const sdkDir = path.join(f.directory, "node_modules/@github/copilot-sdk");
  const cliPath = path.join(f.directory, "node_modules/@github/copilot/index.js");
  fs.mkdirSync(sdkDir, { recursive: true });
  fs.mkdirSync(path.dirname(cliPath), { recursive: true });
  const key = `__canonicalSdkQueue_${randomUUID().replace(/-/g, "")}`;
  const metadata = [{ id: "fixture-sdk", capabilities: {
    limits: { max_prompt_tokens: 128000, max_output_tokens: 4096 }, supports: { tool_calls: true },
  } }];
  globalThis[key] = {
    RuntimeConnection: { forStdio: options => options },
    defineTool: (name, config) => ({ name, ...config }),
    CopilotClient: class {
      constructor(options) {
        this.options = options;
        calls.push(["construct", options.baseDirectory]);
        assert(options.baseDirectory.startsWith(path.join(f.owner, "task-tree-sdk")));
        assert.equal(fs.statSync(options.workingDirectory).isDirectory(), true);
        this.rpc = { models: { list: async params => {
          assert.equal(params.gitHubToken, "synthetic-owned-sdk-token");
          calls.push(["catalog"]);
          return { models: metadata };
        } } };
      }
      async start() { calls.push(["start", this.options.baseDirectory]); }
      async stop() { calls.push(["stop", this.options.baseDirectory]); }
      async deleteSession(id) { calls.push(["delete", id]); }
      async createSession(config) {
        calls.push(["session", config]);
        let emit;
        return {
          sessionId: "canonical-genuine-sdk-session",
          on(handler) { emit = handler; return () => {}; },
          async send(params) {
            calls.push(["send", params]);
            emit({ type: "assistant.turn_start", data: { turnId: "one" } });
            emit({ type: "assistant.message_delta", data: { deltaContent: "CANONICAL_ACTUAL_SDK_REPLY" } });
            emit({ type: "assistant.message", data: { content: "CANONICAL_ACTUAL_SDK_REPLY" } });
            emit({ type: "assistant.turn_end", data: {} });
            emit({ type: "session.idle", data: {} });
            return "canonical-sdk-message";
          },
          async abort() { calls.push(["abort"]); },
          async disconnect() { calls.push(["disconnect"]); },
        };
      }
    },
  };
  fs.writeFileSync(path.join(sdkDir, "package.json"), JSON.stringify({ main: "index.js" }));
  fs.writeFileSync(path.join(sdkDir, "index.js"), `module.exports = globalThis[${JSON.stringify(key)}];\n`);
  fs.writeFileSync(cliPath, "// Never executed by this synthetic SDK client.\n");
  t.after(() => {
    delete require.cache[path.join(sdkDir, "index.js")];
    delete globalThis[key];
  });
  const selection = nativeChat(f, "vscode:copilot-sdk:fixture-sdk");
  await f.queue.advance(selection.chatId);
  assert.equal(f.bodies.length, 0);
  assert.equal(calls.filter(call => call[0] === "catalog").length, 1);
  assert.equal(calls.filter(call => call[0] === "send").length, 1);
  assert(JSON.stringify(calls.find(call => call[0] === "send")[1]).includes("Execute exact task"));
  const constructed = calls.filter(call => call[0] === "construct").map(call => call[1]);
  assert.equal(new Set(constructed).size, 2, "catalog and execution never share ambient SDK runtime ownership");
  assert.deepEqual(calls.filter(call => call[0] === "stop").map(call => call[1]), constructed);
  assert(calls.findIndex(call => call[0] === "delete") < calls.findLastIndex(call => call[0] === "stop"));
  const reply = f.store.load(selection.chatId, false).messages.at(-1), record = f.ledger.snapshot("project-one").items[0];
  assert.equal(reply.content, "CANONICAL_ACTUAL_SDK_REPLY");
  assert.equal(record.attempts[0].binding.attemptId, reply.progress.attemptId);
  assert.equal(record.attempts[0].outcome, "complete");
  assert.equal(record.status, "need-input");
});

test("canonical native cancellation retains actual pending provider custody and never retries accepted work", async t => {
  const entered = deferred(), release = deferred();
  const native = nativeFixture({ async send() {
    entered.resolve();
    await release.promise;
    throw new Error("ECONNRESET after the provider accepted this request");
  } });
  const f = await fixture(t, undefined, false, { runtime: { native: () => native.host } });
  const selection = nativeChat(f);
  const running = f.queue.advance(selection.chatId);
  void running.catch(() => {});
  t.after(() => release.resolve());
  await entered.promise;
  await f.backend.agentControl("cancel", { chatId: selection.chatId });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.ledger.snapshot("project-one").items[0].status, "working");
  assert.equal(f.queue.projection(selection.chatId).inputs[0].task.status, "running");
  assert.equal(f.attempts()[0].outcome, undefined);
  release.resolve();
  await assert.rejects(running, /unknown|reconciliation/);
  assert.equal(native.calls.length, 1, "an uncertain accepted native request must never be automatically retried");
  assert.equal(f.bodies.length, 0);
  assert.notEqual(f.attempts()[0].outcome, "complete");
  assert.notEqual(f.ledger.snapshot("project-one").items[0].status, "accepted");
});

test("captured existing history and explicit settled continuation retain separate current canonical attempts", async t => {
  const f = await fixture(t, undefined, false, { respond(body, response, round) {
    modelResponse(response, { content: round === 1 ? "ORIGINAL_GENUINE_RESPONSE" : "EXPLICIT_CONTINUATION_RESPONSE" });
  } });
  const chat = f.store.create();
  Object.assign(chat, { includeHistory: true, permissionMode: "read-only", builtinTools: [],
    toolSelection: { disabledTools: [], disabledSources: ["builtin"] } });
  f.store.save(chat);
  const first = f.adapter.enqueue({ projectId: "project-one", expectedRevision: f.snapshot.revision, chatId: chat.id });
  await f.queue.advance(chat.id);
  const previous = f.store.load(chat.id, false).messages.at(-1), before = f.ledger.snapshot("project-one"), record = before.items[0];
  const reopened = f.ledger.transition({ projectId: "project-one", workItemId: record.workItemId,
    expectedRevision: before.revision, expectedVersion: record.version, status: "todo", reason: "Explicit reviewed follow-up, not acceptance" });
  const second = f.adapter.enqueue({ projectId: "project-one", expectedRevision: reopened.revision,
    workItemId: record.workItemId, chatId: chat.id, execution: { kind: "continue", previousAttemptId: previous.progress.attemptId,
      replyId: previous.id, inputId: previous.inputId } });
  assert.notEqual(first.input.developmentTask.inputDigest, second.input.developmentTask.inputDigest);
  await f.queue.advance(chat.id);
  assert.equal(f.bodies.length, 2);
  assert(f.bodies[1].messages.some(message => message.role === "assistant" && message.content.includes("ORIGINAL_GENUINE_RESPONSE")));
  assert(f.bodies[1].messages.some(message => message.role === "system" && /explicitly requested continuation/.test(message.content)));
  const snapshot = f.ledger.snapshot("project-one");
  assert.equal(snapshot.items[0].status, "need-input");
  assert.equal(snapshot.items[0].attempts.length, 2);
  assert.notEqual(snapshot.items[0].attempts[0].binding.attemptId, snapshot.items[0].attempts[1].binding.attemptId);
  assert.equal(f.queue.projection(chat.id).history.length, 2);
});

test("explicit retry requires the exact genuinely settled failed attempt and preserves its actual evidence", async t => {
  const f = await fixture(t, undefined, false, { respond(body, response, round) {
    if (round === 1 || round === 3) return modelTool(response, "read_file", { path: "retry.txt" });
    modelResponse(response, { content: round === 2 ? "Model text cannot erase the actual failed read." : "GENUINE_EXPLICIT_RETRY" });
  } });
  const selection = toolChat(f, ["read_file"]);
  await f.queue.advance(selection.chatId);
  const saved = f.store.load(selection.chatId, false), previous = saved.messages.at(-1);
  let snapshot = f.ledger.snapshot("project-one"), record = snapshot.items[0];
  assert.equal(record.attempts[0].outcome, "failed");
  fs.writeFileSync(path.join(f.root, "retry.txt"), "reviewed new fixture input\n");
  snapshot = f.ledger.transition({ projectId: "project-one", workItemId: record.workItemId,
    expectedRevision: snapshot.revision, expectedVersion: record.version, status: "todo", reason: "User explicitly retried the settled failed read" });
  const operation = { kind: "retry", previousAttemptId: previous.progress.attemptId,
    replyId: previous.id, inputId: previous.inputId };
  assert.throws(() => f.adapter.enqueue({ projectId: "project-one", expectedRevision: snapshot.revision,
    chatId: saved.id, workItemId: record.workItemId, execution: { ...operation, previousAttemptId: randomUUID() } }), /exact genuinely settled/);
  f.adapter.enqueue({ projectId: "project-one", expectedRevision: snapshot.revision,
    chatId: saved.id, workItemId: record.workItemId, execution: operation });
  await f.queue.advance(saved.id);
  snapshot = f.ledger.snapshot("project-one");
  assert.equal(snapshot.items[0].status, "need-input");
  assert.deepEqual(snapshot.items[0].attempts.map(value => value.outcome), ["failed", "complete"]);
  assert.equal(f.bodies.length, 4);
  const after = f.store.load(saved.id, false);
  assert.equal(after.messages.filter(message => message.role === "user").length, 1, "retry preserves its original exact input");
  assert.equal(after.messages.at(-1).progress.retryOf, previous.progress.attemptId);
  assert.equal(after.messages.at(-1).content, "GENUINE_EXPLICIT_RETRY");
});

test("editing captured historical context before claim blocks inference instead of silently adopting new history", async t => {
  const f = await fixture(t), selection = f.enqueue();
  await f.queue.advance(selection.chatId);
  let snapshot = f.ledger.snapshot("project-one"), record = snapshot.items[0];
  snapshot = f.ledger.transition({ projectId: "project-one", workItemId: record.workItemId,
    expectedRevision: snapshot.revision, expectedVersion: record.version, status: "todo", reason: "Reviewed new attempt" });
  f.adapter.enqueue({ projectId: "project-one", expectedRevision: snapshot.revision, chatId: selection.chatId });
  const chat = f.store.load(selection.chatId, false);
  chat.messages[0].content += "\nForeign edit after context capture";
  f.store.save(chat);
  await f.queue.advance(selection.chatId);
  assert.equal(f.bodies.length, 1);
  const projection = f.queue.projection(selection.chatId);
  assert.equal(projection.inputs[0].task.blocker.kind, "input");
  assert.equal(f.attempts().length, 1);
});

test("editing the owner-selected execution target before claim rejects the captured canonical input", async t => {
  let identity = "exact-selected-owner-and-grants-one";
  const f = await fixture(t, undefined, false, { runtime: {
    remoteExecutionSelected: () => true, executionTargetIdentity: () => identity,
  } });
  const selection = f.enqueue();
  identity = "different-peer-or-grants";
  await f.queue.advance(selection.chatId);
  assert.equal(f.bodies.length, 0);
  assert.equal(f.attempts().length, 0);
  assert.equal(f.queue.projection(selection.chatId).inputs[0].task.blocker.kind, "input");
});

test("a selected remote backend omits unavailable leaves without local filesystem substitution", async t => {
  const f = await fixture(t, undefined, false, { runtime: {
    remoteExecutionSelected: () => true, executionTargetIdentity: () => "exact-unavailable-remote-owner",
    builtinTools: () => [],
  } });
  const file = path.join(f.root, "local-secret.txt");
  fs.writeFileSync(file, "local bytes must not be sent to a different selected target");
  const selection = toolChat(f, ["read_file"]);
  await f.queue.advance(selection.chatId);
  assert.equal(f.bodies.length, 1);
  assert.equal(f.bodies[0].tools?.length || 0, 0);
  assert(!JSON.stringify(f.bodies[0]).includes("local bytes must not be sent"));
  assert.equal(f.ledger.snapshot("project-one").items[0].status, "need-input");
  assert.equal(fs.readFileSync(file, "utf8"), "local bytes must not be sent to a different selected target");
});

test("remote advertisement intersects reviewed leaves with Chat selection instead of requiring the local inventory", async t => {
  const unavailable = async () => { throw new Error("This advertisement-only fixture must not execute a remote tool"); };
  const f = await fixture(t, undefined, false, { runtime: {
    remoteExecutionSelected: () => true, executionTargetIdentity: () => "exact-reviewed-partial-remote",
    builtinTools: () => ["read_file", "save_file"].map(name => ({
      name, description: name, parameters: { type: "object", properties: {}, additionalProperties: false }, execute: unavailable,
    })),
  } });
  const selection = toolChat(f, ["read_file", "list_directory", "replace_text", "run_process"]);
  await f.queue.advance(selection.chatId);
  assert.equal(f.bodies.length, 1);
  assert.deepEqual(f.bodies[0].tools.map(tool => tool.function.name), ["read_file"]);
  assert.equal(f.ledger.snapshot("project-one").items[0].status, "need-input");
});

test("real multi-round HTTP tools save only the exact staged file and retain actual child receipts", async t => {
  const { createHash } = require("node:crypto");
  const after = "after canonical edit\n", hash = createHash("sha256").update(after).digest("hex");
  const f = await fixture(t, undefined, false, { respond(body, response, round) {
    if (round === 1) return modelTool(response, "read_file", { path: "sample.txt" });
    if (round === 2) return modelTool(response, "replace_text", { path: "sample.txt", oldText: "before", newText: "after canonical edit" });
    if (round === 3) return modelTool(response, "save_file", { path: "sample.txt", expectedHash: hash });
    modelResponse(response, { content: "Saved exact staged file; independent evidence review is required." });
  } });
  const file = path.join(f.root, "sample.txt");
  fs.writeFileSync(file, "before\n");
  const selection = toolChat(f, ["read_file", "replace_text", "save_file", "run_process"]);
  await f.queue.advance(selection.chatId);
  assert.equal(fs.readFileSync(file, "utf8"), after);
  assert.equal(f.bodies.length, 4);
  assert.deepEqual(f.bodies[0].tools.map(tool => tool.function.name).sort(), ["read_file", "replace_text", "save_file"]);
  const reply = f.store.load(selection.chatId, false).messages.at(-1);
  assert.deepEqual(reply.toolCalls.map(tool => tool.name), ["read_file", "replace_text", "save_file"]);
  assert(reply.toolCalls.every(tool => tool.status === "complete"));
  const snapshot = f.ledger.snapshot("project-one");
  assert.equal(snapshot.items[0].status, "need-input");
  assert(snapshot.items[0].attempts[0].evidence.some(value => /Actual child settlements/.test(value)));
  assert.equal(snapshot.items[0].review, undefined);
  assert.equal(f.queue.projection(selection.chatId).history[0].terminal.status, "complete");
});

test("fresh canonical worker tool claims separate Work Items and persists exact parent-attempt provenance", async t => {
  let childDefinition;
  const f = await fixture(t, [{ id: "a-root" }, { id: "b-child" }], false, {
    respond(body, response) {
      const child = body.messages.some(message => message.role === "user" && typeof message.content === "string"
        && message.content.includes(childDefinition.goal));
      if (child) return modelResponse(response, { content: "INDEPENDENT_CHILD_HTTP_RESULT" });
      const results = body.messages.filter(message => message.role === "tool");
      if (!results.length) return modelTool(response, "list_worker_tasks", {});
      if (results.length === 1) {
        const ready = JSON.parse(results[0].content);
        assert.deepEqual(ready.tasks.map(task => task.workItemId), [childDefinition.workItemId]);
        return modelTool(response, "spawn_workers", { expectedRevision: ready.revision,
          workItemIds: ready.tasks.map(task => task.workItemId) });
      }
      const workers = JSON.parse(results.at(-1).content);
      assert.equal(workers[0].reply, "INDEPENDENT_CHILD_HTTP_RESULT");
      modelResponse(response, { content: "Parent and separate worker require independent acceptance review." });
    },
  });
  const parentDefinition = f.adapter.ready("project-one").ready[0];
  childDefinition = f.definitions.find(value => value.workItemId !== parentDefinition.workItemId);
  const selection = toolChat(f, ["spawn_workers"]);
  await f.queue.advance(selection.chatId);
  const snapshot = f.ledger.snapshot("project-one");
  assert.equal(f.bodies.length, 4);
  assert(snapshot.items.every(item => item.status === "need-input" && !item.review));
  const parent = snapshot.items.find(item => item.workItemId === parentDefinition.workItemId).attempts[0];
  const child = snapshot.items.find(item => item.workItemId === childDefinition.workItemId).attempts[0];
  assert.notEqual(parent.binding.attemptId, child.binding.attemptId);
  assert.notEqual(parent.binding.chatId, child.binding.chatId);
  assert.equal(parent.binding.chatId, selection.chatId);
  const worker = f.store.load(child.binding.chatId, false);
  assert.equal(worker.includeHistory, false);
  assert.equal(worker.workerState, undefined, "canonical children do not enter legacy worker retry machinery");
  assert.deepEqual(worker.taskHistory[0].developmentTask.parentAttempt, { projectId: "project-one",
    workItemId: parent.binding.workItemId, attemptId: parent.binding.attemptId, chatId: parent.binding.chatId });
  assert.equal(worker.taskHistory[0].attemptId, child.binding.attemptId);
  assert.equal(worker.taskHistory[0].terminal.status, "complete");
});

test("an actual failed local tool overrides a later successful model response with a genuine failed receipt", async t => {
  const f = await fixture(t, undefined, false, { respond(body, response, round) {
    if (round === 1) return modelTool(response, "read_file", { path: "missing-file.txt" });
    modelResponse(response, { content: "The model says complete, but the tool actually failed." });
  } });
  const selection = toolChat(f, ["read_file"]);
  await f.queue.advance(selection.chatId);
  assert.equal(f.bodies.length, 2);
  const snapshot = f.ledger.snapshot("project-one"), saved = f.store.load(selection.chatId, false);
  assert.equal(snapshot.items[0].status, "failed");
  assert.equal(snapshot.items[0].attempts[0].outcome, "failed");
  assert.equal(saved.taskHistory[0].terminal.status, "failed");
  assert.equal(saved.messages.at(-1).status, "failed");
  assert.match(saved.messages.at(-1).error, /model completion is not effects completion/);
});

test("public cancellation retains Queue/Harness custody until an already-written file actually closes", async t => {
  const fsp = require("node:fs/promises"), { createHash } = require("node:crypto");
  const after = "after\n", hash = createHash("sha256").update(after).digest("hex");
  const f = await fixture(t, undefined, false, { respond(body, response, round) {
    if (round === 1) return modelTool(response, "replace_text", { path: "held.txt", oldText: "before", newText: "after" });
    if (round === 2) return modelTool(response, "save_file", { path: "held.txt", expectedHash: hash });
    modelResponse(response, { content: "Never a cancellation effects receipt." });
  } });
  const file = path.join(f.root, "held.txt"), syncEntered = deferred(), releaseSync = deferred(), originalOpen = fsp.open;
  fs.writeFileSync(file, "before\n");
  const selection = toolChat(f, ["replace_text", "save_file"]);
  fsp.open = async (...args) => {
    const handle = await originalOpen(...args);
    if (args[0] !== file || args[1] !== (fs.constants.O_RDWR | fs.constants.O_NOFOLLOW)) return handle;
    return new Proxy(handle, { get(target, key) {
      if (key === "sync") return async () => { syncEntered.resolve(); await releaseSync.promise; return target.sync(); };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    } });
  };
  let running;
  try {
    let settled = false;
    running = f.queue.advance(selection.chatId);
    void running.then(() => { settled = true; }, () => { settled = true; });
    await syncEntered.promise;
    await f.backend.agentControl("cancel", { chatId: selection.chatId });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, "public cancellation is not a raw filesystem settlement");
    assert.equal(f.attempts()[0].outcome, undefined);
    assert.equal(f.queue.projection(selection.chatId).inputs[0].task.status, "running");
    releaseSync.resolve();
    await assert.rejects(running, /unknown.*reconciliation/i);
    assert.equal(fs.readFileSync(file, "utf8"), after, "partial effects are retained, never silently rolled back or replayed");
    assert.equal(f.attempts()[0].outcome, "unknown");
    assert.equal(f.queue.projection(selection.chatId).history.length, 0);
    assert.equal(f.bodies.length, 2);
  } finally {
    fsp.open = originalOpen;
    releaseSync.resolve();
    await running?.catch(() => {});
  }
});

test("copied JSON of a genuinely live parent attempt cannot grant a canonical worker claim", async t => {
  const f = await fixture(t, [{ id: "first" }, { id: "second" }], true);
  const parent = f.enqueue(), running = f.queue.advance(parent.chatId);
  await f.entered;
  const attempt = f.attempts()[0].binding, child = f.enqueue(), chat = f.store.load(child.chatId, false);
  chat.queuedInputs[0].developmentTask.parentAttempt = JSON.parse(JSON.stringify({
    projectId: attempt.projectId, workItemId: attempt.workItemId, attemptId: attempt.attemptId, chatId: attempt.chatId,
  }));
  f.store.save(chat);
  await f.queue.advance(child.chatId);
  assert.equal(f.queue.projection(child.chatId).inputs[0].task.blocker.kind, "authorization");
  assert.equal(f.attempts().length, 1);
  assert.equal(f.bodies.length, 1);
  f.release();
  await running;
});

test("parent cancellation cannot settle or replay a separately claimed worker's still-running HTTP effects", async t => {
  const childEntered = deferred(), releaseChild = deferred();
  let childDefinition;
  const f = await fixture(t, [{ id: "first" }, { id: "second" }], false, {
    async respond(body, response) {
      if (body.messages.some(message => message.role === "user" && typeof message.content === "string"
        && message.content.includes(childDefinition.goal))) {
        childEntered.resolve();
        await releaseChild.promise;
        return modelResponse(response, { content: "Child actual HTTP settled independently." });
      }
      const results = body.messages.filter(message => message.role === "tool");
      if (!results.length) return modelTool(response, "list_worker_tasks", {});
      const ready = JSON.parse(results[0].content);
      return modelTool(response, "spawn_workers", { expectedRevision: ready.revision,
        workItemIds: [childDefinition.workItemId] });
    },
  });
  const parentDefinition = f.adapter.ready("project-one").ready[0];
  childDefinition = f.definitions.find(value => value.workItemId !== parentDefinition.workItemId);
  const selection = toolChat(f, ["spawn_workers"]);
  const running = f.queue.advance(selection.chatId);
  let settled = false;
  void running.then(() => { settled = true; }, () => { settled = true; });
  try {
    await childEntered.promise;
    await f.backend.agentControl("cancel", { chatId: selection.chatId });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    assert.equal(f.attempts().length, 2);
    assert(f.attempts().every(attempt => !attempt.outcome), "both actual attempts retain custody");
    releaseChild.resolve();
    await running.catch(error => assert.match(error.message, /unknown.*reconciliation/i));
    const snapshot = f.ledger.snapshot("project-one");
    assert.equal(snapshot.items.find(item => item.workItemId === childDefinition.workItemId).status, "need-input");
    const parent = snapshot.items.find(item => item.workItemId === parentDefinition.workItemId);
    assert.notEqual(parent.attempts[0].outcome, "complete");
    assert.equal(parent.review, undefined);
    assert.equal(f.bodies.length, 3, "no model retry or child effect replay follows public cancellation");
  } finally {
    releaseChild.resolve();
    await running.catch(() => {});
  }
});

test("production Queue uses exact Note/Harness attempt for real HTTP and waits for independent acceptance review", async t => {
  const f = await fixture(t);
  const selection = f.enqueue(), before = f.queue.projection(selection.chatId);
  assert.equal(before.ready.length, 1);
  await assert.rejects(f.backend.agentControl("send", { chatId: selection.chatId, prompt: selection.input.text,
    binding: selection.input.developmentTask }), /private development task/);
  assert.equal(f.bodies.length, 0);
  await f.queue.advance(selection.chatId);
  const after = f.queue.projection(selection.chatId), saved = f.store.load(selection.chatId, false);
  assert.equal(after.inputs.length, 0);
  assert.equal(after.history[0].taskId, selection.input.id);
  assert.equal(after.history[0].status, "complete");
  assert.equal(after.history[0].sequence, before.inputs[0].task.sequence);
  assert.equal(after.history[0].workerVersion, before.inputs[0].task.workerVersion + 1);
  assert.equal(f.bodies.length, 1);
  assert(f.bodies[0].messages.some(message => typeof message.content === "string"
    && message.content.includes("Scope:\nSynthetic loopback HTTP only")), "exact Note scope reaches the actual HTTP request");
  assert.equal(f.attempts()[0].binding.attemptId, after.history[0].attemptId);
  assert.equal(saved.progress.attemptId, after.history[0].attemptId);
  assert.equal(saved.messages.at(-1).content, "CANONICAL_HTTP_REPLY");
  let snapshot = f.ledger.snapshot("project-one"), record = snapshot.items[0];
  assert.equal(record.status, "need-input");
  assert.equal(record.review, undefined);
  assert.equal(f.adapter.ready("project-one").ready.length, 0);
  snapshot = f.ledger.review({ projectId: "project-one", workItemId: record.workItemId,
    expectedRevision: snapshot.revision, expectedVersion: record.version,
    decision: "accept", evidence: ["review:actual-loopback-response"] });
  assert.equal(snapshot.items[0].status, "done");
  const restarted = createDevelopmentTaskQueue({ ledger: f.ledger, source: f.source, harness: f.harness,
    input: f.input, assertCurrent() {} });
  const restartQueue = f.makeBackend().createCanonicalQueueController(restarted.runtime);
  restartQueue.recoverOutbox(selection.chatId);
  const delivered = restartQueue.projection(selection.chatId);
  assert.equal(delivered.outbox[0].delivery, "delivered");
  assert(!delivered.inbox[0].audit.some(value => value.disposition === "revoked"),
    "restart validates the genuine durable Harness receipt, not a synthetic callback grant");
  await restartQueue.advance(selection.chatId);
  assert.equal(f.bodies.length, 1, "review and later ticks must not replay effects");
});

test("paused canonical admission performs no Harness claim or HTTP work", async t => {
  const f = await fixture(t), selection = f.enqueue();
  f.queue.control(selection.chatId, { operation: "pause", expectedRevision: f.queue.projection(selection.chatId).queue.revision });
  await f.queue.advance(selection.chatId);
  assert.equal(f.attempts().length, 0);
  assert.equal(f.bodies.length, 0);
  f.queue.control(selection.chatId, { operation: "resume", expectedRevision: f.queue.projection(selection.chatId).queue.revision });
  await f.queue.advance(selection.chatId);
  assert.equal(f.bodies.length, 1);
});

test("locked Queue revision rejects a pause racing the Harness/Queue handshake without HTTP or terminal receipt", async t => {
  const f = await fixture(t), selection = f.enqueue(), claim = f.ledger.claim.bind(f.ledger);
  f.ledger.claim = command => {
    const binding = claim(command);
    const chat = f.store.load(selection.chatId, false);
    f.store.controlQueue(chat.id, { operation: "pause", expectedRevision: chat.revision });
    return binding;
  };
  await assert.rejects(f.queue.advance(selection.chatId), /unknown.*reconciliation/i);
  const projection = f.queue.projection(selection.chatId);
  assert.equal(projection.queue.paused, true);
  assert.equal(projection.inputs[0].task.status, "queued");
  assert.equal(projection.inputs[0].task.attemptId, undefined);
  assert.equal(projection.history.length, 0);
  assert.equal(projection.outbox.length, 0);
  assert.equal(f.attempts()[0].outcome, "unknown", "a ledger reservation whose Queue commit failed remains quarantined");
  assert.equal(f.bodies.length, 0);
});

test("canonical owner binding refuses a different Harness before enqueue or HTTP", async t => {
  const f = await fixture(t);
  const foreign = createDevelopmentTaskHarness({ ledger: f.ledger, assertCurrent() {}, report() {} });
  const adapter = createDevelopmentTaskQueue({ ledger: f.ledger, source: f.source, harness: foreign,
    input: f.input, assertCurrent() {} });
  assert.throws(() => f.backend.createCanonicalQueueController(adapter.runtime), /exact installed owner Harness/);
  assert.throws(() => adapter.enqueue({ projectId: "project-one", expectedRevision: f.snapshot.revision }), /not attached/);
  assert.equal(f.attempts().length, 0);
  assert.equal(f.bodies.length, 0);
});

test("separately bundled Queue recognizes only its owner's real blocker exceptions", async t => {
  const f = await fixture(t), selection = f.enqueue();
  const entry = path.resolve(__dirname, "../src/chat/agent-control.ts");
  const output = esbuild.buildSync({ entryPoints: [entry], bundle: true, write: false,
    platform: "node", format: "cjs", packages: "external", logLevel: "silent" }).outputFiles[0].text;
  const foreign = new Module(entry, module);
  foreign.filename = entry;
  foreign.paths = Module._nodeModulePaths(path.dirname(entry));
  foreign._compile(output, entry);
  const queue = new foreign.exports.CanonicalAgentQueue(f.store, f.adapter.runtime);
  let denied;
  try { f.adapter.enqueue({ projectId: "project-one", expectedRevision: f.snapshot.revision - 1 }); }
  catch (error) { denied = error; }
  assert(denied);
  assert.equal(denied instanceof foreign.exports.CanonicalQueueBlockedError, false);
  assert.equal(queue.isAdmissionDenied(denied), true);
  assert.equal(queue.isAdmissionDenied(JSON.parse(JSON.stringify(denied))), false,
    "serialized blocker metadata is not the owner's private exception identity");
  const read = notes.noteWorkItemsRead("Plan");
  notes.noteWorkItemUpsert("Plan", read.digest, { ...read.items[0], scope: "Changed across the owner/controller boundary" });
  await queue.advance(selection.chatId);
  assert.equal(queue.projection(selection.chatId).inputs[0].task.blocker.kind, "input");
  assert.equal(f.attempts().length, 0);
  assert.equal(f.bodies.length, 0);
});

for (const edit of ["input", "source", "version"]) test(`${edit} edit before claim retains typed blocker without inference`, async t => {
  const f = await fixture(t), selection = f.enqueue();
  if (edit === "input") {
    const token = randomUUID();
    f.store.editQueuedInput(f.store.load(selection.chatId, false), selection.input.id, "begin", token);
    await f.queue.advance(selection.chatId);
    assert.equal(f.attempts().length, 0, "active input editor prevents even authorization");
    f.store.editQueuedInput(f.store.load(selection.chatId, false), selection.input.id, "save", token, "Changed instruction");
  } else if (edit === "source") {
    const read = notes.noteWorkItemsRead("Plan");
    notes.noteWorkItemUpsert("Plan", read.digest, { ...read.items[0], goal: "New source goal" });
  } else {
    const snapshot = f.ledger.snapshot("project-one"), record = snapshot.items[0];
    f.ledger.transition({ projectId: "project-one", workItemId: record.workItemId, expectedRevision: snapshot.revision,
      expectedVersion: record.version, status: "planning" });
  }
  await f.queue.advance(selection.chatId);
  const task = f.queue.projection(selection.chatId).inputs[0].task;
  assert.equal(task.status, "blocked");
  assert.equal(task.blocker.kind, edit === "version" ? "authorization" : "input");
  assert.equal(f.attempts().length, 0);
  assert.equal(f.bodies.length, 0);
});

test("Manager selects only deterministic ready leaves, with accepted prerequisite closure rather than queue completion", async t => {
  const f = await fixture(t, [{ id: "parent", kind: "UserStory" }, { id: "first", parentId: "parent" },
    { id: "second", parentId: "parent", dependsOn: ["first"] }]);
  const first = f.definitions.find(value => value.title === "first"), second = f.definitions.find(value => value.title === "second");
  assert.deepEqual(f.adapter.ready("project-one").ready.map(value => value.workItemId), [first.workItemId]);
  const selection = f.enqueue();
  await f.queue.advance(selection.chatId);
  assert.deepEqual(f.adapter.ready("project-one").ready, [], "unreviewed model completion cannot satisfy a dependency");
  let snapshot = f.ledger.snapshot("project-one"), record = snapshot.items.find(value => value.workItemId === first.workItemId);
  f.ledger.review({ projectId: "project-one", workItemId: record.workItemId, expectedRevision: snapshot.revision,
    expectedVersion: record.version, decision: "accept", evidence: ["review:first"] });
  assert.deepEqual(f.adapter.ready("project-one").ready.map(value => value.workItemId), [second.workItemId]);
  const next = f.enqueue();
  assert.equal(next.input.developmentTask.workItemId, second.workItemId);
});

test("dependency edited after enqueue is revalidated before the exact Harness claim", async t => {
  const f = await fixture(t, [{ id: "first" }, { id: "second", dependsOn: ["first"] }]);
  const selection = f.enqueue();
  await f.queue.advance(selection.chatId);
  let snapshot = f.ledger.snapshot("project-one"), record = snapshot.items.find(value => value.workItemId === selection.input.developmentTask.workItemId);
  snapshot = f.ledger.review({ projectId: "project-one", workItemId: record.workItemId,
    expectedRevision: snapshot.revision, expectedVersion: record.version, decision: "accept", evidence: ["review:first"] });
  const next = f.enqueue(), read = notes.noteWorkItemsRead("Plan");
  notes.noteWorkItemUpsert("Plan", read.digest, { ...read.items.find(value => value.id === "first"), scope: "Changed prerequisite scope" });
  await f.queue.advance(next.chatId);
  assert.equal(f.queue.projection(next.chatId).inputs[0].task.blocker.kind, "dependency");
  assert.equal(f.attempts().length, 1);
  assert.equal(f.bodies.length, 1);
});

test("actual HTTP settlement retains the running Queue fence; restart observations never replay", async t => {
  const f = await fixture(t, [{ id: "task" }], true), selection = f.enqueue();
  const advancing = f.queue.advance(selection.chatId);
  await f.entered;
  const running = f.queue.projection(selection.chatId).active;
  assert.equal(running.status, "running");
  assert.equal(f.attempts()[0].outcome, undefined);
  assert.equal(f.queue.projection(selection.chatId).history.length, 0);
  const restarted = f.makeBackend(), restartAdapter = createDevelopmentTaskQueue({
    ledger: f.ledger, source: f.source, harness: f.harness, input: f.input, assertCurrent() {},
  });
  const restartQueue = restarted.createCanonicalQueueController(restartAdapter.runtime);
  assert.equal(restartQueue.projection(selection.chatId).activeOwnership, "unknown");
  await assert.rejects(restartQueue.advance(selection.chatId), /ownership is unknown.*replay.*unsupported/);
  assert.equal(f.bodies.length, 1);
  assert.equal(restartQueue.projection(selection.chatId).active.attemptId, running.attemptId);
  f.release();
  await advancing;
  assert.equal(f.attempts()[0].outcome, "complete");
});

test("source drift during real HTTP leaves unknown custody and rejects forged receipts and replay", async t => {
  const f = await fixture(t, [{ id: "task" }], true), selection = f.enqueue();
  const advancing = f.queue.advance(selection.chatId);
  void advancing.catch(() => {});
  await f.entered;
  const read = notes.noteWorkItemsRead("Plan");
  notes.noteWorkItemUpsert("Plan", read.digest, { ...read.items[0], goal: "Changed while effects were active" });
  f.release();
  await assert.rejects(advancing, /unknown.*reconciliation/i);
  const projected = f.queue.projection(selection.chatId);
  assert.equal(projected.active.status, "running");
  assert.equal(projected.history.length, 0);
  const task = projected.active, endpoint = { agent: task.agent, chatId: selection.chatId,
    taskId: task.taskId, attemptId: task.attemptId, workerVersion: task.workerVersion };
  assert.throws(() => f.queue.finish({ schema: "pkm.chat.task-event/v1", eventId: randomUUID(), receiptId: randomUUID(),
    source: endpoint, target: endpoint, outcome: "complete", createdAt: new Date().toISOString(), delivery: "pending" }), /not currently authorized/);
  const restartAdapter = createDevelopmentTaskQueue({ ledger: f.ledger, source: f.source, harness: f.harness, input: f.input, assertCurrent() {} });
  const restartQueue = f.makeBackend().createCanonicalQueueController(restartAdapter.runtime);
  await assert.rejects(restartQueue.advance(selection.chatId), /ownership is unknown.*replay.*unsupported/);
  assert.equal(restartQueue.projection(selection.chatId).active.attemptId, task.attemptId);
  assert.equal(f.bodies.length, 1);
  assert.equal(f.attempts().length, 1);
});
