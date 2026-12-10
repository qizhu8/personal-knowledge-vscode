const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const esbuild = require("esbuild");
const { createServer } = require("node:http");
const { once } = require("node:events");

function bundle(extra = "") {
  const filename = path.resolve(__dirname, "../src/chat/.stopped-checkpoint-tests.cjs");
  const compiled = esbuild.buildSync({
    stdin: { contents: `
      export { startNativeChatModelDispatch } from "./native-chat-model-dispatch";
      export { configureChatToolLoopFactory, ChatToolLoopGuard, ChatContinuationSuspendedError } from "./api-chat-client";
      export { createVscodeContinuationAdapter } from "./api-chat-vscode";
      ${extra}`, resolveDir: path.dirname(filename), sourcefile: filename, loader: "ts" },
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external", logLevel: "silent",
  }).outputFiles[0].text;
  const loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = loaded.require.bind(loaded);
  loaded.require = name => name === "vscode" ? {} : original(name);
  loaded._compile(compiled, filename);
  return loaded.exports;
}
const runtime = bundle();
const { startNativeChatModelDispatch: start, configureChatToolLoopFactory, ChatToolLoopGuard,
  ChatContinuationSuspendedError, createVscodeContinuationAdapter } = runtime;
const scope = { ownerId: "owner", chatId: "chat", attemptId: "attempt", inputDigest: "a".repeat(64), executionContextDigest: "b".repeat(64) };
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
async function pending(promise) {
  let done = false;
  void promise.then(() => { done = true; }, () => { done = true; });
  await tick(); assert.equal(done, false, "original raw/cleanup settlement is still required");
}
const toolSse = 'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"effect-1","type":"function","function":{"name":"effect","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n';
const finalSse = 'data: {"choices":[{"index":0,"delta":{"content":"finished"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
function http(options = {}) {
  let calls = 0, effects = 0;
  const controller = new AbortController();
  const request = { endpoint: "https://synthetic.invalid/v1", model: "fixture", apiKey: "synthetic-only",
    messages: [{ role: "user", content: "exact work" }], signal: controller.signal, timeoutMs: 30000,
    loopReviewClock: () => 0,
    tools: [{ name: "effect", description: "Effect", parameters: {}, execute: async () => {
      effects++; await options.effect?.(); return "actual effect";
    } }],
    fetch: async () => {
      calls++;
      return new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode(options.sse || toolSse));
          if (!options.rawCancel) stream.close();
        },
        async cancel() { await options.rawCancel?.(); },
      }), { headers: { "content-type": "text/event-stream" } });
    },
    onContinuationBoundary: async state => state.nextRound ? "suspend" : "continue",
    ...options.request,
  };
  const execution = start({ provider: "openai-compatible" }, request, () => {}, { ...scope, ...options.scope });
  void execution.result.catch(() => {});
  return { request, execution, controller, calls: () => calls, effects: () => effects };
}
function native(options = {}) {
  class Text { constructor(value) { this.value = value; } }
  class Call { constructor(callId, name, input) { Object.assign(this, { callId, name, input }); } }
  class Result { constructor(callId, content) { Object.assign(this, { callId, content }); } }
  const host = { LanguageModelChatMessage: { User: content => ({ role: "user", content }), Assistant: content => ({ role: "assistant", content }) },
    LanguageModelTextPart: Text, LanguageModelToolCallPart: Call, LanguageModelToolResultPart: Result,
    CancellationTokenSource: class { token = {}; cancel() {} dispose() {} } };
  let sends = 0, effects = 0, terminal = false;
  const controller = new AbortController();
  const model = { vendor: "copilot", id: "native", name: "Native", version: "1", family: "fixture", maxInputTokens: 8192,
    capabilities: { toolCalling: true }, countTokens: async () => 1,
    sendRequest: async () => {
      sends++; await options.send?.();
      return { stream: (async function* () {
        yield new Call("native-effect-1", "effect", {});
        await options.terminal?.();
        terminal = true;
      })() };
    } };
  const request = { messages: [{ role: "user", content: "native exact work" }], signal: controller.signal,
    contextWindow: 8192, maxOutputTokens: 128, loopReviewClock: () => 0, timeoutMs: 30000,
    tools: [{ name: "effect", description: "Effect", parameters: {}, execute: async () => { effects++; return "native actual effect"; } }],
    onNativeContinuationBoundary: async state => state.nextRound ? "suspend" : "continue",
    ...options.request };
  const execution = start({ provider: "vscode", nativeContinuationAdapter: createVscodeContinuationAdapter(model, host),
    stream: async () => { throw Error("No arbitrary stream substitute"); } }, request, () => {}, scope);
  void execution.result.catch(() => {});
  return { execution, request, model, controller, sends: () => sends, effects: () => effects, terminal: () => terminal };
}

test("HTTP stopped producer waits for the entire actual tool batch and loop.close, then original consume works across bundles", async () => {
  const entered = deferred(), release = deferred(), closing = deferred(), closed = deferred();
  configureChatToolLoopFactory(config => {
    const loop = new ChatToolLoopGuard(config);
    loop.close = async () => { closing.resolve(); await closed.promise; };
    return loop;
  });
  const f = http({ effect: async () => { entered.resolve(); await release.promise; } });
  try {
    await entered.promise;
    await pending(f.execution.stoppedCheckpoint.witness);
    release.resolve();
    await closing.promise;
    await pending(f.execution.stoppedCheckpoint.witness);
    closed.resolve();
    await assert.rejects(f.execution.result, { name: "ChatContinuationSuspendedError" });
    assert.equal((await f.execution.settled).status, "failed");
    const proof = await f.execution.stoppedCheckpoint.witness;
    assert(proof);
    assert.throws(() => JSON.stringify(proof), /nonpersisted/);
    for (const fake of [structuredClone(proof), new Proxy(proof, {}), {}, { continuation: {} }])
      assert.throws(() => f.execution.stoppedCheckpoint.consume(fake, scope), /original/);
    assert.throws(() => f.execution.stoppedCheckpoint.consume(proof, { ...scope, attemptId: "other" }), /original/);
    const candidate = bundle('export const consumeOriginal = (producer, proof, scope) => producer.consume(proof, scope);');
    const receipt = candidate.consumeOriginal(f.execution.stoppedCheckpoint, proof, scope);
    assert.equal(receipt.provider, "http");
    assert.equal(receipt.invocationId, f.execution.stoppedCheckpoint.invocationId);
    assert.equal(receipt.continuation.nextRound, 1);
    assert.equal(receipt.continuation.messages.at(-1).content, "actual effect");
    assert.equal(f.calls(), 1); assert.equal(f.effects(), 1);
    assert.equal(JSON.stringify(receipt).includes("synthetic-only"), false);
    assert.throws(() => candidate.consumeOriginal(f.execution.stoppedCheckpoint, proof, scope), /original/);
  } finally { release.resolve(); closed.resolve(); configureChatToolLoopFactory(undefined); await f.execution.settled; }
});

test("HTTP DONE sentinel is not raw closure: original reader cancellation must actually settle", async () => {
  const cancelling = deferred(), release = deferred();
  const f = http({ rawCancel: async () => { cancelling.resolve(); await release.promise; } });
  try {
    await cancelling.promise;
    await pending(f.execution.stoppedCheckpoint.witness);
    await pending(f.execution.settled);
    release.resolve();
    await f.execution.settled;
    assert(await f.execution.stoppedCheckpoint.witness);
  } finally { release.resolve(); await f.execution.settled; }
});

test("actual HTTP socket is closed before a genuine stopped witness can be consumed", { timeout: 10000 }, async t => {
  let requests = 0, effects = 0;
  const closed = deferred();
  const server = createServer((_request, response) => {
    requests++;
    response.on("close", closed.resolve);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(toolSse);
  }).listen(0, "127.0.0.1");
  t.after(() => { server.closeAllConnections(); server.close(); });
  await once(server, "listening");
  const execution = start({ provider: "openai-compatible" }, {
    endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: "fixture", apiKey: "",
    messages: [{ role: "user", content: "exact actual HTTP work" }], signal: new AbortController().signal,
    tools: [{ name: "effect", description: "Effect", parameters: {}, execute: async () => { effects++; return "actual effect"; } }],
    onContinuationBoundary: async state => state.nextRound ? "suspend" : "continue",
  }, () => {}, scope);
  void execution.result.catch(() => {});
  await execution.settled;
  const proof = await execution.stoppedCheckpoint.witness;
  assert(proof);
  await closed.promise;
  assert.equal(execution.stoppedCheckpoint.consume(proof, scope).continuation.nextRound, 1);
  assert.equal(requests, 1); assert.equal(effects, 1);
});

test("native stopped producer requires raw iterator exhaustion before effect/suspend and awaited loop cleanup", async () => {
  const entered = deferred(), release = deferred(), closing = deferred(), closed = deferred();
  configureChatToolLoopFactory(config => {
    const loop = new ChatToolLoopGuard(config);
    loop.close = async () => { closing.resolve(); await closed.promise; };
    return loop;
  });
  const f = native({ terminal: async () => { entered.resolve(); await release.promise; } });
  try {
    await entered.promise;
    assert.equal(f.effects(), 0);
    await pending(f.execution.stoppedCheckpoint.witness);
    release.resolve(); await closing.promise;
    assert.equal(f.terminal(), true); assert.equal(f.effects(), 1);
    await pending(f.execution.stoppedCheckpoint.witness);
    closed.resolve(); await f.execution.settled;
    const proof = await f.execution.stoppedCheckpoint.witness;
    assert(proof);
    const receipt = f.execution.stoppedCheckpoint.consume(proof, scope);
    assert.equal(receipt.provider, "native");
    assert.equal(receipt.continuation.nextRound, 1);
    assert.equal(f.sends(), 1);
  } finally { release.resolve(); closed.resolve(); configureChatToolLoopFactory(undefined); await f.execution.settled; }
});

test("native cancellation cannot release an accepted raw request or mint a stopped witness", async () => {
  const entered = deferred(), release = deferred();
  const f = native({ send: async () => { entered.resolve(); await release.promise; } });
  try {
    await entered.promise; f.controller.abort();
    await assert.rejects(f.execution.result, /cancelled/);
    await pending(f.execution.settled);
    await pending(f.execution.stoppedCheckpoint.witness);
    release.resolve(); await f.execution.settled;
    assert.equal(await f.execution.stoppedCheckpoint.witness, undefined);
    assert.equal(f.sends(), 1); assert.equal(f.effects(), 0);
    assert.equal(f.terminal(), true, "late original iterator is drained, never abandoned");
  } finally { release.resolve(); await f.execution.settled; }
});

test("cleanup failure, fake suspension, ordinary failure and success never issue stopped evidence", async () => {
  configureChatToolLoopFactory(config => {
    const loop = new ChatToolLoopGuard(config);
    loop.close = async () => { throw Error("actual loop close failed"); };
    return loop;
  });
  try {
    for (const make of [http, native]) {
      const f = make(); await f.execution.settled;
      assert.equal(await f.execution.stoppedCheckpoint.witness, undefined);
    }
  } finally { configureChatToolLoopFactory(undefined); }
  for (const request of [
    { onContinuationBoundary: async () => { throw new ChatContinuationSuspendedError({}); } },
    { onContinuationBoundary: async () => { throw Error("ordinary failure"); } },
    { onContinuationBoundary: undefined },
  ]) {
    const f = http({ request, sse: finalSse });
    await f.execution.settled;
    assert.equal(await f.execution.stoppedCheckpoint.witness, undefined);
  }
  const rawFailure = http({ rawCancel: async () => { throw Error("actual raw cancellation failed"); } });
  await rawFailure.execution.settled;
  assert.equal(await rawFailure.execution.stoppedCheckpoint.witness, undefined);
});

test("stopped evidence is bound to original invocation, current request/model and live signal", async () => {
  const a = http(), b = http({ scope: { attemptId: "second" } });
  await Promise.all([a.execution.settled, b.execution.settled]);
  const first = await a.execution.stoppedCheckpoint.witness, second = await b.execution.stoppedCheckpoint.witness;
  assert(first); assert(second);
  assert.throws(() => a.execution.stoppedCheckpoint.consume(second, scope), /original/);
  a.request.model = "changed";
  assert.throws(() => a.execution.stoppedCheckpoint.consume(first, scope), /original/);
  b.controller.abort();
  assert.throws(() => b.execution.stoppedCheckpoint.consume(second, { ...scope, attemptId: "second" }), /original/);
  const n = native();
  await n.execution.settled;
  const proof = await n.execution.stoppedCheckpoint.witness;
  assert(proof);
  n.model.sendRequest = async () => { throw Error("replacement"); };
  assert.throws(() => n.execution.stoppedCheckpoint.consume(proof, scope), /original/);
});
