const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const { EventEmitter } = require("node:events");
const { randomUUID } = require("node:crypto");
const esbuild = require("esbuild");

const filename = path.resolve(__dirname, "../src/runtime/.native-model-custody-tests.cjs");
const compiled = esbuild.buildSync({ stdin: { contents: [
  'export {createAccountNativeCapabilities} from "./account-native-capabilities";',
  'export {attachAccountNativeCapabilityClient} from "./account-native-capability-client";',
  'export {withReviewedAccountSdkHost} from "./account-sdk-host";',
  'export {startVscodeChatExecution,startVscodeModelDiscovery} from "../chat/api-chat-vscode";',
  'export {startNativeChatModelDispatch} from "../chat/native-chat-model-dispatch";',
  'export {copilotSdkModels} from "../chat/api-chat-copilot-sdk";',
].join("\n"), resolveDir: path.dirname(filename), sourcefile: filename, loader: "ts" },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
  external: ["./account-application-client"], logLevel: "silent" }).outputFiles[0].text;
const deferred = () => {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return { promise, resolve };
};
const tick = () => new Promise(resolve => setImmediate(resolve));
async function assertPending(promise) {
  let done = false;
  void promise.then(() => { done = true; }, () => { done = true; });
  await tick();
  assert.equal(done, false, "A public cancellation/deadline is not actual producer settlement");
}
class Cancellation {
  listeners = new Set();
  token = { isCancellationRequested: false, onCancellationRequested: callback => {
    this.listeners.add(callback);
    if (this.token.isCancellationRequested) callback();
    return { dispose: () => this.listeners.delete(callback) };
  } };
  cancel() { this.token.isCancellationRequested = true; for (const callback of [...this.listeners]) callback(); }
  dispose() { this.listeners.clear(); }
}
class TextPart { constructor(value) { this.value = value; } }

async function fixture(t, options = {}) {
  const root = path.resolve(__dirname), child = Object.assign(new EventEmitter(), { clientId: randomUUID(), connected: true });
  const changes = new EventEmitter(), events = [], reports = [], uncertainties = [], reviewDetails = [], authCalls = [];
  const nativeModel = { id: "real-native-api-fixture", vendor: "fixture", name: "Native fixture", family: "fixture",
    version: "1", maxInputTokens: 32768, capabilities: { toolCalling: true },
    async countTokens() { return 64; }, async sendRequest() {
      return { stream: (async function* () { yield new TextPart("NATIVE_TERMINAL"); })() };
    }, ...options.model };
  const session = { id: "exact-reviewed-session", accessToken: "synthetic-transient-only-token",
    account: { id: "exact-reviewed-account", label: "Fixture account" }, scopes: ["user:email"] };
  const vscode = { CancellationTokenSource: Cancellation, LanguageModelTextPart: TextPart,
    LanguageModelChatMessage: { User: content => ({ role: 1, content }), Assistant: content => ({ role: 2, content }) },
    workspace: { workspaceFolders: [] }, env: { appRoot: path.join(root, "reviewed-installation") },
    window: { async showWarningMessage(_message, review) { reviewDetails.push(review.detail); return "Attach reviewed native capabilities"; } },
    authentication: options.sdkUnavailable ? undefined : {
      async getSession(...args) { authCalls.push(args); return options.authentication ? options.authentication(...args) : session; },
      onDidChangeSessions(callback) { changes.on("change", callback); return { dispose: () => changes.off("change", callback) }; },
    },
    lm: { async selectChatModels() { return options.discover ? options.discover() : [nativeModel]; } },
  };
  let bridge;
  const loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = name => name === "vscode" ? vscode : name === "./account-application-client"
    ? { accountApplicationRequest: async (target, command, args) => {
      assert.equal(target, child); assert.equal(command, "native-capability");
      if (!child.connected) throw new Error("The authenticated native client transport is disconnected");
      return bridge.control(child.clientId, args.operation, args.arguments);
    } } : originalRequire(name);
  loaded._compile(compiled, filename);
  const api = loaded.exports;
  bridge = api.createAccountNativeCapabilities({ root, workspacePaths: [root], assertCurrent() {},
    send(event) { events.push({ operation: event.operation, requestId: event.requestId }); child.emit("message", event); },
    markUncertain: detail => uncertainties.push(detail) });
  const adapter = await api.attachAccountNativeCapabilityClient(child, {
    root, workspacePaths: [root], capabilities: ["models"], assertCurrent() {}, report: error => reports.push(error.message),
  });
  t.after(async () => { await adapter.dispose(); bridge.dispose(); });
  const client = api.withReviewedAccountSdkHost(bridge, bridge.reviewedSdkHost, { root, workspacePaths: [root], assertCurrent() {} });
  return { api, root, child, bridge, client, changes, events, reports, uncertainties, reviewDetails, authCalls, nativeModel, session,
    host: client.native("native model discovery") };
}

test("native-only reviewed clients remain usable without silently granting SDK runtime or authentication access", async t => {
  const f = await fixture(t, { sdkUnavailable: true });
  assert.equal(f.host.authentication, undefined);
  assert.equal(f.host.sdkRuntime, undefined);
  assert.equal(f.bridge.reviewedSdkHost({ root: f.root, workspacePaths: [f.root] }), undefined);
  assert.equal((await f.host.lm.selectChatModels()).length, 1);
  assert.deepEqual(f.authCalls, []);
});

test("paired reviewed client/Host bridge binds SDK metadata and transient GitHub access to exact private request authority", async t => {
  const entered = deferred(), released = deferred();
  const f = await fixture(t, { async authentication() { entered.resolve(); return released.promise; } });
  assert.match(f.reviewDetails[0], /bundled Copilot SDK runtime/);
  assert.match(f.reviewDetails[0], /GitHub user:email session/);
  assert.equal(f.host.env.appRoot, path.join(f.root, "reviewed-installation"));
  const sessionRequest = f.host.authentication.getSession("github", ["user:email"], { createIfNone: true });
  await entered.promise;
  const request = f.events.find(event => event.operation === "sdk.githubSession");
  await assert.rejects(f.bridge.control(randomUUID(), "reply", { requestId: request.requestId, ok: true, value: null }), /another client/);
  assert.equal(f.bridge.status().inFlight, 1);
  released.resolve(f.session);
  assert.deepEqual(await sessionRequest, f.session);
  assert.deepEqual(f.authCalls, [["github", ["user:email"], { createIfNone: true }]]);
  await assert.rejects(f.host.authentication.getSession("github", ["repo"], {}), /reviewed GitHub/);
  await assert.rejects(f.host.authentication.getSession("other-provider", ["user:email"], {}), /reviewed GitHub/);
  assert.throws(() => f.bridge.reviewedSdkHost({ root: f.root + "-different", workspacePaths: [f.root] }), /different reviewed Root/);
  assert.equal(f.authCalls.length, 1);
  assert.equal(JSON.stringify([f.bridge.status(), f.reports, f.uncertainties, f.events]).includes(f.session.accessToken), false);
});

test("real attached native cancellation drains the original producer iterator before quarantined settlement", async t => {
  const entered = deferred(), releaseResponse = deferred(), draining = deferred(), releaseDrain = deferred();
  let exhausted = false;
  const f = await fixture(t, { model: { async sendRequest() {
    entered.resolve(); await releaseResponse.promise;
    return { stream: (async function* () {
      yield new TextPart("MUST_NOT_FORWARD_AFTER_CANCEL");
      draining.resolve(); await releaseDrain.promise;
      exhausted = true;
      yield new TextPart("LATE_TERMINAL_MUST_NOT_FORWARD");
    })() };
  } } });
  const model = (await f.host.lm.selectChatModels())[0], controller = new AbortController(), output = [];
  const execution = f.api.startNativeChatModelDispatch({ provider: "vscode", stream() { throw new Error("No bypass"); },
    start: (request, onText) => f.api.startVscodeChatExecution(model, request, onText, f.host, () => {}) },
  { signal: controller.signal, messages: [{ role: "user", content: "exact reviewed native input" }],
    contextWindow: 8192, maxOutputTokens: 1024, timeoutMs: 10000 }, text => output.push(text));
  void execution.result.catch(() => {}); void execution.settled.catch(() => {});
  t.after(() => { releaseResponse.resolve(); releaseDrain.resolve(); });
  await entered.promise;
  controller.abort();
  await assert.rejects(execution.result, /cancelled/);
  await assertPending(execution.settled);
  assert.equal(f.bridge.status().inFlight, 1);
  releaseResponse.resolve();
  await draining.promise;
  assert.equal(exhausted, false);
  await assertPending(execution.settled);
  releaseDrain.resolve();
  await assert.rejects(execution.settled, error => f.host.isUnknownSettlement(error));
  assert.equal(exhausted, true);
  assert.equal(f.bridge.status().inFlight, 0);
  assert.deepEqual(output, []);
  assert(f.uncertainties.length);
});

test("native catalog deadline cannot settle private custody before the original client API returns", async t => {
  const entered = deferred(), release = deferred();
  const f = await fixture(t, { async discover() { entered.resolve(); return release.promise; } });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const execution = f.api.startVscodeModelDiscovery(f.host, new AbortController().signal, "copilot", () => {});
  void execution.result.catch(() => {}); void execution.settled.catch(() => {});
  await entered.promise;
  t.mock.timers.tick(120001);
  await assertPending(execution.settled);
  assert.equal(f.bridge.status().inFlight, 1);
  release.resolve([f.nativeModel]);
  await assert.rejects(execution.result);
  await assert.rejects(execution.settled, error => f.host.isUnknownSettlement(error));
  assert.equal(f.bridge.status().inFlight, 0);
});

test("native token-count cancellation retains the actual client API instead of treating its public race as terminal", async t => {
  const entered = deferred(), release = deferred();
  const f = await fixture(t, { model: { async countTokens() { entered.resolve(); return release.promise; } } });
  const model = (await f.host.lm.selectChatModels())[0], cancellation = new Cancellation();
  const result = model.countTokens("owned count input", cancellation.token);
  void result.catch(() => {});
  await entered.promise;
  cancellation.cancel();
  await assertPending(result);
  assert.equal(f.bridge.status().inFlight, 1);
  release.resolve(128);
  await assert.rejects(result, error => f.host.isUnknownSettlement(error));
  assert.equal(f.bridge.status().inFlight, 0);
});

test("native private witness loss retains unresolved custody and forbids replacing the reviewed client", async t => {
  const entered = deferred(), release = deferred();
  const f = await fixture(t, { async discover() { entered.resolve(); return release.promise; } });
  const result = f.host.lm.selectChatModels();
  void result.catch(() => {});
  await entered.promise;
  f.child.connected = false;
  f.bridge.detach(f.child.clientId);
  await assertPending(result);
  assert.equal(f.bridge.status().inFlight, 1);
  await assert.rejects(f.bridge.control(randomUUID(), "attach", { capabilities: ["models"] }), /Unresolved original/);
  release.resolve([f.nativeModel]);
  await tick();
  await assertPending(result);
  assert.equal(f.bridge.status().inFlight, 1, "Disconnected producer cannot manufacture an authenticated terminal receipt");
});

test("reviewed GitHub grant revocation aborts SDK callbacks but retains raw send and runtime-stop custody", async t => {
  const sending = deferred(), releaseSend = deferred(), stopping = deferred(), releaseStop = deferred();
  const f = await fixture(t), model = f.api.copilotSdkModels([{ id: "sdk-reviewed-fixture", capabilities: {
    limits: { max_prompt_tokens: 8192, max_output_tokens: 1024 }, supports: { tool_calls: true },
  } }])[0];
  const authentication = f.host.authentication;
  const calls = [], session = {
    sessionId: "private-owned-session",
    on() { return () => {}; },
    async send() { sending.resolve(); await releaseSend.promise; return "private-owned-message"; },
    async abort() { calls.push("abort"); },
    async disconnect() { calls.push("disconnect"); },
  };
  const deps = {
    async token(interactive) { return (await authentication.getSession("github", ["user:email"],
      interactive ? { createIfNone: true } : {}))?.accessToken; },
    async client() { return { sdk: { defineTool: (name, value) => ({ name, ...value }) }, client: {
      async createSession() { return session; }, async deleteSession() { calls.push("delete"); },
    } }; },
    async dispose() { stopping.resolve(); await releaseStop.promise; calls.push("stop"); },
  };
  const execution = f.api.startVscodeChatExecution(model, { signal: new AbortController().signal,
    messages: [{ role: "user", content: "exact reviewed SDK input" }], contextWindow: 8192, maxOutputTokens: 1024,
    timeoutMs: 10000 }, () => {}, f.host, () => {}, deps);
  void execution.result.catch(() => {}); void execution.settled.catch(() => {});
  t.after(() => { releaseSend.resolve(); releaseStop.resolve(); });
  await sending.promise;
  f.changes.emit("change", { provider: { id: "github" } });
  await tick();
  assert(calls.includes("abort"));
  await assertPending(execution.settled);
  await assert.rejects(authentication.getSession("github", ["user:email"], {}), /revoked/);
  releaseSend.resolve();
  await stopping.promise;
  await assertPending(execution.settled);
  releaseStop.resolve();
  await assert.rejects(execution.result, /cancelled/);
  assert.equal((await execution.settled).status, "failed");
  assert.deepEqual(calls.filter(value => ["disconnect", "delete", "stop"].includes(value)), ["disconnect", "delete", "stop"]);
  const nativeOnlyHost = f.client.native("native model discovery");
  assert.equal(nativeOnlyHost.sdkRuntime, undefined);
  assert.equal((await nativeOnlyHost.lm.selectChatModels()).length, 1, "SDK-only revocation must preserve ordinary reviewed native models");
});
