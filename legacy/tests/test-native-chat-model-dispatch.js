const assert = require("node:assert/strict");
const { once } = require("node:events");
const { createServer } = require("node:http");
const { registerHooks } = require("node:module");
const { join } = require("node:path");
const { test } = require("node:test");

const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === "vscode") throw Error("Dispatch must not load a VS Code API");
  return next(specifier, context);
} });
const { dispatchNativeChatModel, startNativeChatModelDispatch } = require(join(process.env.PKM_CHAT_TEST_BUILD || join(__dirname, "../dist"),
  "chat/native-chat-model-dispatch"));
hook.deregister();

test("HTTP continuation retains exact completed tools and rounds without replay or provider substitution",
  { timeout: 10_000 }, async t => {
    const calls = [];
    let effects = 0, repeatCall = false, checkpoint;
    const toolResponse = 'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"retained-call","type":"function","function":{"name":"mutate","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n';
    const server = createServer(async (req, res) => {
      let raw = ""; for await (const chunk of req) raw += chunk;
      calls.push(JSON.parse(raw));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(calls.length === 1 || repeatCall ? toolResponse
        : 'data: {"choices":[{"index":0,"delta":{"content":"resumed"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }).listen(0, "127.0.0.1");
    t.after(() => { server.closeAllConnections(); server.close(); });
    await once(server, "listening");
    const request = {
      endpoint: `http://127.0.0.1:${server.address().port}/v1`, model: "fixture-model", apiKey: "synthetic-only",
      messages: [{ role: "user", content: "continue exact task" }], signal: new AbortController().signal,
      hardToolRoundLimit: 2,
      tools: [{ name: "mutate", description: "synthetic mutation", parameters: {}, execute: async () => {
        effects++; return "persisted synthetic effect";
      } }],
    };
    await assert.rejects(dispatchNativeChatModel({ provider: "openai-compatible" }, {
      ...request, onContinuationBoundary: async state => state.nextRound === 0 ? "continue" : "suspend",
    }, () => {}), error => {
      assert.equal(error.name, "ChatContinuationSuspendedError");
      checkpoint = JSON.parse(JSON.stringify(error.continuation));
      return true;
    });
    assert.equal(effects, 1); assert.equal(calls.length, 1);
    assert.equal(checkpoint.nextRound, 1);
    assert.equal(checkpoint.messages.at(-1).content, "persisted synthetic effect");
    assert.equal(JSON.stringify(checkpoint).includes("synthetic-only"), false, "Credentials are not continuation state");
    let answer = "";
    await dispatchNativeChatModel({ provider: "openai-compatible" }, {
      ...request, httpContinuation: checkpoint, signal: new AbortController().signal,
    }, text => { answer += text; });
    assert.equal(answer, "resumed");
    assert.equal(effects, 1);
    assert.deepEqual(calls[1].messages.slice(0, checkpoint.messages.length), checkpoint.messages);
    assert.equal(calls[1].messages.length, checkpoint.messages.length + 1);
    assert.match(calls[1].messages.at(-1).content, /total=2, completed=1, remaining=1/);
    for (const changed of [{ model: "different" }, { messages: [{ role: "user", content: "different task" }] },
      { hardToolRoundLimit: 3 }, { tools: [] }]) {
      await assert.rejects(dispatchNativeChatModel({ provider: "openai-compatible" }, {
        ...request, ...changed, httpContinuation: checkpoint,
      }, () => {}), /continuation|checkpoint/);
    }
    assert.equal(calls.length, 2, "Changed bindings must reject before inference");
    const unfinished = structuredClone(checkpoint); unfinished.messages.pop();
    await assert.rejects(dispatchNativeChatModel({ provider: "openai-compatible" }, {
      ...request, httpContinuation: unfinished,
    }, () => {}), /unfinished tool batch/);
    await assert.rejects(dispatchNativeChatModel({ provider: "openai-compatible" }, {
      ...request, httpContinuation: { ...checkpoint, nextRound: 0 },
    }, () => {}), /inference round/);
    assert.equal(calls.length, 2, "Incomplete batches and reset rounds must reject before inference");
    const { configureChatToolLoopFactory, ChatToolLoopGuard } = require(join(
      process.env.PKM_CHAT_TEST_BUILD || join(__dirname, "../dist"), "chat/api-chat-client"));
    configureChatToolLoopFactory(config => new ChatToolLoopGuard(config));
    try {
      await assert.rejects(dispatchNativeChatModel({ provider: "openai-compatible" }, {
        ...request, httpContinuation: checkpoint,
      }, () => {}), /did not restore the exact continuation/);
    } finally { configureChatToolLoopFactory(undefined); }
    assert.equal(calls.length, 2, "A legacy factory cannot silently reset the saved loop and send inference");
    let nativeInvoked = false;
    await assert.rejects(dispatchNativeChatModel({ provider: "vscode", stream: async () => { nativeInvoked = true; } },
      { ...request, httpContinuation: checkpoint }, () => {}), /cannot resume/);
    assert.equal(nativeInvoked, false);
    repeatCall = true;
    await assert.rejects(dispatchNativeChatModel({ provider: "openai-compatible" }, {
      ...request, httpContinuation: checkpoint,
    }, () => {}), /duplicate tool call/);
    assert.equal(effects, 1, "Consumed call identities survive resume and cannot repeat effects");
  });

test("HTTP continuation waits for the complete tool batch, not the first completed effect",
  { timeout: 10_000 }, async t => {
    let release, started;
    const gate = new Promise(resolve => { release = resolve; });
    const entered = new Promise(resolve => { started = resolve; });
    const completed = [], boundaries = [];
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end('data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"one","type":"function","function":{"name":"effect","arguments":"{\\"n\\":1}"}},{"index":1,"id":"two","type":"function","function":{"name":"effect","arguments":"{\\"n\\":2}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
    }).listen(0, "127.0.0.1");
    t.after(() => { release(); server.closeAllConnections(); server.close(); });
    await once(server, "listening");
    const running = dispatchNativeChatModel({ provider: "openai-compatible" }, {
      endpoint: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "", model: "fixture",
      messages: [{ role: "user", content: "complete the batch" }], signal: new AbortController().signal,
      tools: [{ name: "effect", description: "synthetic", parameters: {}, execute: async ({ n }) => {
        if (n === 2) { started(); await gate; }
        completed.push(n); return `completed-${n}`;
      } }],
      onContinuationBoundary: async state => { boundaries.push(state.nextRound); return state.nextRound === 0 ? "continue" : "suspend"; },
    }, () => {});
    const rejected = assert.rejects(running, error => {
      assert.equal(error.name, "ChatContinuationSuspendedError");
      assert.deepEqual(error.continuation.messages.filter(m => m.role === "tool").map(m => m.content),
        ["completed-1", "completed-2"]);
      return true;
    });
    try {
      await entered;
      assert.deepEqual(completed, [1]);
      assert.deepEqual(boundaries, [0], "No snapshot can split the awaited batch");
    } finally { release(); await rejected; }
    assert.deepEqual(boundaries, [0, 1]);
  });

test("caller cancellation is distinct from actual native transport settlement", async () => {
  const stop = new AbortController();
  let finish, started;
  const admitted = new Promise(resolve => { started = resolve; });
  const deltas = [];
  const execution = startNativeChatModelDispatch({ provider:"vscode", stream:async (_request, onText) => {
    onText("before");
    started();
    await new Promise(resolve => { finish = resolve; });
    onText("after");
  } }, { model:"fixture", messages:[], signal:stop.signal }, chunk => deltas.push(chunk));
  await admitted;
  let settled = false;
  void execution.settled.then(() => { settled = true; });
  stop.abort();
  await assert.rejects(execution.result, /cancelled/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, "wrapper cancellation cannot certify transport quiescence");
  finish();
  assert.deepEqual(await execution.settled, { status:"complete" });
  assert.deepEqual(deltas, ["before"]);
  const rejected = startNativeChatModelDispatch({ provider:"vscode", stream:async () => { throw Error("Transport failed"); } },
    { model:"fixture", messages:[], signal:new AbortController().signal }, () => {});
  await assert.rejects(rejected.result, /Transport failed/);
  const outcome = await rejected.settled;
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.error.message, "Transport failed");
  let called = false;
  const cancelled = startNativeChatModelDispatch({ provider:"vscode", stream:async () => { called = true; } },
    { model:"fixture", messages:[], signal:AbortSignal.abort() }, () => {});
  await assert.rejects(cancelled.result, /cancelled/);
  assert.equal((await cancelled.settled).status, "failed");
  assert.equal(called, false);
});

test("native model dispatch streams the exact configured HTTP provider in plain Node and Stop closes its stream",
  { timeout: 8000 }, async t => {
    const calls = [];
    let providerClosed;
    const closed = new Promise(resolve => { providerClosed = resolve; });
    const server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      calls.push({ url: req.url, body, key: req.headers["api-key"], auth: req.headers.authorization });
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"index":0,"delta":{"content":"fixture output"}}]}\n\n');
      if (body.messages[0].content === "hold") res.once("close", providerClosed);
      else res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }).listen(0, "127.0.0.1");
    t.after(() => { server.closeAllConnections(); server.close(); });
    await once(server, "listening");
    const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
    const prepare = (text, signal) => ({ endpoint, model: "fixture-model", apiKey: "fixture-key",
      messages: [{ role: "user", content: text }], signal, timeoutMs: 2000, maxOutputTokens: 32, tools: [] });
    let answer = "";
    await dispatchNativeChatModel({ provider: "openai-compatible" }, prepare("complete", new AbortController().signal), chunk => { answer += chunk; });
    assert.equal(answer, "fixture output");
    assert.equal(calls[0].url, "/v1/chat/completions");
    assert.equal(calls[0].auth, "Bearer fixture-key");
    assert.equal(calls[0].body.model, "fixture-model");
    assert.equal(calls[0].body.tools, undefined);
    await dispatchNativeChatModel({ provider: "azure-openai" }, {
      ...prepare("complete", new AbortController().signal), apiVersion: "2024-06-01",
    }, () => {});
    assert.match(calls[1].url, /^\/v1\/openai\/deployments\/fixture-model\/chat\/completions\?api-version=2024-06-01$/);
    assert.equal(calls[1].key, "fixture-key");

    await assert.rejects(dispatchNativeChatModel({ provider: "vscode" }, prepare("do not fall back", new AbortController().signal), () => {}),
      /requires its owning host/);
    await assert.rejects(dispatchNativeChatModel({ provider: "openai-compatible" }, prepare("do not dispatch", AbortSignal.abort()), () => {}),
      /cancelled/);
    assert.equal(calls.length, 2);

    const stop = new AbortController();
    const deltas = [];
    await assert.rejects(dispatchNativeChatModel({ provider: "openai-compatible" }, prepare("hold", stop.signal), chunk => {
      deltas.push(chunk);
      stop.abort();
    }), /cancelled/);
    await closed;
    assert.deepEqual(deltas, ["fixture output"]);
    assert.equal(calls.length, 3);
  });
