const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.PKM_PLAYWRIGHT_PATH || "playwright");
const { createNativeHarnessServer } = require("../dist/runtime/native-harness-server");
const { fixture, sessionId } = require("./native-harness-fixture");
const { createChatBudgetLedger, recordChatBudgetUsage, recordChatBudgetRuntime } = require("../dist/chat/chat-budget-ledger");
const { themes, applyTheme } = require("./ui-theme-fixtures");
test("queue Harness controls use the authorized route and re-read canonical source without starting inference", async t => {
  const fs = require("node:fs"), os = require("node:os"), { randomUUID } = require("node:crypto");
  const { ApiChatStore, apiChatHarnessSnapshot } = require("../dist/chat/api-chat-store");
  const { CanonicalAgentQueue } = require("../dist/chat/agent-control");
  const { captureExecutionContext } = require("../dist/chat/execution-context");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-queue-harness-browser-"));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  const directory = path.join(root, ".pkm", "state"), store = new ApiChatStore(directory, "0123456789abcdef");
  const chat = store.create(), ids = [randomUUID(), randomUUID()];
  const context = captureExecutionContext(randomUUID(), [], root, true, "ask");
  ids.forEach((id, index) => store.enqueueInput(chat, { id, text:`Queue task ${index + 1}`, mode:"task", executionContext:context }));
  let dispatches = 0, grants = true;
  const queue = new CanonicalAgentQueue(store, {
    authorize() { if (!grants) throw new Error("Current queue grant revoked"); }, authorizeEvent() { return true; },
    requestInput() { return {}; }, reconcile() { throw new Error("No reconciliation receipt"); },
    checkpoint() {}, validateRestore() { throw new Error("No restore proof"); }, async dispatch() { dispatches++; },
  });
  const server = await createNativeHarnessServer({ extensionPath:path.join(__dirname, ".."), sessionId,
    access() {}, async request(method) {
      assert.equal(method, "snapshot");
      return { ...fixture(), todos:[], runs:[], actionRuns:[], harness:apiChatHarnessSnapshot(store.load(chat.id, false)) };
    }, async queueAction(command) { queue.control(chat.id, command); return { changed:true }; } });
  t.after(() => server.dispose());
  const browser = await chromium.launch({ headless:true }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:390, height:850 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  const url = new URL(server.url), token = new URLSearchParams(url.hash.slice(1)).get("token");
  await page.route(`${url.origin}/agent-harness.js`, route => route.fulfill({
    contentType:"text/javascript", body:fs.readFileSync(path.join(__dirname, "../src/webview/agent-harness.js"), "utf8"),
  }));
  await page.route(`${url.origin}/agent-harness.css`, route => route.fulfill({
    contentType:"text/css", body:fs.readFileSync(path.join(__dirname, "../src/webview/agent-harness.css"), "utf8"),
  }));
  await page.goto(url.origin);
  await page.evaluate(async token => {
    window.queueRequest = async (method, params = {}) => {
      const response = await fetch("api", { method:"POST", headers:{ "Content-Type":"application/json", Authorization:`Bearer ${token}` },
        body:JSON.stringify({ method, params }) });
      const result = await response.json();
      if (!result.ok) throw new Error(result.error);
      return result.data;
    };
    document.getElementById("harness").replaceChildren();
    window.queueView = PkmAgentHarness.mount(document.getElementById("harness"), {
      initial:await window.queueRequest("snapshot"), request:window.queueRequest,
    });
  }, token);
  const box = page.getByRole("region", { name:"Task queue and Agent status" });
  assert.match(await box.innerText(), /2 current.*2 ready/);
  assert.match(await box.innerText(), new RegExp(chat.id));
  const second = box.locator(`[data-queue-task="${ids[1]}"]`);
  const raise = second.getByRole("button", { name:"Raise priority", exact:true });
  await raise.focus(); await page.keyboard.press("Enter");
  await page.waitForFunction(id => document.querySelector(`[data-queue-task="${id}"] small`)?.textContent.includes("priority 1"), ids[1]);
  assert.equal(queue.projection(chat.id).ready[0].id, ids[1]);
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Raise priority");
  await box.getByRole("button", { name:"Pause admission", exact:true }).click();
  await page.waitForFunction(() => document.querySelector(".pkm-harness-queue-summary")?.textContent.includes("2 paused"));
  assert.equal(store.load(chat.id, false).paused, true);
  grants = false;
  await box.getByRole("button", { name:"Resume admission", exact:true }).click();
  await page.waitForFunction(() => document.querySelector(".pkm-harness-error")?.textContent.includes("grant revoked"));
  assert.equal(store.load(chat.id, false).paused, true);
  grants = true;
  const stale = queue.projection(chat.id).queue.revision - 1;
  const denial = await page.evaluate(async expectedRevision => {
    try { await window.queueRequest("queueAction", { command:{ operation:"resume", expectedRevision } }); }
    catch (error) { return error.message; }
  }, stale);
  assert.match(denial, /Stale queue snapshot/);
  await box.getByRole("button", { name:"Resume admission", exact:true }).click();
  await page.waitForFunction(() => document.querySelector(".pkm-harness-queue-summary")?.textContent.includes("2 ready"));
  const bounds = await box.boundingBox();
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 391, "the compact queue fits a narrow viewport");
  assert.equal(dispatches, 0, "reads and admission/order controls never invoke model dispatch");
  assert.deepEqual(errors, []);
});

test("changed descendant versions demote ancestor acceptance across browser refresh/remount until the chain revalidates", async t => {
  const fs = require("node:fs"), os = require("node:os"), { randomUUID } = require("node:crypto");
  const { ApiChatStore, apiChatHarnessSnapshot, verifyHarnessArtifacts } = require("../dist/chat/api-chat-store");
  const { workerResultVersion, readWorkerResultVersion, assertCurrentWorkerEvidence } = require("../dist/chat/worker-result-versions");
  const { createHarnessReportTool } = require("../dist/chat/chat-harness-records");
  const fixtures = require("./fixtures/chat-context");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-worker-evidence-browser-"));
  t.after(() => fs.rmSync(directory, { recursive:true, force:true }));
  const store = new ApiChatStore(directory, fixtures.namespace), manager = fixtures.conversation({ sessionId });
  const reply = { id:randomUUID(), role:"assistant", taskId:sessionId, content:"Parent accepted",
    status:"streaming", progress:{ attemptId:randomUUID(), status:"running", startedAt:1, model:"fixture", steps:[] }, toolCalls:[] };
  manager.messages = [{ id:randomUUID(), role:"user", taskId:sessionId, status:"complete", content:"Accept worker output" }, reply];
  const attemptId = randomUUID(), receiptId = randomUUID(), activityId = randomUUID();
  const worker = fixtures.conversation({
    workerActivity:{ id:activityId, receiptId, attemptId, managerChatId:manager.id, treeId:randomUUID(), temporary:false, state:"completed" },
    progress:{ attemptId, status:"complete", startedAt:1, model:"fixture", steps:[] },
    messages:[{ id:randomUUID(), role:"assistant", content:"First result", status:"complete",
      progress:{ attemptId, status:"complete", startedAt:1, model:"fixture", steps:[] } }],
  });
  const record = { id:receiptId, chatId:worker.id, chatUrl:`pkm://chats/${fixtures.namespace}/${worker.id}`,
    activityId, attemptId, status:"complete", temporary:false };
  reply.delegations = [record]; store.save(worker); store.save(manager);
  const childAttempt = randomUUID(), childReceipt = randomUUID(), childActivity = randomUUID();
  const child = fixtures.conversation({
    workerActivity:{ id:childActivity, receiptId:childReceipt, attemptId:childAttempt, managerChatId:worker.id,
      treeId:randomUUID(), temporary:false, state:"completed" },
    progress:{ attemptId:childAttempt, status:"complete", startedAt:1, model:"fixture", steps:[] },
    messages:[{ id:randomUUID(), role:"assistant", content:"Grandchild result", status:"complete",
      progress:{ attemptId:childAttempt, status:"complete", startedAt:1, model:"fixture", steps:[] } }],
  });
  const childRecord = { id:childReceipt, chatId:child.id, chatUrl:`pkm://chats/${fixtures.namespace}/${child.id}`,
    activityId:childActivity, attemptId:childAttempt, status:"complete", temporary:false };
  worker.messages[0].delegations = [childRecord]; store.save(child);
  const refreshChild = () => {
    const id = randomUUID();
    (worker.messages[0].toolCalls ||= []).push({ id, name:"read_chat_result", status:"complete", arguments:"{}",
      result:JSON.stringify({ workerVersion:workerResultVersion(worker, childRecord, child) }) });
    (worker.messages[0].harnessReports ||= []).push({ kind:"validation", status:"complete", evidenceCallIds:[id] });
    store.save(worker);
  };
  refreshChild();
  const tool = createHarnessReportTool(manager, reply, report => {
    (reply.harnessReports ||= []).push(report); store.save(manager);
  }, undefined, calls => assertCurrentWorkerEvidence(calls, manager.id, version => readWorkerResultVersion(directory, version)));
  const validate = async () => {
    reply.status = "streaming"; reply.progress.status = "running";
    await tool.execute({ kind:"validation", stepId:"worker-check", status:"start", summary:"Read worker result" }, new AbortController().signal);
    const callId = randomUUID();
    reply.toolCalls.push({ id:callId, name:"read_chat_result", arguments:"{}", status:"complete",
      result:JSON.stringify({ workerVersion:workerResultVersion(manager, record, worker) }) });
    await tool.execute({ kind:"validation", stepId:"worker-check", status:"complete",
      summary:"Current worker checked", evidenceCallIds:[callId] }, new AbortController().signal);
    reply.status = "complete"; reply.progress.status = "complete";
  };
  await validate();
  const browser = await chromium.launch({ headless:true }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1100, height:900 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<main id="host"></main>');
  await page.addStyleTag({ path:path.join(__dirname, "../src/webview/agent-harness.css") });
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  const render = async remount => {
    const initial = { ...fixture(), status:"completed", todos:[{ status:"succeeded" }], runs:[], actionRuns:[],
      harness:await verifyHarnessArtifacts(apiChatHarnessSnapshot(manager), [], undefined, directory) };
    await page.evaluate(({ initial, remount }) => {
      if (remount) {
        window.controller?.dispose();
        window.controller = PkmAgentHarness.mount(document.getElementById("host"), { initial, request:async () => initial });
      } else window.controller.update(initial, true);
      window.controller.showLifecycle();
    }, { initial, remount });
  };
  await render(true);
  const end = page.locator('.pkm-harness-stage[data-stage="end"]');
  assert.equal(await end.getAttribute("data-status"), "complete");
  const unchangedIntermediate = JSON.stringify(worker.messages);
  child.messages[0].content = "Changed grandchild result"; store.save(child);
  for (const remount of [false, true]) {
    await render(remount);
    assert.equal(await end.getAttribute("data-status"), "pending");
    assert.equal(await page.locator('.pkm-harness-stage[data-stage="check"]').getAttribute("data-status"), "unverified");
    await page.locator('.pkm-harness-stage[data-stage="evaluate"]').click();
    const inspector = await page.locator(".pkm-harness-inspector").innerText();
    assert.match(inspector, /Worker result versions/); assert.match(inspector, /descendant.*stale/);
    assert.equal(await page.getByText("accepted", { exact:true }).count(), 0);
  }
  assert.equal(JSON.stringify(worker.messages), unchangedIntermediate);
  refreshChild(); await validate(); await render(false);
  assert.equal(await end.getAttribute("data-status"), "complete");
  assert.deepEqual(errors, []);
});

test("changed saved artifacts remove accepted End across browser refresh and remount", async t => {
  const fs = require("node:fs"), os = require("node:os");
  const { apiChatHarnessSnapshot, verifyHarnessArtifacts } = require("../dist/chat/api-chat-store");
  const { captureValidationArtifacts } = require("../dist/chat/validation-artifacts");
  const { createHarnessReportTool } = require("../dist/chat/chat-harness-records");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-artifact-browser-"));
  t.after(() => fs.rmSync(directory, { recursive:true, force:true }));
  const file = path.join(directory, "output.txt");
  fs.writeFileSync(file, "first");
  const reply = { id:"reply", role:"assistant", taskId:sessionId, status:"streaming", content:"Checked",
    progress:{ attemptId:"attempt", status:"running", steps:[] },
    toolCalls:[{ id:"check", name:"test", arguments:"{}", status:"complete", result:"Passed" }] };
  const chat = { id:"fixture", sessionId, messages:[
    { id:"input", role:"user", taskId:sessionId, status:"complete", content:"Check saved file" }, reply,
  ] };
  const tool = createHarnessReportTool(chat, reply, report => (reply.harnessReports ||= []).push(report),
    (files, signal) => captureValidationArtifacts(files, [directory], signal, value => {
      assert.equal(value, "output.txt"); return value;
    }));
  const validate = async () => {
    reply.status = "streaming"; reply.progress.status = "running";
    await tool.execute({ kind:"validation", stepId:"check", status:"start", summary:"Check saved file",
      artifactPaths:[{ path:"output.txt" }] }, new AbortController().signal);
    const callId = `check-${reply.toolCalls.length}`;
    reply.toolCalls.push({ id:callId, name:"test", arguments:"{}", status:"complete", result:"Passed",
      startedAt:Date.now(), finishedAt:Date.now() });
    await tool.execute({ kind:"validation", stepId:"check", status:"complete", summary:"Saved file checked",
      evidenceCallIds:[callId] }, new AbortController().signal);
    reply.status = "complete"; reply.progress.status = "complete";
  };
  await validate();
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1100, height:900 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<main id="host"></main>');
  await page.addStyleTag({ path:path.join(__dirname, "../src/webview/agent-harness.css") });
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  const render = async remount => {
    const data = { ...fixture(), status:"completed", todos:[], runs:[], actionRuns:[], harness:await verifyHarnessArtifacts(apiChatHarnessSnapshot(chat), [directory]) };
    await page.evaluate(({ initial, remount }) => {
      if (remount) {
        window.controller?.dispose();
        window.controller = PkmAgentHarness.mount(document.getElementById("host"), { initial, request:async () => initial });
      } else window.controller.update(initial, true);
      window.controller.showLifecycle();
    }, { initial:data, remount });
  };
  await render(true);
  const end = page.locator('.pkm-harness-stage[data-stage="end"]');
  assert.equal(await end.getAttribute("data-status"), "complete");
  fs.writeFileSync(file, "second");
  for (const remount of [false, true]) {
    await render(remount);
    assert.equal(await end.getAttribute("data-status"), "pending");
    const check = page.locator('.pkm-harness-stage[data-stage="check"]');
    assert.equal(await check.getAttribute("data-status"), "unverified");
    await page.locator('.pkm-harness-stage[data-stage="evaluate"]').click();
    assert.match(await page.locator(".pkm-harness-inspector").innerText(), /output.txt/);
    assert.equal(await page.getByText("accepted", { exact:true }).count(), 0);
  }
  await validate();
  await render(false);
  assert.equal(await end.getAttribute("data-status"), "complete");
  assert.deepEqual(errors, []);
});

test("terminal attempts never render an accepted End from an earlier validation", async t => {
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1100, height:900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<main id="host"></main>');
  await page.addStyleTag({ path:path.join(__dirname, "../src/webview/agent-harness.css") });
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  for (const status of ["failed", "cancelled", "interrupted"]) {
    const data = fixture();
    Object.assign(data, { status, todos:[], runs:[], actionRuns:[] });
    data.harness = { state:status, attempts:[{
      messageId:"terminal-attempt", attemptId:"terminal", status, toolCalls:[],
      harnessReports:[{ id:"earlier-validation", kind:"validation", status:"complete",
        summary:"Earlier checks passed", evidenceCallIds:["earlier-call"], binding:{} }],
      validation:{ error:`Attempt ${status} after validation` },
    }] };
    await page.evaluate(initial => {
      window.controller?.dispose();
      window.controller = PkmAgentHarness.mount(document.getElementById("host"), { initial, request:async () => initial });
      window.controller.showLifecycle();
    }, data);
    const run = page.locator('.pkm-harness-stage[data-stage="run"]');
    await run.waitFor();
    assert.equal(await run.getAttribute("data-status"), status);
    assert.equal(await run.getAttribute("aria-current"), "step");
    const end = page.locator('.pkm-harness-stage[data-stage="end"]');
    assert.equal(await end.getAttribute("data-status"), "pending");
    assert.equal(await end.getAttribute("aria-current"), null);
    assert.equal(await page.getByText("accepted", { exact:true }).count(), 0);
  }
  assert.deepEqual(errors, []);
});

test("completed reply monitors its referenced Action until terminal across refresh and remount", async t => {
  const { apiChatHarnessSnapshot } = require("../dist/chat/api-chat-store");
  const { actionId } = require("./native-harness-fixture");
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1100, height:900 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<main id="host"></main>');
  await page.addStyleTag({ path:path.join(__dirname, "../src/webview/agent-harness.css") });
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  const chat = { version:1, id:"fixture-chat", sessionId, title:"Wait for Action", messages:[
    { id:"u", role:"user", status:"complete", content:"Check the result" },
    { id:"m", role:"assistant", status:"complete", content:"Validation recorded",
      toolCalls:[{ id:"call", name:"run_action", status:"complete", arguments:"{}", result:JSON.stringify({ run_id:actionId }) }],
      harnessReports:[{ id:"v", kind:"validation", status:"complete", summary:"Checks passed", evidenceCallIds:["call"], binding:{} }] },
  ] };
  const data = { ...fixture(), status:"completed", todos:[], runs:[], harness:apiChatHarnessSnapshot(chat) };
  const render = async (state, remount = false) => {
    data.actionRuns[0].state = state;
    await page.evaluate(({ initial, remount }) => {
      if (remount) {
        window.controller?.dispose();
        window.controller = PkmAgentHarness.mount(document.getElementById("host"), { initial, request:async () => initial });
      } else window.controller.update(initial, true);
      window.controller.showLifecycle();
    }, { initial:JSON.parse(JSON.stringify(data)), remount });
  };
  const stage = id => page.locator(`.pkm-harness-stage[data-stage="${id}"]`);
  for (const [state, remount] of [["running", true], ["waiting", false], ["waiting", true]]) {
    await render(state, remount);
    assert.equal(await stage("monitor").getAttribute("data-status"), "waiting");
    assert.equal(await stage("monitor").getAttribute("aria-current"), "step");
    assert.equal(await stage("end").getAttribute("data-status"), "pending");
    await stage("end").click();
    assert.equal(await page.getByText("accepted", { exact:true }).count(), 0);
    await stage("monitor").click();
    assert.match(await page.locator(".pkm-harness-inspector").innerText(), new RegExp(`fixture.script: ${state}`));
  }
  await render("succeeded");
  assert.equal(await stage("end").getAttribute("data-status"), "complete");
  await stage("end").click();
  assert.equal(await page.getByText("accepted", { exact:true }).count(), 1);
  delete data.harness.attempts[0].harnessReports;
  await render("succeeded", true);
  assert.equal(await stage("check").getAttribute("data-status"), "unverified");
  assert.equal(await stage("end").getAttribute("data-status"), "pending");
  assert.equal(await page.getByText("accepted", { exact:true }).count(), 0);
  assert.deepEqual(errors, []);
});

test("changed user requirements invalidate accepted End across refresh and remount", async t => {
  const { apiChatHarnessSnapshot } = require("../dist/chat/api-chat-store");
  const { validateHarnessReport } = require("../dist/chat/chat-harness-records");
  const browser = await chromium.launch({ headless:true }); t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1100, height:900 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<main id="host"></main>');
  await page.addStyleTag({ path:path.join(__dirname, "../src/webview/agent-harness.css") });
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  const reply = { id:"reply", role:"assistant", taskId:sessionId, content:"Checked", status:"streaming",
    progress:{ attemptId:"attempt", status:"running", startedAt:1, model:"fixture", steps:[] },
    toolCalls:[{ id:"check", name:"test", arguments:"{}", status:"complete", result:"Tests passed" }] };
  const chat = { id:"fixture", sessionId, messages:[
    { id:"input", role:"user", taskId:sessionId, content:"Check original requirements", status:"complete" }, reply,
  ] };
  const report = args => (reply.harnessReports ||= []).push(validateHarnessReport(chat, reply, args));
  const validate = () => {
    reply.progress.status = "running";
    report({ kind:"validation", stepId:"check", status:"start", summary:"Check current requirements" });
    report({ kind:"validation", stepId:"check", status:"complete", summary:"Current checks passed", evidenceCallIds:["check"] });
    reply.status = "complete"; reply.progress.status = "complete";
  };
  const render = async remount => {
    const initial = { ...fixture(), status:"completed", todos:[], runs:[], actionRuns:[], harness:apiChatHarnessSnapshot(chat) };
    await page.evaluate(({ initial, remount }) => {
      if (remount) {
        window.controller?.dispose();
        window.controller = PkmAgentHarness.mount(document.getElementById("host"), { initial, request:async () => initial });
      } else window.controller.update(initial, true);
      window.controller.showLifecycle();
    }, { initial:JSON.parse(JSON.stringify(initial)), remount });
  };
  validate(); await render(true);
  const end = page.locator('.pkm-harness-stage[data-stage="end"]');
  assert.equal(await end.getAttribute("data-status"), "complete");
  chat.messages.push({ id:"steer", role:"user", taskId:sessionId, inputKind:"steer",
    content:"Also validate the updated requirement", status:"complete" });
  for (const remount of [false, true]) {
    await render(remount);
    const check = page.locator('.pkm-harness-stage[data-stage="check"]');
    assert.equal(await check.getAttribute("data-status"), "unverified");
    assert.equal(await check.getAttribute("aria-current"), "step");
    assert.equal(await end.getAttribute("data-status"), "pending");
    await end.click();
    assert.equal(await page.getByText("accepted", { exact:true }).count(), 0);
  }
  validate(); await render(false);
  assert.equal(await end.getAttribute("data-status"), "complete");
  assert.deepEqual(errors, []);
});

test("Dashboard inspects current User and Chat-assigned Agent Profiles separately from historical snapshots without inference", async t => {
  const browser = await chromium.launch({headless:true}); t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:1000}});
  const errors = []; page.on("pageerror",error => errors.push(error.message));
  await page.setContent('<main id="host"></main>');
  await page.addStyleTag({path:path.join(__dirname,"../src/webview/agent-harness.css")});
  await page.addScriptTag({path:path.join(__dirname,"../src/webview/agent-harness.js")});
  const data = fixture(); data.profileReader = true;
  data.harness.attempts[1].profileContext = {user:{name:"Historical user",revision:1,preferences:"Old preferences"}};
  await page.evaluate(initial => {
    window.profileReads = [];
    window.profileEdits = 0;
    window.controller = PkmAgentHarness.mount(document.getElementById("host"),{initial,configureProfiles:()=>{window.profileEdits++;},request:async method => {
      window.profileReads.push(method);
      if (method !== "profiles") throw new Error("Unexpected operation");
      return {scope:"Private Host cards",agentAssigned:true,
        user:{name:"Current user",revision:2,preferences:"New preferences",boundaries:"No uploads"},
        agent:{name:"Assigned reviewer",revision:3,role:"Reviewer",focus:"UI acceptance"}};
    }});
  },data);
  await page.evaluate(()=>controller.showProfiles());
  const current = page.getByRole("region",{name:"Current User and Agent Session Profiles"});
  await current.getByText("Current user · r2",{exact:true}).waitFor();
  assert.match(await current.innerText(),/New preferences[\s\S]*No uploads[\s\S]*Agent Session Profile[\s\S]*Assigned reviewer · r3[\s\S]*UI acceptance/);
  assert.match(await page.getByRole("tabpanel").innerText(),/Historical user · r1[\s\S]*Old preferences/);
  assert.deepEqual(await page.evaluate(() => profileReads),["profiles"]);
  await current.getByRole("button",{name:"Refresh current Profiles",exact:true}).click();
  await current.getByText("Current user · r2",{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(() => profileReads),["profiles","profiles"]);
  await current.getByRole("button",{name:"Manage Session Profile",exact:true}).click();
  assert.equal(await page.evaluate(()=>profileEdits),1);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.deepEqual(errors,[]);
});

test("release Dashboard themes preserve controls, compact diagrams and high-contrast stages", async t => {
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1280, height:900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<main id="host"></main>');
  await page.addStyleTag({ path:path.join(__dirname, "../src/webview/agent-harness.css") });
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  const data = fixture();
  await page.evaluate(initial => {
    window.controller = PkmAgentHarness.mount(document.getElementById("host"), { initial, request:async () => initial });
    window.controller.showLifecycle();
  }, data);
  for (const theme of Object.keys(themes)) for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height:900 });
    await applyTheme(page, theme);
    const tabs = page.getByRole("tab");
    assert.equal(await tabs.count(), 4);
    for (const tab of await tabs.all()) {
      await tab.click();
      const bounds = await tab.boundingBox();
      assert(bounds.x >= 0 && bounds.x + bounds.width <= width + 1, `${theme}/${width}: detail tab fits`);
    }
    const dashboard = page.getByRole("region", { name:"Agent runtime dashboard" });
    assert(await dashboard.evaluate(node => node.scrollWidth <= node.clientWidth + 1), `${theme}/${width}: Dashboard overflow`);
    const secondary = page.locator(".pkm-harness-diagram-tabs button").first();
    const colors = await secondary.evaluate(node => {
      const probe = document.createElement("span"); probe.style.color="var(--vscode-button-secondaryForeground)"; document.body.append(probe);
      const expected = getComputedStyle(probe).color; probe.remove();
      return { expected, actual:getComputedStyle(node).color };
    });
    assert.equal(colors.actual, colors.expected, `${theme}: paired secondary foreground`);
    await page.getByRole("tab", { name:"Harness flow", exact:true }).click();
    const stages = page.locator(".pkm-harness-stage");
    assert.equal(await stages.count(), 6);
    if (theme.startsWith("high-contrast")) {
      assert(await stages.evaluateAll(nodes => nodes.every(node => getComputedStyle(node).opacity === "1")), `${theme}: stages must not be faded out`);
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${theme}/${width}: page bounds`);
    if (process.env.PKM_RELEASE_UI_SCREENSHOT && width === 390) await page.screenshot({ path:`${process.env.PKM_RELEASE_UI_SCREENSHOT}-dashboard-${theme}.png`, fullPage:true });
  }
  assert.deepEqual(errors, []);
});

test("Run uses a rounded rectangle, displays only live activity, and distinguishes missing records from zero", { timeout:30000 }, async t => {
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1100, height:900 } });
  await page.setContent('<main id="host"></main>');
  await page.addStyleTag({ path:path.join(__dirname, "../src/webview/agent-harness.css") });
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  const data = fixture();
  Object.assign(data, { todos:[], runs:[], actionRuns:[] });
  data.harness = { state:"running", currentPhase:{ kind:"tool", label:"Calling read_file" }, attempts:[
    { messageId:"earlier", status:"complete", memory:{ blocks:[{kind:"focus-topic"}] }, toolCalls:[],
      retrieval:[{kind:"selection",receipt:{candidates:[{id:"n",label:"Recorded evidence",selected:true}]}}] },
    { messageId:"latest", status:"running", toolCalls:[{name:"read_file",status:"running"}] }
  ] };
  await page.evaluate(initial => {
    window.controller = PkmAgentHarness.mount(document.getElementById("host"), { initial, request:() => new Promise(() => {}) });
    window.controller.showLifecycle();
  }, data);
  const run = page.locator('.pkm-harness-stage[data-stage=run]');
  assert.equal(await run.locator(".pkm-harness-current-activity").innerText(), "read_file");
  const shape = await run.evaluate(node => ({ radius:getComputedStyle(node).borderRadius, width:node.clientWidth, height:node.clientHeight }));
  assert.equal(shape.radius, "12px");
  assert(shape.width > shape.height, "Run is a rectangle, not a circle");
  const failed = JSON.parse(JSON.stringify(data));
  failed.harness.state = "failed";
  Object.assign(failed.harness.attempts[1], { status:"failed", toolCalls:undefined, validation:{error:"Failed before model output"} });
  await page.evaluate(value => window.controller.update(value, true), failed);
  assert.equal(await run.locator(".pkm-harness-current-activity").count(), 0, "past activities disappear");
  await run.click();
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /Run \(last recorded\)/);
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /not recorded/);
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /Failed before model output/);
  assert.equal(await page.locator(".pkm-harness-ring-summary,.pkm-harness-ring").count(), 0);
  const dashboard = page.getByRole("region", { name:"Agent runtime dashboard" });
  await page.getByRole("tab", {name:"Memory / Profiles",exact:true}).click();
  assert.match(await page.getByRole("tabpanel").innerText(), /No Memory preparation receipt/);
  const recorded = JSON.parse(JSON.stringify(failed));
  Object.assign(recorded.harness.attempts[1], {
    toolCalls:[{id:"r1",name:"read_chat_result",status:"complete"},{id:"r2",name:"read_chat_result",status:"complete"}],
    memory:{blocks:Array.from({length:4},()=>({kind:"earlier-message"}))},
    retrieval:Array.from({length:6},()=>({kind:"sent-round",receipt:{candidates:[{id:"r",selected:true}]}}))
  });
  await page.evaluate(value => { window.controller.update(value, true); window.controller.showLifecycle(); }, recorded);
  await run.click();
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /2 \(0 running, 0 failed\)/);
  await page.getByRole("tab", {name:"Memory / Profiles",exact:true}).click();
  assert.match(await page.getByRole("tabpanel").innerText(), /earlier-message: 4 block/);
  await page.getByRole("tab", {name:"Retrieval flow",exact:true}).click();
  await page.getByText("Piece categories and evidence",{exact:true}).click();
  assert.equal(await page.getByRole("list",{name:"Retrieval piece categories"}).getByRole("listitem").count(),1);
  await page.getByRole("combobox", {name:"Attempt records"}).selectOption("earlier");
  assert.match(await page.getByRole("tabpanel").innerText(), /Candidates: 1/);
  await page.getByRole("tab", {name:"Memory / Profiles",exact:true}).click();
  assert.match(await page.getByRole("tabpanel").innerText(), /focus-topic: 1 block/);
  await page.getByRole("tab", {name:"Recipe / Action graphs",exact:true}).click();
  assert.match(await page.getByRole("tabpanel").innerText(), /No available explicit Recipe/);
});

test("Agent runtime dashboard has a full-width diagnostic log, recorded parameters and simultaneous two-column diagrams", { timeout:30000 }, async t => {
  const data = fixture(), attempt = data.harness.attempts[1], methods = [];
  attempt.model = "fixture-model";
  attempt.validation = { reportedUsage:{ inputTokens:100, outputTokens:20, reasoningTokens:5 } };
  attempt.memory = { blocks:[{ kind:"focus-topic", piece:"topic", characters:400 }, { kind:"earlier-message", piece:"message", characters:900 }] };
  attempt.retrieval = [{ kind:"selection", receipt:{ phase:"prepared", candidates:[{ id:"n1", selected:true }, { id:"n2", selected:false }] } }];
  attempt.progress = { transitions:[{ label:'<script>window.__unsafe=true</script>', status:"failed", at:1 }] };
  attempt.budgetReceipts = [{ round:0, transport:{ provider:"http" }, requested:{ contextWindow:4096 },
    effective:{ outputTokens:512 }, ledger:{ thinkingPolicy:"provider-default", entries:[] } }];
  const server = await createNativeHarnessServer({ extensionPath:path.join(__dirname, ".."), sessionId,
    access() {}, async request(method) { methods.push(method); return data; } });
  t.after(() => server.dispose());
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({ viewport:{ width, height:900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(server.url);
    const dashboard = page.getByRole("region", { name:"Agent runtime dashboard" });
    const log = page.getByRole("log", { name:"Latest runtime diagnostics" });
    await log.waitFor();
    await log.locator("summary").click();
    assert.match(await log.innerText(), /ERROR \/.*<script>/);
    assert.equal(await page.evaluate(() => Boolean(window.__unsafe)), false);
    const parameters = page.getByRole("table", { name:"Recorded runtime parameters" });
    await dashboard.getByText("Runtime parameters",{exact:true}).click();
    assert.match(await parameters.innerText(), /fixture-model/);
    assert.match(await parameters.innerText(), /100 \/ 20/);
    assert.match(await parameters.innerText(), /Provider default \(no override\)/);
    const geometry = await dashboard.evaluate(node => {
      const grid = node.querySelector(".pkm-harness-diagram-grid");
      return { width:node.clientWidth, columns:getComputedStyle(grid).gridTemplateColumns.split(" ").length,
        log:node.querySelector('[role="log"]').getBoundingClientRect().width };
    });
    assert.equal(geometry.columns, 2);
    assert(geometry.log >= geometry.width - 2, "diagnostics span the entire dashboard");
    assert.equal(await dashboard.locator(".pkm-harness-diagram-thumbnail").count(), 4);
    assert.equal(await page.getByRole("tablist",{name:"Diagram details"}).getByRole("tab").count(),4);
    assert.equal(await page.locator(".pkm-harness-ring-summary").count(),0);
    await page.getByRole("tab", {name:"Memory / Profiles",exact:true}).click();
    assert.match(await page.getByRole("tabpanel").innerText(), /focus-topic: 1 block/);
    await page.getByRole("tab", {name:"Retrieval flow",exact:true}).click();
    assert.match(await page.getByRole("tabpanel").innerText(), /Selected: 1/);
    await page.getByRole("tab", {name:"Harness flow",exact:true}).click();
    await page.getByRole("button", { name:"Current execution", exact:true }).click();
    await page.locator('.pkm-harness-node').first().waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []);
    await page.close();
  }
  assert(methods.every(method => method === "snapshot"), "dashboard never dispatches execution or summary calls");
});

test("Dashboard shows recorded persistent Profiles and does not let an empty retrieval tail hide prior candidates", { timeout:30000 }, async t => {
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{width:1000,height:900} });
  await page.setContent('<main id="host"></main>');
  await page.addScriptTag({path:path.join(__dirname,"../src/webview/agent-harness.js")});
  const data = fixture(), attempt = data.harness.attempts[1];
  attempt.profileContext = {user:{name:"Explicit user",revision:3,preferences:"Concise evidence",boundaries:"No production restarts"}};
  attempt.retrieval = [
    {kind:"knowledge-recall",receipt:{candidates:[
      {id:"memory-deadbeef",label:"Actual source hash deadbeef",kind:"note",selected:true},
      {id:"memory-cafebabe",label:"Another source hash cafebabe",kind:"note",selected:false},
      {id:"profile-secret",label:"private profile locator",kind:"memory",selected:true,evidenceState:"sent"},
    ]}},
    {kind:"sent-round",receipt:{candidates:[]}},
  ];
  await page.evaluate(initial => { window.controller = PkmAgentHarness.mount(document.getElementById("host"),{initial,request:async()=>initial}); },data);
  await page.getByRole("tab", {name:"Memory / Profiles",exact:true}).click();
  const memory = page.getByRole("tabpanel");
  assert.match(await memory.innerText(), /User Profile[\s\S]*Explicit user · r3[\s\S]*Agent Profile[\s\S]*Not recorded/);
  assert(await memory.getByText("Profile snapshot recorded for this attempt",{exact:true}).evaluate(node => node.parentElement.open));
  assert.match(await memory.innerText(),/Concise evidence[\s\S]*No production restarts/);
  await page.getByRole("tab", {name:"Retrieval flow",exact:true}).click();
  await page.getByText("Piece categories and evidence",{exact:true}).click();
  assert.match(await page.getByRole("tabpanel").innerText(),/note[\s\S]*2 piece[\s\S]*1 selected[\s\S]*memory[\s\S]*1 piece[\s\S]*1 selected \/ 1 sent/);
  assert.match(await page.getByRole("tabpanel").locator(".pkm-harness-chosen-piece title").first().textContent(),/Actual source hash deadbeef/);
  assert.doesNotMatch(await page.locator(".pkm-harness-diagram-grid").innerText(),/deadbeef|cafebabe|profile-secret/);
  assert.equal(await page.getByRole("list",{name:"Retrieval piece categories"}).getByRole("listitem").count(),2);
  const selectedTab = page.getByRole("tab",{name:"Retrieval flow",exact:true});
  await selectedTab.focus(); await selectedTab.press("ArrowRight");
  assert.equal(await page.getByRole("tab",{name:"Harness flow",exact:true}).getAttribute("aria-selected"),"true");
  await page.getByRole("tab",{name:"Harness flow",exact:true}).press("Home");
  assert.equal(await page.getByRole("tab",{name:"Harness flow",exact:true}).getAttribute("aria-selected"),"true");
  await page.getByRole("tab", {name:"Harness flow",exact:true}).click();
  assert.equal(await page.getByRole("heading",{name:"Harness flow",exact:true}).count(),1);
});

test("Retrieval pool samples 125 pieces, retains all six selected connections and scales without source hashes", {timeout:30000},async t=>{
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const data=fixture(),attempt=data.harness.attempts[1];
  attempt.retrieval=[{kind:"selection",receipt:{candidates:Array.from({length:125},(_,index)=>({
    id:`private-hash-${index}`,label:`Secret source ${index}`,kind:index%2?"memory":"note",
    sourceUri:`pkm://notes/source-${index}`,method:"lexical",score:0.9,
    reason:index>=119?"Selected within budget":"Outside budget",
    selected:index>=119,evidenceState:index>=122?"sent":"selected",
  }))}}];
  for(const width of [1280,390]){
    const page=await browser.newPage({viewport:{width,height:1100}});
    await page.setContent('<main id="host"></main>');
    await page.addStyleTag({path:path.join(__dirname,"../src/webview/agent-harness.css")});
    await page.addScriptTag({path:path.join(__dirname,"../src/webview/agent-harness.js")});
    await page.evaluate(initial=>{window.flowController=PkmAgentHarness.mount(document.getElementById("host"),{initial,request:async()=>initial});},data);
    await page.getByRole("tab",{name:"Retrieval flow",exact:true}).click();
    const detail=page.getByRole("tabpanel"),svg=detail.getByRole("group",{name:/Retrieval selection/});
    assert.equal(await svg.locator(".pkm-harness-pool-piece").count(),32);
    assert.equal(await svg.locator(".pkm-harness-chosen-piece").count(),6);
    assert.equal(await svg.locator(".pkm-harness-piece-link").count(),6);
    assert.equal(await svg.locator('.pkm-harness-chosen-piece[data-sent=true]').count(),3);
    assert.equal(await svg.locator(".pkm-harness-context-link").count(),3,"only sent evidence connects to model context");
    assert.equal(await svg.locator(".pkm-harness-selection-gate").count(),1);
    const matching=await svg.evaluate(node=>[...node.querySelectorAll(".pkm-harness-piece-link")].every(link=>
      node.querySelector(`.pkm-harness-pool-piece[data-selected=true][data-piece="${link.dataset.piece}"]`)&&
      node.querySelector(`.pkm-harness-chosen-piece[data-piece="${link.dataset.piece}"]`)));
    assert(matching,"every connection originates in an actual sampled selected candidate");
    assert.match(await detail.innerText(),/Candidates: 125[\s\S]*Selected: 6[\s\S]*Sent: 3/);
    assert.match(await detail.innerText(),/32 \/ 125 recorded pieces shown/);
    assert.match(await svg.locator('.pkm-harness-chosen-piece title').first().textContent(),/Secret source 119[\s\S]*source-119[\s\S]*Selected within budget/);
    assert.doesNotMatch(await page.locator(".pkm-harness-diagram-grid").innerHTML(),/private-hash|Secret source/);
    await svg.getByRole("button",{name:"Inspect selected piece 120: memory",exact:true}).focus();
    await page.keyboard.press("Enter");
    assert.match(await detail.locator('[aria-label="Retrieval piece evidence"]').innerText(),/source-119[\s\S]*lexical[\s\S]*Selected within budget[\s\S]*transmission not established/);
    assert.equal(await page.locator('.pkm-harness-diagram-thumbnail[data-diagram=retrieval] .pkm-harness-piece-link').count(),6);
    const box=await svg.boundingBox();assert(box.width<=width&&box.width>0);
    if(process.env.PKM_RING_SCREENSHOT) await detail.screenshot({path:`${process.env.PKM_RING_SCREENSHOT}-retrieval-${width}.png`});
    const many=structuredClone(data);
    many.harness.attempts[1].retrieval[0].receipt.candidates.forEach(item=>{item.selected=true;});
    await page.evaluate(value=>window.flowController.update(value,true),many);
    assert.equal(await detail.locator(".pkm-harness-piece-link").count(),24,"large selections remain explicitly bounded");
    assert.match(await detail.innerText(),/Selected: 125[\s\S]*24 selected connections shown/);
    many.harness.attempts[1].retrieval[0].receipt.candidates.forEach(item=>{item.selected=false;item.evidenceState="candidate";});
    await page.evaluate(value=>window.flowController.update(value,true),many);
    assert.equal(await detail.locator(".pkm-harness-piece-link").count(),0,"unselected samples never fabricate selection links");
    assert.match(await detail.innerText(),/None recorded/);
    await page.close();
  }
});

test("Shared pyramid shows the 3-Level Knowledge Hierarchy with mid-term abstraction levels and lazy evidence inspection", {timeout:30000},async t=>{
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const data=fixture(),attempt=data.harness.attempts[1];data.memoryStoreReader=true;
  attempt.memory={blocks:[{kind:"focus-topic",piece:"topic:one"},{kind:"earlier-message",piece:"message:one"}]};
  attempt.budgetReceipts=[{round:0,status:"sent",contextPlan:{manifest:[{referenceIds:["memory:topic:one"]}]}}];
  const store={pieces:[
    {id:"topic:one",kind:"topic",level:1,revision:2,summary:"stored summary",summary_current:false},
    {id:"message:one",kind:"message",level:0,revision:1,summary_current:false},
  ],edges:[{parent:"topic:one",child:"message:one",relation:"abstracts"}]};
  for(const width of [1280,390]){
    const page=await browser.newPage({viewport:{width,height:1100}});
    await page.setContent('<main id="host"></main>');
    await page.addStyleTag({path:path.join(__dirname,"../src/webview/agent-harness.css")});
    await page.addScriptTag({path:path.join(__dirname,"../src/webview/agent-harness.js")});
    await page.evaluate(({data,store})=>{
      window.reads=[];window.memoryController=PkmAgentHarness.mount(document.getElementById("host"),{initial:data,request:async(method)=>{
        window.reads.push(method);
        if(method==="memoryOverview")return store;
        if(method==="memoryPiece")return {status:"ready",summary:{body:"<img src=x>Stored source evidence"},statements:[]};
        throw new Error(`Unexpected request: ${method}`);
      }});
    },{data,store});
    const thumbnail=page.locator('.pkm-harness-diagram-thumbnail[data-diagram="memory"]');
    await thumbnail.locator("svg.pkm-harness-memory-graph").waitFor();
    assert.deepEqual(await page.evaluate(()=>window.reads),["memoryOverview"],"the thumbnail fetches one scoped overview without a mouse click");
    await page.getByRole("tab",{name:"Memory / Profiles",exact:true}).click();
    const detail=page.getByRole("tabpanel"),tiers=detail.getByRole("group",{name:"3-Level Knowledge Hierarchy",exact:true});
    await tiers.waitFor();
    assert.equal(await tiers.locator("[data-memory-tier]").count(),3);
    assert(await tiers.locator('[data-memory-tier] > span').evaluateAll(nodes=>nodes.every(node=>parseFloat(getComputedStyle(node).fontSize)>=12)),"narrow diagrams retain readable, unscaled tier text");
    assert.match(await tiers.locator('[data-memory-tier=cache]').getAttribute("aria-label"),/1 recorded messages/);
    assert.match(await tiers.locator('[data-memory-tier=memory]').getAttribute("aria-label"),/2 displayed pieces/);
    assert.match(await tiers.locator('[data-memory-tier=disk]').getAttribute("aria-label"),/not a Knowledge Root inventory/);
    await detail.getByText("Mid-term knowledge: stored abstraction levels and evidence",{exact:true}).click();
    const graph=detail.getByRole("group",{name:"Stored Memory Piece abstraction graph",exact:true});
    await graph.waitFor();
    assert.equal(await graph.locator(".pkm-harness-memory-layer").count(),2);
    assert.equal(await graph.locator(".pkm-harness-memory-edge").count(),1);
    assert.equal(await graph.locator('[data-memory-state=sent]').count(),1);
    assert.equal(await graph.locator('[data-memory-state=prepared]').count(),1);
    assert.match(await graph.locator('.pkm-harness-memory-piece title').first().textContent(),/topic:one[\s\S]*revision 2[\s\S]*stored summary/);
    await graph.getByRole("button",{name:"Inspect topic, level 1, piece 1",exact:true}).press("Enter");
    const evidence=detail.locator('[aria-label="Stored Memory piece evidence"]');
    await evidence.getByText(/Stored source evidence/).waitFor();
    assert.equal(await evidence.locator("img,script").count(),0);
    assert.deepEqual(await page.evaluate(()=>window.reads),["memoryOverview","memoryPiece"]);
    await page.evaluate(value=>{for(let i=0;i<30;i++)window.memoryController.update(value,true);},data);
    assert.deepEqual(await page.evaluate(()=>window.reads),["memoryOverview","memoryPiece"],"unchanged snapshots reuse the overview rather than repeatedly querying storage");
    if(process.env.PKM_RING_SCREENSHOT) await detail.screenshot({path:`${process.env.PKM_RING_SCREENSHOT}-memory-${width}.png`});
    const prepared=structuredClone(data);prepared.harness.attempts[1].budgetReceipts[0].status="prepared";
    await page.evaluate(value=>window.memoryController.update(value,true),prepared);
    assert.equal(await graph.locator('[data-memory-state=sent]').count(),0,"a prepared round is never proof of transmission");
    const changed=structuredClone(prepared);
    changed.harness.attempts[1].memory.turn="new-memory-turn";
    await page.evaluate(value=>window.memoryController.update(value,true),changed);
    await thumbnail.locator("svg.pkm-harness-memory-graph").waitFor();
    assert.equal(await page.evaluate(()=>window.reads.filter(method=>method==="memoryOverview").length),2,"new Memory evidence refreshes the thumbnail without interaction");
    await page.close();
  }
});

test("Memory thumbnail reports read failures without interaction and does not retry on every snapshot",async t=>{
  const browser=await chromium.launch({headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent('<main id="host"></main>');
  await page.addScriptTag({path:path.join(__dirname,"../src/webview/agent-harness.js")});
  const data=fixture();data.memoryStoreReader=true;
  await page.evaluate(data=>{
    window.reads=[];
    window.controller=PkmAgentHarness.mount(document.getElementById("host"),{initial:data,request:async method=>{
      reads.push(method);throw new Error("Memory inspection unavailable");
    }});
  },data);
  const thumb=page.locator('.pkm-harness-diagram-thumbnail[data-diagram="memory"]');
  await thumb.getByText("Memory inspection unavailable",{exact:true}).waitFor();
  await page.evaluate(data=>{for(let i=0;i<30;i++)controller.update(data,true);},data);
  assert.deepEqual(await page.evaluate(()=>reads),["memoryOverview"],"failed automatic reads stay explicit and cached until evidence changes or manual refresh");
});

test("production browser: round ledger distinguishes provider usage, estimates and unknown thinking without model requests", { timeout:60000 }, async t => {
  const data = fixture(), methods = [];
  const receipt = {
    schema:"pkm.chat.budget/v1", at:1, round:0, modelId:"fixture", countingMethod:"utf8-byte-estimate",
    requested:{ contextWindow:4096, outputTokens:512, modelTimeoutMs:1800000, activeReviewMs:1800000, toolRoundReview:30 },
    effective:{ inputBudget:3584, outputTokens:512 }, consumed:{ estimatedInputTokens:1000, activeMs:50 },
    selectedReferenceIds:[], status:"sent"
  };
  receipt.ledger = createChatBudgetLedger(receipt, { currency:"USD" });
  recordChatBudgetUsage(receipt.ledger, { inputTokens:100, outputTokens:10 });
  recordChatBudgetRuntime(receipt.ledger, 50, 45050, 1);
  data.harness.attempts[1].budgetReceipts = [receipt];
  const server = await createNativeHarnessServer({ extensionPath:path.join(__dirname, ".."), sessionId,
    access() {}, async request(method) { methods.push(method); assert.equal(method, "snapshot"); return data; } });
  t.after(() => server.dispose());
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({ viewport:{ width, height:900 } });
    await page.goto(server.url);
    await page.getByRole("button", { name:"Full execution graph", exact:true }).click();
    const expand = title => page.getByRole("button", { name:`Open subgraph: ${title}`, exact:true }).click();
    await expand("Implement and validate"); await expand("Fix the failing test"); await expand("Attempt 2");
    await expand("1 prepared rounds"); await expand("Round 0");
    await page.getByRole("button", { name:"Provider input (tokens)", exact:true }).click();
    assert.match(await page.locator(".pkm-harness-inspector").innerText(), /provider-reported/);
    await page.getByRole("button", { name:"Planned input (tokens)", exact:true }).click();
    assert.match(await page.locator(".pkm-harness-inspector").innerText(), /estimated/);
    await page.getByRole("button", { name:"Thinking (Provider default) (tokens)", exact:true }).click();
    assert.match(await page.locator(".pkm-harness-inspector").innerText(), /not report this quantity separately/);
    await page.getByRole("button", { name:"User/approval/continuation wait (milliseconds)", exact:true }).click();
    assert.match(await page.locator(".pkm-harness-inspector").innerText(), /45000/);
    assert.equal(await page.locator(".pkm-harness-node .pkm-harness-port").count(), 0, "Accounting is not executable");
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No page overflow at ${width}px`);
    await page.close();
  }
  assert(methods.length > 0 && methods.every(method => method === "snapshot"));
});

test("production browser: invocation accounting remains navigable before any model round and never becomes executable", { timeout:60000 }, async t => {
  const data = fixture(), methods = [], attempt = data.harness.attempts[1];
  delete attempt.budgetReceipts;
  attempt.invocationBudgets = [{
    schema: "pkm.chat.invocation-budget/v1", id: "retrieval:knowledge-provider", owner: "retrieval",
    label: "Knowledge provider guard (not materialization)", status: "unavailable",
    startedAt: 1000, finishedAt: 6010, elapsedMs: 5010, activeMs: 5010, userWaitMs: 0,
    timingSource: "pkm.invocation-clock-excluding-tracked-user-wait",
    deadlineMs: { value: 5000, source: "retrieval.guard.deadlineMs", method: "configured" }, detail: "Retrieval exceeded its deadline.",
  }, {
    schema: "pkm.chat.invocation-budget/v1", id: "tool:original-call", owner: "tool", label: "run_process", status: "interrupted",
    startedAt: 7000, elapsedMs: 1200, activeMs: 200, userWaitMs: 1000,
    timingSource: "pkm.invocation-clock-excluding-tracked-user-wait",
    detail: "Completion and termination are unknown; no tool-wide deadline was instrumented.",
  }];
  const server = await createNativeHarnessServer({ extensionPath:path.join(__dirname, ".."), sessionId,
    access() {}, async request(method) { methods.push(method); assert.equal(method, "snapshot"); return data; } });
  t.after(() => server.dispose());
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({ viewport:{ width, height:900 } });
    await page.goto(server.url);
    await page.getByRole("button", { name:"Full execution graph", exact:true }).click();
    const expand = title => page.getByRole("button", { name:`Open subgraph: ${title}`, exact:true }).click();
    await expand("Implement and validate"); await expand("Fix the failing test"); await expand("Attempt 2");
    await expand("2 observed invocations");
    await page.getByRole("button", { name:"Knowledge provider guard (not materialization)", exact:true }).click();
    const retrieval = await page.locator(".pkm-harness-inspector").innerText();
    assert.match(retrieval, /unavailable/);
    assert.match(retrieval, /5010/);
    assert.match(retrieval, /configured/);
    await page.getByRole("button", { name:"run_process", exact:true }).click();
    const tool = await page.locator(".pkm-harness-inspector").innerText();
    assert.match(tool, /interrupted/);
    assert.match(tool, /userWaitMs/);
    assert.match(tool, /1000/);
    assert.match(tool, /termination are unknown/);
    assert.equal(await page.locator(".pkm-harness-node .pkm-harness-port").count(), 0);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No page overflow at ${width}px`);
    await page.close();
  }
  assert(methods.length > 0 && methods.every(method => method === "snapshot"));
});

test("production browser: public progress and conclusion are original output, safely rendered and refreshed without summary calls", { timeout:30000 }, async t => {
  const data = fixture(), methods = [];
  const attempt = data.harness.attempts[1];
  attempt.status = "streaming";
  attempt.publicOutputs = [
    { round:0, start:0, end:16, hasToolCalls:true, text:"Inspect evidence" },
    { round:1, start:16, end:23, text:"Partial" },
  ];
  const server = await createNativeHarnessServer({ extensionPath:path.join(__dirname, ".."), sessionId,
    access() {}, async request(method) { methods.push(method); assert.equal(method, "snapshot"); return data; } });
  t.after(() => server.dispose());
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.getByRole("button", { name:"Full execution graph", exact:true }).click();
  const expand = title => page.getByRole("button", { name:`Open subgraph: ${title}`, exact:true }).click();
  await expand("Implement and validate");
  await expand("Fix the failing test");
  await expand("Attempt 2");
  await expand("Agent explanation / response");
  await page.getByRole("button", { name:"Progress explanation / round 1", exact:true }).click();
  assert.equal(await page.locator(".pkm-harness-inspector pre").innerText(), "Inspect evidence");
  await page.getByRole("button", { name:"Live response", exact:true }).click();
  const original = '<img src=x onerror="window.unexpectedCode=true"> Conclusion: inspect only.';
  attempt.publicOutputs[1].text = original;
  attempt.publicOutputs[1].end = 16 + original.length;
  attempt.status = "complete";
  server.changed();
  await page.getByRole("button", { name:"Final response / conclusion", exact:true }).waitFor();
  await page.waitForFunction(text => document.querySelector(".pkm-harness-inspector pre")?.textContent === text, original);
  assert.equal(await page.locator(".pkm-harness-inspector img").count(), 0);
  assert.equal(await page.evaluate(() => window.unexpectedCode), undefined);
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /No extra summary\/model request/);
  assert.equal(await page.locator(".pkm-harness-port").count(), 0, "Public explanations do not invent execution ports");
  await page.getByRole("button", { name:"Back to parent", exact:true }).click();
  await page.locator(".pkm-harness-viewport").getByRole("button", { name:"Agent explanation / response", exact:true }).waitFor();
  assert(methods.length > 0 && methods.every(method => method === "snapshot"));
});

test("production browser: nested tabs, Recipe previews, retries, refresh and dual-window state", { timeout:60000 }, async t => {
  let data = fixture(), allowed = true, snapshots = 0;
  const originalFailure = JSON.stringify(data.harness.attempts[0]);
  const server = await createNativeHarnessServer({ extensionPath:path.join(__dirname, ".."), sessionId,
    access() { if (!allowed) throw new Error("The Session was deleted or moved."); },
    async request(method) { if (method === "snapshot") { snapshots++; return data; } return "x".repeat(2001); } });
  t.after(() => server.dispose());
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1280, height:800 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(server.url);
  await page.getByRole("button", { name:"Full execution graph", exact:true }).click();
  await page.getByRole("heading", { name:data.task }).waitFor();
  const expand = title => page.getByRole("button", { name:`Open subgraph: ${title}`, exact:true }).click();
  const parent = () => page.getByRole("button", { name:"Back to parent", exact:true }).click();
  await page.locator(".pkm-harness-node.ignored").getByText("IGNORED / not executed", { exact:true }).waitFor();
  await expand("Implement and validate");
  await page.getByRole("button", { name:"Recipe: Development", exact:true }).click();
  assert.match(await page.locator("dialog").innerText(), /Pinned development v7/);
  await page.keyboard.press("Escape");
  await expand("Development");
  await expand("Debug");
  await page.getByRole("button", { name:"Inspect evidence", exact:true }).waitFor();
  await parent();
  await page.getByRole("button", { name:"Debug", exact:true }).waitFor();
  await parent();
  await expand("Fix the failing test");
  await page.getByRole("button", { name:"Attempt 1", exact:true }).click();
  await page.getByRole("slider", { name:"Graph zoom" }).focus();
  await page.keyboard.press("End");
  await page.locator(".pkm-harness-viewport").evaluate(node => { node.scrollTop = 70; });
  await page.getByRole("button", { name:"Attempt 1", exact:true }).evaluate(node => node.focus({ preventScroll:true }));
  const tabs = await page.getByRole("navigation", { name:"Open subgraphs", exact:true }).getByRole("button").count();
  const beforeTop = await page.locator(".pkm-harness-viewport").evaluate(node => node.scrollTop);
  data.harness.attempts.push({ ...data.harness.attempts[1], messageId:"m3", attemptId:"a3", attempt:3, retryOf:"a2", status:"complete" });
  server.changed();
  await page.getByRole("button", { name:"Attempt 3", exact:true }).waitFor();
  assert.equal(await page.getByRole("navigation", { name:"Open subgraphs", exact:true }).getByRole("button").count(), tabs);
  assert.equal(await page.getByRole("slider", { name:"Graph zoom" }).inputValue(), "150");
  assert.equal(await page.locator(".pkm-harness-viewport").evaluate(node => node.scrollTop), beforeTop);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Attempt 1");
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /a1/);
  assert.equal(JSON.stringify(data.harness.attempts[0]), originalFailure);
  const auto = page.getByRole("checkbox");
  await auto.uncheck();
  const baseline = snapshots;
  data.harness.attempts[1].status = "complete";
  server.changed();
  await page.waitForTimeout(150);
  assert.equal(snapshots, baseline, "paused automatic mode does not issue a snapshot request on events");
  await page.getByRole("button", { name:"Refresh", exact:true }).click();
  await page.locator('[data-node-id="a2"] strong').filter({ hasText: /^complete$/ }).waitFor();
  await expand("Attempt 1");
  await expand("1 recorded calls");
  await expand("run_process");
  await page.getByRole("button", { name:"Recorded arguments", exact:true }).click();
  assert.match(await page.locator(".pkm-harness-inspector pre").innerText(), /<script>not code<\/script>/);
  assert.equal(await page.locator(".pkm-harness script").count(), 0);
  await page.getByRole("button", { name:"Preview (2000/2001 characters)", exact:true }).click();
  await page.getByRole("button", { name:"Load full recorded result", exact:true }).click();
  await page.locator(".pkm-harness-inspector pre").filter({ hasText: /^x{2001}$/ }).waitFor();
  await parent(); await parent(); await parent();
  await expand("Attempt 2");
  await expand("1 recorded calls");
  await expand("mcp_action_call");
  await expand("fixture.script");
  await expand("branch");
  await page.locator(".pkm-harness-node.ignored").getByText("IGNORED / not executed", { exact:true }).waitFor();
  await page.getByRole("button", { name:"branch/then/skipped", exact:true }).click();
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /unnecessary component/);
  const second = await browser.newPage();
  await second.goto(server.url);
  await second.getByRole("heading", { name:data.task }).waitFor();
  data.task = "Shared authoritative update";
  server.changed();
  await second.getByRole("heading", { name:data.task }).waitFor();
  assert.equal(await page.getByRole("heading", { name:data.task }).count(), 0);
  await page.getByRole("button", { name:"Refresh", exact:true }).click();
  await page.getByRole("heading", { name:data.task }).waitFor();
  allowed = false;
  server.changed();
  await page.getByRole("button", { name:"Refresh", exact:true }).click();
  await page.getByRole("alert").filter({ hasText:"deleted or moved" }).waitFor();
  allowed = true;
  await page.getByRole("button", { name:"Refresh", exact:true }).click();
  await page.waitForFunction(() => document.querySelector(".pkm-harness-error").textContent === "");
  assert.deepEqual(errors, []);
});

test("shared renderer: manual refresh survives an in-flight auto request and disposal", { timeout:30000 }, async t => {
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main id="host"></main>');
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  await page.evaluate(initial => {
    window.requests = [];
    window.controller = PkmAgentHarness.mount(document.getElementById("host"), {
      initial, request() { return new Promise(resolve => window.requests.push(resolve)); }
    });

    void window.controller.refresh();
  }, fixture());
  await page.getByRole("checkbox").uncheck();
  await page.evaluate(() => void window.controller.refresh(true));
  await page.evaluate(data => window.requests[0](data), fixture());
  await page.waitForFunction(() => window.requests.length === 2);
  await page.evaluate(data => window.requests[1](data), { ...fixture(), task:"Manual result" });
  await page.getByRole("heading", { name:"Manual result", exact:true }).waitFor();
  await page.evaluate(() => { window.controller.dispose(); window.controller.notify(); });
  assert.equal(await page.evaluate(() => window.requests.length), 2);
  assert.equal(await page.locator(".pkm-harness").count(), 0);
});

test("shared renderer reconciles at 30 seconds, pauses while hidden, and releases detached views", { timeout:30000 }, async t => {
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.clock.install({ time:new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await page.setContent('<main id="host"></main>');
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  await page.evaluate(initial => {
    window.requests = 0; window.hidden = false;
    Object.defineProperty(document, "visibilityState", { configurable:true, get:() => window.hidden ? "hidden" : "visible" });
    window.controller = PkmAgentHarness.mount(document.getElementById("host"), {
      initial, async request() { window.requests++; return initial; }
    });
  }, fixture());
  await page.clock.runFor(29999);
  assert.equal(await page.evaluate(() => window.requests), 0);
  await page.clock.runFor(1);
  assert.equal(await page.evaluate(() => window.requests), 1);
  await page.evaluate(() => { window.hidden = true; window.controller.notify(); });
  await page.clock.runFor(30000);
  assert.equal(await page.evaluate(() => window.requests), 1);
  await page.evaluate(() => { window.hidden = false; document.dispatchEvent(new Event("visibilitychange")); });
  assert.equal(await page.evaluate(() => window.requests), 2);
  await page.evaluate(() => window.controller.root.remove());
  await page.clock.runFor(30000);
  assert.equal(await page.evaluate(() => window.requests), 2);
  await page.evaluate(() => { window.controller.attach(document.getElementById("host")); window.controller.notify(); });
  assert.equal(await page.evaluate(() => window.requests), 3);
  await page.evaluate(() => window.controller.dispose());
  await page.clock.runFor(30000);
  assert.equal(await page.evaluate(() => window.requests), 3);
});

test("production browser: explicit Step ownership, ignored reasons and prepared budget authority", { timeout:30000 }, async t => {
  const data = fixture(), attempt = data.harness.attempts[1];
  attempt.harnessReports = [
    { id:"step-start", kind:"step", binding:{ stepId:"inspect" }, summary:"Inspect owned evidence", status:"start", source:"agent-report" },
    { id:"child-first", kind:"step", binding:{ stepId:"read", parentStepId:"inspect", stepAttemptId:"child-first" }, summary:"Read source details", status:"start", source:"agent-report" },
    { id:"child-failed", kind:"step", binding:{ stepId:"read", parentStepId:"inspect", stepAttemptId:"child-first" }, summary:"Read source details", status:"failed", reason:"First read failed", source:"agent-report" },
    { id:"child-retry", kind:"step", binding:{ stepId:"read", parentStepId:"inspect", stepAttemptId:"child-retry" }, summary:"Read source details", status:"start", source:"agent-report" },
    { id:"child-complete", kind:"step", binding:{ stepId:"read", parentStepId:"inspect", stepAttemptId:"child-retry" }, summary:"Read source details", status:"complete", source:"agent-report", evidenceCallIds:["call2"] },
    { id:"step-end", kind:"step", binding:{ stepId:"inspect" }, summary:"Inspect owned evidence", status:"complete", source:"agent-report", evidenceCallIds:["call2"] },
    { id:"step-ignore", kind:"step", binding:{ stepId:"deploy" }, summary:"Do not deploy", status:"ignored", reason:"User prohibited deployment", source:"agent-report" }
  ];
  attempt.toolCalls[0].harnessBinding = { stepId:"read", stepAttemptId:"child-retry" };
  attempt.budgetReceipts = [{ round:1, status:"prepared", countingMethod:"utf8-byte-estimate", effective:{ inputBudget:4096 } }];
  const server = await createNativeHarnessServer({ extensionPath:path.join(__dirname, ".."), sessionId,
    access() {}, async request() { return data; } });
  t.after(() => server.dispose());
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(server.url);
  await page.getByRole("button", { name:"Full execution graph", exact:true }).click();
  const expand = title => page.getByRole("button", { name:`Open subgraph: ${title}`, exact:true }).click();
  await expand("Implement and validate"); await expand("Fix the failing test"); await expand("Attempt 2");
  await page.getByRole("button", { name:"Do not deploy", exact:true }).click();
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /User prohibited deployment/);
  await page.locator(".pkm-harness-node.ignored").getByText("IGNORED / not executed", { exact:true }).waitFor();
  await expand("Inspect owned evidence");
  await expand("Read source details");
  await page.getByRole("button", { name:"Step attempt 1", exact:true }).click();
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /First read failed/);
  await expand("Step attempt 2");
  await page.getByRole("button", { name:"mcp_action_call", exact:true }).waitFor();
  for (let index = 0; index < 3; index++) await page.getByRole("button", { name:"Back to parent", exact:true }).click();
  await expand("1 prepared rounds");
  await page.getByRole("button", { name:"Round 1", exact:true }).click();
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /utf8-byte-estimate/);
  assert.equal(await page.locator(".pkm-harness-node .pkm-harness-port").count(), 0,
    "Prepared budget observations never acquire execution ports");
});

test("shared renderer: live overview locates the current path, bindings and blocked state", { timeout:30000 }, async t => {
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion:"reduce" });
  await page.setContent('<main id="host"></main>');
  await page.addStyleTag({ path:path.join(__dirname, "../src/webview/agent-harness.css") });
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  await page.evaluate(initial => {
    window.controller = PkmAgentHarness.mount(document.getElementById("host"), { initial, request:() => new Promise(() => {}) });
    window.controller.focusCurrent();
  }, fixture());
  const overview = page.getByRole("region", { name:"Live execution overview" });
  await overview.getByRole("button", { name:"Locate Step Inspect evidence (running)" }).click();
  await page.getByRole("navigation", { name:"Graph ancestors" }).getByRole("button", { name:"Nested debug", exact:true }).waitFor();
  assert.equal(await page.locator(".pkm-harness-node.selected").getAttribute("data-node-id"), "inspect");
  await overview.getByRole("button", { name:/Open Action Run/ }).click();
  assert.equal(await page.locator(".pkm-harness-node", { hasText:"Durable Action receipts" }).count(), 1);
  assert.equal(await overview.locator(".pkm-harness-phase").evaluate(node => getComputedStyle(node.firstChild).animationName), "none");

  const waiting = fixture();
  Object.assign(waiting, { todos:[], runs:[], actionRuns:[] });
  waiting.harness = { ...waiting.harness, state:"awaiting-input", currentPhase:{ kind:"waiting", label:"Waiting for approval" },
    waiting:{ kind:"user", detail:"Waiting for approval" }, attempts:[{ ...waiting.harness.attempts[1], planning:undefined, toolCalls:[] }] };
  await page.evaluate(data => { window.controller.update(data, true); window.controller.focusCurrent(); }, waiting);
  await overview.getByText("Waiting for you: Waiting for approval").waitFor();
  assert.equal(await overview.locator(".pkm-harness-phase").getAttribute("data-phase"), "waiting");
  await overview.getByText("no explicit binding recorded").waitFor();
  await overview.getByText("no Action Run referenced").waitFor();
  await page.evaluate(() => window.controller.dispose());
});

test("shared renderer: compact Harness flow highlights recorded stages, draws arrows and drills into evidence", { timeout:30000 }, async t => {
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:1100, height:900 } });
  await page.setContent('<main id="host"></main>');
  await page.addStyleTag({ path:path.join(__dirname, "../src/webview/agent-harness.css") });
  await page.addScriptTag({ path:path.join(__dirname, "../src/webview/agent-harness.js") });
  const data = fixture();
  data.harness.waiting = { kind:"dependency", detail:"Polling AML job" };
  data.harness.state = "awaiting-result";
  await page.evaluate(initial => {
    window.controller = PkmAgentHarness.mount(document.getElementById("host"), { initial, request:() => new Promise(() => {}) });
    window.controller.showLifecycle();
  }, data);
  const ring = page.getByRole("group", { name:"Harness lifecycle" });
  assert.equal(await page.locator(".pkm-harness-diagram-thumbnail").count(),4);
  assert.equal(await page.getByRole("tablist",{name:"Diagram details"}).getByRole("tab").count(),4);
  const shape = await page.locator(".pkm-harness-diagram-grid").evaluate(node=>{
    const boxes=[...node.children].map(child=>child.getBoundingClientRect());
    return {columns:getComputedStyle(node).gridTemplateColumns.split(" ").length,
      rows:new Set(boxes.map(box=>Math.round(box.top))).size};
  });
  assert.deepEqual(shape,{columns:2,rows:2});
  assert.equal(await ring.locator("li").first().evaluate(node=>getComputedStyle(node,"::after").content),'""');
  assert.equal(await page.locator(".pkm-harness-ring-summary,.pkm-harness-ring").count(),0);
  const current = ring.locator('[aria-current="step"]');
  assert.equal(await current.count(), 1);
  assert.equal(await current.getAttribute("data-stage"), "monitor");
  assert.equal(await current.getAttribute("data-status"), "waiting");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.stage), "monitor");
  await page.getByText("Polling AML job", { exact:false }).first().waitFor();
  if (process.env.PKM_RING_SCREENSHOT) await page.screenshot({ path:`${process.env.PKM_RING_SCREENSHOT}-desktop.png`, fullPage:true });
  await ring.getByRole("button", { name:/^Configure:/ }).click();
  assert.match(await page.locator(".pkm-harness-inspector").innerText(), /Task \/ goal[\s\S]*Debug without deployment/);
  await page.getByRole("button", { name:"Open recorded evidence for Configure" }).click();
  await page.getByRole("navigation", { name:"Graph ancestors" }).getByRole("button", { name:"Lifecycle", exact:true }).click();
  await ring.waitFor();
  await page.getByRole("button", { name:"Full execution graph", exact:true }).click();
  await page.getByRole("button", { name:"Back to parent", exact:true }).click();
  await ring.waitFor();
  await page.setViewportSize({ width:390, height:900 });
  await page.emulateMedia({ reducedMotion:"reduce" });
  assert.equal(await current.evaluate(node => getComputedStyle(node).position), "static");
  if (process.env.PKM_RING_SCREENSHOT) await page.screenshot({ path:`${process.env.PKM_RING_SCREENSHOT}-narrow.png`, fullPage:true });
  await page.evaluate(() => window.controller.dispose());
});
