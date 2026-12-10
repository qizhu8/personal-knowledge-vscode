const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { SharedBrowserHost } = require("../dist/runtime/shared-browser-host");
const { HostWebview } = require("../dist/host/webview");
const { renderChatPage } = require("../dist/host/chat-renderer");
const { currentHostUi, withHostUi } = require("../dist/host/ui-context");

const assets = path.resolve(__dirname, "../dist/webview");
const pluginUi = path.resolve(__dirname, "../dist/chat-plugin/ui");
const resource = fsPath => ({ fsPath, toString: () => fsPath });

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-host-presentation-"));
  const root = path.join(directory, "knowledge");
  fs.mkdirSync(root);
  const failures = [], received = [];
  let scope = "selected-workspace", admitted = true, detached = 0;
  const host = new SharedBrowserHost({
    assets,
    authorization: () => ({ root, scope }),
    assertAdmission() { if (!admitted) throw new Error("Host admission closed."); },
    report: error => failures.push(error.message),
    async createClient(surface, binding) {
      assert.equal(surface, "chat");
      const view = new HostWebview(binding, resource);
      view.options = { enableScripts: true, localResourceRoots: [resource(assets), resource(pluginUi)] };
      view.html = renderChatPage({ assets, pluginUi, cspSource: view.cspSource,
        resource: filename => view.asWebviewUri(resource(filename)).toString() });
      return {
        html: view.html,
        async dispatch(message) {
          received.push(message);
          await withHostUi(binding, async () => {
            const value = await currentHostUi().request("input", { title: "Host-owned prompt" });
            await view.postMessage({ value });
          });
        },
        dispose() { detached++; view.dispose(); },
      };
    },
  });
  t.after(async () => { await host.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { host, directory, root, failures, received, detached: () => detached,
    revokeScope() { scope = "another-workspace"; }, revokeAdmission() { admitted = false; } };
}

async function connect(connection) {
  const response = await fetch(connection.origin + "/pkm/sign-in", { method: "POST",
    headers: { Origin: connection.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: connection.token }) });
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie").split(";")[0];
  const html = await (await fetch(connection.origin + "/pkm/view/chat", { headers: { Cookie: cookie } })).text();
  return { html, cookie, id: /name="pkm-browser-client" content="([^"]+)"/.exec(html)[1],
    csrf: /name="pkm-browser-csrf" content="([^"]+)"/.exec(html)[1] };
}

function post(connection, view, message) {
  return fetch(`${connection.origin}/pkm/client/${view.id}/message`, { method: "POST",
    headers: { Cookie: view.cookie, Origin: connection.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json" },
    body: JSON.stringify(message) });
}

test("plain Node Host serves the canonical Chat renderer, resources and host prompts without VS Code", { timeout: 15_000 }, async t => {
  const f = fixture(t), connection = await f.host.start(), view = await connect(connection);
  assert.match(view.html, /id="composer"/);
  assert.doesNotMatch(view.html, /\{\{(?:script|styles|nonce)\}\}/);
  const script = /src="([^"]+)"[^>]*><\/script>\s*<\/body>/.exec(view.html)[1];
  assert.equal(await (await fetch(script, { headers: { Cookie: view.cookie } })).text(),
    fs.readFileSync(path.join(pluginUi, "api-chat.js"), "utf8"));
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await fetch(`${connection.origin}/pkm/client/${view.id}/events`,
    { headers: { Cookie: view.cookie }, signal: controller.signal });
  const reader = response.body.getReader();
  let buffered = "";
  const next = async () => {
    for (;;) {
      const boundary = buffered.indexOf("\n\n");
      if (boundary >= 0) {
        const block = buffered.slice(0, boundary); buffered = buffered.slice(boundary + 2);
        const data = /^data: (.*)$/m.exec(block);
        if (data) return JSON.parse(data[1]);
      } else {
        const { done, value } = await reader.read();
        if (done) throw new Error("Host event stream ended.");
        buffered += Buffer.from(value).toString("utf8");
      }
    }
  };
  await post(connection, view, { type: "prompt" });
  const prompt = await next();
  assert.equal(prompt.dialog.title, "Host-owned prompt");
  await post(connection, view, { type: "__pkmHostDialog", id: prompt.dialog.id, value: "Node-host answer" });
  assert.deepEqual(await next(), { value: "Node-host answer" });
  f.host.refresh();
  assert.deepEqual(await next(), { reload: true });
  assert.equal(f.received.length, 1, "Refreshing output must not replay business requests.");
  assert.equal(currentHostUi(), undefined, "A remote request must not leak its UI authority into the process.");
  assert.deepEqual(f.failures, []);
});

test("host lifecycle stops sessions, rotates credentials and rejects overlapping or disposed startup", { timeout: 15_000 }, async t => {
  const f = fixture(t), first = await f.host.start(), view = await connect(first);
  await assert.rejects(f.host.start(), /already running/);
  await f.host.stop();
  assert.equal(f.detached(), 1);
  await assert.rejects(fetch(first.origin + "/pkm/"));
  const second = await f.host.start();
  assert.notEqual(first.token, second.token);
  assert.equal((await post(second, view, { type: "old-session" })).status, 401);
  await f.host.close();
  await assert.rejects(f.host.start(), /disposed/);

  const racing = fixture(t);
  const start = racing.host.start();
  const rejected = assert.rejects(start, /authorization changed/);
  const stop = racing.host.close();
  await Promise.all([rejected, stop]);
  assert.equal(racing.host.connection, undefined, "Closing during startup must not leave a listener behind.");
  assert.equal(racing.failures.length, 1, "Cancelled startup must remain observable.");
});

test("root identity, selected scope and writer admission are checked before serving requests", { timeout: 15_000 }, async t => {
  for (const change of ["root", "scope", "admission"]) {
    const f = fixture(t), connection = await f.host.start(), view = await connect(connection);
    if (change === "root") {
      fs.renameSync(f.root, path.join(f.directory, "previous-root"));
      fs.mkdirSync(f.root);
    } else if (change === "scope") f.revokeScope();
    else f.revokeAdmission();
    assert.equal((await post(connection, view, { type: "must-not-dispatch" })).status, 400);
    assert.equal(f.received.length, 0);
    assert(f.failures.some(message => /root identity changed|authorization changed|admission closed/.test(message)));
    await f.host.close();
  }
});

test("host UI request context remains isolated across concurrent clients and rejected work", async () => {
  const first = { request: async () => "first" }, second = { request: async () => "second" };
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const pending = withHostUi(first, async () => {
    await wait;
    assert.equal(await currentHostUi().request("input", {}), "first");
    await assert.rejects(withHostUi(second, async () => { throw new Error("client failed"); }), /client failed/);
    assert.equal(currentHostUi(), first);
  });
  await withHostUi(second, async () => {
    assert.equal(await currentHostUi().request("input", {}), "second");
    release();
    await pending;
    assert.equal(currentHostUi(), second);
  });
  assert.equal(currentHostUi(), undefined);
});
