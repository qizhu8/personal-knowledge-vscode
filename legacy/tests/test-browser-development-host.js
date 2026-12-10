const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { execFile } = require("node:child_process");
const { BrowserDevelopment } = require("../scripts/browser-development");

test("source host browser exercises real document and Chat handlers, verified UI refresh and durable backend restart without a VSIX", { timeout: 600_000 }, async t => {
  const directory = fs.mkdtempSync(path.join(os.homedir(), ".cache/pkm-browser-functional-"));
  const requests = [], events = [];
  let backendReady;
  const restarted = new Promise(resolve => { backendReady = resolve; });
  const browserChildren = new Set(), browserRuns = new Set();
  const model = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/v1/models") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "browser-acceptance" }] })); return;
    }
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") { res.writeHead(404); res.end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ id: "browser-fixture", object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { role: "assistant", content: "Real browser backend acceptance" }, finish_reason: null }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ id: "browser-fixture", object: "chat.completion.chunk",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
  const development = new BrowserDevelopment({ directory, build: false,
    onEvent(event) {
      events.push(event); console.log(`[browser-test] ${event}`);
      if (event.startsWith("Backend restarted")) backendReady();
    },
    settings: {
      "personalKnowledge.apiChatProvider": "openai-compatible",
      "personalKnowledge.aiEndpoint": `http://127.0.0.1:${model.address().port}/v1`,
      "personalKnowledge.aiModel": "browser-acceptance",
      "personalKnowledge.apiChatModelProfiles": [{
        id: "browser-acceptance", status: "active", contextWindow: 65536, maxOutputTokens: 1024,
      }],
    },
  });
  t.after(async () => {
    for (const child of browserChildren) child.kill("SIGTERM");
    await Promise.allSettled([...browserRuns]);
    let closed = false;
    try { await development.close(); closed = true; }
    finally {
      model.closeAllConnections();
      await new Promise(resolve => model.close(resolve));
      if (closed) fs.rmSync(directory, { recursive: true, force: true });
      else console.error(`Browser fixture cleanup is unverified; state retained at ${directory}`);
    }
  });
  const result = path.join(directory, "functional-result.json");
  const browser = phase => {
    const pending = new Promise((resolve, reject) => {
      const child = execFile("python", ["-B", path.join(__dirname, "browser_functional.py")], {
        env: { ...process.env, PKM_TEST_ORIGIN: development.connection.origin, PKM_TEST_TOKEN: development.connection.token,
          PKM_TEST_RESULT: result, PKM_TEST_PHASE: phase }, timeout: 150_000,
      }, (error, stdout, stderr) => {
        browserChildren.delete(child);
        if (!error) { resolve(stdout); return; }
        const logs = path.join(directory, "user-data/User/globalStorage/uone.personal-knowledge/diagnostics/extension");
        const diagnostic = fs.existsSync(logs) ? fs.readdirSync(logs).filter(name => name.endsWith(".jsonl"))
          .flatMap(name => fs.readFileSync(path.join(logs, name), "utf8").trim().split("\n")).slice(-60).join("\n") : "No PKM diagnostic log.";
        const storage = path.dirname(path.dirname(logs));
        const services = fs.readdirSync(storage).filter(name => name.startsWith("compatibility-"))
          .flatMap(name => {
            const file = path.join(storage, name, "service.log");
            return fs.existsSync(file) ? [fs.readFileSync(file, "utf8").slice(-5000)] : [];
          }).join("\n");
        reject(new Error(`${error.message}\n${stdout}\n${stderr}\nCompatibility service:\n${services}\nPKM diagnostic log:\n${diagnostic}\nHost log:\n${
          fs.readFileSync(path.join(directory, "host.log"), "utf8").slice(-3000)}`));
      });
      browserChildren.add(child);
    });
    browserRuns.add(pending);
    pending.then(() => browserRuns.delete(pending), () => browserRuns.delete(pending));
    return pending;
  };
  await development.start();
  assert.equal(development.connection.extensionPath, development.extensionPath);
  assert.deepEqual(fs.readFileSync(path.join(development.extensionPath, "dist/extension.js")),
    fs.readFileSync(path.resolve(__dirname, "../dist/extension.js")), "The private host must run the canonical compiled source.");
  const exercising = browser("exercise");
  let failure;
  exercising.catch(error => { failure = error; });
  const deadline = Date.now() + 140_000;
  while (!fs.existsSync(result)) {
    if (failure) throw failure;
    if (Date.now() > deadline) throw new Error("Browser did not reach the shared UI refresh checkpoint.");
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const hostPid = development.connection.pid;
  const now = new Date();
  for (const name of ["panel.css", "api-chat.css"]) fs.utimesSync(path.join(__dirname, "../src/webview", name), now, now);
  assert.match(await exercising, /functional exercise passed/);
  assert(events.some(event => event.includes("Shared UI rebuilt")), "Actual filesystem saves must trigger the incremental UI rebuild.");
  assert.equal(development.connection.pid, hostPid, "UI refresh must not restart the backend.");
  const chatRequest = requests.find(request => request.messages.some(message => message.role === "user" && message.content === "browser backend request"));
  assert(chatRequest, "Browser Chat must use the actual HTTP model transport, not an injected dispatch handler.");
  assert(chatRequest.messages.some(message => message.role === "system" && message.content.includes("pkm://")
    && message.content.includes("Persisted by the real PKM document provider through the shared browser.")),
    "With History off, the real Browser turn must proactively retrieve the Note just saved through the canonical document provider before inference.");
  const accepted = requests.length, oldConnection = development.connection;
  const backendSave = new Date();
  fs.utimesSync(path.join(__dirname, "../src/chat/api-chat-view.ts"), backendSave, backendSave);
  await restarted;
  assert.notEqual(development.connection.pid, hostPid);
  assert.notEqual(development.connection.token, oldConnection.token);
  assert.match(await browser("verify"), /functional verify passed/);
  assert.equal(requests.length, accepted, "Reload and restart must not replay accepted inference requests.");
});
