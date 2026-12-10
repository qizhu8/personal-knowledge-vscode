"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const { execFileSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
const extensionPath = path.dirname(dist);
const account = require(path.join(dist, "runtime/account-backend"));
const { connectAccountApplication, accountApplicationRequest } = require(path.join(dist, "runtime/account-application-client"));
const { provisionManagedWriterSession, discoverManagedProfiles } = require(path.join(dist, "runtime/managed-writer-session"));
const { writeAccountApplicationJson, accountApplicationSecretKey } = require(path.join(dist, "runtime/account-application-state"));
const { reviewAccountApplicationPayload } = require(path.join(dist, "runtime/account-application-payload"));
const tools = ["read_file", "list_directory", "replace_text", "save_file", "run_process"];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function rpc(child, command, args) {
  try { return await accountApplicationRequest(child, command, args); }
  catch (error) { throw new Error(`${command}/${args?.operation || ""}: ${error.message}`); }
}
async function until(check, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await check()) return; await delay(20); }
  throw new Error("Concrete Portal account host timed out.");
}
async function freePort() {
  const server = net.createServer(); await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}

async function qualifyPortal(t, taskTree = false) {
  const lostReceipt = taskTree === "lost-receipt";
  const localProcess = taskTree === "local-process";
  const base = path.resolve(__dirname, `.account-portal-${randomUUID()}`);
  fs.mkdirSync(base, { mode: 0o700 });
  const oldDirectory = process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY, oldExtension = process.env.PKM_SERVICE_TEST_EXTENSION_ROOT;
  process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = extensionPath;
  const hosts = [], requests = [], taskRounds = new Map(), evidence = [];
  let treeSnapshot, treeDefinition;
  const inference = http.createServer(async (request, response) => {
    try {
      let raw = ""; for await (const chunk of request) raw += chunk;
      const input = JSON.parse(raw); requests.push(input);
      const task = input.messages.filter(message => message.role === "user").at(-1).content;
      const round = taskRounds.get(task) || 0; taskRounds.set(task, round + 1);
      const last = input.messages.filter(message => message.role === "tool").at(-1);
      if (last) evidence.push({ task, round, result: JSON.parse(last.content) });
      let name, args;
      if (task.includes("PORTAL_READ") && round === 0) { name = "read_file"; args = { path: "selected.txt" }; }
      if (task.includes("PORTAL_READ") && round === 1) { name = "session_info"; args = {}; }
      if (task.includes("PORTAL_EDIT") && round === 0) { name = "replace_text"; args = { path: "selected.txt",
        oldText: localProcess ? "host-a" : "host-b", newText: localProcess ? "edited-locally" : "edited-remotely" }; }
      if (task.includes("PORTAL_EDIT") && round === 1) {
        const previous = JSON.parse(last.content);
        name = "save_file"; args = { path: "selected.txt",
          expectedHash: (localProcess ? previous : JSON.parse(previous.content)).afterHash };
      }
      if (task.includes("PORTAL_EDIT") && round === 2) {
        name = "run_process"; args = { program: fs.realpathSync(process.execPath), timeoutSeconds: 5,
          arguments: ["-e", (localProcess ? "require('fs').appendFileSync('program-runs.txt','1');" : "")
            + "require('fs').writeFileSync('executed.txt',process.cwd());console.log(process.cwd())"] };
      }
      if (task.includes("PORTAL_EDIT") && round === 3) { name = "session_info"; args = {}; }
      if (task.includes("PORTAL_DENIED") && round === 0) { name = "replace_text"; args = { path: "selected.txt", oldText: "edited-remotely", newText: "forbidden" }; }
      if (task.includes("PORTAL_RUNNING") && round === 0) {
        name = "run_process"; args = { program: fs.realpathSync(process.execPath), timeoutSeconds: 15,
          arguments: ["-e", "require('fs').appendFileSync('started.txt','1');setTimeout(()=>require('fs').writeFileSync('late.txt','forbidden'),10000)"] };
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      const delta = name ? { tool_calls: [{ index: 0, id: randomUUID(), type: "function",
        function: { name, arguments: JSON.stringify(args) } }] } : { content: "PORTAL_TASK_RESULT" };
      response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`
        + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: name ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
    } catch (error) { response.writeHead(500); response.end(error.message); }
  });
  await new Promise(resolve => inference.listen(0, "127.0.0.1", resolve));
  const backend = async host => { process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = host.backend; return account.inspectAccountBackend(); };
  t.after(async () => {
    try {
      for (const host of hosts) {
        try {
          if ((await backend(host)).roots.every(item => item.state === "stopped")) {
            host.eventsAbort?.abort(); await host.events;
            host.child.disconnect(); host.child.unref();
            await account.inspectAccountBackend(true);
            await until(() => !fs.existsSync(path.join(host.backend, "endpoint.json")));
            continue;
          }
          if (!host.child.connected) { process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = host.backend; host.child = await connectAccountApplication(host.directory, extensionPath); }
          if (host.chat) await rpc(host.child, "chat", { operation: "cancel", arguments: { chatId: host.chat.chatId } }).catch(() => {});
          await rpc(host.child, "portal", { operation: "disconnect", arguments: { reviewed: true } }).catch(() => {});
          if (!host.uncertain) await until(async () => {
            try { return !(await rpc(host.child, "status")).busy; }
            catch (error) { if (/writer scope/.test(error.message)) return true; throw error; }
          });
          host.eventsAbort?.abort(); await host.events;
          try { await rpc(host.child, "close"); }
          catch {
            assert(discoverManagedProfiles(host.root, host.sessionId).some(profile => profile.state !== "drained"),
              "Uncertain receiver shutdown must not mint a clean managed drain");
            // Stop only this isolated fixture's exact process; never manufacture a business drain.
            process.kill(host.child.pid, "SIGTERM");
          }
          host.child.disconnect(); host.child.unref();
          await until(async () => (await backend(host)).roots.every(item => item.state === "stopped"));
          await account.inspectAccountBackend(true);
          await until(() => !fs.existsSync(path.join(host.backend, "endpoint.json")));
        } catch (error) {
          t.diagnostic(`Isolated Portal fixture needed abnormal cleanup: ${error.message}`);
          const current = (await backend(host)).roots.find(item => item.root === host.root
            && item.pid === host.child.pid && item.state !== "stopped");
          if (current) {
            const cwd = fs.readlinkSync(`/proc/${current.pid}/cwd`);
            assert([host.directory, host.root].includes(cwd), "Refuse to signal a process outside this exact isolated fixture.");
            process.kill(current.pid, "SIGTERM");
            await until(async () => (await backend(host)).roots.every(item => item.state === "stopped"));
          }
          host.eventsAbort?.abort(); await host.events;
          host.child.disconnect(); host.child.unref();
          await account.inspectAccountBackend(true);
          await until(() => !fs.existsSync(path.join(host.backend, "endpoint.json")));
        }
      }
    } finally {
      await new Promise(resolve => inference.close(resolve));
      if (oldDirectory === undefined) delete process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY; else process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = oldDirectory;
      if (oldExtension === undefined) delete process.env.PKM_SERVICE_TEST_EXTENSION_ROOT; else process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = oldExtension;
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
  for (const id of ["host-a", "host-b"]) {
    const directory = path.join(base, id, "application"), root = path.join(base, id, "root"), sessionId = randomUUID();
    for (const name of [directory, root]) fs.mkdirSync(name, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(root, "selected.txt"), id);
    const stat = fs.lstatSync(root, { bigint: true });
    const payloadBuild = reviewAccountApplicationPayload(directory, extensionPath).build;
    writeAccountApplicationJson(path.join(directory, "binding.json"), {
      schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`,
      sessionId, workspacePaths: [root], reviewedAt: new Date().toISOString(), payloadBuild,
    });
    writeAccountApplicationJson(path.join(directory, "configuration.json"), {
      aiModel: "portal-model", aiEndpoint: `http://127.0.0.1:${inference.address().port}/v1`,
      apiChatProvider: "openai-compatible", apiChatCapabilityProfile: "legacy", apiChatActivityCreditLimit: -1,
      apiChatModelProfiles: [{ id: "portal-model", model: "portal-model", status: "active", contextWindow: 128000, maxOutputTokens: 4096 }],
    });
    provisionManagedWriterSession(root, sessionId);
    if (taskTree && id === "host-a") {
      const store = require(path.join(dist, "knowledge/filestore"));
      const { createNoteDevelopmentTaskSource } = require(path.join(dist, "chat/note-development-task-source"));
      const { DevelopmentTaskStore } = require(path.join(dist, "chat/development-task-ledger"));
      store.setStorePath(root);
      store.noteUpsert({ slug: "PortalPlan", title: "PortalPlan", content: "Authoritative remote qualification",
        type: "todo", tags: [] });
      const goal = lostReceipt ? "PORTAL_RUNNING_TREE" : localProcess ? "PORTAL_EDIT_LOCAL_TREE" : "PORTAL_EDIT_TREE";
      store.noteWorkItemUpsert("PortalPlan", store.noteWorkItemsRead("PortalPlan").digest, {
        id: "remote-execution", projectId: "portal-tree", title: goal, goal,
        scope: localProcess ? "Only this account's reviewed local Root, file edit and owned finite native process."
          : "Only the independently reviewed TLS Portal receiver, file edit and owned finite native process.",
        acceptance: ["Actual remote file bytes and process receipt; controller files unchanged."],
        state: "Planning", evidence: [],
      });
      const source = createNoteDevelopmentTaskSource({ root, assertCurrent() {} });
      const ledger = new DevelopmentTaskStore({ directory, root, source, assertCurrent() {} });
      treeDefinition = source.list("portal-tree")[0];
      treeSnapshot = ledger.enable("portal-tree", 0);
      treeSnapshot = ledger.register("portal-tree", treeDefinition.workItemId, treeSnapshot.revision);
      treeSnapshot = ledger.transition({ projectId: "portal-tree", workItemId: treeDefinition.workItemId,
        expectedRevision: treeSnapshot.revision, expectedVersion: treeSnapshot.items[0].version, status: "todo" });
    }
    const host = { id, root, directory, sessionId, backend: path.join(base, id, "backend"),
      secrets: new Map([["personalKnowledge.aiApiKey", "SYNTHETIC_PORTAL_MODEL_KEY"]]) };
    process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = host.backend;
    host.child = await connectAccountApplication(directory, extensionPath); hosts.push(host);
    host.child.on("error", () => {});
    host.attachCredentials = async () => {
      const child = host.child, bridgeId = randomUUID();
      child.on("message", message => {
        if (message.type !== "account-credential" || message.bridgeId !== bridgeId) return;
        assert(accountApplicationSecretKey(message.key), "The reviewed adapter refuses unrelated secret scopes");
        if (message.operation === "store") host.secrets.set(message.key, message.value);
        else if (message.operation === "delete") host.secrets.delete(message.key);
        else assert.fail("Unreviewed credential operation");
        void rpc(child, "credential-result", { bridgeId, requestId: message.id, ok: true });
      });
      try { await rpc(child, "credential-attach", { bridgeId, initial: Object.fromEntries(host.secrets) }); }
      catch (error) {
        const log = path.join(host.directory, "application.log");
        const receipts = fs.readdirSync(host.directory, { recursive: true })
          .filter(name => name.includes("lifecycle-receipts/") && name.endsWith(".json"))
          .map(name => ({ path: name, ...JSON.parse(fs.readFileSync(path.join(host.directory, name), "utf8")) }));
        throw new Error(`${error.message}; application=${
          fs.existsSync(log) ? fs.readFileSync(log, "utf8").slice(-5000) : "none"}; receipts=${JSON.stringify(receipts)}`);
      }
    };
    await host.attachCredentials();
    host.cert = path.join(directory, "public.pem"); host.key = path.join(directory, "private.key");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", `/CN=${id}`, "-keyout", host.key, "-out", host.cert], { stdio: "ignore" });
    host.port = await freePort();
    host.configure = peers => rpc(host.child, "portal", { operation: "configure", arguments: {
      reviewed: true, key: host.key, cert: host.cert, host: "127.0.0.1", port: host.port, cwd: root,
      tools, programs: [fs.realpathSync(process.execPath)], peers, local: localProcess && id === "host-a",
    } });
    host.chat = await rpc(host.child, "chat", { operation: "create", arguments: { title: id } });
    host.endpoint = await host.configure([]);
    assert.equal(host.endpoint.backendId, (await backend(host)).id);
    host.select = async target => {
      const inspected = await rpc(host.child, "portal", { operation: "inspect-target", arguments: { chatId: host.chat.chatId, targetId: target.peerId } });
      assert.equal(inspected.context.root, target.root);
      assert.equal(inspected.context.backendId, target.endpoint.backendId);
      await rpc(host.child, "portal", { operation: "select-target", arguments: {
        reviewed: true, chatId: host.chat.chatId, context: inspected.context, tools,
      } });
      return inspected.context;
    };
    host.send = async task => {
      try { return await rpc(host.child, "chat", { operation: "send", arguments: { chatId: host.chat.chatId, prompt: task } }); }
      catch (error) {
        const log = path.join(host.directory, "application.log");
        const snapshot = await rpc(host.child, "chat", { operation: "get", arguments: { chatId: host.chat.chatId } })
          .catch(failure => ({ diagnosticError: failure.message }));
        throw new Error(`${task}: ${error.message}; rounds=${taskRounds.get(task) || 0}; evidence=${
          JSON.stringify(evidence.filter(item => item.task === task))}; log=${
          fs.existsSync(log) ? fs.readFileSync(log, "utf8").slice(-5000) : "none"}; snapshot=${JSON.stringify(snapshot)}`);
      }
    };
    // Real browser permission control, not an internal store patch or fabricated native grant.
    const status = await rpc(host.child, "status");
    const login = await fetch(status.connection.origin + "/pkm/sign-in", { method: "POST",
      headers: { Origin: status.connection.origin, "Content-Type": "application/json" }, body: JSON.stringify({ token: status.connection.token }) });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const html = await (await fetch(status.connection.origin + "/pkm/view/chat", { headers: { Cookie: cookie } })).text();
    assert.match(html, /pkm-browser-client/, html.slice(0, 1000));
    const view = /name="pkm-browser-client" content="([^"]+)"/.exec(html)[1], csrf = /name="pkm-browser-csrf" content="([^"]+)"/.exec(html)[1];
    host.post = async message => {
      assert.equal((await host.browserPost(message)).status, 202);
      await delay(30);
      await until(async () => !(await rpc(host.child, "status")).busy);
    };
    host.browserPost = message => fetch(`${status.connection.origin}/pkm/client/${view}/message`, { method: "POST",
        headers: { Cookie: cookie, Origin: status.connection.origin, "X-PKM-CSRF": csrf, "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: host.chat.chatId, ...message }) });
    host.eventsAbort = new AbortController();
    const stream = await fetch(`${status.connection.origin}/pkm/client/${view}/events`, {
      headers: { Cookie: cookie }, signal: host.eventsAbort.signal });
    host.events = (async () => {
      let pending = "";
      for await (const chunk of stream.body) {
        pending += Buffer.from(chunk).toString("utf8");
        let end;
        while ((end = pending.indexOf("\n\n")) >= 0) {
          const event = pending.slice(0, end); pending = pending.slice(end + 2);
          const data = event.split("\n").find(line => line.startsWith("data: "));
          const message = data && JSON.parse(data.slice(6));
          if (message?.type === "state" && message.chat?.id === host.chat.chatId) host.browserState = message;
          const dialog = message?.dialog;
          if (dialog) assert.equal((await host.browserPost({ type: "__pkmHostDialog", id: dialog.id, value: null })).status, 202);
        }
      }
    })().catch(error => { if (!host.eventsAbort.signal.aborted) host.eventsError = error; });
    host.setting = async (type, value) => {
      await host.post({ type, value });
      await until(() => host.browserState?.chat?.[type] === value);
    };
    host.permission = async value => {
      await host.setting("permissionMode", value);
      await until(async () => (await rpc(host.child, "chat", { operation: "get", arguments: { chatId: host.chat.chatId } })).permissionMode === value);
    };
    await host.permission("allow-all");
  }
  const [a, b] = hosts;
  assert.notEqual(a.endpoint.backendId, b.endpoint.backendId, "Real isolated coordinators issue their own identities");
  for (const [source, target] of [[a, b], [b, a]]) {
    target.peerId = (await rpc(source.child, "portal", { operation: "pair", arguments: { reviewed: true, endpoint: target.endpoint } })).id;
  }
  await a.configure([b.peerId]); await b.configure([a.peerId]);
  if (taskTree) {
    const tree = (operation, arguments_) => rpc(a.child, "development-task", { request: { operation, arguments: arguments_ } })
      .catch(error => {
        if (operation === "project") throw new Error(`${error.message}; ${diagnostics()}`);
        throw error;
      });
    const diagnostics = () => JSON.stringify({
      replies: a.browserState?.chat?.messages.filter(message => message.role === "assistant")
        .map(({ id, status, error, progress }) => ({ id, status, error, steps: progress?.steps })),
      requests: requests.length, evidence,
      receiverClaims: fs.existsSync(path.join(b.directory, "portal-execution-claims.json"))
        ? JSON.parse(fs.readFileSync(path.join(b.directory, "portal-execution-claims.json"), "utf8")) : "not-created",
      senderEvents: JSON.parse(fs.readFileSync(path.join(a.directory, "development-task-ledger/state.json"), "utf8")).events.slice(-4),
      logs: hosts.map(host => fs.readFileSync(path.join(host.directory, "application.log"), "utf8").slice(-5000)),
    });
    if (localProcess) await rpc(a.child, "portal", { operation: "local", arguments: { chatId: a.chat.chatId, reviewed: true } });
    else await a.select(b);
    a.uncertain = true;
    let dispatchError;
    const dispatch = tree("dispatch", { projectId: "portal-tree", expectedRevision: treeSnapshot.revision, chatId: a.chat.chatId })
      .catch(error => { dispatchError = error; });
    const assertDispatch = () => {
      if (dispatchError && !/result is unconfirmed; do not replay this request/.test(dispatchError.message)
        && !(lostReceipt && /^development-task\/: Canonical development task settlement is unknown; retained ownership requires explicit reconciliation and must not replay\.$/.test(dispatchError.message)))
        throw new Error(`${dispatchError.message}; ${diagnostics()}`);
    };
    if (lostReceipt) {
      await until(() => { assertDispatch(); return fs.existsSync(path.join(b.root, "started.txt")); }, 90000);
      await rpc(b.child, "portal", { operation: "disconnect", arguments: { reviewed: true } });
      let projected;
      await until(async () => {
        assertDispatch();
        projected = await tree("project", { projectId: "portal-tree" });
        return projected.nodes[0].execution.attempts.at(-1)?.outcome === "unknown";
      }, 90000);
      await dispatch; assertDispatch();
      const item = projected.nodes[0].execution;
      assert.equal(item.status, "blocked");
      await until(async () => !(await rpc(b.child, "status")).busy);
      const claims = Object.values(JSON.parse(fs.readFileSync(path.join(b.directory, "portal-execution-claims.json"), "utf8")));
      assert.equal(claims.length, 1);
      assert(["failed", "cancelled", "complete"].includes(claims[0].state),
        "Receiver physical settlement is not a delivered sender receipt.");
      assert.equal(claims[0].developmentTask.attemptId, item.attempts.at(-1).binding.attemptId);
      assert.match(claims[0].receiptDigest, /^[a-f0-9]{64}$/);
      const requestCount = requests.length;
      await assert.rejects(tree("transition", { projectId: "portal-tree", workItemId: item.workItemId,
        expectedRevision: projected.revision, expectedVersion: item.version, status: "todo" }),
      /unresolved|Host writer scope is not current and accepting/);
      await assert.rejects(tree("dispatch", { projectId: "portal-tree", workItemId: item.workItemId,
        expectedRevision: projected.revision, chatId: a.chat.chatId }));
      await assert.rejects(rpc(a.child, "close"));
      assert.equal(requests.length, requestCount, "Unknown effects are neither retried nor replayed.");
      assert.equal(fs.readFileSync(path.join(b.root, "started.txt"), "utf8"), "1");
      assert.equal(fs.existsSync(path.join(a.root, "started.txt")), false);
      assert.equal(fs.existsSync(path.join(b.root, "late.txt")), false);
      return;
    }
    let projected;
    await until(async () => {
      assertDispatch();
      projected = await tree("project", { projectId: "portal-tree" });
      const current = projected.nodes[0].execution;
      assert.notEqual(current.status, "failed", `${JSON.stringify(current.attempts.at(-1))}; ${diagnostics()}`);
      return current.status === "need-input";
    }, 90000);
    await dispatch; assertDispatch();
    a.uncertain = false;
    const item = projected.nodes[0].execution, attempt = item.attempts.at(-1);
    assert.equal(item.status, "need-input", "Actual native completion is not acceptance.");
    assert(attempt.evidence.some(value => /Actual child settlements/.test(value)));
    const executed = localProcess ? a : b, untouched = localProcess ? b : a;
    assert.equal(fs.readFileSync(path.join(executed.root, "selected.txt"), "utf8"), localProcess ? "edited-locally" : "edited-remotely");
    assert.equal(fs.readFileSync(path.join(executed.root, "executed.txt"), "utf8"), executed.root);
    assert.equal(fs.readFileSync(path.join(untouched.root, "selected.txt"), "utf8"), localProcess ? "host-b" : "host-a");
    assert.equal(fs.existsSync(path.join(untouched.root, "executed.txt")), false);
    const claimFile = path.join(b.directory, "portal-execution-claims.json");
    const claims = fs.existsSync(claimFile) ? Object.values(JSON.parse(fs.readFileSync(claimFile, "utf8"))) : [];
    assert.equal(claims.length, localProcess ? 0 : 3);
    if (localProcess) {
      assert.equal(fs.readFileSync(path.join(a.root, "program-runs.txt"), "utf8"), "1");
      assert.equal(evidence.find(value => value.task.includes("PORTAL_EDIT_LOCAL_TREE") && value.round === 3).result.exitCode, 0);
    }
    for (const claim of claims) {
      assert.equal(claim.schema, "pkm.portal.task-claim/v1");
      assert.equal(claim.state, "complete");
      assert.equal(claim.developmentTask.sourceRoot, a.root);
      assert.equal(claim.developmentTask.workItemId, treeDefinition.workItemId);
      assert.equal(claim.developmentTask.attemptId, attempt.binding.attemptId);
      assert.match(claim.receiptDigest, /^[a-f0-9]{64}$/);
    }
    await tree("review", { projectId: "portal-tree", workItemId: item.workItemId,
      expectedRevision: projected.revision, expectedVersion: item.version,
      decision: "accept",
      evidence: [localProcess ? "Independently verified local file bytes, native program output and exactly one process execution."
        : "Verified receiver file bytes, native program output and exact authenticated task receipts."] });
    assert.equal((await tree("project", { projectId: "portal-tree" })).nodes[0].execution.status, "done");
    const requestCount = requests.length;
    await until(async () => !(await rpc(a.child, "status")).busy);
    a.eventsAbort.abort(); await a.events;
    await rpc(a.child, "close"); a.child.disconnect(); a.child.unref();
    await until(async () => (await backend(a)).roots.every(item => item.state === "stopped"));
    process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = a.backend;
    a.child = await connectAccountApplication(a.directory, extensionPath); a.child.on("error", () => {});
    await a.attachCredentials();
    assert.equal((await tree("project", { projectId: "portal-tree" })).nodes[0].execution.status, "done");
    assert.equal(requests.length, requestCount, "Owner restart does not resend native effects.");
    assert.equal(fs.readFileSync(path.join(executed.root, "executed.txt"), "utf8"), executed.root);
    if (localProcess) assert.equal(fs.readFileSync(path.join(a.root, "program-runs.txt"), "utf8"), "1");
    return;
  }
  const remoteContext = await a.select(b);
  await a.send("PORTAL_READ_FIRST");
  const read = evidence.find(item => item.task.includes("PORTAL_READ_FIRST") && item.round === 1).result;
  assert.equal(JSON.parse(read.content).content, "host-b");
  const session = evidence.find(item => item.task.includes("PORTAL_READ_FIRST") && item.round === 2).result;
  assert.deepEqual(session.executionContext, remoteContext);
  assert.equal(session.debugger, "unsupported-no-native-debug-adapter");
  assert(session.currentAttemptCalls.some(call => call.name === "read_file"));
  await a.send("PORTAL_EDIT_FIRST");
  assert.equal(fs.readFileSync(path.join(b.root, "selected.txt"), "utf8"), "edited-remotely");
  assert.equal(fs.readFileSync(path.join(a.root, "selected.txt"), "utf8"), "host-a");
  assert.equal(fs.readFileSync(path.join(b.root, "executed.txt"), "utf8"), b.root);
  assert.equal(fs.existsSync(path.join(a.root, "executed.txt")), false);
  await a.permission("read-only"); await a.send("PORTAL_DENIED_READ_ONLY");
  assert.equal(fs.readFileSync(path.join(b.root, "selected.txt"), "utf8"), "edited-remotely");
  await a.permission("allow-all");
  await a.setting("workflowMode", "plan");
  const claimsBeforePlan = fs.readFileSync(path.join(b.directory, "portal-execution-claims.json"), "utf8");
  await a.post({ type: "send", text: "PORTAL_DENIED_PLAN" });
  await until(() => taskRounds.get("PORTAL_DENIED_PLAN") >= 2);
  await until(async () => !(await rpc(a.child, "status")).busy);
  assert(taskRounds.get("PORTAL_DENIED_PLAN") >= 2, "The canonical browser Plan turn actually ran");
  assert.equal(fs.readFileSync(path.join(b.directory, "portal-execution-claims.json"), "utf8"), claimsBeforePlan,
    "Plan gating is preserved before any receiver invocation");
  await a.setting("workflowMode", "chat");
  await assert.rejects(rpc(a.child, "portal", { operation: "start-debugging", arguments: { reviewed: true } }),
    /no debugger adapter/);
  await b.select(a); await b.send("PORTAL_READ_REVERSE");
  assert.equal(JSON.parse(evidence.find(item => item.task.includes("PORTAL_READ_REVERSE") && item.round === 1).result.content).content, "host-a");
  const running = a.send("PORTAL_RUNNING_DISCONNECT"); running.catch(() => {});
  await until(() => fs.existsSync(path.join(b.root, "started.txt")));
  await assert.rejects(rpc(b.child, "close"), /active|uncertain/);
  await rpc(b.child, "portal", { operation: "revoke", arguments: { reviewed: true } });
  await running;
  // Physical settlement does not clear the receiver's durable writer uncertainty.
  let receiverStatus;
  await until(async () => {
    receiverStatus = await rpc(b.child, "status");
    return receiverStatus.admission.inFlight === 0
      && !receiverStatus.portal.isBusy
      && receiverStatus.mcp.inFlight === 0
      && receiverStatus.nativeCapabilities.inFlight === 0
      && !receiverStatus.system.reviewing
      && receiverStatus.system.supervisor.children === 0;
  });
  assert.match(receiverStatus.admission.detail || "", /failed|unknown/,
    "The receiver must explicitly retain the interrupted writer's uncertain outcome");
  assert.equal(receiverStatus.system.blocked, true, "Settled operations must not clear the system's writer-uncertainty fence");
  assert.equal(receiverStatus.busy, true, "Busy includes durable uncertainty, not just physically active operations");
  await assert.rejects(rpc(b.child, "close"), /active or uncertain|enrolled writer failed|unknown|writer scope/);
  assert(discoverManagedProfiles(b.root, b.sessionId).some(profile => profile.state !== "drained"),
    "An interrupted receiver operation cannot promote the managed Root to a clean drain");
  b.eventsAbort.abort(); await b.events;
  process.kill(b.child.pid, "SIGTERM"); b.child.disconnect(); b.child.unref();
  await until(async () => (await backend(b)).roots.every(item => item.state === "stopped"));
  assert.equal(fs.readFileSync(path.join(b.root, "started.txt"), "utf8"), "1");
  assert.equal(fs.existsSync(path.join(b.root, "late.txt")), false);
  await a.send("PORTAL_READ_REVOKED");
  const refused = evidence.find(item => item.task.includes("PORTAL_READ_REVOKED") && item.round === 1).result;
  assert(refused.error, "Revoked selection fails rather than reading the local host");
  assert(evidence.find(item => item.task.includes("PORTAL_READ_REVOKED") && item.round === 2).result.error,
    "Revoked session_info cannot advertise a cached live remote context");
  assert.equal(JSON.stringify(refused).includes("host-a"), false);
  const saved = JSON.parse(fs.readFileSync(path.join(a.directory, "portal-execution.json"), "utf8"));
  assert.equal(saved.selections[a.chat.chatId].targetId, b.peerId);
  assert.deepEqual(saved.selections[a.chat.chatId].context, remoteContext);
  assert(requests.some(input => JSON.stringify(input.tools).includes(b.root)), "The model sees the genuine target Root, not a local execution claim");
  await until(async () => !(await rpc(a.child, "status")).busy);
  const previousPid = a.child.pid;
  a.eventsAbort.abort(); await a.events;
  assert.ifError(a.eventsError);
  await rpc(a.child, "close"); a.child.disconnect(); a.child.unref();
  await until(async () => (await backend(a)).roots.every(item => item.state === "stopped"));
  process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = a.backend;
  a.child = await connectAccountApplication(a.directory, extensionPath); a.child.on("error", () => {});
  assert.notEqual(a.child.pid, previousPid);
  await a.attachCredentials();
  await a.send("PORTAL_READ_RESTARTED");
  const restarted = evidence.find(item => item.task.includes("PORTAL_READ_RESTARTED") && item.round === 1).result;
  assert(restarted.error, "Persisted remote selection is unavailable after restart until an explicit reviewed handshake");
  assert(evidence.find(item => item.task.includes("PORTAL_READ_RESTARTED") && item.round === 2).result.error);
  assert.equal(fs.readFileSync(path.join(b.root, "started.txt"), "utf8"), "1", "Restart did not replay the interrupted program");
  await rpc(a.child, "portal", { operation: "local", arguments: { chatId: a.chat.chatId, reviewed: true } });
  assert.equal((await rpc(a.child, "portal", { operation: "status" })).selections[a.chat.chatId].targetId, "local");
}

test("reviewed production picker authority routes canonical Chat file/process tools across actual isolated account hosts", {
  timeout: 120000, skip: process.platform !== "linux",
}, t => qualifyPortal(t));

test("task-tree Manager owns real remote file/process effects, authenticated terminal receipts and independent acceptance", {
  timeout: 120000, skip: process.platform !== "linux",
}, t => qualifyPortal(t, true));

test("task-tree Manager owns reviewed account-local native process effects and durable acceptance without remote fallback", {
  timeout: 120000, skip: process.platform !== "linux",
}, t => qualifyPortal(t, "local-process"));

test("task-tree Manager quarantines a lost remote receipt despite known receiver physical settlement", {
  timeout: 120000, skip: process.platform !== "linux",
}, t => qualifyPortal(t, "lost-receipt"));

test("persisted receiver claims preserve unresolved custody and reject malformed terminal authority", async t => {
  const { createAccountPortalExecution } = require(path.join(dist, "runtime/account-portal-execution"));
  const directory = path.resolve(__dirname, `.portal-claims-${randomUUID()}`);
  fs.mkdirSync(directory, { mode: 0o700 });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const claim = {
    schema: "pkm.portal.task-claim/v1", requestId: randomUUID(),
    peer: { backendId: "reviewed-backend", accountId: "reviewed-account" },
    developmentTask: { sourceRoot: directory, projectId: "project", workItemId: "task",
      attemptId: randomUUID(), chatId: randomUUID(), agentId: "manager",
      specificationDigest: "a".repeat(64), inputDigest: "b".repeat(64), executionContextDigest: "c".repeat(64) },
    inputDigest: "d".repeat(64), state: "complete", receiptDigest: "e".repeat(64),
  };
  const key = createHash("sha256").update(JSON.stringify([
    claim.peer.backendId, claim.peer.accountId, claim.requestId,
  ])).digest("hex");
  const start = value => {
    writeAccountApplicationJson(path.join(directory, "portal-execution-claims.json"), value);
    return createAccountPortalExecution({ directory, extensionPath, root: directory, workspacePaths: [directory],
      sessionId: randomUUID(), assertCurrent() {}, observeWriter: work => work() });
  };
  for (const state of ["admitted", "unknown"]) {
    const pending = { ...claim, state };
    if (state === "admitted") delete pending.receiptDigest;
    const owner = await start({ [key]: pending });
    assert.equal(owner.isBusy, true);
    assert.equal(owner.status().unresolvedTaskClaims, 1);
    await assert.rejects(owner.close(), /active or uncertain work/);
  }
  for (const value of [{ [key]: claim }, { [key]: "f".repeat(64) }]) {
    const owner = await start(value);
    assert.equal(owner.isBusy, false);
    await owner.close();
  }
  const missingReceipt = { ...claim }; delete missingReceipt.receiptDigest;
  for (const malformed of [
    missingReceipt, { ...claim, developmentTask: {} },
    { ...claim, peer: { ...claim.peer, backendId: "different-backend" } },
    { ...claim, safe: true }, { ...claim, state: "admitted" },
  ]) await assert.rejects(start({ [key]: malformed }), /Invalid private Portal execution claim journal/);
});
