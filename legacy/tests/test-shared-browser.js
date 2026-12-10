const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startSharedBrowserServer } = require(path.join(process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist"), "runtime/shared-browser-server"));

async function fixture(t, create, extra = {}) {
  const root = fs.mkdtempSync(path.join(__dirname, ".pkm-shared-browser-"));
  let server;
  t.after(async () => {
    try { await server?.close(); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  fs.writeFileSync(path.join(root, "fixture.css"), "body{color:red}");
  fs.symlinkSync(path.join(root, "fixture.css"), path.join(root, "link.css"));
  const calls = [], failures = [], disposed = [];
  let valid = true, resource, checks = 0;
  server = await startSharedBrowserServer({
    assets: path.join(__dirname, "../src/webview"),
    assertCurrent() { checks++; if (!valid) throw new Error("Workspace authorization changed."); },
    report: error => failures.push(error.message),
    async createClient(surface, binding) {
      if (create) return create(surface, binding);
      resource = binding.resource(path.join(root, "fixture.css"), [root]);
      return { html: `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'"></head><body>${surface}</body></html>`,
        async dispatch(message) {
          calls.push(message);
          if (message.command === "prompt") {
            const value = await binding.request("input", { title: "Test input" });
            binding.postMessage({ result: value });
          } else binding.postMessage({ result: message });
        },
        dispose() { disposed.push(surface); },
      };
    },
    ...extra,
  });
  const request = (url, options) => fetch(server.origin + url, options);
  const signIn = async () => {
    const response = await request("/pkm/sign-in", { method: "POST",
      headers: { Origin: server.origin, "Content-Type": "application/json" }, body: JSON.stringify({ token: server.token }) });
    assert.equal(response.status, 200);
    return response.headers.get("set-cookie").split(";")[0];
  };
  const page = async (cookie, surface = "panel") => {
    const response = await request("/pkm/view/" + surface, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    const html = await response.text();
    return { html, id: /name="pkm-browser-client" content="([^"]+)"/.exec(html)[1],
      csrf: /name="pkm-browser-csrf" content="([^"]+)"/.exec(html)[1] };
  };
  const post = (cookie, view, message, headers = {}) => request(`/pkm/client/${view.id}/message`, { method: "POST",
    headers: { Cookie: cookie, Origin: server.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(message) });
  return { ...server, request, signIn, page, post, calls, failures, disposed, resource: () => resource, root,
    checks: () => checks, revoke() { valid = false; } };
}
async function events(f, cookie, view) {
  const controller = new AbortController();
  const response = await f.request(`/pkm/client/${view.id}/events`, { headers: { Cookie: cookie }, signal: controller.signal });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  let buffered = "";
  return {
    close() { controller.abort(); },
    async next() {
      for (;;) {
        const index = buffered.indexOf("\n\n");
        if (index >= 0) {
          const block = buffered.slice(0, index); buffered = buffered.slice(index + 2);
          const data = /^data: (.*)$/m.exec(block);
          if (data) return JSON.parse(data[1]);
        } else {
          const result = await reader.read();
          if (result.done) throw new Error("Event stream ended.");
          buffered += Buffer.from(result.value).toString("utf8");
        }
      }
    },
  };
}

test("issued browser dialog reply admission survives business fencing but application awaits its actual handler", { timeout: 15000 }, async t => {
          const { PresentationFrame } = require(path.join(process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist"), "runtime/presentation-frame"));
          const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist"), "runtime/plugin-lifecycle"));
          let frame, fenced = false, releaseReply, releaseBusiness;
          const heldReply = new Promise(resolve => { releaseReply = resolve; }), business = new Promise(resolve => { releaseBusiness = resolve; });
          t.after(() => { releaseReply(); releaseBusiness(); });
          const f = await fixture(t, async (_surface, binding) => ({
            html: "<html><head></head><body>Canonical dialog</body></html>",
            async dispatch() { await binding.request("pick", { title: "Choose", items: [{ label: "A" }, { label: "separator", separator: true }] }); await business; },
            dispose() {},
          }), {
            assertCurrent() { if (fenced) throw new Error("business fenced"); }, assertReceiptAuthority() {},
            createFrameSession() {
              const journal = new PluginLifecycleJournal(fs.realpathSync(f.root)), gate = new PluginLifecycleGate(() => true, journal);
              frame = new PresentationFrame({ owner: "browser-dialog-owner", generation: "pinned-dialog", revision: 1 },
                { hostDialogs: "browser", assertCurrent() {}, enroll: kind => gate.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
              const reply = frame.replyHostDialog.bind(frame);
              frame.replyHostDialog = (value, dispatch) => reply(value, async result => { await heldReply; await dispatch(result); });
              return frame;
            },
          });
          const cookie = await f.signIn(), view = await f.page(cookie, "chat/receipts"), stream = await events(f, cookie, view);
          t.after(() => stream.close());
          const receipt = value => f.request(`/pkm/client/${view.id}/receipt`, { method: "POST",
            headers: { Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json" },
            body: JSON.stringify({ ...frame.identity, ...value }) });
          assert.equal((await receipt({ operation: "hello", hostDialogProtocol: "pkm.presentation.host-dialog/v1" })).status, 200);
          assert.equal((await f.post(cookie, view, { ...frame.identity, sequence: 1, message: { type: "prompt" } })).status, 202);
          const publication = await stream.next();
          assert.equal(publication.kind, "host-control");
          const bound = { sequence: publication.sequence, hash: publication.hash, requestId: publication.message.requestId };
          for (const forged of [{ ...bound, value: [1] }, { ...bound, hash: "0".repeat(64), value: [0] },
            { ...bound, nonce: "foreign", value: [0] }, { ...bound, sequence: 2, value: [0] }])
            assert.equal((await receipt({ operation: "host-dialog-reply", ...forged })).status, 400);
          fenced = true;
          assert.equal((await f.post(cookie, view, { ...frame.identity, sequence: 2, message: {} })).status, 400);
          const response = receipt({ operation: "host-dialog-reply", ...bound, value: [0] });
          const deadline = Date.now() + 3000;
          while (!frame.snapshot().dialogReplies[0].admitted && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
          assert.equal(frame.snapshot().dialogReplies[0].admitted, true);
          assert.equal(frame.snapshot().dialogReplies[0].settled, false);
          assert.equal((await receipt({ operation: "host-dialog-applied", ...bound })).status, 400);
          assert.equal((await receipt({ operation: "host-dialog-reply", ...bound, value: [0] })).status, 400);
          releaseReply();
          const settled = await response;
          assert.equal(settled.status, 200);
          assert.equal((await settled.json()).kind, "host-dialog-reply-handler-settled-not-task-completed");
          assert.equal((await receipt({ operation: "host-dialog-applied", ...bound })).status, 200);
          assert.equal(frame.snapshot().settledThrough, 0);
          assert.equal(frame.snapshot().ready, false);
          releaseBusiness(); await new Promise(setImmediate);
          assert.equal(frame.snapshot().ready, true);
          assert.equal((await receipt({ operation: "host-dialog-applied", ...bound })).status, 400);
          fenced = false;
          const missing = await f.page(cookie, "chat/receipts"), missingStream = await events(f, cookie, missing);
          t.after(() => missingStream.close());
          const missingFrame = frame;
          await f.request(`/pkm/client/${missing.id}/receipt`, { method: "POST", headers: {
            Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": missing.csrf, "Content-Type": "application/json" },
            body: JSON.stringify({ ...missingFrame.identity, operation: "hello", hostDialogProtocol: "pkm.presentation.host-dialog/v1" }) });
          await f.post(cookie, missing, { ...missingFrame.identity, sequence: 1, message: { type: "prompt" } });
          const missingControl = await missingStream.next();
          assert.equal(missingControl.kind, "host-control");
          let releaseUncertain;
          const uncertainWork = new Promise(resolve => { releaseUncertain = resolve; });
          t.after(() => releaseUncertain());
          const originalReply = missingFrame.replyHostDialog.bind(missingFrame);
          missingFrame.replyHostDialog = (value, dispatch) => originalReply(value, async result => { await uncertainWork; await dispatch(result); });
          const missingReceipt = value => f.request(`/pkm/client/${missing.id}/receipt`, { method: "POST", headers: {
            Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": missing.csrf, "Content-Type": "application/json" },
            body: JSON.stringify({ ...missingFrame.identity, ...value }) });
          const missingBound = { sequence: missingControl.sequence, hash: missingControl.hash, requestId: missingControl.message.requestId };
          const uncertainReply = missingReceipt({ operation: "host-dialog-reply", ...missingBound, value: [0] });
          const uncertainDeadline = Date.now() + 3000;
          while (!missingFrame.snapshot().dialogReplies[0].admitted && Date.now() < uncertainDeadline)
            await new Promise(resolve => setTimeout(resolve, 5));
          assert.equal((await missingReceipt({ operation: "delivery-uncertain",
            sequence: missingControl.sequence, hash: missingControl.hash })).status, 200);
          releaseUncertain();
          assert.equal((await uncertainReply).status, 400, "A late handler cannot reclassify unknown delivery as known completion.");
          assert.equal(missingFrame.snapshot().dialogReplies[0].settled, false);
          await f.request(`/pkm/client/${missing.id}/close`, { method: "POST", headers: {
            Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": missing.csrf, "Content-Type": "application/json" }, body: "{}" });
          assert.equal(missingFrame.snapshot().uncertain, true);
          assert.equal(new PluginLifecycleJournal(fs.realpathSync(f.root)).hasUncertainty(), true,
            "Detach cannot manufacture a dialog dismissal or erase the missing reply/application after restart.");
});

test("Chromium browser dialog application waits for its actual close callback, cleanup and owner reply", { timeout: 25000 }, async t => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const { spawn } = require("node:child_process");
  let frame, releaseReply, releaseBusiness;
  const heldReply = new Promise(resolve => { releaseReply = resolve; }), business = new Promise(resolve => { releaseBusiness = resolve; });
  t.after(() => { releaseReply(); releaseBusiness(); });
  const f = await fixture(t, async (_surface, binding) => ({
    html: "<html><head></head><body>Canonical host dialog</body></html>",
    async dispatch() { await binding.request("message", { title: "Review", items: [{ label: "Accept" }] }); await business; },
    dispose() {},
  }), { createFrameSession() {
    const journal = new PluginLifecycleJournal(fs.realpathSync(f.root)), lifecycle = new PluginLifecycleGate(() => true, journal);
    frame = new PresentationFrame({ owner: "chromium-dialog-owner", generation: "pinned-dialog", revision: 1 },
      { hostDialogs: "browser", assertCurrent() {}, enroll: kind => lifecycle.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
    const original = frame.replyHostDialog.bind(frame);
    frame.replyHostDialog = (value, dispatch) => original(value, async result => { await heldReply; await dispatch(result); });
    return frame;
  } });
  const cookie = await f.signIn();
  const python = spawn("python3", ["-c", `
import json,sys
from playwright.sync_api import sync_playwright, TimeoutError
data=json.loads(sys.stdin.readline())
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    try:
        context=browser.new_context()
        name,value=data["cookie"].split("=",1)
        context.add_cookies([{"name":name,"value":value,"url":data["origin"]}])
        page=context.new_page()
        page.set_default_timeout(7000)
        page.set_default_navigation_timeout(7000)
        page.add_init_script("""window.heldClose=[];
          const add=EventTarget.prototype.addEventListener;
          EventTarget.prototype.addEventListener=function(type,callback,options){
            if(this instanceof HTMLDialogElement && type==="close"){
              const target=this;return add.call(this,type,event=>window.heldClose.push(()=>callback.call(target,event)),options);
            }return add.call(this,type,callback,options);
          };
          const fetch=window.fetch.bind(window);
          window.fetch=(url,options)=>{
            if(options?.body && JSON.parse(options.body).operation==="host-dialog-reply")window.replyStarted=true;
            return fetch(url,options);
          };""")
        page.goto(data["origin"]+"/pkm/view/chat/receipts")
        print("navigated",flush=True)
        try: page.wait_for_load_state("networkidle",timeout=1000)
        except TimeoutError:
            # A real long-lived SSE stream does not become network-idle.
            page.wait_for_function("()=>Boolean(globalThis.PkmWebviewApi)")
        page.evaluate("async()=>await PkmWebviewApi.negotiatePresentation()")
        print("negotiated",flush=True)
        page.evaluate("()=>{void PkmWebviewApi.postMessage({type:'prompt'});}")
        page.get_by_role("button",name="Accept",exact=True).click()
        try: page.wait_for_function("()=>window.heldClose.length===1")
        except TimeoutError:
            print(json.dumps(page.evaluate("()=>({held:window.heldClose.length,reply:window.replyStarted,dialog:document.querySelector('dialog')?.open,warning:document.querySelector('#pkm-browser-connection')?.textContent})")),flush=True)
            raise
        assert page.evaluate("Boolean(document.querySelector('dialog')) && !document.querySelector('dialog').open && !window.replyStarted")
        print("close-held",flush=True)
        assert sys.stdin.readline().strip()=="close"
        page.evaluate("()=>window.heldClose.splice(0).forEach(release=>release())")
        page.wait_for_function("()=>window.replyStarted && !document.querySelector('dialog')")
        print("reply-held",flush=True)
        assert sys.stdin.readline().strip()=="reply"
        page.wait_for_function("""async()=>{
          const id=document.querySelector('meta[name="pkm-browser-client"]').content;
          const csrf=document.querySelector('meta[name="pkm-browser-csrf"]').content;
          const identity=JSON.parse(atob(document.querySelector('meta[name="pkm-presentation-frame"]').content));
          const response=await fetch('/pkm/client/'+id+'/receipt',{method:'POST',
            headers:{'Content-Type':'application/json','X-PKM-CSRF':csrf},body:JSON.stringify({...identity,operation:'barrier'})});
          return (await response.json()).dialogReplies?.[0]?.applied;
        }""")
        print("applied",flush=True)
    finally:
        browser.close()
`], { env: { ...process.env, TMPDIR: f.root, TEMP: f.root, TMP: f.root }, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => { if (python.exitCode === null) { python.stdin.end(); python.kill("SIGTERM"); } });
  let output = "", errors = "", failure;
  python.stdin.write(JSON.stringify({ cookie, origin: f.origin }) + "\n");
  python.stderr.on("data", data => { errors += data; });
  python.stdout.on("data", async data => {
    output += data;
    try {
      if (data.toString().includes("close-held")) {
        assert.equal(frame.snapshot().dialogReplies[0].admitted, false);
        assert.equal(frame.snapshot().ready, false);
        python.stdin.write("close\n");
      } else if (data.toString().includes("reply-held")) {
        const deadline = Date.now() + 3000;
        while (!frame.snapshot().dialogReplies[0].admitted && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(frame.snapshot().dialogReplies[0].settled, false);
        assert.equal(frame.snapshot().dialogReplies[0].applied, false);
        releaseReply(); python.stdin.write("reply\n");
      }
    } catch (error) { failure = error; python.stdin.end(); releaseReply(); }
  });
  const code = await new Promise((resolve, reject) => { python.once("error", reject); python.once("close", resolve); });
  if (failure) throw failure;
  assert.equal(code, 0, `${output}\n${errors}\n${JSON.stringify(frame.snapshot())}`);
  assert.match(output, /close-held[\s\S]*reply-held[\s\S]*applied/);
  assert.equal(frame.snapshot().dialogReplies[0].applied, true);
  assert.equal(frame.snapshot().settledThrough, 0);
  releaseBusiness(); await new Promise(setImmediate);
});

test("preissued stable retirement authority survives selected-generation refusal but rejects foreign Root, replay and late evidence", async t => {
  const { randomUUID } = require("node:crypto");
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const { createPresentationLifecycle } = require(path.join(dist, "runtime/presentation-lifecycle"));
  for (const mode of ["known", "late"]) {
    const root = fs.mkdtempSync(path.join(__dirname, ".pkm-retirement-owner-"));
    let frame;
    try {
      const other = path.join(root, "other"); fs.mkdirSync(other, { mode: 0o700 });
      const stable = createPresentationLifecycle(root, root, () => {});
      const foreign = createPresentationLifecycle(other, other, () => {});
      const journal = new PluginLifecycleJournal(root), business = new PluginLifecycleGate(() => true, journal);
      let selected = true, transaction = true, issued;
      frame = new PresentationFrame({ owner: "retirement-owner", generation: "original-reviewed-generation", revision: 1 }, {
        uiState: true, uiInputRecovery: true, uiRetirement: true, uiLifecycle: stable, applicationKinds: ["state"],
        assertCurrent() { if (!selected) throw Error("Ordinary selected-generation authority rejected"); },
        enroll: kind => business.admit(kind), enrollUiControl: () => stable.enroll(),
        hasOutstandingReceipts: () => journal.hasUncertainty() || stable.status().pending,
      });
      frame.receipt({ ...frame.identity, operation: "hello", uiStateProtocol: "pkm.presentation.ui-state/v1",
        uiRecoveryProtocol: "pkm.presentation.ui-input-recovery/v1" });
      const state = frame.publication({ type: "state", chat: { id: "chat" } });
      frame.receipt({ ...frame.identity, operation: "applied", sequence: state.sequence, hash: state.hash });
      const source = frame.stagingSource();
      const control = async (operation, extra = {}) => {
        const pending = frame.requestUiState(operation, value => { issued = value; });
        frame.receipt({ ...frame.identity, operation: "ui-state-result", sequence: issued.sequence, hash: issued.hash,
          challenge: issued.message.challenge, outcome: "completed", ...extra });
        return pending;
      };
      await control("freeze");
      const capture = await control("capture", { snapshot: { chat: "chat", drafts: { chat: "private" }, draft: "private",
        selection: { start: 0, end: 7, direction: "backward" }, focus: "prompt",
        reading: { paused: false, scrollTop: 0, height: 0, extent: 0, anchor: null } } });
      assert.throws(() => frame.prepareUiRetirement(foreign.retirement(randomUUID(), () => {}), source, capture.captureId), /another stable/);
      const authority = stable.retirement(randomUUID(), () => { if (!transaction) throw Error("Original durable transaction ended"); });
      const retirement = frame.prepareUiRetirement(authority, source, capture.captureId);
      assert.equal(journal.hasUncertainty(), false);
      assert.equal(stable.status().resources, 2);
      assert.throws(() => createPresentationLifecycle(root, root, () => {}), /unresolved receipts/);
      selected = false;
      assert.throws(() => frame.receipt({ ...frame.identity, operation: "barrier" }), /selected-generation/);
      assert.throws(() => frame.requestUiState("resume", () => {}), /selected-generation/);
      let delivery;
      const pending = retirement.retire(value => { delivery = value; }).then(value => ({ value }), error => ({ error }));
      const proof = { ...delivery, outcome: "retired-document" };
      assert.throws(() => retirement.acknowledge({ ...proof, identity: { ...proof.identity, frame: randomUUID() } }), /foreign/);
      assert.throws(() => retirement.acknowledge({ ...proof, transaction: randomUUID() }), /foreign/);
      if (mode === "late") {
        transaction = false;
        assert.throws(() => retirement.acknowledge(proof), /transaction ended/);
        retirement.fail();
        assert((await pending).error);
        assert.equal(stable.status().deny, true);
        assert.throws(() => createPresentationLifecycle(root, root, () => {}), /unresolved receipts/);
      } else {
        retirement.acknowledge(proof);
        assert.equal((await pending).value.kind, "source-document-retired-not-controller-published");
        assert.throws(() => retirement.acknowledge(proof));
        stable.assertSettled();
        createPresentationLifecycle(root, root, () => {}).assertSettled();
        const original = path.join(root, "presentation-custody");
        fs.renameSync(original, original + "-retained");
        fs.mkdirSync(original, { mode: 0o700 });
        assert.throws(() => createPresentationLifecycle(root, root, () => {}), /owner or Root changed/);
      }
    } finally { frame?.close(); fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test("owner UI-only challenges keep captures private and reject stale, counterfeit and uncertain results", async t => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const root = fs.mkdtempSync(path.join(__dirname, ".pkm-ui-owner-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journal = new PluginLifecycleJournal(root), gate = new PluginLifecycleGate(() => true, journal);
  const frame = new PresentationFrame({ owner: "ui-owner", generation: "reviewed-ui", revision: 1 },
    { uiState: true, uiInputRecovery: true, applicationKinds: ["state"], assertCurrent() {}, enroll: kind => gate.admit(kind),
      hasOutstandingReceipts: () => journal.hasUncertainty() });
  frame.receipt({ ...frame.identity, operation: "hello", uiStateProtocol: "pkm.presentation.ui-state/v1",
    uiRecoveryProtocol: "pkm.presentation.ui-input-recovery/v1" });
  let releaseHealth;
  const health = new Promise(resolve => { releaseHealth = resolve; });
  frame.command({ ...frame.identity, sequence: 1, message: { command: "hostHealth", type: "hostHealth", id: "host-health-1" } },
    async () => {
      const reply = frame.publication({ type: "hostHealth", id: "host-health-1" });
      assert.equal(reply.protocol, undefined, "Only an exact reply to the existing issued generic health request bypasses business UI application.");
      await health;
    }, () => {});
  assert.equal(frame.snapshot().settledThrough, 0, "The generic reply itself is not handler or task completion.");
  releaseHealth(); await new Promise(setImmediate);
  assert.equal(frame.snapshot().settledThrough, 1);
  const state = frame.publication({ type: "state", chat: { id: "chat" } });
  frame.receipt({ ...frame.identity, operation: "applied", sequence: state.sequence, hash: state.hash });
  let issued;
  const reply = (outcome, extra = {}) => ({ ...frame.identity, operation: "ui-state-result", sequence: issued.sequence,
    hash: issued.hash, challenge: issued.message.challenge, outcome, ...extra });
  const freeze = frame.requestUiState("freeze", value => { issued = value; });
  const originalFreeze = issued;
  for (const outcome of [["completed"], ["refused"], { value: "completed" }])
    assert.throws(() => frame.receipt(reply(outcome)), /malformed|uncertain/);
  assert.throws(() => frame.receipt({ ...reply("completed"), frozen: true }), /exact/);
  assert.throws(() => frame.receipt({ ...reply("completed"), nonce: "forged" }), /stale or foreign/);
  assert.throws(() => frame.receipt({ ...reply("completed"), challenge: "0".repeat(64) }), /unissued/);
  frame.receipt(reply("completed"));
  assert.equal((await freeze).outcome, "completed");
  assert.throws(() => frame.receipt(reply("completed")), /duplicate/);
  const staleCapture = frame.requestUiState("capture", value => { issued = value; });
  const newerState = frame.publication({ type: "state", chat: { id: "chat" }, revision: 2 });
  assert.throws(() => frame.receipt(reply("completed", { snapshot: {} })), /current applied canonical/);
  frame.receipt(reply("refused"));
  assert.equal((await staleCapture).outcome, "refused");
  frame.receipt({ ...frame.identity, operation: "applied", sequence: newerState.sequence, hash: newerState.hash });
  const capture = frame.requestUiState("capture", value => { issued = value; });
  const snapshot = { chat: "chat", drafts: { chat: "private draft" }, draft: "private draft",
    selection: { start: 2, end: 5, direction: "backward" }, focus: "prompt",
    reading: { paused: true, scrollTop: 40, height: 500, extent: 3000, anchor: { message: "reply", offset: -7 } } };
  for (const forged of [{ ...snapshot, chat: "other" }, { ...snapshot, draft: "x".repeat(16001) },
    { ...snapshot, safe: true }, { ...snapshot, selection: { ...snapshot.selection, end: 99 } },
    { ...snapshot, focus: ["prompt"] }, { ...snapshot, focus: { value: "none" } },
    { ...snapshot, selection: { ...snapshot.selection, direction: ["backward"] } },
    { ...snapshot, selection: { ...snapshot.selection, direction: { value: "forward" } } }])
    assert.throws(() => frame.receipt(reply("completed", { snapshot: forged })), /snapshot|another canonical chat/);
  frame.receipt(reply("completed", { snapshot }));
  const captured = await capture;
  assert.match(captured.captureId, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(captured).includes("private draft"), false);
  assert.equal(JSON.stringify(frame.snapshot()).includes("private draft"), false);
  const resume = frame.requestUiState("resume", value => { issued = value; });
  frame.receipt(reply("completed"));
  assert.equal((await resume).outcome, "completed");
  assert.throws(() => frame.requestUiState("freeze", () => {}), /out of order/,
    "A new freeze cannot replace the original recovery reservation before the acknowledged resume is retired.");
  frame.receipt({ ...frame.identity, operation: "ui-recovery-retired",
    sequence: originalFreeze.sequence, hash: originalFreeze.hash, challenge: originalFreeze.message.recovery.challenge,
    outcome: "resume-acknowledged", resumeSequence: issued.sequence, resumeHash: issued.hash });
  const failedFreeze = frame.requestUiState("freeze", value => { issued = value; });
  frame.receipt(reply("refused"));
  assert.equal((await failedFreeze).outcome, "refused");
  assert.equal(frame.snapshot().uiStatePhase, "active");
  const missing = frame.requestUiState("freeze", value => { issued = value; });
  const recovery = { ...frame.identity, operation: "ui-input-recovered", sequence: issued.sequence, hash: issued.hash,
    challenge: issued.message.recovery.challenge, outcome: "input-gate-released-with-current-policy", trigger: "transport-uncertain" };
  for (const changed of [{ outcome: [recovery.outcome] }, { trigger: ["transport-uncertain"] }, { trigger: {} },
    { sequence: String(issued.sequence) }, { challenge: "0".repeat(64) }, { nonce: "foreign" }, { safe: true }])
    assert.throws(() => frame.receipt({ ...recovery, ...changed }), /malformed|unissued|stale|exact/);
  frame.receipt({ ...frame.identity, operation: "delivery-uncertain", sequence: issued.sequence, hash: issued.hash });
  frame.receipt(recovery);
  assert.equal(frame.snapshot().uiStatePhase, "recovered");
  assert.equal(journal.hasUncertainty(), true, "A known input-only recovery cannot clear the original unknown publication.");
  assert.throws(() => frame.receipt(recovery), /duplicate/);
  frame.close();
  assert.equal((await missing).kind, "ui-only-control-uncertain");
  assert.equal(journal.hasUncertainty(), true);
  assert.throws(() => frame.requestUiState("resume", () => {}), /uncertain/);
  for (const filename of fs.readdirSync(root))
    if (fs.statSync(path.join(root, filename)).isFile()) assert.equal(fs.readFileSync(path.join(root, filename), "utf8").includes("private draft"), false);
});

test("private UI custody binds original capture, exact destination and reviewed generation without retiring source recovery", async t => {
  const { PresentationFrame } = require(path.join(process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist"), "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist"), "runtime/plugin-lifecycle"));
  const root = fs.mkdtempSync(path.join(__dirname, ".pkm-ui-transfer-"));
  const frames = [], authority = {};
  const journal = new PluginLifecycleJournal(root), gate = new PluginLifecycleGate(() => true, journal);
  t.after(() => { for (const frame of frames) frame.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const create = (identity = {}, token = authority) => {
    const frame = new PresentationFrame({ owner: "transfer-owner", generation: "reviewed", revision: 1, ...identity },
      { uiState: true, uiInputRecovery: true, uiTransferAuthority: token, applicationKinds: ["state"],
        assertCurrent() {}, enroll: kind => gate.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
    frames.push(frame);
    frame.receipt({ ...frame.identity, operation: "hello", uiStateProtocol: "pkm.presentation.ui-state/v1",
      uiRecoveryProtocol: "pkm.presentation.ui-input-recovery/v1", uiTransferProtocol: "pkm.presentation.ui-transfer/v1" });
    const state = frame.publication({ type: "state", chat: { id: "transfer-chat" } });
    frame.receipt({ ...frame.identity, operation: "applied", sequence: state.sequence, hash: state.hash });
    return frame;
  };
  const result = (frame, issued, extra = {}) => ({ ...frame.identity, operation: "ui-state-result",
    sequence: issued.sequence, hash: issued.hash, challenge: issued.message.challenge, outcome: "completed", ...extra });
  const control = async (frame, operation, extra) => {
    let issued; const pending = frame.requestUiState(operation, value => { issued = value; });
    frame.receipt(result(frame, issued, extra));
    return { issued, receipt: await pending };
  };
  const snapshot = { chat: "transfer-chat", drafts: { "transfer-chat": "custody-private" }, draft: "custody-private",
    selection: { start: 2, end: 9, direction: "backward" }, focus: "prompt",
    reading: { paused: true, scrollTop: 140, height: 500, extent: 3000, anchor: { message: "reply", offset: -7 } } };
  const source = create(), destination = create();
  const sourceFreeze = (await control(source, "freeze")).issued;
  const captureId = (await control(source, "capture", { snapshot })).receipt.captureId;
  const destinationFreeze = (await control(destination, "freeze")).issued;
  for (const wrong of [source, create({ owner: "foreign" }), create({ generation: "unreviewed" }),
    create({ revision: 2 }), create({}, {})])
    assert.throws(() => source.transferUiState(captureId, wrong, () => assert.fail("must not deliver")), /custody transfer/);
  assert.throws(() => destination.transferUiState(captureId, source, () => {}), /custody transfer/);
  assert.throws(() => source.transferUiState("0".repeat(64), destination, () => {}), /custody transfer/);
  assert.throws(() => destination.requestUiState("restore", () => {}), /owner-private/);
  let issued;
  const transfer = source.transferUiState(captureId, destination, value => { issued = value; });
  assert.deepEqual(issued.message.transfer.snapshot, snapshot);
  assert.equal(issued.message.transfer.source.frame, source.identity.frame);
  assert.throws(() => source.transferUiState(captureId, destination, () => {}), /reused/);
  assert.throws(() => destination.receipt({ ...result(destination, issued), ...source.identity }), /stale or foreign/);
  assert.throws(() => destination.receipt(result(destination, issued, { hash: "0".repeat(64) })), /unissued/);
  destination.receipt(result(destination, issued));
  assert.equal((await transfer).outcome, "completed");
  assert.throws(() => destination.requestUiState("capture", () => {}), /unsupported/,
    "A staging destination cannot become a new source or chain custody.");
  assert.throws(() => destination.receipt(result(destination, issued)), /duplicate/);
  const resumed = (await control(destination, "resume")).issued;
  destination.receipt({ ...destination.identity, operation: "ui-recovery-retired", sequence: destinationFreeze.sequence,
    hash: destinationFreeze.hash, challenge: destinationFreeze.message.recovery.challenge,
    outcome: "resume-acknowledged", resumeSequence: resumed.sequence, resumeHash: resumed.hash });
  assert.equal(destination.snapshot().uiStatePhase, "restored");
  assert.throws(() => destination.command({ ...destination.identity, sequence: 1, message: { type: "send" } },
    async () => assert.fail("business must not replay"), () => {}), /business admission remains fenced/);
  source.receipt({ ...source.identity, operation: "ui-input-recovered", sequence: sourceFreeze.sequence,
    hash: sourceFreeze.hash, challenge: sourceFreeze.message.recovery.challenge,
    outcome: "input-gate-released-with-current-policy", trigger: "transport-uncertain" });
  assert.equal(source.snapshot().uiStatePhase, "recovered", "Destination restoration never consumes old document recovery.");
  const stale = create(), target = create();
  const staleFreeze = (await control(stale, "freeze")).issued;
  await control(target, "freeze");
  const priorFreezeId = (await control(stale, "capture", { snapshot })).receipt.captureId;
  const staleResume = (await control(stale, "resume")).issued;
  stale.receipt({ ...stale.identity, operation: "ui-recovery-retired", sequence: staleFreeze.sequence,
    hash: staleFreeze.hash, challenge: staleFreeze.message.recovery.challenge, outcome: "resume-acknowledged",
    resumeSequence: staleResume.sequence, resumeHash: staleResume.hash });
  await control(stale, "freeze");
  assert.throws(() => stale.transferUiState(priorFreezeId, target, () => {}), /stale/,
    "A new freeze must not revive custody of an earlier freeze's capture.");
  const staleId = (await control(stale, "capture", { snapshot })).receipt.captureId;
  stale.publication({ type: "state", chat: { id: "transfer-chat" }, newer: true });
  assert.throws(() => stale.transferUiState(staleId, target, () => {}), /stale/);
  for (const filename of fs.readdirSync(root))
    if (fs.statSync(path.join(root, filename)).isFile())
      assert.equal(fs.readFileSync(path.join(root, filename), "utf8").includes("custody-private"), false);
});

test("Chromium authenticated fresh documents restore private UI once, refuse edits and held layout, and recover partial writes without replay", { timeout: 45000 }, async t => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const { verifyChatRuntimePlugin } = require(path.join(dist, "chat/chat-runtime-plugin-loader"));
  const { renderChatPage } = require(path.join(dist, "host/chat-renderer"));
  const { spawn } = require("node:child_process");
  const verified = verifyChatRuntimePlugin(fs.realpathSync(path.join(dist, "chat-runtime-plugin")));
  const assets = path.join(dist, "webview"), uiRoot = verified.identity.uiRoot, authority = {};
  const frames = [], bindings = [];
  let business = 0, journal;
  const initial = { type: "state", busy: false, chats: [], tools: [], toolGroups: [], history: { start: 0, total: 1 },
    chat: { id: "ui-transfer", title: "Custody fixture", context: [], includeHistory: true, permissionMode: "allow-all", permissionGrants: [],
      messages: [{ id: "reply", role: "assistant", createdAt: new Date().toISOString(),
        content: Array.from({ length: 80 }, (_, index) => `Custody paragraph ${index}`).join("\n\n") }] },
    settings: { provider: "vscode", nativeImageTransport: true, contextWindow: 8192, maxOutputTokens: 1024, activityCreditLimitDefault: 200,
      selectedProfile: { id: "fixture", label: "Fixture", imageInput: true, status: "active", contextWindow: 8192, maxOutputTokens: 1024 } } };
  const f = await fixture(t, async (_surface, binding) => {
    bindings.push(binding);
    return { html: renderChatPage({ assets, pluginUi: uiRoot, restoreNavigation: true,
      template: verified.bytes.get("ui/api-chat.html"), cspSource: "'self'",
      resource: filename => binding.resource(filename, [uiRoot, assets]) }),
    async dispatch(message) {
      if (message.type === "new" || message.type === "select") binding.postMessage({ ...initial, navigationRequestId: message.requestId });
      else if (message.type === "ready") binding.postMessage(initial);
      else if (message.type === "hostHealth") binding.postMessage({ type: "hostHealth", id: message.id });
      else business++;
    }, dispose() {} };
  }, { assets, createFrameSession() {
    journal ||= new PluginLifecycleJournal(fs.realpathSync(f.root));
    const gate = new PluginLifecycleGate(() => true, journal);
    const frame = new PresentationFrame({ owner: "two-doc-owner", generation: verified.identity.digest, revision: 1 },
      { uiState: true, uiInputRecovery: true, uiTransferAuthority: authority,
        applicationKinds: verified.identity.presentationApplications, stateReplacement: true, textCoverage: true,
        terminalText: true, hostDialogs: "browser", assertCurrent: verified.assertCurrent,
        enroll: kind => gate.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
    frames.push(frame); return frame;
  } });
  const cookie = await f.signIn();
  const python = spawn("python3", ["-c", `
import json,sys
from playwright.sync_api import sync_playwright
data=json.loads(sys.stdin.readline())
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    try:
        context=browser.new_context()
        name,value=data["cookie"].split("=",1)
        context.add_cookies([{"name":name,"value":value,"url":data["origin"]}])
        context.add_init_script("""sessionStorage.setItem('pkm:'+location.origin+':'+location.pathname.replace('/pkm/view/','/pkm/')+':view-state',JSON.stringify({screen:'chat',selectedChatId:'ui-transfer'}));""")
        pages=[]
        for i in range(5):
            page=context.new_page();page.set_default_timeout(8000)
            if i==3:
                page.add_init_script("""window.heldLayouts=[];const Observer=window.ResizeObserver;
                  window.ResizeObserver=class extends Observer{constructor(callback){super((entries,observer)=>window.heldLayouts.push(()=>callback(entries,observer)));}};""")
            page.goto(data["origin"]+"/pkm/view/chat/receipts")
            page.wait_for_function("()=>document.querySelector('#messages article')?.textContent.includes('Custody paragraph 79')")
            page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().supported && PkmWebviewApi.presentationLocalWork().pending===0")
            pages.append(page)
        old,destination,edited,held,partial=pages
        identities=[page.evaluate("()=>JSON.parse(atob(document.querySelector('meta[name=pkm-presentation-frame]').content))") for page in [old,destination]]
        assert identities[0]["frame"]!=identities[1]["frame"] and identities[0]["nonce"]!=identities[1]["nonce"]
        edited.locator("#prompt").fill("do not overwrite")
        edited.locator("#prompt").fill("")
        partial.evaluate("()=>document.querySelector('#prompt').setSelectionRange=()=>{throw new Error('injected partial write');}")
        old.locator("#prompt").press_sequentially("Private custody draft 🙂")
        old.evaluate("()=>document.querySelector('#prompt').setSelectionRange(2,12,'backward')")
        old.locator("#messages").hover();old.mouse.wheel(0,-350)
        old.wait_for_function("()=>{const m=document.querySelector('#messages');return m.scrollHeight-m.scrollTop-m.clientHeight>10;}")
        old.locator("#prompt").focus()
        def snapshot(page):
            return page.evaluate("""()=>{const p=document.querySelector('#prompt'),m=document.querySelector('#messages'),b=m.getBoundingClientRect();
              const a=[...m.querySelectorAll(':scope > article[data-message-id]')].find(n=>n.getBoundingClientRect().bottom>b.top);
              return {draft:p.value,start:p.selectionStart,end:p.selectionEnd,direction:p.selectionDirection,focus:document.activeElement===p,
                top:m.scrollTop,height:m.clientHeight,extent:m.scrollHeight,anchor:a?.dataset.messageId,offset:a?.getBoundingClientRect().top-b.top};}""")
        before=snapshot(old)
        print("prepared",flush=True);assert sys.stdin.readline().strip()=="restored"
        destination.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0 && !document.querySelector('#prompt').readOnly")
        after=snapshot(destination)
        assert all(after[k]==before[k] for k in ["draft","start","end","direction","focus","anchor"]),(before,after)
        assert all(abs(after[k]-before[k])<=1 for k in ["top","height","extent","offset"]),(before,after)
        assert destination.evaluate("""async source=>{const id=document.querySelector('meta[name=pkm-browser-client]').content;
          const response=await fetch('/pkm/client/'+id+'/receipt',{method:'POST',
            headers:{'Content-Type':'application/json','X-PKM-CSRF':document.querySelector('meta[name=pkm-browser-csrf]').content},
            body:JSON.stringify({...source,operation:'barrier'})});return response.status;}""",identities[0])==400
        assert snapshot(old)==before and old.evaluate("()=>document.querySelector('#prompt').readOnly")
        assert destination.evaluate("()=>{try{PkmWebviewApi.postMessage({type:'send',text:'not replayed'});return false;}catch{return true;}}")
        destination.locator("#prompt").press("x")
        assert destination.locator("#prompt").input_value()!=before["draft"]
        print("refuse-edited",flush=True);assert sys.stdin.readline().strip()=="refused"
        edited.wait_for_function("()=>!document.querySelector('#prompt').readOnly")
        assert edited.locator("#prompt").input_value()==""
        assert edited.evaluate("()=>{try{PkmWebviewApi.postMessage({type:'send'});return false;}catch{return true;}}")
        print("held-layout",flush=True);assert sys.stdin.readline().strip()=="refused"
        assert held.evaluate("()=>window.heldLayouts.length>0")
        print("partial-write",flush=True);assert sys.stdin.readline().strip()=="uncertain"
        partial.wait_for_function("()=>!document.querySelector('#prompt').readOnly && document.querySelector('#error').textContent.includes('Input recovered locally')")
        assert partial.locator("#prompt").input_value()==before["draft"],"No fake partial-effect rollback."
        partial.locator("#prompt").press("x")
        assert partial.locator("#prompt").input_value()!=before["draft"]
        assert partial.evaluate("()=>{try{PkmWebviewApi.postMessage({type:'send'});return false;}catch{return true;}}")
        print("resume-old",flush=True);assert sys.stdin.readline().strip()=="resumed"
        old.wait_for_function("()=>!document.querySelector('#prompt').readOnly")
        assert snapshot(old)==before
        print("done",flush=True)
    finally:browser.close()
`], { env: { ...process.env, TMPDIR: f.root, TEMP: f.root, TMP: f.root }, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => { if (python.exitCode === null) { python.stdin.end(); python.kill("SIGTERM"); } });
  let output = "", errors = "", failure, baseline, firstCapture;
  let handling = Promise.resolve();
  python.stdin.write(JSON.stringify({ cookie, origin: f.origin }) + "\n");
  python.stderr.on("data", data => { errors += data; });
  require("node:readline").createInterface({ input: python.stdout }).on("line", line => {
    output += line + "\n";
    handling = handling.then(async () => {
      const capture = async () => {
        const result = await bindings[0].requestUiState("capture");
        assert.equal(result.outcome, "completed"); return result.captureId;
      };
      if (line === "prepared") {
        baseline = business;
        assert.equal((await bindings[0].requestUiState("freeze")).outcome, "completed");
        firstCapture = await capture();
        assert.equal((await bindings[1].requestUiState("freeze")).outcome, "completed");
        assert.equal((await bindings[1].transferUiState(frames[0], firstCapture)).outcome, "completed");
        assert.throws(() => bindings[1].transferUiState(frames[0], firstCapture), /reused/);
        assert.equal((await bindings[1].requestUiState("resume")).outcome, "completed");
        python.stdin.write("restored\n");
      } else if (line === "refuse-edited") {
        assert.equal((await bindings[2].requestUiState("freeze")).outcome, "completed");
        assert.equal((await bindings[2].transferUiState(frames[0], await capture())).outcome, "refused");
        assert.equal((await bindings[2].requestUiState("resume")).outcome, "completed");
        python.stdin.write("refused\n");
      } else if (line === "held-layout") {
        assert.equal((await bindings[3].requestUiState("freeze")).outcome, "refused");
        python.stdin.write("refused\n");
      } else if (line === "partial-write") {
        assert.equal((await bindings[4].requestUiState("freeze")).outcome, "completed");
        const pending = bindings[4].transferUiState(frames[0], await capture());
        const deadline = Date.now() + 3000;
        while (frames[4].snapshot().uiStatePhase !== "recovered" && Date.now() < deadline)
          await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(frames[4].snapshot().uiStatePhase, "recovered");
        frames[4].close();
        assert.equal((await pending).kind, "ui-only-control-uncertain");
        assert.equal(journal.hasUncertainty(), true);
        python.stdin.write("uncertain\n");
      } else if (line === "resume-old") {
        assert.equal((await bindings[0].requestUiState("resume")).outcome, "completed");
        assert.equal(business, baseline, "Transfer and all refusals must not replay business actions.");
        python.stdin.write("resumed\n");
      }
    }).catch(error => { failure = error; python.stdin.end(); });
  });
  const code = await new Promise(resolve => python.once("exit", resolve));
  await handling;
  assert.ifError(failure);
  assert.equal(code, 0, output + errors);
  assert.match(output, /done/);
});

test("Chromium reviewed Chat freezes actual input, captures caret and paused reading, resumes unchanged and refuses held local work", { timeout: 45000 }, async t => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const { verifyChatRuntimePlugin } = require(path.join(dist, "chat/chat-runtime-plugin-loader"));
  const { renderChatPage } = require(path.join(dist, "host/chat-renderer"));
  const { spawn } = require("node:child_process");
  const verified = verifyChatRuntimePlugin(fs.realpathSync(path.join(dist, "chat-runtime-plugin")));
  const assets = path.join(dist, "webview"), uiRoot = verified.identity.uiRoot;
  let frame, binding, releaseCommand, failure, business = 0, resumeProbes = 0;
  const held = new Promise(resolve => { releaseCommand = resolve; });
  t.after(releaseCommand);
  const initial = { type: "state", busy: false, chats: [], tools: [], toolGroups: [], history: { start: 0, total: 1 },
    chat: { id: "ui-roundtrip", title: "UI fixture", context: [], includeHistory: true, permissionMode: "allow-all", permissionGrants: [],
      messages: [{ id: "reply", role: "assistant", createdAt: new Date().toISOString(),
        content: Array.from({ length: 80 }, (_, index) => `Reading paragraph ${index}`).join("\n\n") }] },
    settings: { provider: "vscode", nativeImageTransport: true, contextWindow: 8192, maxOutputTokens: 1024, activityCreditLimitDefault: 200,
      selectedProfile: { id: "fixture", label: "Fixture", imageInput: true, status: "active", contextWindow: 8192, maxOutputTokens: 1024 } } };
  const f = await fixture(t, async (_surface, value) => {
    binding = value;
    return { html: renderChatPage({ assets, pluginUi: uiRoot, restoreNavigation: true,
      template: verified.bytes.get("ui/api-chat.html"), cspSource: "'self'",
      resource: filename => value.resource(filename, [uiRoot, assets]) }),
    async dispatch(message) {
      if (message.type === "new" || message.type === "select") binding.postMessage({ ...initial, navigationRequestId: message.requestId });
      else if (message.type === "ready") binding.postMessage(initial);
      else if (message.type === "hostHealth") binding.postMessage({ type: "hostHealth", id: message.id });
      else if (message.type === "held") await held;
      else if (message.type === "resume-probe") resumeProbes++;
      else business++;
    }, dispose() {} };
  }, { assets, createFrameSession() {
    const journal = new PluginLifecycleJournal(fs.realpathSync(f.root)), gate = new PluginLifecycleGate(() => true, journal);
    frame = new PresentationFrame({ owner: "actual-ui-owner", generation: verified.identity.digest, revision: 1 },
      { uiState: verified.identity.uiStateSupported, uiInputRecovery: verified.identity.uiInputRecoverySupported,
        applicationKinds: verified.identity.presentationApplications,
        stateReplacement: verified.identity.stateReplacementSupported, textCoverage: verified.identity.textCoverageSupported,
        terminalText: verified.identity.terminalTextSupported, hostDialogs: "browser",
        assertCurrent: verified.assertCurrent, enroll: kind => gate.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
    const receipt = frame.receipt.bind(frame);
    frame.receipt = value => {
      if (value.operation === "ui-state-result" && value.snapshot) {
        assert.equal(value.snapshot.reading.paused, true);
        assert.equal(value.snapshot.selection.direction, "backward");
        assert.equal(value.snapshot.focus, "prompt");
        assert.equal(value.snapshot.draft, "Private draft 🙂");
      }
      return receipt(value);
    };
    return frame;
  } });
  const cookie = await f.signIn();
  const python = spawn("python3", ["-c", `
import json,sys
from playwright.sync_api import sync_playwright,TimeoutError
data=json.loads(sys.stdin.readline())
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    try:
        context=browser.new_context()
        name,value=data["cookie"].split("=",1)
        context.add_cookies([{"name":name,"value":value,"url":data["origin"]}])
        page=context.new_page();page.set_default_timeout(8000)
        page.on("pageerror",lambda error:print("UI error: "+str(error)[:400],flush=True))
        page.on("console",lambda message:print("UI console: "+message.text[:400],flush=True) if message.type=="error" else None)
        page.add_init_script("""sessionStorage.setItem('pkm:'+location.origin+':'+location.pathname.replace('/pkm/view/','/pkm/')+':view-state',JSON.stringify({screen:'chat',selectedChatId:'ui-roundtrip'}));
          window.readers=[];const read=FileReader.prototype.readAsDataURL;
          FileReader.prototype.readAsDataURL=function(blob){window.readers.push(()=>read.call(this,blob));};
          window.observations=[];const Observer=window.ResizeObserver;
          window.ResizeObserver=class extends Observer{constructor(callback){super((entries,observer)=>window.holdObserver?window.observations.push(()=>callback(entries,observer)):callback(entries,observer));}};""")
        page.add_init_script("""window.heldFreezeAcks=[];window.heldResumeAcks=[];window.heldRetirementAcks=[];
          const fetch=window.fetch.bind(window);
          window.fetch=async(url,options)=>{
            const response=await fetch(url,options),operation=options?.body&&JSON.parse(options.body).operation;
            if(window.holdFreezeAck&&operation==='ui-state-result')
              return await new Promise(resolve=>window.heldFreezeAcks.push(()=>resolve(response)));
            if(window.holdResumeAck&&operation==='ui-state-result')
              return await new Promise(resolve=>window.heldResumeAcks.push(()=>resolve(response)));
            if(window.holdRetirementAck&&operation==='ui-recovery-retired')
              return await new Promise(resolve=>window.heldRetirementAcks.push(()=>resolve(response)));
            return response;
          };""")
        page.goto(data["origin"]+"/pkm/view/chat/receipts")
        try:page.wait_for_load_state("networkidle",timeout=1000)
        except TimeoutError:page.wait_for_function("()=>Boolean(globalThis.PkmWebviewApi)")
        try:page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().supported && PkmWebviewApi.presentationLocalWork().pending===0")
        except TimeoutError:
            print(page.evaluate("()=>({transport:PkmWebviewApi.presentationLocalWork(),warning:document.querySelector('#pkm-browser-connection')?.textContent,error:document.querySelector('#error')?.textContent})"),flush=True)
            raise
        try:page.wait_for_function("()=>document.querySelector('#messages article')?.textContent.includes('Reading paragraph 79')")
        except TimeoutError:
            print(page.evaluate("()=>({screen:document.body.dataset.screen,error:document.querySelector('#error')?.textContent,messages:document.querySelector('#messages')?.textContent.slice(0,200),warning:document.querySelector('#pkm-browser-connection')?.textContent})"),flush=True)
            raise
        page.locator("#prompt").press_sequentially("Private draft 🙂")
        page.evaluate("()=>document.querySelector('#prompt').setSelectionRange(2,9,'backward')")
        page.locator("#messages").hover();page.mouse.wheel(0,-350)
        page.wait_for_function("()=>{const m=document.querySelector('#messages');return m.scrollHeight-m.scrollTop-m.clientHeight>10;}")
        page.locator("#prompt").focus()
        def snapshot():
            return page.evaluate("""()=>{const p=document.querySelector('#prompt'),m=document.querySelector('#messages');
              return {draft:p.value,start:p.selectionStart,end:p.selectionEnd,direction:p.selectionDirection,
                focus:document.activeElement===p,top:m.scrollTop,height:m.clientHeight,extent:m.scrollHeight,
                paused:m.scrollHeight-m.scrollTop-m.clientHeight>10};}""")
        before=snapshot()
        assert before["direction"]=="backward" and before["paused"] and before["focus"]
        page.evaluate("()=>{window.holdFreezeAck=true}")
        print("prepared",flush=True);assert sys.stdin.readline().strip()=="frozen"
        page.wait_for_function("()=>window.heldFreezeAcks.length===1")
        assert page.evaluate("()=>document.querySelector('#prompt').readOnly")
        page.locator("#prompt").press("x")
        assert snapshot()==before
        assert page.evaluate("""()=>{try{PkmWebviewApi.postMessage({type:'send',text:'must not send'});return false;}catch{return true;}}""")
        page.evaluate("()=>window.dispatchEvent(new MessageEvent('message',{data:{type:'ui-state-control',protocol:'pkm.presentation.ui-state/v1',operation:'resume',challenge:'0'.repeat(64)}}))")
        assert page.evaluate("()=>document.querySelector('#prompt').readOnly")
        print("capture-held-freeze",flush=True);assert sys.stdin.readline().strip()=="capture-issued"
        page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().uiControl.pending===3")
        work=page.evaluate("()=>PkmWebviewApi.presentationLocalWork()")
        assert work["supported"] and work["pending"]>=3 and work["uiControl"]=={"pending":3,"phase":"settling","ready":False},work
        assert snapshot()==before
        assert page.evaluate("""()=>{try{PkmWebviewApi.postMessage({type:'resume-probe'});return false;}
          catch(error){return error.code==='PKM_UI_INPUT_FROZEN';}}""")
        print("held-freeze-ack",flush=True);assert sys.stdin.readline().strip()=="release"
        page.evaluate("()=>{window.holdFreezeAck=false;window.heldFreezeAcks.splice(0).forEach(release=>release())}")
        assert sys.stdin.readline().strip()=="captured"
        page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0")
        assert snapshot()==before
        page.evaluate("()=>{window.holdResumeAck=true;window.holdRetirementAck=true}")
        print("resume",flush=True);assert sys.stdin.readline().strip()=="resumed"
        page.wait_for_function("()=>window.heldResumeAcks.length===1")
        def assert_retiring():
            work=page.evaluate("()=>PkmWebviewApi.presentationLocalWork()")
            assert work["supported"] and work["pending"]>=2 and work["uiControl"]=={"pending":2,"phase":"retiring","ready":False}, work
            assert not page.evaluate("()=>document.querySelector('#prompt').readOnly")
            assert page.evaluate("""()=>{try{PkmWebviewApi.postMessage({type:'resume-probe'});return false;}
              catch(error){return error.code==='PKM_UI_INPUT_FROZEN';}}"""), "fenced sends must not be queued"
        assert_retiring()
        print("held-resume-ack",flush=True);assert sys.stdin.readline().strip()=="release"
        page.evaluate("()=>{window.holdResumeAck=false;window.heldResumeAcks.splice(0).forEach(release=>release())}")
        page.wait_for_function("()=>window.heldRetirementAcks.length===1")
        assert_retiring()
        print("held-retirement-ack",flush=True);assert sys.stdin.readline().strip()=="release"
        page.evaluate("()=>{window.holdRetirementAck=false;window.heldRetirementAcks.splice(0).forEach(release=>release())}")
        page.wait_for_function("()=>{const w=PkmWebviewApi.presentationLocalWork();return w.supported&&w.pending===0&&w.uiControl.ready&&w.uiControl.phase==='ready'}")
        page.evaluate("()=>PkmWebviewApi.postMessage({type:'resume-probe'})")
        print("retired",flush=True);assert sys.stdin.readline().strip()=="once"
        after=snapshot()
        assert all(after[k]==before[k] for k in ["draft","start","end","direction","focus","paused"])
        assert all(abs(after[k]-before[k])<=1 for k in ["top","height","extent"])
        assert not page.evaluate("()=>document.querySelector('#prompt').readOnly")
        print("refreeze",flush=True);assert sys.stdin.readline().strip()=="frozen"
        page.wait_for_function("()=>{const w=PkmWebviewApi.presentationLocalWork();return w.supported&&w.pending===0&&w.uiControl.phase==='frozen'}")
        width,height=page.viewport_size["width"],page.viewport_size["height"]
        observed=page.evaluate("()=>window.resizeObserved||0")
        page.evaluate("()=>window.addEventListener('resize',()=>{window.resizeObserved=(window.resizeObserved||0)+1;},{once:true})")
        page.set_viewport_size({"width":width+1,"height":height})
        page.wait_for_function("(before)=>(window.resizeObserved||0)>before",arg=observed)
        print("changed-layout",flush=True);assert sys.stdin.readline().strip()=="refused-capture"
        page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0")
        assert snapshot()==before and page.evaluate("()=>document.querySelector('#prompt').readOnly")
        print("recover-resume",flush=True);assert sys.stdin.readline().strip()=="resumed"
        page.wait_for_function("()=>{const w=PkmWebviewApi.presentationLocalWork();return w.supported&&w.pending===0&&w.uiControl.ready&&w.uiControl.phase==='ready'}")
        assert snapshot()==before
        page.evaluate("()=>{void PkmWebviewApi.postMessage({type:'held'});}")
        try:page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending>0")
        except TimeoutError:
            print(page.evaluate("()=>({transport:PkmWebviewApi.presentationLocalWork(),health:PkmHostHealth.unavailable,warning:document.querySelector('#pkm-host-warning')?.textContent})"),flush=True);raise
        print("held-command",flush=True);assert sys.stdin.readline().strip()=="refused"
        page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0")
        page.evaluate("""()=>{const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='),c=>c.charCodeAt(0));
          const transfer=new DataTransfer();transfer.items.add(new File([bytes],'pasted.png',{type:'image/png'}));
          document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));}""")
        page.wait_for_function("()=>window.readers.length===1")
        print("held-paste",flush=True);assert sys.stdin.readline().strip()=="refused"
        page.evaluate("()=>window.readers.splice(0).forEach(release=>release())")
        page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0")
        cdp=context.new_cdp_session(page)
        cdp.send("Input.imeSetComposition",{"text":"候","selectionStart":1,"selectionEnd":1})
        assert "候" in page.locator("#prompt").input_value()
        print("held-composition",flush=True);assert sys.stdin.readline().strip()=="refused"
        cdp.send("Input.insertText",{"text":"候"})
        page.evaluate("()=>{const p=document.querySelector('#prompt');p.value='x'.repeat(16001);p.dispatchEvent(new InputEvent('input',{bubbles:true}));}")
        print("oversize",flush=True);assert sys.stdin.readline().strip()=="refused"
        assert not page.evaluate("()=>document.querySelector('#prompt').readOnly")
        assert len(page.locator("#prompt").input_value())==16001
        page.locator("#prompt").fill("Private draft 🙂")
        page.evaluate("()=>{window.holdObserver=true;}")
        print("hold-render",flush=True);assert sys.stdin.readline().strip()=="rendering"
        page.wait_for_function("()=>window.observations.length>0")
        print("held-render",flush=True);assert sys.stdin.readline().strip()=="refused"
        page.evaluate("()=>{window.holdObserver=false;window.observations.splice(0).forEach(release=>release());}")
        print("done",flush=True)
    finally:browser.close()
`], { env: { ...process.env, TMPDIR: f.root, TEMP: f.root, TMP: f.root }, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => { if (python.exitCode === null) { python.stdin.end(); python.kill("SIGTERM"); } });
  let output = "", errors = "", handling = Promise.resolve(), originalBusiness, captureWhileFrozen, captureCompleted = false;
  python.stdin.write(JSON.stringify({ cookie, origin: f.origin }) + "\n");
  python.stderr.on("data", data => { errors += data; });
  python.stdout.on("data", data => {
    output += data;
    handling = handling.then(async () => {
      const line = data.toString().trim();
      if (line === "prepared") {
        originalBusiness = business;
        assert.equal((await binding.requestUiState("freeze")).outcome, "completed");
        python.stdin.write("frozen\n");
      } else if (line === "capture-held-freeze") {
        captureWhileFrozen = binding.requestUiState("capture").then(result => {
          captureCompleted = true; return { result };
        }, error => { captureCompleted = true; return { error }; });
        python.stdin.write("capture-issued\n");
      } else if (line === "held-freeze-ack") {
        assert.equal(captureCompleted, false);
        assert.equal(frame.snapshot().uiStatePhase, "pending");
        assert.equal(business, originalBusiness);
        python.stdin.write("release\n");
        const outcome = await captureWhileFrozen;
        assert.ifError(outcome.error);
        const { result } = outcome;
        assert.equal(result.outcome, "completed"); assert.match(result.captureId, /^[a-f0-9]{64}$/);
        assert.equal(JSON.stringify(frame.snapshot()).includes("Private draft"), false);
        python.stdin.write("captured\n");
      } else if (line === "resume") {
        assert.equal((await binding.requestUiState("resume")).outcome, "completed");
        assert.equal(business, originalBusiness, "Frozen commands were never sent or replayed.");
        python.stdin.write("resumed\n");
      } else if (line === "held-resume-ack" || line === "held-retirement-ack") {
        assert.equal(frame.snapshot().uiStatePhase, line === "held-resume-ack" ? "pending" : "active");
        assert.equal(resumeProbes, 0, "Neither held boundary admits or queues business.");
        python.stdin.write("release\n");
      } else if (line === "retired") {
        assert.equal(resumeProbes, 1, "Only the post-retirement authorized command ran, exactly once.");
        python.stdin.write("once\n");
      } else if (line === "refreeze") {
        assert.equal((await binding.requestUiState("freeze")).outcome, "completed");
        python.stdin.write("frozen\n");
      } else if (line === "changed-layout") {
        assert.equal((await binding.requestUiState("capture")).outcome, "refused");
        python.stdin.write("refused-capture\n");
      } else if (line === "recover-resume") {
        assert.equal((await binding.requestUiState("resume")).outcome, "completed");
        python.stdin.write("resumed\n");
      } else if (["held-command", "held-paste", "held-composition", "oversize", "held-render"].includes(line)) {
        assert.equal((await binding.requestUiState("freeze")).outcome, "refused", line);
        if (line === "held-command") releaseCommand();
        python.stdin.write("refused\n");
      } else if (line === "hold-render") {
        binding.postMessage({ ...initial, chat: { ...initial.chat, messages: [{ ...initial.chat.messages[0], content: "Held real render callback" }] } });
        python.stdin.write("rendering\n");
      }
    }).catch(error => { failure = error; python.stdin.end(); releaseCommand(); });
  });
  const code = await new Promise((resolve, reject) => { python.once("error", reject); python.once("close", resolve); });
  await handling;
  if (failure) throw failure;
  assert.equal(code, 0, `${output}\n${errors}\n${JSON.stringify(frame.snapshot())}`);
  assert.equal(resumeProbes, 1);
  assert.match(output, /prepared[\s\S]*capture[\s\S]*resume[\s\S]*held-command[\s\S]*held-paste[\s\S]*oversize[\s\S]*held-render[\s\S]*done/);
});

test("Chromium reserved input recovery preserves drafts while rejecting preparation, lost authority and late acknowledgments", { timeout: 90000 }, async t => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const { verifyChatRuntimePlugin } = require(path.join(dist, "chat/chat-runtime-plugin-loader"));
  const { renderChatPage } = require(path.join(dist, "host/chat-renderer"));
  const { spawn } = require("node:child_process");
  const verified = verifyChatRuntimePlugin(fs.realpathSync(path.join(dist, "chat-runtime-plugin")));
  const assets = path.join(dist, "webview"), uiRoot = verified.identity.uiRoot;
  for (const mode of ["rejected", "authority-loss", "delivery-uncertain", "lost-ack", "late-control",
    "bad-resume-ack", "bad-retirement-ack"]) await t.test(mode, { timeout: 22000 }, async t => {
    let frame, journal, binding, issued, releaseLate, lateResult, ownerCurrent = true, sends = 0;
    const initial = { type: "state", busy: false, chats: [], tools: [], toolGroups: [], history: { start: 0, total: 1 },
      chat: { id: "recovery-chat", title: "Recovery", context: [], includeHistory: true, permissionMode: "allow-all", permissionGrants: [],
        messages: [{ id: "reply", role: "assistant", content: "Unchanged canonical reading\n\n"
          + Array.from({ length: 20 }, (_, i) => `Paragraph ${i}: actual retained reading position. `.repeat(8)).join("\n\n"),
          createdAt: new Date().toISOString() }] },
      settings: { provider: "vscode", contextWindow: 8192, maxOutputTokens: 1024, activityCreditLimitDefault: 200,
        selectedProfile: { id: "fixture", label: "Fixture", status: "active", contextWindow: 8192, maxOutputTokens: 1024 } } };
    const f = await fixture(t, async (_surface, value) => {
      binding = value;
      return { html: renderChatPage({ assets, pluginUi: uiRoot, restoreNavigation: true,
        template: verified.bytes.get("ui/api-chat.html"), cspSource: "'self'",
        resource: filename => value.resource(filename, [uiRoot, assets]) }),
        async dispatch(message) {
          if (message.type === "ready") binding.postMessage(initial);
          if (message.type === "hostHealth") binding.postMessage({ type: "hostHealth", id: message.id });
          if (message.type === "send") sends++;
        }, dispose() {} };
    }, { assets, createFrameSession() {
      journal = new PluginLifecycleJournal(fs.realpathSync(f.root));
      const gate = new PluginLifecycleGate(() => true, journal);
      frame = new PresentationFrame({ owner: "recovery-owner", generation: verified.identity.digest, revision: 1 },
        { uiState: true, uiInputRecovery: true, applicationKinds: ["state", "delta"],
          stateReplacement: true, textCoverage: true, terminalText: true, hostDialogs: "browser",
          assertCurrent() { if (!ownerCurrent) throw new Error("Owner authority lost."); verified.assertCurrent(); },
          enroll: kind => gate.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
      const request = frame.requestUiState.bind(frame), receipt = frame.receipt.bind(frame);
      frame.requestUiState = (operation, deliver) => request(operation, value => {
        if (operation === "freeze") issued = value;
        if (operation === "resume" && mode === "late-control") releaseLate = () => deliver(value);
        else deliver(value);
      });
      frame.receipt = value => {
        if (value.operation === "ui-state-result" && issued && value.sequence === issued.sequence) {
          if (mode === "rejected") binding.postMessage({ ...initial, authoritativeRevision: 2 });
          if (mode === "authority-loss") ownerCurrent = false;
          if (mode === "delivery-uncertain") receipt({ ...frame.identity, operation: "delivery-uncertain",
            sequence: issued.sequence, hash: issued.hash });
        }
        return receipt(value);
      };
      return frame;
    } });
    const cookie = await f.signIn();
    const python = spawn("python3", ["-c", `
import json,sys
from playwright.sync_api import sync_playwright,TimeoutError
data=json.loads(sys.stdin.readline())
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    try:
        context=browser.new_context()
        name,value=data["cookie"].split("=",1)
        context.add_cookies([{"name":name,"value":value,"url":data["origin"]}])
        page=context.new_page();page.set_default_timeout(14000)
        page.add_init_script("""sessionStorage.setItem('pkm:'+location.origin+':'+location.pathname.replace('/pkm/view/','/pkm/')+':view-state',
          JSON.stringify({screen:'chat',selectedChatId:'recovery-chat'}));
          const fetch=window.fetch.bind(window);window.heldUiAcks=[];
          window.fetch=async(url,options)=>{const response=await fetch(url,options);
            const operation=options?.body&&JSON.parse(options.body).operation;
            if(window.badAck==='bad-resume-ack'&&operation==='ui-state-result'){
              const value=await response.clone().json();
              if(value.operation==='resume')return new Response(JSON.stringify({...value,operation:'capture'}),{status:200});
            }
            if(window.badAck==='bad-retirement-ack'&&operation==='ui-recovery-retired'){
              const value=await response.clone().json();
              return new Response(JSON.stringify({...value,kind:'ui-input-recovery-observed-not-reconciled'}),{status:200});
            }
            if(window.holdUiAck&&options?.body&&JSON.parse(options.body).operation==='ui-state-result')
              return await new Promise(resolve=>window.heldUiAcks.push(()=>resolve(response)));
            return response;};""")
        page.goto(data["origin"]+"/pkm/view/chat/receipts")
        try:page.wait_for_load_state("networkidle",timeout=1000)
        except TimeoutError:page.wait_for_function("()=>Boolean(PkmWebviewApi)")
        page.wait_for_function("()=>document.querySelector('#messages')?.textContent.includes('Unchanged canonical reading')")
        page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().supported&&PkmWebviewApi.presentationLocalWork().pending===0")
        page.locator("#prompt").press_sequentially("Private recovery draft 🙂")
        page.locator("#messages").hover();page.mouse.wheel(0,-300)
        page.wait_for_function("()=>{const m=document.querySelector('#messages');return m.scrollTop<m.scrollHeight-m.clientHeight-10}")
        page.locator("#prompt").click()
        page.evaluate("()=>document.querySelector('#prompt').setSelectionRange(2,8,'backward')")
        def sample():
            return page.evaluate("""()=>{const p=document.querySelector('#prompt'),m=document.querySelector('#messages');
              return {draft:p.value,start:p.selectionStart,end:p.selectionEnd,direction:p.selectionDirection,
                focus:document.activeElement===p,top:m.scrollTop,height:m.clientHeight,extent:m.scrollHeight,text:m.textContent};}""")
        before=sample()
        if data["mode"]=="lost-ack":page.evaluate("()=>window.holdUiAck=true")
        print("prepare",flush=True);assert sys.stdin.readline().strip()=="issued"
        if data["mode"] in ["bad-resume-ack","bad-retirement-ack"]:
            page.wait_for_function("()=>{const w=PkmWebviewApi.presentationLocalWork();return w.supported&&w.pending===0&&w.uiControl.phase==='frozen'}")
            page.evaluate("(mode)=>window.badAck=mode",data["mode"])
            print("resume",flush=True);assert sys.stdin.readline().strip()=="issued"
        if data["mode"] in ["lost-ack","late-control"]:
            page.wait_for_function("()=>document.querySelector('#prompt').readOnly")
            assert sample()==before
            print("delivered",flush=True);assert sys.stdin.readline().strip()=="continue"
            if data["mode"]=="late-control":
                page.evaluate("""()=>{const p=document.querySelector('#prompt');p.value='Changed local draft';
                  p.setSelectionRange(1,4,'backward');p.disabled=true;p.readOnly=true;
                  document.querySelector('#messages').scrollTop-=20;}""")
                before=sample()
        page.wait_for_function("()=>document.querySelector('#error').textContent.includes('Input recovered locally')")
        if data["mode"] in ["bad-resume-ack","bad-retirement-ack"]:
            page.wait_for_function("()=>{const w=PkmWebviewApi.presentationLocalWork();return !w.supported&&w.pending===0&&w.uiControl.pending===0&&w.uiControl.phase==='unknown'&&!w.uiControl.ready}")
        after=sample()
        assert all(after[k]==before[k] for k in ["draft","start","end","direction","focus","text"]), [k for k in ["draft","start","end","direction","focus","text"] if after[k]!=before[k]]
        assert all(abs(after[k]-before[k])<=1 for k in ["top","height","extent"]), [(k,after[k]-before[k]) for k in ["top","height","extent"] if abs(after[k]-before[k])>1]
        print("recovered",flush=True);assert sys.stdin.readline().strip()=="late"
        page.evaluate("()=>{window.holdUiAck=false;window.heldUiAcks.splice(0).forEach(release=>release());}")
        page.wait_for_function("()=>document.querySelector('#error').textContent.includes('Input recovered locally')")
        page.wait_for_function("()=>{const c=PkmWebviewApi.presentationLocalWork().uiControl;return c.pending===0&&c.phase==='unknown'&&!c.ready}")
        assert page.evaluate("()=>document.querySelector('#prompt').readOnly")==(data["mode"]=="late-control")
        if data["mode"]=="late-control":
            assert page.evaluate("()=>document.querySelector('#prompt').disabled")
            page.evaluate("()=>{document.querySelector('#prompt').disabled=false;document.querySelector('#prompt').readOnly=false;}")
        assert page.evaluate("""()=>{try{PkmWebviewApi.postMessage({type:'send',text:'must stay fenced'});return false;}catch{return true;}}""")
        page.locator("#prompt").press("End");page.locator("#prompt").press("x")
        assert page.locator("#prompt").input_value()!=before["draft"]
        page.get_by_role("button",name="Send",exact=True).click(force=True)
        assert page.locator("#prompt").input_value()!= ""
        print("usable",flush=True)
    finally:browser.close()
`], { env: { ...process.env, TMPDIR: f.root, TEMP: f.root, TMP: f.root }, stdio: ["pipe", "pipe", "pipe"] });
    t.after(() => { if (python.exitCode === null) { python.stdin.end(); python.kill("SIGTERM"); } });
    let output = "", errors = "", failure, handling = Promise.resolve(), freezing;
    python.stdin.write(JSON.stringify({ cookie, origin: f.origin, mode }) + "\n");
    python.stderr.on("data", data => { errors += data; });
    python.stdout.on("data", data => {
      output += data;
      for (const line of data.toString().trim().split("\n")) handling = handling.then(async () => {
        if (line === "prepare") {
          freezing = binding.requestUiState("freeze"); void freezing.catch(() => {});
          python.stdin.write("issued\n");
        } else if (line === "resume") {
          assert.equal((await freezing).outcome, "completed");
          lateResult = binding.requestUiState("resume"); void lateResult.catch(() => {});
          python.stdin.write("issued\n");
        } else if (line === "delivered") {
          assert.equal((await freezing).outcome, "completed");
          if (mode === "late-control") { lateResult = binding.requestUiState("resume"); void lateResult.catch(() => {}); }
          assert.throws(() => frame.assertSettled(), /pending|uncertain/);
          python.stdin.write("continue\n");
        } else if (line === "recovered") {
          if (mode === "late-control") releaseLate();
          if (mode === "bad-retirement-ack")
            assert.equal(frame.snapshot().uiStatePhase, "active", "Owner processing alone does not establish renderer retirement.");
          else assert.throws(() => frame.assertSettled(), /pending|uncertain|authority/);
          python.stdin.write("late\n");
        }
      }).catch(error => { failure = error; python.stdin.end(); });
    });
    const code = await new Promise((resolve, reject) => { python.once("error", reject); python.once("close", resolve); });
    await handling;
    if (failure) throw failure;
    assert.equal(code, 0, `${mode}: ${output}\n${errors}`);
    assert.match(output, /recovered[\s\S]*usable/); assert.equal(sends, 0);
    if (lateResult) assert.equal((await lateResult).kind, mode === "late-control"
      ? "ui-only-control-uncertain" : "ui-only-control-settled-not-task-completed");
    frame.close();
    if (!mode.startsWith("bad-")) assert.equal(new PluginLifecycleJournal(fs.realpathSync(f.root)).hasUncertainty(), true,
      "Input usability recovery never reconciles the original unknown/pending control or recovery ledger.");
  });
});

test("resource delivery uses verified captured bytes rather than reopening changed generation files", async t => {
  const f = await fixture(t, undefined, { assertResource(filename) {
    fs.writeFileSync(filename, "unchecked replacement bytes");
    return Buffer.from("independently verified bytes");
  } });
  const cookie = await f.signIn();
  await f.page(cookie);
  const response = await fetch(f.resource(), { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "independently verified bytes");
  assert.equal(fs.readFileSync(path.join(f.root, "fixture.css"), "utf8"), "unchecked replacement bytes");
});

test("browser 202 acknowledges admission, not completion of an already admitted command", { timeout: 15_000 }, async t => {
  let settle, applied = 0, admitted = 0;
  const completion = new Promise(resolve => { settle = resolve; });
  t.after(() => settle());
  const f = await fixture(t, async () => ({
    html: "<!doctype html><html><head></head><body>Unnegotiated frame</body></html>",
    async dispatch() { admitted++; await completion; applied++; },
    dispose() {},
  }));
  const cookie = await f.signIn(), view = await f.page(cookie, "chat");
  const response = await f.post(cookie, view, { type: "new", commandId: "admitted-once" });
  assert.equal(response.status, 202);
  assert.equal((await response.json()).accepted, true);
  assert.equal(admitted, 1);
  assert.equal(applied, 0, "The controller still holds the admitted command after its HTTP acknowledgement.");
  settle();
  await new Promise(setImmediate);
  assert.equal(applied, 1, "Admitted work settles once, without dropping or replaying it.");
});

test("negotiated HTTP frames produce handler receipts and authenticated contiguous application barriers during business fencing", { timeout: 15_000 }, async t => {
  const { PresentationFrame } = require(path.join(process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist"), "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist"), "runtime/plugin-lifecycle"));
  let f, fenced = false, valid = true, binding, release, handled = 0;
  const completion = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  let journal, lifecycle;
  f = await fixture(t, async (_surface, value) => {
    binding = value;
    return { html: "<html><head></head><body>Old UI remains usable</body></html>",
      async dispatch(message) { if (message.hold) await completion; handled++; }, dispose() {} };
  }, { assertCurrent() { if (!valid || fenced) throw Error("Business admission fenced."); },
    assertReceiptAuthority() { if (!valid) throw Error("Owner authority revoked."); },
    createFrameSession() {
      journal ||= new PluginLifecycleJournal(fs.realpathSync(f.root));
      lifecycle ||= new PluginLifecycleGate(() => valid, journal);
      return new PresentationFrame({ owner: "http-fixture-owner", generation: "verified-fixture-generation", revision: 7 },
        { assertCurrent() { if (!valid) throw Error("Owner authority revoked."); },
          enroll: kind => lifecycle.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
    } });
  const cookie = await f.signIn(), view = await f.page(cookie, "chat/receipts");
  const identity = JSON.parse(Buffer.from(/name="pkm-presentation-frame" content="([^"]+)"/.exec(view.html)[1], "base64"));
  const receipt = (value, selected = view, selectedCookie = cookie) => f.request(`/pkm/client/${selected.id}/receipt`, {
    method: "POST", headers: { Cookie: selectedCookie, Origin: f.origin, "X-PKM-CSRF": selected.csrf, "Content-Type": "application/json" },
    body: JSON.stringify(value) });
  assert.equal((await f.post(cookie, view, { type: "old-ui-ready" })).status, 202);
  await new Promise(setImmediate);
  assert.equal(handled, 1, "Unnegotiated ABI-v1 UI does not need a new method or envelope.");
  assert.equal((await receipt({ ...identity, operation: "hello" })).status, 200);
  const stream = await events(f, cookie, view); t.after(() => stream.close());
  const admission = await f.post(cookie, view, { ...identity, sequence: 1, message: { hold: true, type: "controlled" } });
  assert.equal(admission.status, 202);
  assert.equal((await admission.json()).kind, "command-admitted-not-handler-settled");
  let status = await (await receipt({ ...identity, operation: "barrier" })).json();
  assert.equal(status.admitted, 1); assert.equal(status.settledThrough, 0); assert.equal(status.ready, false);
  assert.equal((await f.post(cookie, view, { ...identity, sequence: 1, message: { type: "duplicate" } })).status, 400);
  assert.equal((await f.post(cookie, view, { ...identity, sequence: 3, message: { type: "gap" } })).status, 400);
  binding.postMessage({ type: "modelPickerClosed" });
  binding.postMessage({ type: "modelPickerClosed" });
  const first = await stream.next(), second = await stream.next();
  assert.equal(first.kind, "publication"); assert.equal(second.sequence, 2);
  const foreign = await f.page(cookie, "chat/receipts");
  const foreignIdentity = JSON.parse(Buffer.from(/name="pkm-presentation-frame" content="([^"]+)"/.exec(foreign.html)[1], "base64"));
  assert.equal((await receipt({ ...foreignIdentity, operation: "barrier" })).status, 400);
  fenced = true;
  assert.equal((await f.post(cookie, view, { ...identity, sequence: 2, message: { type: "denied" } })).status, 400);
  assert.equal((await receipt({ ...identity, operation: "applied", sequence: second.sequence, hash: second.hash })).status, 200);
  status = await (await receipt({ ...identity, operation: "barrier" })).json();
  assert.equal(status.appliedThrough, 0, "Out-of-order application cannot manufacture a contiguous barrier.");
  assert.equal((await receipt({ ...identity, operation: "applied", sequence: 2, hash: second.hash })).status, 400);
  for (const changed of [{ frame: "foreign" }, { nonce: "foreign" }, { owner: "foreign" },
    { generation: "foreign" }, { revision: 6 }, { appliedThrough: 2 }, { operation: "dispatch", message: {} }])
    assert.equal((await receipt({ ...identity, operation: "barrier", ...changed })).status, 400);
  const otherCookie = await f.signIn().catch(() => undefined);
  assert.equal(otherCookie, undefined, "Business fencing does not reopen sign-in.");
  assert.equal((await receipt({ ...identity, operation: "applied", sequence: first.sequence, hash: first.hash })).status, 200);
  release();
  const settled = await stream.next();
  assert.equal(settled.kind, "handler-settled-not-task-completed"); assert.equal(settled.sequence, 1);
  status = await (await receipt({ ...identity, operation: "barrier" })).json();
  assert.equal(status.settledThrough, 1); assert.equal(status.appliedThrough, 2); assert.equal(status.ready, true);
  assert.equal(handled, 2);
  valid = false;
  assert.equal((await receipt({ ...identity, operation: "barrier" })).status, 400);
  valid = true; fenced = false;
});

test("owner-issued HTTP state replacement preserves applied audit and cannot erase deltas, commands, host effects or uncertainty", async t => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame, stateReplacementProtocol } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  let binding, frame, journal, lifecycle, fenced = false, release;
  const held = new Promise(resolve => { release = resolve; }); t.after(release);
  const f = await fixture(t, async (_surface, value) => {
    binding = value;
    return { html: "<html><head></head><body>Projection producer</body></html>",
      async dispatch() { await held; }, dispose() {} };
  }, { assertCurrent() { if (fenced) throw Error("Business fenced."); }, assertReceiptAuthority() {},
    createFrameSession() {
      journal ||= new PluginLifecycleJournal(fs.realpathSync(f.root));
      lifecycle ||= new PluginLifecycleGate(() => true, journal);
      frame = new PresentationFrame({ owner: "projection-owner", generation: "verified-producer", revision: 1 },
        { assertCurrent() {}, enroll: kind => lifecycle.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty(),
          applicationKinds: ["state", "delta"], stateReplacement: true });
      return frame;
    } });
  const cookie = await f.signIn(), view = await f.page(cookie, "chat/receipts");
  const identity = frame.identity;
  const receipt = value => f.request(`/pkm/client/${view.id}/receipt`, {
    method: "POST", headers: { Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json" },
    body: JSON.stringify(value) });
  const barrier = async () => (await receipt({ ...identity, operation: "barrier" })).json();
  assert.equal((await receipt({ ...identity, operation: "hello", replacementProtocol: stateReplacementProtocol })).status, 200);
  const stream = await events(f, cookie, view); t.after(() => stream.close());
  assert.equal((await f.post(cookie, view, { ...identity, sequence: 1, message: { type: "held-command" } })).status, 202);
  const state = content => ({ type: "state", chat: { id: "chat", messages: [{ id: "message", content }] },
    history: { start: 0, total: 1 }, settings: {}, library: {}, chats: [] });
  binding.postFullState(state("old"), { id: "validated-business-producer:chat", revision: 1 });
  const old = await stream.next();
  assert.throws(() => binding.postFullState({ ...state("partial"), history: { start: 1, total: 2 } },
    { id: old.projection.id, revision: 2 }), /complete authoritative/);
  assert.throws(() => binding.postFullState(state("stale"), { id: old.projection.id, revision: 1 }), /stale or out of order/);
  binding.postFullState(state("latest"), { id: old.projection.id, revision: 2 });
  const latest = await stream.next(), relation = latest.replacement.id;
  const replace = changes => receipt({ ...identity, operation: "replaced", relation, ...changes });
  assert.equal((await replace()).status, 400, "Neither proof has arrived.");
  assert.equal((await receipt({ ...identity, operation: "unsupported", sequence: old.sequence, hash: old.hash })).status, 200);
  assert.equal((await replace()).status, 400, "Old settlement alone does not prove replacement application.");
  assert.equal((await receipt({ ...identity, operation: "applied", sequence: latest.sequence, hash: old.hash })).status, 400);
  assert.equal((await receipt({ ...identity, operation: "applied", sequence: latest.sequence, hash: latest.hash })).status, 200);
  assert.equal((await replace()).status, 400, "Unsupported is not proof that old finite callbacks settled safely.");
  assert.equal((await receipt({ ...identity, operation: "projection-settled", sequence: old.sequence, hash: old.hash })).status, 200);
  for (const changed of [{ relation: "0".repeat(64) }, { frame: "foreign" }, { revision: 0 },
    { projectionRevision: 2 }, { hashes: [old.hash] }, { resolvedThrough: 2 }])
    assert.equal((await replace(changed)).status, 400);
  fenced = true;
  assert.equal((await f.post(cookie, view, { ...identity, sequence: 2, message: { type: "forbidden" } })).status, 400);
  assert.equal((await replace()).status, 200, "Authenticated receipt settlement remains available while business is fenced.");
  let status = await barrier();
  assert.equal(status.appliedThrough, 0); assert.equal(status.resolvedThrough, 2);
  assert.deepEqual(status.unsupported, [1]); assert.deepEqual(status.resolvedByReplacement, [{ sequence: 1, replacement: 2 }]);
  assert.equal(status.ready, false, "The held command is not replaceable.");
  assert.equal((await replace()).status, 400);
  release(); await stream.next();
  assert.equal((await barrier()).ready, true);
  fenced = false;
  binding.postMessage({ type: "delta", text: "nonreplaceable" }); await stream.next();
  binding.reload(); await stream.next();
  binding.postMessage(state("unproven type-state")); const unproven = await stream.next();
  assert.equal(unproven.projection, undefined);
  binding.postFullState(state("another authoritative snapshot"), { id: old.projection.id, revision: 3 });
  const third = await stream.next();
  assert.equal(third.replacement, undefined, "A full state cannot issue replacement authority for deltas, host effects or unproven states.");
  assert.equal((await receipt({ ...identity, operation: "applied", sequence: third.sequence, hash: third.hash })).status, 200);
  status = await barrier(); assert.equal(status.resolvedThrough, 2); assert.equal(status.ready, false);
  assert.equal((await receipt({ ...identity, operation: "delivery-uncertain", sequence: unproven.sequence, hash: unproven.hash })).status, 200);
  assert.equal((await replace()).status, 400);
  await f.request(`/pkm/client/${view.id}/close`, { method: "POST", headers: {
    Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json" }, body: "{}" });
  assert.equal((await replace()).status, 404);
  assert.equal(new PluginLifecycleJournal(fs.realpathSync(f.root)).hasUncertainty(), true);
});

test("canonical HTTP text coverage verifies UTF-16 cursor chains and cannot cover rewrites, metadata, generic deltas or host effects", async t => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame, stateReplacementProtocol } = require(path.join(dist, "runtime/presentation-frame"));
  const { CanonicalTextProjection, textCoverageProtocol, textHash } = require(path.join(dist, "chat/chat-text-projection"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  let binding, frame, journal, gate;
  const f = await fixture(t, async (_surface, value) => {
    binding = value; return { html: "<html><head></head><body>Canonical text</body></html>", async dispatch() {}, dispose() {} };
  }, { createFrameSession() {
    journal ||= new PluginLifecycleJournal(fs.realpathSync(f.root)); gate ||= new PluginLifecycleGate(() => true, journal);
    frame = new PresentationFrame({ owner: "text-owner", generation: "pinned-text-producer", revision: 1 },
      { assertCurrent() {}, stateReplacement: true, textCoverage: true, applicationKinds: ["state", "delta"],
        enroll: kind => gate.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
    return frame;
  } });
  const cookie = await f.signIn(), view = await f.page(cookie, "chat/receipts"), identity = frame.identity;
  const receipt = value => f.request(`/pkm/client/${view.id}/receipt`, { method: "POST",
    headers: { Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json" }, body: JSON.stringify(value) });
  await receipt({ ...identity, operation: "hello", replacementProtocol: stateReplacementProtocol, textProtocol: textCoverageProtocol });
  const stream = await events(f, cookie, view); t.after(() => stream.close());
  const tracker = new CanonicalTextProjection("canonical-owner"), message = {
    id: "reply", role: "assistant", content: "Hi", progress: { attemptId: "attempt" } };
  const send = chunk => {
    const proof = tracker.append("chat", "attempt", message, 0, chunk);
    binding.postTextAppend({ type: "delta", chatId: "chat", id: "reply", text: chunk }, proof.cursor, proof.prefix);
    return proof;
  };
  const firstProof = send("\ud83d"), first = await stream.next();
  assert.equal(firstProof.cursor.end, 3);
  assert.equal(firstProof.cursor.after, textHash("Hi\ud83d"), "No replacement-character normalization at a surrogate boundary.");
  for (const change of [{ end: 99 }, { before: "0".repeat(64) }, { after: "0".repeat(64) },
    { identity: { ...firstProof.cursor.identity, attempt: "other" } },
    { identity: { ...firstProof.cursor.identity, section: "other" } },
    { identity: { ...firstProof.cursor.identity, message: "other" } }])
    assert.throws(() => binding.postTextAppend({ type: "delta", chatId: "chat", id: "reply", text: "\ud83d" },
      { ...firstProof.cursor, ...change }, firstProof.prefix), /invalid|stale|continuity/);
  send("\ude42"); const second = await stream.next();
  const state = () => ({ type: "state", chat: { id: "chat", messages: [structuredClone(message)] },
    history: { start: 0, total: 1 }, settings: {}, library: {}, chats: [] });
  binding.postFullState(state(), { id: "projection", revision: 1 }, tracker.inline("chat", [message]));
  const latest = await stream.next();
  assert.equal(latest.message.chat.messages[0].content, "Hi🙂");
  assert.deepEqual(latest.replacement.text.map(item => item.sequence), [1, 2]);
  const replace = { ...identity, operation: "replaced", relation: latest.replacement.id };
  assert.equal((await receipt(replace)).status, 400);
  for (const old of [first, second]) {
    await receipt({ ...identity, operation: "unsupported", sequence: old.sequence, hash: old.hash });
    await receipt({ ...identity, operation: "projection-settled", sequence: old.sequence, hash: old.hash });
  }
  assert.equal((await receipt(replace)).status, 400);
  await receipt({ ...identity, operation: "applied", sequence: latest.sequence, hash: latest.hash });
  assert.equal((await receipt(replace)).status, 200);
  let status = await (await receipt({ ...identity, operation: "barrier" })).json();
  assert.equal(status.appliedThrough, 0); assert.equal(status.resolvedThrough, 3); assert.equal(status.ready, true);
  send(" text"); const pending = await stream.next();
  const stableCoverage = tracker.inline("chat", [message]);
  assert.equal(stableCoverage.length, 1);
  message.publicOutputSegments = [{ round: 0, start: 0, end: 2 }, { round: 1, start: 2, end: message.content.length }];
  assert.deepEqual(tracker.inline("chat", [message]), [], "Changing section/visibility projection invalidates coverage even when public bytes match.");
  delete message.publicOutputSegments;
  message.status = "changed-metadata";
  assert.deepEqual(tracker.inline("chat", [message]), []);
  binding.postFullState(state(), { id: "projection", revision: 2 }, []);
  const metadataState = await stream.next();
  assert.equal(metadataState.replacement, undefined);
  assert.equal((await receipt({ ...identity, operation: "projection-settled", sequence: pending.sequence, hash: pending.hash })).status, 400);
  message.content = "Rewritten text";
  assert.deepEqual(tracker.inline("chat", [message]), []);
  binding.postMessage({ type: "delta", chatId: "chat", id: "reply", text: "unproven" });
  const generic = await stream.next(); assert.equal(generic.textCursor, undefined);
  binding.reload(); await stream.next();
  assert.throws(() => binding.postFullState({ ...state(), history: { start: 1, total: 2 } }, { id: "projection", revision: 3 }), /complete authoritative/);
  assert.throws(() => binding.postFullState({ ...state(), chat: null }, { id: "projection", revision: 3 }), /complete authoritative/);
  await receipt({ ...identity, operation: "delivery-uncertain", sequence: pending.sequence, hash: pending.hash });
  assert.equal((await receipt(replace)).status, 400);
  frame.close(); assert.equal(journal.hasUncertainty(), true);
});

test("owner HTTP terminal checkpoints require exact successful final bindings and retain historical application audit", async t => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { CanonicalTextProjection } = require(path.join(dist, "chat/chat-text-projection"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  let binding, frame, journal, gate;
  const f = await fixture(t, async (_surface, value) => {
    binding = value; return { html: "<html><head></head><body>Terminal text</body></html>", async dispatch() {}, dispose() {} };
  }, { createFrameSession() {
    journal ||= new PluginLifecycleJournal(fs.realpathSync(f.root)); gate ||= new PluginLifecycleGate(() => true, journal);
    frame = new PresentationFrame({ owner: "terminal-owner", generation: "pinned-terminal", revision: 1 },
      { assertCurrent() {}, stateReplacement: true, textCoverage: true, terminalText: true,
        applicationKinds: ["state", "delta"], enroll: kind => gate.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
    return frame;
  } });
  const cookie = await f.signIn(), view = await f.page(cookie, "chat/receipts"), identity = frame.identity;
  const receipt = value => f.request(`/pkm/client/${view.id}/receipt`, { method: "POST",
    headers: { Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json" }, body: JSON.stringify({ ...identity, ...value }) });
  await receipt({ operation: "hello", replacementProtocol: "pkm.presentation.state-replacement/v1",
    textProtocol: "pkm.presentation.text-coverage/v1", terminalProtocol: "pkm.presentation.terminal-text/v1" });
  const stream = await events(f, cookie, view); t.after(() => stream.close());
  const tracker = new CanonicalTextProjection("producer"), message = { id: "reply", role: "assistant", status: "streaming",
    content: "", progress: { attemptId: "attempt", status: "running", startedAt: 1 } };
  const proof = tracker.append("chat", "attempt", message, 0, "Final text 🙂");
  tracker.reserveTerminal(message);
  binding.postTextAppend({ type: "delta", chatId: "chat", id: "reply", text: message.content }, proof.cursor, proof.prefix);
  const delta = await stream.next();
  const state = () => ({ type: "state", chat: { id: "chat", messages: [structuredClone(message)] },
    history: { start: 0, total: 1 }, settings: {}, library: {}, chats: [] });
  binding.postFullState(state(), { id: "producer:chat", revision: 1 }, tracker.inline("chat", [message]));
  const before = await stream.next();
  tracker.prepareTerminal("chat", message);
  message.status = "complete"; message.progress.status = "complete"; message.progress.finishedAt = 9;
  message.elapsedMs = 8; message.creditUsage = { observed: true };
  tracker.captureTerminal(message);
  binding.postFullState(state(), { id: "producer:chat", revision: 2 }, []);
  const finalState = await stream.next(), seal = tracker.seal("chat", message);
  assert(seal);
  for (const changed of [{ hash: "0".repeat(64) }, { finalMetadata: "0".repeat(64) }, { end: 1 },
    { identity: { ...seal.identity, producer: "forged" } }, { identity: { ...seal.identity, attempt: "other" } },
    { identity: { ...seal.identity, policy: "ignored-metadata" } },
    { cursor: { ...seal.cursor, before: "0".repeat(64) } },
    { cursor: { ...seal.cursor, identity: { ...seal.identity, revision: seal.identity.revision + 1 } } },
    { source: { projection: { id: "forged", revision: 1 }, sequence: 1, hash: "0".repeat(64) } }])
    assert.throws(() => binding.sealTextCheckpoint({ ...seal, ...changed }), /checkpoint/);
  assert.equal((await receipt({ operation: "sealTextCheckpoint", seal })).status, 400, "Wire callers cannot issue terminal certificates.");
  binding.sealTextCheckpoint(seal);
  tracker.confirmTerminal(seal);
  binding.postFullState(state(), { id: "producer:chat", revision: 3 }, tracker.inline("chat", [message]));
  const fresh = await stream.next();
  assert(fresh.textCoverage[0].checkpoint.id);
  assert.deepEqual(fresh.textCoverage[0].checkpoint.source,
    { projection: finalState.projection, sequence: finalState.sequence, hash: finalState.hash });
  assert.notEqual(fresh.textCoverage[0].checkpoint.finalMetadata, proof.cursor.identity.metadata);
  assert.equal((await receipt({ operation: "replaced", relation: before.replacement.id })).status, 400);
  assert.equal((await receipt({ operation: "replaced", relation: fresh.replacement.id })).status, 400);
  for (const old of [delta, before, finalState]) {
    await receipt({ operation: "unsupported", sequence: old.sequence, hash: old.hash });
    await receipt({ operation: "projection-settled", sequence: old.sequence, hash: old.hash });
  }
  assert.equal((await receipt({ operation: "replaced", relation: fresh.replacement.id })).status, 400);
  await receipt({ operation: "applied", sequence: fresh.sequence, hash: fresh.hash });
  assert.equal((await receipt({ operation: "replaced", relation: fresh.replacement.id })).status, 200);
  const resolved = await (await receipt({ operation: "barrier" })).json();
  assert.equal(resolved.appliedThrough, 0); assert.equal(resolved.resolvedThrough, 4); assert.equal(resolved.ready, true);
  assert.deepEqual(resolved.unsupported, [1, 2, 3]);
  message.creditUsage = { unproven: true };
  assert.deepEqual(tracker.inline("chat", [message]), [], "Generic later metadata is not automatically certified.");
  assert.equal(tracker.append("chat", "attempt", message, 0, " late"), undefined);
  frame.close();
});

test("missing UI application receipts survive frame detach and restart in the existing lifecycle journal", async t => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  let f, binding, journal, lifecycle;
  const factory = () => new PresentationFrame({ owner: "durable-owner", generation: "reviewed-generation", revision: 0 },
    { assertCurrent() {}, enroll: kind => lifecycle.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
  f = await fixture(t, async (_surface, value) => {
    binding = value;
    return { html: "<html><head></head><body>Frame</body></html>", async dispatch() {}, dispose() {} };
  }, { createFrameSession() {
    journal ||= new PluginLifecycleJournal(fs.realpathSync(f.root));
    lifecycle ||= new PluginLifecycleGate(() => true, journal);
    return factory();
  } });
  const cookie = await f.signIn(), view = await f.page(cookie, "chat/receipts");
  const identity = JSON.parse(Buffer.from(/name="pkm-presentation-frame" content="([^"]+)"/.exec(view.html)[1], "base64"));
  const post = value => f.request(`/pkm/client/${view.id}/receipt`, { method: "POST",
    headers: { Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json" }, body: JSON.stringify(value) });
  await post({ ...identity, operation: "hello" });
  binding.postMessage({ type: "state", privateChat: "CONTENT_MUST_NOT_ENTER_RECEIPT_DIAGNOSTICS" });
  const stream = await events(f, cookie, view); t.after(() => stream.close());
  const publication = await stream.next();
  assert.equal((await post({ ...identity, operation: "applied", sequence: 1, hash: publication.hash })).status, 400,
    "Even an authenticated caller cannot claim application for an unsupported producer.");
  const blocked = await (await post({ ...identity, operation: "unsupported", sequence: 1, hash: publication.hash })).json();
  assert.deepEqual(blocked.unsupported, [1]); assert.equal(blocked.ready, false);
  assert(!JSON.stringify(blocked).includes("CONTENT_MUST_NOT_ENTER_RECEIPT_DIAGNOSTICS"));
  await f.request(`/pkm/client/${view.id}/close`, { method: "POST",
    headers: { Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": view.csrf } });
  assert.equal((await post({ ...identity, operation: "applied", sequence: 1, hash: publication.hash })).status, 404);
  journal = new PluginLifecycleJournal(fs.realpathSync(f.root));
  lifecycle = new PluginLifecycleGate(() => true, journal);
  assert.equal(journal.hasUncertainty(), true);
  assert.throws(() => lifecycle.beginActivation(), /unknown-effects/);
  const fresh = factory();
  assert.notEqual(fresh.identity.frame, identity.frame); assert.notEqual(fresh.identity.nonce, identity.nonce);
  assert.equal(fresh.receipt({ ...fresh.identity, operation: "hello" }).ready, false);
});

test("negotiated frame dialog replies settle actual handlers while unsupported host application stays durably blocked", async t => {
  const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  let f, journal, lifecycle, answer;
  f = await fixture(t, async (_surface, binding) => ({
    html: "<html><head></head><body>Dialog</body></html>",
    async dispatch() { answer = await binding.request("input", { title: "Owned interaction" }); },
    dispose() {},
  }), { createFrameSession() {
    journal ||= new PluginLifecycleJournal(fs.realpathSync(f.root));
    lifecycle ||= new PluginLifecycleGate(() => true, journal);
    return new PresentationFrame({ owner: "dialog-owner", generation: "reviewed-dialog-generation", revision: 0 },
      { assertCurrent() {}, enroll: kind => lifecycle.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
  } });
  const cookie = await f.signIn(), view = await f.page(cookie, "chat/receipts");
  const identity = JSON.parse(Buffer.from(/name="pkm-presentation-frame" content="([^"]+)"/.exec(view.html)[1], "base64"));
  const control = value => f.request(`/pkm/client/${view.id}/receipt`, { method: "POST",
    headers: { Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json" }, body: JSON.stringify(value) });
  await control({ ...identity, operation: "hello" });
  const stream = await events(f, cookie, view); t.after(() => stream.close());
  assert.equal((await f.post(cookie, view, { ...identity, sequence: 1, message: { type: "ask" } })).status, 202);
  const prompt = await stream.next();
  assert.equal(prompt.dialog.title, "Owned interaction");
  const blocked = await (await control({ ...identity, operation: "barrier" })).json();
  assert.equal(blocked.settledThrough, 0); assert.deepEqual(blocked.unsupported, [1]);
  assert.equal((await f.post(cookie, view, { ...identity, sequence: 2,
    message: { type: "__pkmHostDialog", id: prompt.dialog.id, value: "Settled once" } })).status, 202);
  const results = [await stream.next(), await stream.next()];
  assert(results.every(value => value.kind === "handler-settled-not-task-completed"));
  assert.equal(answer, "Settled once");
  const completed = await (await control({ ...identity, operation: "barrier" })).json();
  assert.equal(completed.settledThrough, 2); assert.equal(completed.ready, false);
  assert.equal(journal.hasUncertainty(), true);
});

test("fixed loopback port refuses conflict without switching ports", async t => {
  const occupied = require("node:net").createServer();
  await new Promise(resolve => occupied.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => occupied.close(resolve)));
  const port = occupied.address().port;
  await assert.rejects(startSharedBrowserServer({
    assets: path.join(__dirname, "../src/webview"), loopbackPort: port,
    assertCurrent() {}, report() {}, async createClient() { throw new Error("not called"); },
  }), /occupied.*bookmark was not changed/);
});

test("full browser requires explicit token, exact origin, session ownership and CSRF; static roots reject symlinks", { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  assert.equal((await f.request("/pkm/chat", { redirect: "manual" })).status, 303);
  assert.equal((await f.request("/pkm/sign-in", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 403);
  const spoofed = await new Promise((resolve, reject) => {
    const request = require("node:http").get(f.origin + "/pkm/", { headers: { Host: "attacker.invalid" } },
      response => { response.resume(); resolve(response.statusCode); });
    request.on("error", reject);
  });
  assert.equal(spoofed, 403);
  const cookie = await f.signIn(), view = await f.page(cookie);
  const shell = await f.request("/pkm/panel", { headers: { Cookie: cookie } });
  const shellHtml = await shell.text();
  assert.match(shellHtml, /role="tablist"/);
  assert.match(shellHtml, /aria-controls="pkm-view-chat"/);
  assert.doesNotMatch(shellHtml, /name="pkm-browser-client"/, "The shell must not create another business client.");
  assert.match(shell.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const embedded = await f.request("/pkm/view/chat", { headers: { Cookie: cookie } });
  assert.match(embedded.headers.get("content-security-policy"), /frame-ancestors 'self'/);
  assert.match(view.html, /shared|\/pkm\/bridge\.js/);
  assert.doesNotMatch(view.html, /http-equiv="Content-Security-Policy"/);
  assert.equal((await f.post(cookie, view, { command: "write" }, { Origin: "https://attacker.invalid" })).status, 403);
  assert.equal((await f.post(cookie, view, { command: "write" }, { "X-PKM-CSRF": "incorrect" })).status, 403);
  assert.equal(f.calls.length, 0);
  const otherCookie = await f.signIn();
  assert.equal((await f.post(otherCookie, view, { command: "write" })).status, 403);
  const otherView = await f.page(otherCookie);
  assert.equal((await f.post(otherCookie, { ...view, csrf: otherView.csrf }, { command: "write" })).status, 404);
  const resource = f.resource();
  assert.equal((await fetch(resource)).status, 401);
  const css = await fetch(resource, { headers: { Cookie: cookie } });
  assert.equal(await css.text(), "body{color:red}");
  assert.match(css.headers.get("content-type"), /text\/css/);
  assert.match(css.headers.get("content-security-policy"), /sandbox/);
  fs.writeFileSync(path.join(f.root, "codicon.ttf"), Buffer.from("bounded-font-fixture"));
  const fontUrl = resource.replace("fixture.css", "codicon.ttf");
  const font = await fetch(fontUrl + "?38dcd33a732ebca5a557e04831e9e235", { headers: { Cookie: cookie } });
  assert.equal(font.status, 200, "Bundled font cache fingerprints are not credential query parameters.");
  assert.match(font.headers.get("content-type"), /font\/ttf/);
  assert.equal((await fetch(fontUrl + "?38dcd33a732ebca5a557e04831e9e235")).status, 401);
  for (const query of ["?token=private", "?v=1", "?38dcd33a732ebca5a557e04831e9e235&token=private"])
    assert.equal((await fetch(fontUrl + query, { headers: { Cookie: cookie } })).status, 400);
  assert.equal((await fetch(resource.replace("fixture.css", "link.css"), { headers: { Cookie: cookie } })).status, 400);
  assert.equal((await fetch(resource.replace("fixture.css", "%2e%2e%2fsecret"), { headers: { Cookie: cookie } })).status, 404);
  assert.equal((await f.request("/pkm/panel?token=" + f.token, { headers: { Cookie: cookie } })).status, 400);
  f.revoke();
  assert.equal((await f.post(cookie, view, { command: "write" })).status, 400);
  assert.equal(f.calls.length, 0);
});

test("workspace authorization is rechecked after a partially received mutation body", { timeout: 15_000 }, async t => {
  const f = await fixture(t), cookie = await f.signIn(), view = await f.page(cookie);
  const before = f.checks();
  let request;
  const result = new Promise((resolve, reject) => {
    request = require("node:http").request(f.origin + `/pkm/client/${view.id}/message`, { method: "POST",
      headers: { Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json" } },
    response => { response.resume(); resolve(response.statusCode); });
    request.on("error", reject);
  });

  t.after(() => request.destroy());
  request.write('{"command":');
  for (let count = 0; count < 100 && f.checks() === before; count++) await new Promise(resolve => setTimeout(resolve, 2));
  assert(f.checks() > before, "The host must have admitted the headers before revocation.");
  f.revoke();
  request.end('"write"}');
  assert.equal(await result, 400);
  assert.equal(f.calls.length, 0, "A body admitted before revocation cannot start new work afterward.");
});

test("explicit HTTPS access uses real TLS and Secure session cookies", { timeout: 15_000 }, async t => {
    const directory = fs.mkdtempSync(path.join(__dirname, ".pkm-shared-tls-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const keyfile = path.join(directory, "key.pem"), certfile = path.join(directory, "cert.pem");
    await require("node:util").promisify(require("node:child_process").execFile)("openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
      "-addext", "subjectAltName=DNS:pkm-network.test", "-keyout", keyfile, "-out", certfile,
    ]);
    const reservation = require("node:net").createServer();
    await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    const cert = fs.readFileSync(certfile);
    const f = await fixture(t, undefined, { tls: {
      address: "127.0.0.1", origin: `https://pkm-network.test:${port}`, cert, key: fs.readFileSync(keyfile),
    } });
    const signedIn = await new Promise((resolve, reject) => {
      const request = require("node:https").request(f.origin + "/pkm/sign-in", { method: "POST", ca: cert,
        lookup: (_hostname, options, callback) => options.all
          ? callback(null, [{ address: "127.0.0.1", family: 4 }]) : callback(null, "127.0.0.1", 4),
        headers: { Origin: f.origin, "Content-Type": "application/json" } }, response => {
        response.resume();
        resolve({ status: response.statusCode, cookie: response.headers["set-cookie"][0], authorized: response.socket.authorized });
      });
      request.on("error", reject);
      request.end(JSON.stringify({ token: f.token }));
    });
    assert.equal(signedIn.authorized, true);
    assert.equal(signedIn.status, 200);
    assert.match(signedIn.cookie, /; Secure/);
    assert.match(signedIn.cookie, /HttpOnly; SameSite=Strict/);
});

test("Open in Browser from a browser view navigates without starting host configuration", { timeout: 15_000 }, async t => {
  const f = await fixture(t), cookie = await f.signIn(), view = await f.page(cookie);
  const stream = await events(f, cookie, view);
  t.after(() => stream.close());
  assert.equal((await f.post(cookie, view, { command: "openSharedBrowser" })).status, 202);
  assert.deepEqual(await stream.next(), { navigate: "/pkm/panel", newTab: true });
  assert.equal(f.calls.length, 0, "An already authorized browser must not configure another host listener.");
});

test("large Chat state does not disconnect the event stream on normal write backpressure", { timeout: 15_000 }, async t => {
  const f = await fixture(t), cookie = await f.signIn(), view = await f.page(cookie, "chat");
  const stream = await events(f, cookie, view);
  t.after(() => stream.close());
  const message = { command: "large-state", value: "x".repeat(1024 * 1024) };
  await f.post(cookie, view, message);
  assert.deepEqual(await stream.next(), { result: message });
  await f.post(cookie, view, { command: "after-large-state" });
  assert.deepEqual(await stream.next(), { result: { command: "after-large-state" } });
  assert.equal(f.calls.length, 2);
});

test("browser RPC output, prompts and reconnect never repeat accepted mutations; sign-out detaches views", { timeout: 15_000 }, async t => {
  const f = await fixture(t), cookie = await f.signIn(), view = await f.page(cookie, "chat");
  const stream = await events(f, cookie, view);
  t.after(() => stream.close());
  assert.equal((await f.post(cookie, view, { command: "save", value: "once" })).status, 202);
  assert.deepEqual(await stream.next(), { result: { command: "save", value: "once" } });
  stream.close();
  const replay = await events(f, cookie, view);
  t.after(() => replay.close());
  assert.deepEqual(await replay.next(), { result: { command: "save", value: "once" } });
  assert.equal(f.calls.length, 1, "Only output is replayed; mutation was accepted once.");
  await f.post(cookie, view, { command: "prompt" });
  const prompt = await replay.next();
  assert.equal(prompt.dialog.title, "Test input");
  await f.post(cookie, view, { type: "__pkmHostDialog", id: prompt.dialog.id, value: "answer" });
  assert.deepEqual(await replay.next(), { result: "answer" });
  assert.equal((await f.post(cookie, view, { type: "__pkmHostDialog", id: prompt.dialog.id, value: "duplicate" })).status, 409);
  const signedOut = await f.request("/pkm/sign-out", { method: "POST", headers: {
    Cookie: cookie, Origin: f.origin, "X-PKM-CSRF": view.csrf, "Content-Type": "application/json",
  }, body: "{}" });
  assert.equal(signedOut.status, 200);
  assert.deepEqual(f.disposed, ["chat"]);
  assert.equal((await f.post(cookie, view, { command: "save" })).status, 401);
});
