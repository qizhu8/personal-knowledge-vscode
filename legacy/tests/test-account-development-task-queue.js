"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { fork } = require("node:child_process");
const { randomUUID, createHash } = require("node:crypto");
const { pathToFileURL } = require("node:url");

const dist = path.resolve(__dirname, "../dist"), extensionPath = path.dirname(dist);

if (process.argv[2] === "--queue-owner") {
  const directory = process.argv[3];
  const state = require(path.join(dist, "runtime/account-application-state"));
  const binding = state.readAccountApplicationJson(path.join(directory, "binding.json"));
  const payloads = require(path.join(dist, "runtime/account-application-payload"));
  const reviewedPayload = payloads.readAccountApplicationPayload(directory, binding.payloadBuild, extensionPath);
  const payload = payloads.installAccountApplicationPayloadGuard(reviewedPayload);
  const starting = require(path.join(reviewedPayload.sourceRoot, "dist/runtime/account-application-host"))
    .startAccountApplicationHost(directory, reviewedPayload.sourceRoot,
      event => process.send({ nativeEvent: event }), payload).then(host => {
      host.attachCredentials(randomUUID(), { "personalKnowledge.aiApiKey": "synthetic-loopback-only" }, randomUUID());
      return host;
    });
  process.on("message", async message => {
    try {
      const host = await starting, args = message.arguments;
      let value;
      switch (message.operation) {
        case "status": value = host.status(); break;
        case "ready": value = await host.developmentTasks.manager.ready(args.projectId); break;
        case "enqueue": value = await host.developmentTasks.manager.enqueue(args); break;
        case "dispatch": value = await host.developmentTasks.manager.dispatch(args); break;
        case "advance": value = await host.canonicalQueue.advance(args.chatId); break;
        case "projection": value = await host.canonicalQueue.projection(args.chatId); break;
        case "finish": value = await host.canonicalQueue.finish(args); break;
        case "recover": value = await host.canonicalQueue.recoverOutbox(args.chatId); break;
        case "transition": value = host.developmentTasks.transition(args); break;
        case "review": value = host.developmentTasks.review(args); break;
        case "knowledge": value = await host.knowledge(args.operation, args.arguments); break;
        case "send": value = await host.control("send", args); break;
        case "native": value = await host.nativeSurface(args.clientId, args.operation, args.arguments); break;
        case "close": value = await host.close(); break;
        default: throw new Error("Unsupported private Queue qualification operation.");
      }
      process.send({ id: message.id, value });
      if (message.operation === "close") process.disconnect();
    } catch (error) {
      process.send({ id: message.id, error: error.message, stack: error.stack });
    }
  });
  void starting.then(() => process.send({ ready: true }), error => {
    process.send({ startupError: error.message });
    process.disconnect();
    process.exitCode = 1;
  });
} else {
  const notes = require(path.join(dist, "knowledge/filestore"));
  const { createNoteDevelopmentTaskSource } = require(path.join(dist, "chat/note-development-task-source"));
  const { DevelopmentTaskStore } = require(path.join(dist, "chat/development-task-ledger"));
  const { ApiChatStore } = require(path.join(dist, "chat/api-chat-store"));
  const { provisionManagedWriterSession } = require(path.join(dist, "runtime/managed-writer-session"));
  const { writeAccountApplicationJson } = require(path.join(dist, "runtime/account-application-state"));
  const { reviewAccountApplicationPayload } = require(path.join(dist, "runtime/account-application-payload"));
  const deferred = () => {
    let resolve;
    const promise = new Promise(yes => { resolve = yes; });
    return { promise, resolve };
  };
  async function fixture(t, { enabled = true, hold = false, respond, rpcTimeoutMs = 45000, managerProject = false,
    items = [{ id: "first" }, { id: "second" }, { id: "dependent", dependsOn: ["first"] }] } = {}) {
    const base = path.resolve(__dirname, `.account-development-task-queue-${randomUUID()}`);
    const root = path.join(base, "root"), directory = path.join(base, "owner");
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.mkdirSync(directory, { mode: 0o700 });
    let child;
    const entered = deferred(), release = deferred(), bodies = [], reports = [], nativeEvents = [], notificationReplies = [];
    const inference = http.createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      bodies.push(JSON.parse(body));
      entered.resolve();
      if (hold) await release.promise;
      if (respond) {
        try { await respond(bodies.at(-1), response, bodies.length); }
        catch (error) {
          reports.push(error.stack || String(error));
          if (!response.headersSent) response.writeHead(500);
          response.end("The qualification HTTP responder failed.");
        }
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`data: ${JSON.stringify({ choices: [{ index: 0,
        delta: { content: "ACCOUNT_CANONICAL_QUEUE_REPLY" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
    const stopChild = async () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise(resolve => child.once("exit", resolve));
      if (child.connected) child.disconnect();
      child.kill("SIGTERM");
      await exited;
    };
    t.after(async () => {
      release.resolve();
      await stopChild();
      inference.closeAllConnections();
      await new Promise(resolve => inference.close(resolve));
      fs.rmSync(base, { recursive: true, force: true });
    });
    await new Promise(resolve => inference.listen(0, "127.0.0.1", resolve));
    const sessionId = randomUUID(), rootStat = fs.lstatSync(root, { bigint: true });
    provisionManagedWriterSession(root, sessionId);
    notes.setStorePath(root);
    let projectId = "project-one";
    if (managerProject) {
      const { ProjectStore } = require(path.join(dist, "workflows/project-store"));
      const projects = new ProjectStore(path.join(root, ".pkm/state"));
      projectId = projects.createProject({ commandId: randomUUID(),
        fingerprint: createHash("sha256").update("fixture-manager-project").digest("hex"),
        expectedStoreVersion: projects.list().storeVersion }, "Manager qualification").entityId;
      assert.equal(typeof projectId, "string");
    }
    notes.noteUpsert({ slug: "Plan", title: "Plan", type: "todo", tags: [], content: "Exact account Queue definitions" });
    for (const item of items) notes.noteWorkItemUpsert("Plan", notes.noteWorkItemsRead("Plan").digest, {
      projectId, title: item.id, goal: `Verify actual account ${item.id}`,
      scope: "Synthetic loopback inference only; no file changes", acceptance: ["Actual canonical Queue reply evidence"],
      state: "Planning", evidence: [], ...item,
    });
    const source = createNoteDevelopmentTaskSource({ root, assertCurrent() {} });
    const ledger = new DevelopmentTaskStore({ directory, root, source, assertCurrent() {} });
    const definitions = source.list(projectId);
    const chatStore = new ApiChatStore(path.join(root, ".pkm/state"),
      createHash("sha256").update(pathToFileURL(root).href).digest("hex").slice(0, 16));
    let snapshot = ledger.snapshot(projectId);
    if (enabled) {
      snapshot = ledger.enable(projectId, snapshot.revision);
      for (const definition of definitions) snapshot = ledger.register(projectId, definition.workItemId, snapshot.revision);
      for (const definition of definitions) snapshot = ledger.transition({
        projectId, workItemId: definition.workItemId, expectedRevision: snapshot.revision,
        expectedVersion: snapshot.items.find(value => value.workItemId === definition.workItemId).version, status: "todo",
      });
    }
    const payload = reviewAccountApplicationPayload(directory, extensionPath);
    writeAccountApplicationJson(path.join(directory, "binding.json"), {
      schema: "pkm.account-application/v1", root, rootIdentity: `${rootStat.dev}:${rootStat.ino}`, sessionId,
      workspacePaths: [root], reviewedAt: new Date().toISOString(), payloadBuild: payload.build,
    });
    writeAccountApplicationJson(path.join(directory, "configuration.json"), {
      aiModel: "fixture-model", aiEndpoint: `http://127.0.0.1:${inference.address().port}/v1`,
      apiChatProvider: "openai-compatible", apiChatCapabilityProfile: "legacy", apiChatActivityCreditLimit: -1,
      apiChatModelProfiles: [{ id: "fixture-model", model: "fixture-model", status: "active",
        contextWindow: 128000, maxOutputTokens: 4096 }],
    });
    const launch = async () => {
      child = fork(__filename, ["--queue-owner", directory], {
        stdio: ["ignore", "ignore", "pipe", "ipc"], env: { ...process.env, TMPDIR: base },
      });
      child.stderr.on("data", chunk => reports.push(String(chunk)));
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Account Queue startup timeout: " + reports.join(""))), 20000);
        child.once("exit", code => {
          clearTimeout(timer);
          reject(new Error("Account Queue owner exited: " + code + " " + reports.join("")));
        });
        child.on("message", message => {
          if (message.nativeEvent) {
            const event = message.nativeEvent;
            nativeEvents.push({ event: event.event, type: event.payload?.type,
              kind: event.payload?.kind, title: event.payload?.payload?.title });
            if (nativeEvents.length > 16) nativeEvents.shift();
            if (event.event === "dialog" && event.payload.kind === "message"
              && event.payload.payload.title.endsWith(": response completed.")
              && event.payload.payload.items.length === 1 && event.payload.payload.items[0].label === "Open Chat") {
              const reply = rpc("native", { clientId: event.clientId, operation: "reply",
                arguments: { id: event.surfaceId, requestId: event.payload.requestId, value: null } });
              notificationReplies.push(reply);
              void reply.catch(() => {});
            }
          }
          if (message.ready) { clearTimeout(timer); resolve(); }
          else if (message.startupError) { clearTimeout(timer); reject(new Error(message.startupError)); }
        });
      });
    };
    const rpc = (operation, args = {}) => new Promise((resolve, reject) => {
      const process = child, id = randomUUID();
      const timer = setTimeout(() => {
        process.off("message", receive);
        process.off("exit", exited);
        reject(new Error(`Account Queue ${operation} timeout; requests=${bodies.length}; ${reports.join("")}; native=${
          JSON.stringify(nativeEvents.slice(-3)).slice(-6000)}`));
      }, rpcTimeoutMs);
      const exited = code => {
        clearTimeout(timer);
        process.off("message", receive);
        reject(new Error(`Account Queue owner exited during ${operation}: ${code}; ${reports.join("")}`));
      };
      const receive = message => {
        if (message.id !== id) return;
        clearTimeout(timer);
        process.off("message", receive);
        process.off("exit", exited);
        message.error ? reject(new Error(message.error + "\n" + message.stack)) : resolve(message.value);
      };
      process.on("message", receive);
      process.once("exit", exited);
      process.send({ id, operation, arguments: args });
    });
    const close = async () => {
      await Promise.all(notificationReplies);
      const process = child, exited = new Promise(resolve => process.once("exit", resolve));
      await rpc("close");
      if (process.exitCode === null && process.signalCode === null) await exited;
    };
    const project = () => rpc("knowledge", { operation: "development-task-project", arguments: { projectId, view: "all" } });
    const ready = () => rpc("ready", { projectId });
    const enqueue = () => rpc("enqueue", { projectId, expectedRevision: ledger.snapshot(projectId).revision });
    return { base, root, directory, projectId, source, ledger, snapshot, definitions, bodies, reports, chatStore, stopChild,
      launch, rpc, close, ready, enqueue, project, entered: entered.promise, release: release.resolve };
  }

  function modelResponse(response, delta, finish = "stop") {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`);
  }
  function modelTool(response, name, args) {
    modelResponse(response, { tool_calls: [{ index: 0, id: randomUUID(), type: "function",
      function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");
  }
  function prepareToolChat(f, names) {
    // Fixture provisioning occurs before startup; only the real owner mutates the running Chat.
    const chat = f.chatStore.create();
    Object.assign(chat, { permissionMode: "protective", includeHistory: false, builtinTools: names, vscodeTools: [],
      toolSelection: { disabledTools: ["read_file", "list_directory", "replace_text", "save_file", "spawn_workers"]
        .filter(name => !names.includes(name)).map(name => `builtin:${name}`), disabledSources: [] } });
    f.chatStore.save(chat);
    return chat.id;
  }
  async function accept(f, workItemId, evidence) {
    const tree = await f.project(), record = tree.nodes.find(value => value.definition.workItemId === workItemId).execution;
    return f.rpc("review", { projectId: "project-one", workItemId, expectedRevision: tree.revision,
      expectedVersion: record.version, decision: "accept", evidence: [evidence] });
  }

  test("real /manager role binds its project and scoped checkpoint, dispatches canonical workers, and never accepts or replays their work",
    { timeout: 360000 }, async t => {
      let worker;
      const f = await fixture(t, { managerProject: true, rpcTimeoutMs: 240000, items: [{ id: "implementation" }],
        respond(body, response) {
          if (body.messages.some(message => message.role === "user" && typeof message.content === "string"
            && message.content.includes(worker.goal)))
            return modelResponse(response, { content: "ROLE_MANAGER_ACTUAL_WORKER_RESULT" });
          const names = body.tools.map(tool => tool.function.name);
          assert(!names.includes("save_file") && !names.includes("run_process"),
            "Manager cannot execute file or process effects directly");
          const results = body.messages.filter(message => message.role === "tool");
          if (!results.length) return modelTool(response, "list_worker_tasks", {});
          if (results.length === 1) {
            const ready = JSON.parse(results[0].content);
            assert.deepEqual(ready.tasks.map(task => task.workItemId), [worker.workItemId]);
            return modelTool(response, "spawn_workers", { expectedRevision: ready.revision,
              workItemIds: [worker.workItemId] });
          }
          const resultsOfWorkers = JSON.parse(results.at(-1).content);
          assert.equal(resultsOfWorkers[0].reply, "ROLE_MANAGER_ACTUAL_WORKER_RESULT");
          modelResponse(response, { content: "ROLE_MANAGER_COORDINATION_RESULT; independent review remains required." });
        },
      });
      worker = f.definitions[0];
      const chatId = prepareToolChat(f, ["spawn_workers", "save_file", "run_process"]);
      const clientId = randomUUID();
      const attach = async () => {
        const status = await f.rpc("status"), id = randomUUID();
        await f.rpc("native", { clientId, operation: "attach", arguments: { id, surface: "chat",
          cspSource: "vscode-resource:", resources: status.nativeResourceRoots.map((root, index) =>
            ({ root, uri: `vscode-resource:/qualification/${index}` })) } });
        await f.rpc("native", { clientId, operation: "dispatch", arguments: { id,
          message: { type: "select", id: chatId } } });
        return message => f.rpc("native", { clientId, operation: "dispatch", arguments: { id, message } });
      };
      await f.launch();
      let dispatch = await attach();
      const commandId = randomUUID();
      await dispatch({ type: "send", chatId, text: "/manager", managerRevision: 0, submissionId: commandId });
      let chat = f.chatStore.load(chatId, false), session = chat.managerSession;
      assert.equal(session.mode, "manager");
      await dispatch({ type: "send", chatId, text: "/manager", managerRevision: 0, submissionId: commandId });
      assert.equal(f.chatStore.load(chatId, false).managerSession.revision, session.revision);
      await dispatch({ type: "managerProject", chatId, value: f.projectId, managerRevision: session.revision });
      session = f.chatStore.load(chatId, false).managerSession;
      assert.equal(session.binding.projectId, f.projectId);
      assert.equal(session.memory.sessionId, session.id);
      assert.equal(session.memory.chatId, chatId);
      assert.equal(f.bodies.length, 0, "role selection and binding never run a model");
      const submissionId = randomUUID();
      await dispatch({ type: "send", chatId, text: "Delegate the ready implementation and report its evidence.",
        managerRevision: session.revision, submissionId });
      chat = f.chatStore.load(chatId, false);
      assert.equal(f.bodies.length, 4);
      assert.match(chat.managerSession.memory.summary, /ROLE_MANAGER_COORDINATION_RESULT/);
      assert.equal(chat.managerSession.memory.receiptIds.length, 2);
      const tree = await f.project();
      assert.equal(tree.nodes.length, 2);
      assert(tree.nodes.every(node => node.execution.status === "need-input" && !node.execution.review));
      const childAttempt = tree.nodes.find(node => node.definition.workItemId === worker.workItemId).execution.attempts[0];
      assert.notEqual(childAttempt.binding.chatId, chatId);
      const child = f.chatStore.load(childAttempt.binding.chatId, false);
      assert.equal(child.taskHistory[0].developmentTask.parentAttempt.chatId, chatId);
      assert.equal(child.managerSession, undefined);
      const checkpoint = chat.managerSession.memory;
      await f.close();
      await f.launch();
      dispatch = await attach();
      chat = f.chatStore.load(chatId, false);
      assert.deepEqual(chat.managerSession.memory, checkpoint);
      await dispatch({ type: "send", chatId, text: "Delegate the ready implementation and report its evidence.",
        managerRevision: session.revision, submissionId });
      assert.equal(f.bodies.length, 4, "a persisted submission is acknowledged without replay after restart");
      assert((await f.project()).nodes.every(node => node.execution.status === "need-input" && !node.execution.review));
      await f.close();
    });

  test("real account HTTP filesystem tools save the exact staged bytes under genuine child custody and independent review",
    { timeout: 180000 }, async t => {
      const after = "after actual account edit\n", hash = createHash("sha256").update(after).digest("hex");
      const f = await fixture(t, { rpcTimeoutMs: 120000, items: [{ id: "file-edit",
        scope: "Read and edit only fixture sample.txt using one exact staged replacement.",
        acceptance: [`sample.txt SHA256 equals ${hash}`] }],
        respond(body, response, round) {
          if (round === 1) return modelTool(response, "read_file", { path: "sample.txt" });
          if (round === 2) return modelTool(response, "replace_text", {
            path: "sample.txt", oldText: "before", newText: "after actual account edit",
          });
          if (round === 3) return modelTool(response, "save_file", { path: "sample.txt", expectedHash: hash });
          const saved = JSON.parse(body.messages.filter(message => message.role === "tool").at(-1).content);
          assert.equal(saved.saved, true);
          assert.equal(saved.afterHash, hash);
          modelResponse(response, { content: "ACTUAL_ACCOUNT_FILE_SAVED; independent acceptance review remains required." });
        },
      });
      const file = path.join(f.root, "sample.txt");
      fs.writeFileSync(file, "before\n");
      const chatId = prepareToolChat(f, ["read_file", "replace_text", "save_file", "run_process"]);
      await f.launch();
      const selection = await f.rpc("enqueue", { projectId: "project-one", expectedRevision: f.snapshot.revision, chatId });
      await f.rpc("advance", { chatId });
      assert.equal(fs.readFileSync(file, "utf8"), after);
      assert.equal(f.bodies.length, 4);
      assert.deepEqual(f.bodies[0].tools.map(tool => tool.function.name).sort(), ["read_file", "replace_text", "save_file"]);
      const saved = f.chatStore.load(chatId, false), reply = saved.messages.at(-1);
      assert.deepEqual(reply.toolCalls.map(tool => tool.name), ["read_file", "replace_text", "save_file"]);
      assert(reply.toolCalls.every(tool => tool.status === "complete"));
      assert.equal(saved.taskHistory[0].taskId, selection.input.id);
      assert.equal(saved.taskHistory[0].attemptId, reply.progress.attemptId);
      let tree = await f.project(), record = tree.nodes[0].execution;
      assert.equal(record.status, "need-input");
      assert.equal(record.review, undefined);
      assert.equal(record.attempts[0].binding.attemptId, reply.progress.attemptId);
      assert(record.attempts[0].evidence.some(value => /Actual child settlements/.test(value)));
      await accept(f, record.workItemId, `review:actual-file-sha256:${hash}`);
      tree = await f.project();
      assert.equal(tree.nodes[0].execution.status, "done");
      await f.close();
      await f.launch();
      await f.rpc("advance", { chatId });
      assert.equal(f.bodies.length, 4, "clean restart does not replay file effects");
      assert.equal(fs.readFileSync(file, "utf8"), after);
      await f.close();
    });

  test("real account canonical worker batch closes distinct source-derived attempts without accepting parent or children",
    { timeout: 240000 }, async t => {
      let parentDefinition, children;
      const f = await fixture(t, { rpcTimeoutMs: 180000,
        items: [{ id: "one" }, { id: "two" }, { id: "three" }],
        respond(body, response) {
          const child = children.find(definition => body.messages.some(message => message.role === "user"
            && typeof message.content === "string" && message.content.includes(definition.goal)));
          if (child) return modelResponse(response, { content: `ACTUAL_WORKER_RESULT:${child.workItemId}` });
          const results = body.messages.filter(message => message.role === "tool");
          if (!results.length) return modelTool(response, "list_worker_tasks", {});
          if (results.length === 1) {
            const ready = JSON.parse(results[0].content);
            assert.deepEqual(ready.tasks.map(task => task.workItemId).sort(), children.map(task => task.workItemId).sort());
            return modelTool(response, "spawn_workers", { expectedRevision: ready.revision,
              workItemIds: ready.tasks.map(task => task.workItemId) });
          }
          const workers = JSON.parse(results.at(-1).content);
          assert.equal(workers.length, 2);
          assert(workers.every(worker => worker.status === "need-input"
            && worker.reply === `ACTUAL_WORKER_RESULT:${worker.workItemId}`));
          modelResponse(response, { content: "ACTUAL_CANONICAL_BATCH_CLOSED; all three Work Items require independent review." });
        },
      });
      const chatId = prepareToolChat(f, ["spawn_workers"]);
      await f.launch();
      const ready = await f.ready();
      parentDefinition = ready.ready[0];
      children = ready.ready.slice(1);
      const selection = await f.rpc("enqueue", { projectId: "project-one", expectedRevision: ready.snapshot.revision, chatId });
      assert.equal(selection.input.developmentTask.workItemId, parentDefinition.workItemId);
      await f.rpc("advance", { chatId });
      let tree = await f.project();
      assert.equal(f.bodies.length, 5);
      assert(tree.nodes.every(node => node.execution.status === "need-input" && !node.execution.review));
      const attempts = tree.nodes.map(node => node.execution.attempts[0]);
      assert.equal(new Set(attempts.map(attempt => attempt.binding.attemptId)).size, 3);
      assert.equal(new Set(attempts.map(attempt => attempt.binding.chatId)).size, 3);
      const parent = attempts.find(attempt => attempt.binding.chatId === chatId);
      const projections = [];
      for (const child of attempts.filter(attempt => attempt !== parent)) {
        const saved = f.chatStore.load(child.binding.chatId, false);
        assert.equal(saved.includeHistory, false);
        assert.equal(saved.workerState, undefined);
        assert.equal(saved.taskHistory[0].attemptId, child.binding.attemptId);
        assert.equal(saved.taskHistory[0].terminal.status, "complete");
        assert.deepEqual(saved.taskHistory[0].developmentTask.parentAttempt, { projectId: "project-one",
          workItemId: parent.binding.workItemId, attemptId: parent.binding.attemptId, chatId });
        const projection = await f.rpc("projection", { chatId: child.binding.chatId });
        assert.equal(projection.inputs.length, 0);
        projections.push(projection);
      }
      assert.equal(new Set(projections.map(value => value.history[0].terminal.receiptId)).size, 2);
      for (const child of children) await accept(f, child.workItemId, `review:actual-worker-result:${child.workItemId}`);
      tree = await f.project();
      assert.equal(tree.nodes.find(node => node.definition.workItemId === parentDefinition.workItemId).execution.status, "need-input",
        "accepted workers do not automatically accept their delegator");
      await accept(f, parentDefinition.workItemId, "review:actual-parent-and-two-worker-receipts");
      assert((await f.project()).nodes.every(node => node.execution.status === "done"));
      await f.close();
      await f.launch();
      for (const attempt of attempts) await f.rpc("advance", { chatId: attempt.binding.chatId });
      assert.equal(f.bodies.length, 5, "worker settlement and acceptance never replay effects after restart");
      await f.close();
    });

  test("real account preserves already-saved filesystem effects and unknown attempt custody after source drift, including restart refusal",
    { timeout: 180000 }, async t => {
      const after = "after retained effect\n", hash = createHash("sha256").update(after).digest("hex");
      const f = await fixture(t, { rpcTimeoutMs: 120000, items: [{ id: "file-edit",
        scope: "Edit only fixture sample.txt and retain any uncertain effects for explicit reconciliation." }],
        respond(body, response, round) {
          if (round === 1) return modelTool(response, "replace_text", {
            path: "sample.txt", oldText: "before", newText: "after retained effect",
          });
          if (round === 2) return modelTool(response, "save_file", { path: "sample.txt", expectedHash: hash });
          const saved = JSON.parse(body.messages.filter(message => message.role === "tool").at(-1).content);
          assert.equal(saved.saved, true);
          const read = notes.noteWorkItemsRead("Plan");
          notes.noteWorkItemUpsert("Plan", read.digest, { ...read.items[0], goal: "Changed after the real file write completed" });
          modelResponse(response, { content: "A model completion cannot certify changed-source effects." });
        },
      });
      const file = path.join(f.root, "sample.txt");
      fs.writeFileSync(file, "before\n");
      const chatId = prepareToolChat(f, ["replace_text", "save_file"]);
      await f.launch();
      await f.rpc("enqueue", { projectId: "project-one", expectedRevision: f.snapshot.revision, chatId });
      await assert.rejects(f.rpc("advance", { chatId }), /unknown.*reconciliation/i);
      assert.equal(fs.readFileSync(file, "utf8"), after);
      let saved = f.chatStore.load(chatId, false);
      assert.equal(saved.queuedInputs[0].task.status, "running");
      const attemptId = saved.queuedInputs[0].task.attemptId;
      assert.equal(saved.taskHistory?.length || 0, 0);
      assert.equal(f.ledger.snapshot("project-one").items[0].attempts.length, 1);
      assert.equal(f.bodies.length, 3);
      await f.stopChild();
      await assert.rejects(f.launch(), /Historical business lifecycle receipts remain unresolved/);
      saved = f.chatStore.load(chatId, false);
      assert.equal(saved.queuedInputs[0].task.attemptId, attemptId);
      assert.equal(saved.queuedInputs[0].task.status, "running");
      assert.equal(saved.taskHistory?.length || 0, 0);
      assert.equal(fs.readFileSync(file, "utf8"), after);
      assert.equal(f.bodies.length, 3);
    });

  test("real account Manager deterministically enqueues canonical HTTP work, retains need-input, and accepts only explicit evidence review",
    { timeout: 90000 }, async t => {
      const f = await fixture(t);
      await f.launch();
      assert.deepEqual((await f.rpc("status")).taskTree, { enabled: true, publicActivation: false });
      const expected = f.definitions.filter(value => value.title !== "dependent").map(value => value.workItemId).sort();
      assert.deepEqual((await f.ready()).ready.map(value => value.workItemId), expected);
      assert.deepEqual((await f.ready()).ready.map(value => value.workItemId), expected);
      const selection = await f.enqueue();
      assert.equal(selection.input.developmentTask.workItemId, expected[0]);
      await assert.rejects(f.rpc("send", { chatId: selection.chatId, prompt: selection.input.text,
        binding: selection.input.developmentTask }), /private development task/);
      assert.equal(f.bodies.length, 0);
      await f.rpc("advance", { chatId: selection.chatId });
      const projection = await f.rpc("projection", { chatId: selection.chatId });
      assert.equal(projection.inputs.length, 0);
      assert.equal(projection.history[0].taskId, selection.input.id);
      assert.equal(projection.history[0].workerVersion, selection.input.task.workerVersion + 1);
      assert.equal(projection.history[0].status, "complete");
      let tree = await f.project(), record = tree.nodes.find(value => value.definition.workItemId === expected[0]).execution;
      assert.equal(record.status, "need-input");
      assert.equal(record.review, undefined);
      assert.equal(record.attempts[0].binding.attemptId, projection.history[0].attemptId);
      assert.equal(record.attempts[0].binding.chatId, selection.chatId);
      assert.equal(f.bodies.length, 1);
      assert(f.bodies[0].messages.some(message => typeof message.content === "string"
        && message.content.includes("Scope:\nSynthetic loopback inference only; no file changes")));
      await assert.rejects(f.rpc("finish", { ...projection.outbox[0],
        receiptId: `development-task:project-one:${randomUUID()}` }), /not currently authorized/);
      assert.equal((await f.rpc("projection", { chatId: selection.chatId })).history.length, 1);
      await f.rpc("review", { projectId: "project-one", workItemId: expected[0],
        expectedRevision: tree.revision, expectedVersion: record.version,
        decision: "accept", evidence: ["review:actual-account-canonical-http"] });
      tree = await f.project();
      record = tree.nodes.find(value => value.definition.workItemId === expected[0]).execution;
      assert.equal(record.status, "done");
      await f.close();
      await f.launch();
      await f.rpc("recover", { chatId: selection.chatId });
      const recovered = await f.rpc("projection", { chatId: selection.chatId });
      assert.equal(recovered.outbox[0].delivery, "delivered");
      assert(!recovered.inbox[0].audit.some(value => value.disposition === "revoked"));
      assert.equal((await f.project()).nodes.find(value => value.definition.workItemId === expected[0]).execution.status, "done");
      assert.equal(f.bodies.length, 1);
      await f.close();
    });

  test("real account Manager dispatch convenience method claims only its deterministic ready Work Item", { timeout: 90000 }, async t => {
    const f = await fixture(t);
    await f.launch();
    const ready = await f.ready(), expected = ready.ready[0].workItemId;
    const projection = await f.rpc("dispatch", { projectId: "project-one", expectedRevision: ready.snapshot.revision });
    assert.equal(projection.history.length, 1);
    assert.equal(projection.history[0].status, "complete");
    const tree = await f.project(), claimed = tree.nodes.filter(value => value.execution?.attempts.length);
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].definition.workItemId, expected);
    assert.equal(claimed[0].execution.status, "need-input");
    assert.equal(f.bodies.length, 1);
    await f.close();
  });

  for (const edit of ["revision", "source"]) test(`real account rejects ${edit} drift before canonical claim without HTTP or fake receipts`,
    { timeout: 60000 }, async t => {
      const f = await fixture(t, { items: [{ id: "only" }] });
      await f.launch();
      await assert.rejects(f.rpc("enqueue", { projectId: "project-one", expectedRevision: f.snapshot.revision - 1 }), /Stale Manager/);
      const selection = await f.enqueue();
      if (edit === "revision") {
        const snapshot = f.ledger.snapshot("project-one"), record = snapshot.items[0];
        await f.rpc("transition", { projectId: "project-one", workItemId: record.workItemId,
          expectedRevision: snapshot.revision, expectedVersion: record.version, status: "planning" });
      } else {
        const read = notes.noteWorkItemsRead("Plan");
        notes.noteWorkItemUpsert("Plan", read.digest, { ...read.items[0], scope: "Changed after Manager enqueue" });
      }
      await f.rpc("advance", { chatId: selection.chatId });
      const projection = await f.rpc("projection", { chatId: selection.chatId });
      assert.equal(projection.inputs[0].task.status, "blocked");
      assert.equal(projection.inputs[0].task.blocker.kind, edit === "revision" ? "authorization" : "input");
      assert.equal(projection.inputs[0].task.attemptId, undefined);
      assert.equal(projection.outbox.length, 0);
      assert.equal(f.ledger.snapshot("project-one").items[0].attempts.length, 0);
      assert.equal(f.bodies.length, 0);
      await f.close();
    });

  test("real account retains unknown running custody across restart after source drift during genuine HTTP; no replay",
    { timeout: 90000 }, async t => {
      const f = await fixture(t, { items: [{ id: "only" }], hold: true });
      await f.launch();
      const selection = await f.enqueue(), advancing = f.rpc("advance", { chatId: selection.chatId });
      void advancing.catch(() => {});
      await f.entered;
      const before = await f.rpc("projection", { chatId: selection.chatId });
      assert.equal(before.activeOwnership, "live");
      const read = notes.noteWorkItemsRead("Plan");
      notes.noteWorkItemUpsert("Plan", read.digest, { ...read.items[0], goal: "Changed while actual HTTP was in flight" });
      f.release();
      await assert.rejects(advancing, /unknown.*reconciliation/i);
      const unknown = f.chatStore.load(selection.chatId, false);
      assert.equal(unknown.queuedInputs[0].task.status, "running");
      assert.equal(unknown.queuedInputs[0].task.attemptId, before.active.attemptId);
      assert.equal(unknown.taskHistory?.length || 0, 0);
      assert.equal(f.ledger.snapshot("project-one").items[0].attempts.length, 1);
      await f.stopChild();
      await assert.rejects(f.launch(), /Historical business lifecycle receipts remain unresolved/);
      const recovered = f.chatStore.load(selection.chatId, false);
      assert.equal(recovered.queuedInputs[0].task.status, "running");
      assert.equal(recovered.queuedInputs[0].task.attemptId, before.active.attemptId);
      assert.equal(recovered.taskHistory?.length || 0, 0);
      assert.equal(f.bodies.length, 1);
    });

  test("disabled production account exposes only its read projection, never JSON activation or Manager execution", { timeout: 60000 }, async t => {
    const f = await fixture(t, { enabled: false, items: [{ id: "only" }] });
    await f.launch();
    assert.deepEqual((await f.rpc("status")).taskTree, { enabled: false, publicActivation: false });
    assert.equal((await f.project()).enabled, false);
    await assert.rejects(f.ready(), /not enabled/);
    await assert.rejects(f.rpc("enqueue", { projectId: "project-one", expectedRevision: 0, enabled: true }), /not enabled/);
    await assert.rejects(f.rpc("knowledge", { operation: "development-task-review", arguments: {
      projectId: "project-one", enabled: true, decision: "accept", evidence: ["untrusted-json"],
    } }), /reviewed task-tree owner action path/);
    assert.equal(f.ledger.hasEnabledProjects(), false);
    assert.equal(f.bodies.length, 0);
    await f.close();
  });
}
