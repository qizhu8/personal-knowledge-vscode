const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const esbuild = require("esbuild");

const filename = path.resolve(__dirname, "../src/chat/.model-custody-tests.cjs");
const compiled = esbuild.buildSync({
  stdin: { contents: [
    'export {startModelCustody,modelOperation,inheritModelCustody} from "./chat-model-custody";',
    'export {copilotSdkModels,streamCopilotSdkChat} from "./api-chat-copilot-sdk";',
    'export {startNativeChatModelDispatch} from "./native-chat-model-dispatch";',
  ].join("\n"), resolveDir: path.dirname(filename), sourcefile: filename, loader: "ts" },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external", logLevel: "silent",
}).outputFiles[0].text;
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
const originalRequire = loaded.require.bind(loaded);
loaded.require = name => name === "vscode" ? {} : originalRequire(name);
loaded._compile(compiled, filename);
const { startModelCustody, modelOperation, inheritModelCustody,
  copilotSdkModels, streamCopilotSdkChat, startNativeChatModelDispatch } = loaded.exports;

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
  assert.equal(done, false, "caller cancellation or model text is not actual provider settlement");
}

function sdkFixture(options = {}) {
  const controller = new AbortController(), output = [], calls = [];
  let emit, current = true;
  const session = {
    sessionId: "exact-private-sdk-session",
    on(handler) { emit = handler; return () => {}; },
    async send(params) {
      calls.push(["send", params]);
      if (options.send) return options.send();
      emit({ type: "assistant.turn_start", data: { turnId: "one" } });
      emit({ type: "assistant.message_delta", data: { deltaContent: "GENUINE_SDK_REPLY" } });
      emit({ type: "assistant.message", data: { content: "GENUINE_SDK_REPLY" } });
      emit({ type: "assistant.turn_end", data: {} });
      emit({ type: "session.idle", data: {} });
      return "message-one";
    },
    async abort() { calls.push(["abort"]); await options.abort?.(); },
    async disconnect() { calls.push(["disconnect"]); await options.disconnect?.(); },
  };
  const client = {
    async createSession(config) {
      calls.push(["createSession", config]);
      await options.create?.();
      return session;
    },
    async deleteSession(id) { calls.push(["deleteSession", id]); await options.delete?.(); },
  };
  const deps = {
    async token(interactive) { calls.push(["token", interactive]); return "synthetic-owned-token"; },
    async client() { return { sdk: { defineTool: (name, config) => ({ name, ...config }) }, client }; },
  };
  const model = copilotSdkModels([{ id: "fixture-sdk", capabilities: {
    limits: { max_prompt_tokens: 8192, max_output_tokens: 1024 }, supports: { tool_calls: true },
  } }])[0];
  const request = { messages: [{ role: "user", content: "exact captured SDK input" }],
    signal: controller.signal, maxOutputTokens: 1024, contextWindow: 8192, timeoutMs: 10000 };
  const execution = startNativeChatModelDispatch({
    provider: "vscode", stream() { throw new Error("Custodied SDK execution must use the actual start port"); },
    start(ownedRequest, onText) {
      return startModelCustody(ownedRequest, () => {
        if (!current) throw new Error("Exact current owner/grants were revoked");
      }, raw => streamCopilotSdkChat(model, raw, onText, {}, deps), async () => {
        calls.push(["stop"]);
        await options.stop?.();
      });
    },
  }, request, text => output.push(text));
  void execution.result.catch(() => {});
  return { controller, output, calls, execution, revoke() { current = false; } };
}

test("SDK actual settlement includes session disconnect and deletion even after current grants are revoked", async () => {
  const disconnect = deferred(), deleted = deferred(), releaseDisconnect = deferred(), releaseDelete = deferred();
  const f = sdkFixture({
    async disconnect() { disconnect.resolve(); await releaseDisconnect.promise; },
    async delete() { deleted.resolve(); await releaseDelete.promise; },
  });
  try {
    await disconnect.promise;
    assert.deepEqual(f.output, ["GENUINE_SDK_REPLY"]);
    await assertPending(f.execution.settled);
    f.revoke();
    releaseDisconnect.resolve();
    await deleted.promise;
    await assertPending(f.execution.settled);
    releaseDelete.resolve();
    await f.execution.result;
    assert.equal((await f.execution.settled).status, "complete");
    assert.deepEqual(f.calls.filter(call => ["disconnect", "deleteSession"].includes(call[0])),
      [["disconnect"], ["deleteSession", "exact-private-sdk-session"]]);
  } finally { releaseDisconnect.resolve(); releaseDelete.resolve(); await f.execution.settled; }
});

test("SDK cancellation cannot orphan a session returned after createSession completes late", async () => {
  const creating = deferred(), releaseCreate = deferred(), disconnect = deferred(), releaseDisconnect = deferred();
  const f = sdkFixture({
    async create() { creating.resolve(); await releaseCreate.promise; },
    async disconnect() { disconnect.resolve(); await releaseDisconnect.promise; },
  });
  try {
    await creating.promise;
    f.controller.abort();
    await assert.rejects(f.execution.result, /cancelled/);
    await assertPending(f.execution.settled);
    releaseCreate.resolve();
    await disconnect.promise;
    assert.equal(f.calls.some(call => call[0] === "send"), false, "no model send after cancellation");
    await assertPending(f.execution.settled);
    releaseDisconnect.resolve();
    assert.equal((await f.execution.settled).status, "failed");
    assert(f.calls.some(call => call[0] === "deleteSession"));
    assert.deepEqual(f.output, []);
  } finally { releaseCreate.resolve(); releaseDisconnect.resolve(); await f.execution.settled; }
});

test("SDK public cancellation retains both accepted send and raw abort custody until they actually settle", async () => {
  const sending = deferred(), releaseSend = deferred(), aborting = deferred(), releaseAbort = deferred();
  const f = sdkFixture({
    async send() { sending.resolve(); await releaseSend.promise; return "accepted-message"; },
    async abort() { aborting.resolve(); await releaseAbort.promise; },
  });
  try {
    await sending.promise;
    f.controller.abort();
    await aborting.promise;
    await assert.rejects(f.execution.result, /cancelled/);
    await assertPending(f.execution.settled);
    releaseSend.resolve();
    await tick();
    await assertPending(f.execution.settled);
    releaseAbort.resolve();
    assert.equal((await f.execution.settled).status, "failed");
    assert.equal(f.calls.filter(call => call[0] === "send").length, 1, "accepted SDK work is never retried");
    assert(f.calls.some(call => call[0] === "deleteSession"));
  } finally { releaseSend.resolve(); releaseAbort.resolve(); await f.execution.settled; }
});

test("successful SDK model text cannot hide an actual session-cleanup failure", async () => {
  const f = sdkFixture({ async disconnect() { throw new Error("actual disconnect failed"); } });
  await assert.rejects(f.execution.result, /actual disconnect failed/);
  const receipt = await f.execution.settled;
  assert.equal(receipt.status, "failed");
  assert.match(receipt.error.message, /actual disconnect failed/);
  assert.deepEqual(f.output, ["GENUINE_SDK_REPLY"]);
  assert(f.calls.some(call => call[0] === "deleteSession"), "cleanup failure must not skip the remaining owned cleanup");
});

test("SDK session completion does not release actual runtime custody before its owner stops", async () => {
  const stopping = deferred(), release = deferred();
  const f = sdkFixture({ async stop() { stopping.resolve(); await release.promise; } });
  try {
    await stopping.promise;
    assert.deepEqual(f.output, ["GENUINE_SDK_REPLY"]);
    assert(f.calls.some(call => call[0] === "deleteSession"));
    await assertPending(f.execution.settled);
    release.resolve();
    await f.execution.result;
    assert.equal((await f.execution.settled).status, "complete");
  } finally { release.resolve(); await f.execution.settled; }
});

test("settled model request and inherited summary identities stay revoked for late callbacks", async () => {
  const request = { signal: new AbortController().signal }, alias = {};
  let owned, effects = 0;
  const execution = startModelCustody(request, () => {}, async value => {
    owned = value;
    inheritModelCustody(value, alias);
    await modelOperation(value, () => { effects++; });
  });
  await execution.result;
  assert.equal((await execution.settled).status, "complete");
  await assert.rejects(modelOperation(owned, () => { effects++; }), /settled and revoked/);
  await assert.rejects(modelOperation(alias, () => { effects++; }), /settled and revoked/);
  const lateAlias = {};
  inheritModelCustody(owned, lateAlias);
  await assert.rejects(modelOperation(lateAlias, () => { effects++; }), /settled and revoked/);
  assert.equal(effects, 1);
});
