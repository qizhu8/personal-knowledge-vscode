const assert = require("assert");
if (process.env.PKM_CHAT_TEST_BUILD) {
  const Module = require("module"), path = require("path");
  const resolve = Module._resolveFilename, sharedDist = path.resolve(__dirname, "../dist");
  Module._resolveFilename = function(request, parent, ...rest) {
    const candidate = request.startsWith(".") && parent ? path.resolve(path.dirname(parent.filename), request) : request;
    if (candidate.startsWith(sharedDist + path.sep))
      request = path.resolve(process.env.PKM_CHAT_TEST_BUILD, candidate.slice(sharedDist.length + 1));
    return resolve.call(this, request, parent, ...rest);
  };
}
if (!process.argv.includes("--loop-checkpoints-only") && !process.argv.includes("--tool-loop-only") && !process.argv.includes("--native-continuation-only") && !process.argv.includes("--native-completion-only")) {
const hostLoad = require("child_process").spawnSync(process.execPath, ["-e", `
  const assert = require("assert");
  const Module = require("module");
  const originalLoad = Module._load;
  Module._load = function(name, ...args) {
    if (name === "vscode") return {};
    return originalLoad.call(this, name, ...args);
  };
  let navigatorReads = 0;
  Object.defineProperty(globalThis, "navigator", { configurable: true, get() {
    navigatorReads++;
    throw new Error("PendingMigrationError: navigator is now a global in nodejs");
  }});
  require(${JSON.stringify(require.resolve("../dist/chat/api-chat-mcp"))});
  assert.strictEqual(navigatorReads, 0);
  const { ApiChatView } = require(${JSON.stringify(require.resolve("../dist/chat/api-chat-view"))});
  let pong;
  ApiChatView.prototype.handle.call(Object.assign(Object.create(ApiChatView.prototype), {
    disposed: false,
    view: { webview: { postMessage: message => { pong = message; } } },
    initialize() { throw new Error("Heartbeat must not initialize or access Chat storage"); },
  }), { type: "hostHealth", id: "fixture-ping" }).then(() => {
    assert.deepStrictEqual(pong, { type: "hostHealth", id: "fixture-ping" });
  }).catch(error => { console.error(error); process.exitCode = 1; });
`], { encoding: "utf8", timeout: 10_000 });
assert.strictEqual(hostLoad.status, 0, hostLoad.stderr || String(hostLoad.error || "Chat module failed to load in the extension host"));
}
const { streamApiChat, decodeChatImage, toolBudgetSummary, chatToolRoundBudgetNotice } = require("../dist/chat/api-chat-client");
const { ApiChatStore, agentSessionOrigin, apiChatStatus, apiChatDiagnostics, apiChatHarnessSnapshot, apiChatSessionDiagnostics, apiChatContextSummary } = require("../dist/chat/api-chat-store");
const { ChatBudgetExceededError, modelProfiles, validateBudget, estimateInputTokens, estimateCost, assertModelAvailable, checkReportedOutput, parseThinkingBudget } = require("../dist/chat/api-chat-models");
const fs = require("fs");
const crypto = require("crypto");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { chatControllerRuntime } = require("./fixtures/chat-controller-runtime");

const encoder = new TextEncoder();
function events(chunks) {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } });
}
const delta = text => `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`;
const done = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const testImage = { label: "fixture.png", mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5wAAAABJRU5ErkJggg==" };
const base = {
  provider: "openai-compatible", endpoint: "https://example.test/v1", apiKey: "test-key", model: "test-model",
  messages: [{ role: "user", content: "Hello" }], signal: new AbortController().signal,
};

if (process.argv.includes("--native-completion-only")) {
  testNativePublicCompletion().then(() => console.log("Native public request completion evidence tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--native-continuation-only")) {
  (async () => { await testNativePublicCompletion(); await testNativeContinuation(); await testVscodeModels(); })()
    .then(() => console.log("Native continuation and existing native transport regression tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--loop-checkpoints-only")) {
  testLoopCheckpoints().then(() => console.log("Exact loop checkpoint/restore tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--tool-loop-only")) {
  (async () => { await testLoopCheckpoints(); await testToolLoop(); })()
    .then(() => console.log("Tool-loop and exact checkpoint regression tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--copilot-sdk-only")) {
  testCopilotSdkChannel().then(() => console.log("Copilot SDK transport and context budget tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--library-only")) {
  testCrossProcessStore().then(() => console.log("Chat library mutation, batch and cross-process tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--transports-only")) {
  (async () => { await testNativePublicCompletion(); await testNativeContinuation(); await testVscodeModels(); await testCopilotSdkChannel(); await testToolLoop(); })()
    .then(() => console.log("HTTP, native and SDK transport tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--native-tools-only")) {
  testNativeTools().then(() => console.log("Native file/process tool tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--process-control-only")) {
  testChatProcessControls().then(() => console.log("Chat process control host tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--host-writer-only")) {
  testController().then(() => console.log("Chat host-writer admission test passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--memory-controller-only")) {
  testController().then(() => console.log("Integrated Chat controller Memory tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--model-source-only")) {
  testController().then(() => console.log("Connected native and SDK Chat source-isolation tests passed."))
    .catch(error => { console.error(error); process.exitCode = 1; });
} else if (process.argv.includes("--preview") || process.argv.includes("--browser-check")) startPreview();
else (async () => {
  const publicSummaries = [];
  let publicAnswer = "";
  await streamApiChat({ ...base, onReasoningSummary:text => publicSummaries.push(text),
    fetch:async () => events([
      `data: ${JSON.stringify({ choices:[{ delta:{ reasoning_summary:"Check the inputs.", reasoning_content:"private internal text" }, finish_reason:null }] })}\n\n`,
      delta("Done."), done,
    ]) }, text => { publicAnswer += text; });
  assert.deepStrictEqual(publicSummaries, ["Check the inputs."]);
  assert.strictEqual(publicAnswer, "Done.");
  assert(decodeChatImage(testImage).length > 0);
  for (const image of [{ ...testImage, mimeType: "image/jpeg" }, { ...testImage, mimeType: "image/svg+xml" }, { ...testImage, dataBase64: "invalid" }, { ...testImage, dataBase64: testImage.dataBase64 + "\n" }, { ...testImage, label: "unsafe\nlabel" }, { ...testImage, dataBase64: Buffer.alloc(512 * 1024 + 1).toString("base64") }]) assert.throws(() => decodeChatImage(image));
  const tooWide = decodeChatImage(testImage); tooWide.writeUInt32BE(4097, 16);
  assert.throws(() => decodeChatImage({ ...testImage, dataBase64: tooWide.toString("base64") }), /4096/);
  await assert.rejects(streamApiChat({ ...base, messages: [{ role: "user", content: "Look", images: [testImage] }], fetch: async () => { throw new Error("Must not call HTTP"); } }, () => {}), /Direct HTTP image/);
  const source = fs.readFileSync(path.join(__dirname, "../src/webview/api-chat.js"), "utf8");
  const contextFunction = source.match(/function contextLengthLabel\(value\) \{[\s\S]*?\n  \}/);
  assert(contextFunction);
  const contextLengthLabel = vm.runInNewContext(`(${contextFunction[0]})`);
  for (const [tokens, label] of [[256, "256"], [4096, "4K"], [115250, "115K"], [128000, "128K"], [1000000, "1M"], [7500000, "7.5M"]]) assert.strictEqual(contextLengthLabel(tokens), label);
  const tokenFunction = source.match(/function messageTokenLabel\(message\) \{[\s\S]*?\n  \}/);
  assert(tokenFunction);
  const messageTokenLabel = vm.runInNewContext(`(${tokenFunction[0]})`);
  assert.strictEqual(messageTokenLabel({ usage: { inputTokens: 100, outputTokens: 20 } }, true), "100 in / 20 out tokens");
  assert.strictEqual(messageTokenLabel({ estimatedTokens: 123, content: "hello" }, false), "");
  assert.strictEqual(messageTokenLabel({ usage: { inputTokens: 100, outputTokens: 20 } }, false), "100 in / 20 out tokens");
  assert.strictEqual(messageTokenLabel({ usage: { inputTokens: 0, outputTokens: 0 } }, false), "0 in / 0 out tokens");
  for (const usage of [{ inputTokens: -1, outputTokens: 2 }, { inputTokens: 2.5, outputTokens: 1 }, { inputTokens: 1 }, { inputTokens: NaN, outputTokens: 2 }]) assert.strictEqual(messageTokenLabel({ usage }, false), "");
  const presetFunction = source.match(/function contextPresets\(maximum\) \{[\s\S]*?\n  \}/);
  assert(presetFunction);
  const contextPresets = vm.runInNewContext(`(${presetFunction[0]})`);
  for (const maximum of [256, 257, 512, 4096, 8192, 16000, 128000, 1048576]) {
    const levels = Array.from(contextPresets(maximum));
    assert(levels.length <= 5 && levels.length >= 1);
    assert(levels.every((value, index) => Number.isSafeInteger(value) && value >= 256 && value <= maximum && (!index || value > levels[index - 1])));
    assert.strictEqual(levels.at(-1), maximum);
  }
  assert.deepStrictEqual(Array.from(contextPresets(16384)), [1024, 2048, 4096, 8192, 16384]);
  const profiles = modelProfiles([
    { id: "active", status: "active", contextWindow: 8192, maxOutputTokens: 2048, inputPricePerMillion: 2, outputPricePerMillion: 8 },
    { id: "retired", status: "deprecated", contextWindow: 8192 },
    { id: "expired", status: "active", contextWindow: 8192, deprecatedAt: "2020-01-01" },
  ], ["unknown"]);
  assert.strictEqual(profiles[3].status, "unknown");
  assert.strictEqual(profiles[3].contextWindow, 4096);
  assert.throws(() => assertModelAvailable(profiles[1]), /deprecated/);
  assert.throws(() => assertModelAvailable(profiles[2]), /deprecated/);
  assert.throws(() => validateBudget(profiles[0], 16384, 1024, base.messages), /window/);
  assert.throws(() => validateBudget(profiles[0], 8192, 4096, base.messages), /output/i);
  assert.throws(() => validateBudget(profiles[0], 256, 128, [{ role: "user", content: "x".repeat(200) }]), /exceeded/);
  assert.strictEqual(estimateInputTokens([{ role: "user", content: "\u4f60\u597d" }]), 70);
  assert.strictEqual(estimateCost(profiles[0], 1000, 500), 0.006);
  assert.strictEqual(estimateCost(profiles[3], 1000, 500), undefined);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-api-chat-"));
  try {
    testControlRegistration(directory);
    const lifecycle = require("../dist/agent-sessions/agent-session-lifecycle");
    const { apiChatGroupSnapshots } = require("../dist/chat/api-chat-store");
    const groupState = path.join(directory, "chat-group-lifecycle");
    const groupStore = new ApiChatStore(groupState, "0123456789abcdef");
    const groupChat = groupStore.create();
    const chatGroup = lifecycle.agentSessionGroup({ sessionId: "", hostKind: "pkm", hostSessionId: groupChat.id });
    assert.strictEqual(apiChatGroupSnapshots(groupState).length, 1, "A Chat without a Task must still own one Group");
    assert.strictEqual(apiChatGroupSnapshots(groupState)[0].groupId, chatGroup.groupId);
    groupChat.title = "E2E 2026-10-06 16:29:06.822 UTC " + "exact title ".repeat(20); groupStore.save(groupChat);
    assert.strictEqual(apiChatGroupSnapshots(groupState)[0].title, groupChat.title, "Group title must not be truncated");
    const chatGroupPath = path.join(groupState, "agent-groups", `${chatGroup.groupId}.json`);
    fs.writeFileSync(chatGroupPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(chatGroupPath)), deletedAt: "old-tombstone" }));
    assert.strictEqual(apiChatGroupSnapshots(groupState)[0].deletedAt, undefined, "A real live Chat overrides a stale Group tombstone");
    await assert.rejects(lifecycle.deleteAgentSessionGroup(groupState, chatGroup.groupId), /follows its Chat/);
    groupStore.startTask(groupChat, "Preserved Task");
    const groupTaskPath = path.join(groupState, "agent-sessions", `${groupChat.sessionId}.json`);
    const stoppedTask = { ...JSON.parse(fs.readFileSync(groupTaskPath)), status: "stopped" };
    fs.writeFileSync(groupTaskPath, JSON.stringify(stoppedTask));
    const taskEvidence = fs.readFileSync(groupTaskPath);
    assert.strictEqual(groupStore.list()[0].status, "stopped");
    groupStore.trashChat(groupChat.id);
    assert(apiChatGroupSnapshots(groupState)[0].deletedAt);
    assert.strictEqual(groupStore.list().length, 0);
    groupStore.restoreChat(groupChat.id);
    assert.strictEqual(apiChatGroupSnapshots(groupState)[0].deletedAt, undefined);
    assert.strictEqual(new ApiChatStore(groupState, "0123456789abcdef").list()[0].id, groupChat.id);
    groupStore.trashChat(groupChat.id); groupStore.deleteChat(groupChat.id);
    assert.strictEqual(apiChatGroupSnapshots(groupState).length, 0);
    assert(JSON.parse(fs.readFileSync(chatGroupPath)).deletedAt, "Permanent deletion leaves a Group tombstone");
    assert(fs.readFileSync(groupTaskPath).equals(taskEvidence), "Chat lifecycle never deletes or rewrites Task evidence");
    const { chatMemoryTree, retrieveChatMemory } = require("../dist/chat/chat-memory");
    const memoryChat = { ...groupChat, includeHistory: true, messages: [
      { id: "old-memory", taskId: "task-cache", role: "assistant", status: "complete", content: "AAGL cache design uses immutable manifests. " + "segment body ".repeat(130) },
      { id: "failed-memory", taskId: "task-cache", role: "assistant", status: "failed", content: "AAGL failed secret must not be recalled" },
      ...Array.from({ length: 20 }, (_, index) => ({ id: `recent-${index}`, role: "user", status: "complete", content: `Recent message ${index}` })),
    ], memoryTasks: [{ id: "task-cache", title: "Cache design", createdAt: groupChat.createdAt }] };
    const memoryTree = chatMemoryTree(memoryChat);
    assert.strictEqual(memoryTree.chatId, groupChat.id);
    assert(memoryTree.tasks.find(task => task.id === "task-cache").segments.length > 1);
    assert(!JSON.stringify(memoryTree).includes("immutable manifests"), "Tree previews do not expose full message bodies");
    assert(memoryTree.tasks.flatMap(task => task.segments).every(segment => Array.from(segment.preview).length <= 30));
    assert.strictEqual(memoryTree.tasks.find(task => task.id === "task-cache").segments[0].preview,
      Array.from(memoryChat.messages[0].content).slice(0, 30).join(""));
    const unicodeResult = "\u{1f642}".repeat(35) + "tool result";
    const previewTree = chatMemoryTree({ ...groupChat, messages: [
      { id: "preview-message", role: "assistant", status: "complete", content: unicodeResult, toolCalls: [
        { id: "call", name: "run_process", arguments: "{}", result: "First result", status: "complete" },
        { id: "call:other", name: "run_process", arguments: "{}", result: unicodeResult, status: "complete" },
      ] },
    ] });
    const previewSegments = previewTree.tasks.flatMap(task => task.segments);
    assert.strictEqual(previewSegments[0].preview, "\u{1f642}".repeat(30), "Dialogue previews count Unicode code points");
    assert.strictEqual(previewSegments[1].preview, "First result", "Tool previews show results, not provenance headers");
    assert.strictEqual(previewSegments[2].preview, "\u{1f642}".repeat(30), "Tool IDs with common prefixes resolve exact source revisions");
    assert.strictEqual(previewSegments[2].sourceKind, "tool");
    const memoryMatches = retrieveChatMemory(memoryChat, "AAGL cache design");
    assert(memoryMatches.length > 0 && memoryMatches.length <= 4);
    assert(memoryMatches.every(segment => segment.messageId === "old-memory"));
    assert(memoryMatches.some(segment => segment.content.includes("immutable manifests")));
    assert.deepStrictEqual(retrieveChatMemory({ ...memoryChat, includeHistory: false }, "AAGL cache"), []);
    assert.deepStrictEqual(retrieveChatMemory({ ...memoryChat, messages: memoryChat.messages.slice(-20) }, "AAGL cache"), []);
    assert.deepStrictEqual(retrieveChatMemory({ ...groupChat, messages: [] }, "AAGL cache"), [], "A different Chat never borrows the first Chat's Memory");
    const { chatRetrievalReceipt, validChatRetrievalReceipt } = require("../dist/chat/chat-retrieval");
    const knowledge = Array.from({ length: 30 }, (_, index) => ({ id: `pkm://fixture/${index}`, kind: ["skill", "note", "script", "recipe", "research", "api", "function"][index % 7],
      label: `Cache reference ${index}`, sourceUri: `pkm://fixture/${index}`, method: "lexical:unified-retrieval", score: 30 - index,
      scoreComponents: { lexical: 30 - index, semantic: 0 }, selected: index < 3, reason: index < 3 ? "Included in bounded context" : "Outside budget", content: "reference-body-must-not-be-copied" }));
    const receipt = chatRetrievalReceipt(memoryChat, "AAGL cache design", "actual-model", knowledge);
    assert.strictEqual(receipt.model, "actual-model"); assert.strictEqual(receipt.sessionId, groupChat.sessionId);
    assert.strictEqual(receipt.candidates.length, 39); assert(validChatRetrievalReceipt(receipt, memoryChat.id));
    assert(!JSON.stringify(receipt).includes("reference-body-must-not-be-copied"));
    assert(receipt.candidates.some(candidate => candidate.kind === "api") && receipt.candidates.some(candidate => candidate.kind === "function"), "Candidate contract accepts future source types without executing them");
    assert(receipt.candidates.some(candidate => candidate.kind === "memory" && candidate.method === "rule:recent-history" && candidate.selected));
    assert(receipt.candidates.some(candidate => candidate.kind === "note" && candidate.selected && candidate.score === 29));
    assert(!validChatRetrievalReceipt(receipt, "different-chat"));
    assert(!validChatRetrievalReceipt({ ...receipt, candidates: [...receipt.candidates, receipt.candidates[0]] }, memoryChat.id));
    for (const candidate of [null, "malformed", 42, { ...receipt.candidates[0], score: NaN }, { ...receipt.candidates[0], content: "private duplicated body" }]) {
      assert.strictEqual(validChatRetrievalReceipt({ ...receipt, candidates: [candidate] }, memoryChat.id), false);
    }
    const isolated = chatRetrievalReceipt({ ...groupChat, messages: [], memoryTasks: [] }, "AAGL cache", "another-model");
    assert.deepStrictEqual(isolated.candidates, []);
    const withoutHistory = chatRetrievalReceipt({ ...memoryChat, includeHistory: false }, "AAGL cache", "actual-model");
    assert(withoutHistory.candidates.every(candidate => !candidate.selected));
    const { ApiChatAgentControl } = require("../dist/chat/agent-control");
    let controlCalls = 0;
    const control = new ApiChatAgentControl(directory, { workspacePaths: [directory] }, async (_operation, args) => { controlCalls++; return { echoed: args.title }; });
    const controlDirectory = path.join(directory, "api-chat-control", "requests", control.hostId);
    const controlRequest = { schema: "pkm.api-chat.request/v1", requestId: "a".repeat(64), hostId: control.hostId, operation: "create", arguments: { title: "Visible fixture" }, status: "queued", expiresAt: Date.now() + 30_000 };
    const controlPath = path.join(controlDirectory, controlRequest.requestId + ".json");
    fs.writeFileSync(controlPath, JSON.stringify(controlRequest)); control.poll(); control.poll();
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(controlCalls, 1); assert.strictEqual(JSON.parse(fs.readFileSync(controlPath)).result.echoed, "Visible fixture");
    control.poll(); assert.strictEqual(controlCalls, 1, "Completed control requests must never be replayed");
    const expiredControlPath = path.join(controlDirectory, "b".repeat(64) + ".json");
    fs.writeFileSync(expiredControlPath, JSON.stringify({ ...controlRequest, requestId: "b".repeat(64), expiresAt: 0 })); control.poll();
    assert.strictEqual(JSON.parse(fs.readFileSync(expiredControlPath)).status, "failed"); assert.strictEqual(controlCalls, 1);
    const wrongControlPath = path.join(controlDirectory, "c".repeat(64) + ".json");
    fs.writeFileSync(wrongControlPath, JSON.stringify({ ...controlRequest, requestId: "c".repeat(64), hostId: "other-host" })); control.poll();
    assert.strictEqual(JSON.parse(fs.readFileSync(wrongControlPath)).status, "failed"); assert.strictEqual(controlCalls, 1);
    control.dispose(); assert(!fs.existsSync(path.join(directory, "api-chat-control", "hosts", control.hostId + ".json")));
    const store = new ApiChatStore(directory, "0123456789abcdef");
    const chat = store.create();
    const secondWorkspace = new ApiChatStore(directory, "fedcba9876543210");
    const sharedUrl = `pkm://chats/${store.namespace}/${chat.id}`;
    assert.strictEqual(secondWorkspace.resolveChat(sharedUrl).id, chat.id, "a stored Chat URL must resolve from another workspace without copying history");
    assert.strictEqual(secondWorkspace.list().find(item => item.id === chat.id).workspaceNamespace, store.namespace);
    assert.throws(() => secondWorkspace.resolveChat(`pkm://chats/${secondWorkspace.namespace}/${chat.id}`), /stored identity/);
    assert.throws(() => secondWorkspace.resolveChat(`pkm://chats/${store.namespace}/../${chat.id}`), /traversal/);
    const { captureExecutionContext, validExecutionContext } = require("../dist/chat/execution-context");
    const contextRoot = path.join(directory, "execution-context-fixture");
    const contextStore = new ApiChatStore(path.join(contextRoot, ".pkm", "state"), store.namespace);
    const contextViewer = new ApiChatStore(contextStore.stateDirectory, secondWorkspace.namespace);
    const contextChat = contextStore.create();
    const executionContext = captureExecutionContext(require("crypto").randomUUID(), [{ uri: { scheme: "file", fsPath: directory, toString: () => require("url").pathToFileURL(directory).toString() } }], contextRoot, true, "protective");
    assert(validExecutionContext(executionContext));
    assert(Object.isFrozen(executionContext) && Object.isFrozen(executionContext.workspacePaths));
    assert(!validExecutionContext({ ...executionContext, trusted: false }));
    assert.strictEqual(executionContext.cwd, fs.realpathSync(directory));
    contextChat.messages.push({ id: "context-user", role: "user", content: "origin", status: "complete", executionContext });
    contextChat.progress = { startedAt: Date.now(), status: "complete", model: "fixture", steps: [], executionContext };
    contextChat.queuedInputs = [{ id: require("crypto").randomUUID(), text: "queued origin", mode: "task", executionContext }];
    contextStore.save(contextChat);
    const contextBytes = fs.readFileSync(contextStore.file(contextChat.id));
    const contextRestored = contextViewer.load(contextChat.id, false);
    assert.deepStrictEqual(contextRestored.messages[0].executionContext, executionContext);
    assert.deepStrictEqual(contextRestored.progress.executionContext, executionContext);
    assert.deepStrictEqual(contextRestored.queuedInputs[0].executionContext, executionContext);
    assert.throws(() => contextViewer.assertRunnable(contextRestored), /another workspace/);
    assert.doesNotThrow(() => contextViewer.assertRunnable(contextRestored, undefined, executionContext));
    assert.throws(() => contextViewer.assertRunnable(contextRestored, undefined, { ...executionContext, accountId: "0".repeat(64) }), /Knowledge Root/);
    const otherContextRoot = path.join(directory, "other-execution-root");
    fs.mkdirSync(path.join(otherContextRoot, ".pkm", "state"), { recursive: true });
    const otherExecutionContext = captureExecutionContext(require("crypto").randomUUID(), [], otherContextRoot, true, "protective");
    assert.throws(() => contextViewer.assertRunnable(contextRestored, undefined, otherExecutionContext), /Knowledge Root/);
    const queuedChat = contextStore.create();
    queuedChat.progress = { attemptId: require("crypto").randomUUID(), executionContext, attempt: 1, ownerPid: process.pid, ownerHost: require("os").hostname(), startedAt: Date.now(), status: "running", model: "fixture", steps: [] };
    queuedChat.messages.push({ id: "queue-reply", role: "assistant", content: "partial", status: "streaming" });
    contextStore.save(queuedChat);
    const foreignQueueContext = captureExecutionContext(require("crypto").randomUUID(), [], contextRoot, true, "protective");
    const foreignQueuedInput = { id: require("crypto").randomUUID(), text: "From another window", mode: "task", executionContext: foreignQueueContext };
    const staleViewerChat = contextViewer.load(queuedChat.id, false);
    const persistedForeignInput = contextViewer.enqueueInput(staleViewerChat, foreignQueuedInput).queuedInputs[0];
    contextViewer.enqueueInput(staleViewerChat, foreignQueuedInput);
    assert.strictEqual(contextViewer.load(queuedChat.id, false).queuedInputs.length, 1, "duplicate foreign delivery must be idempotent");
    assert.throws(() => contextViewer.enqueueInput(staleViewerChat, { ...foreignQueuedInput, text: "Retargeted text" }), /different text or execution context/);
    assert.throws(() => contextViewer.enqueueInput(staleViewerChat, { ...foreignQueuedInput, id: require("crypto").randomUUID(), mode: "steer" }), /different execution context/);
    assert.throws(() => contextViewer.enqueueInput(staleViewerChat, { ...foreignQueuedInput, id: require("crypto").randomUUID(),
      mode:"steer", text:"Start a new task: Repair another endpoint." }), /separate task/);
    {
      const editable = contextStore.create(), id = require("crypto").randomUUID(), token = require("crypto").randomUUID();
      editable.progress = structuredClone(queuedChat.progress);
      contextStore.save(editable);
      const queued = contextStore.enqueueInput(editable, { id, text:"Keep the current goal", mode:"steer", executionContext });
      contextStore.editQueuedInput(queued, id, "begin", token);
      assert.throws(() => contextStore.editQueuedInput(queued, id, "save", token, "开始新任务：另一个独立任务。"), /separate task/);
      assert.strictEqual(contextStore.load(editable.id, false).queuedInputs[0].text, "Keep the current goal");
    }
    queuedChat.messages[0].content += " output";
    contextStore.save(queuedChat);
    assert.strictEqual(contextViewer.load(queuedChat.id, false).messages[0].content, "partial output");
    assert.deepStrictEqual(queuedChat.queuedInputs, [persistedForeignInput], "active output must preserve concurrently submitted canonical work");
    const secondForeignInput = { ...foreignQueuedInput, id: require("crypto").randomUUID(), text: "Second foreign task" };
    contextViewer.enqueueInput(staleViewerChat, secondForeignInput);
    contextStore.assertRunnable(queuedChat, queuedChat.progress.attemptId, executionContext);
    assert.deepStrictEqual(queuedChat.queuedInputs.map(input => input.id), [foreignQueuedInput.id, secondForeignInput.id]);
    const editorToken = require("crypto").randomUUID();
    contextViewer.editQueuedInput(staleViewerChat, foreignQueuedInput.id, "begin", editorToken);
    queuedChat.messages[0].content += " still streaming";
    contextStore.save(queuedChat);
    assert.equal(queuedChat.queuedInputs[0].editToken, editorToken, "streaming save preserves a foreign editor hold");
    assert.throws(() => contextViewer.editQueuedInput(staleViewerChat, foreignQueuedInput.id, "save", require("crypto").randomUUID(), "Overwritten"), /another window/);
    const heldQueue = [...queuedChat.queuedInputs];
    queuedChat.queuedInputs = queuedChat.queuedInputs.slice(1);
    assert.throws(() => contextStore.save(queuedChat), /edited before consumption/);
    queuedChat.queuedInputs = heldQueue;
    contextViewer.editQueuedInput(staleViewerChat, foreignQueuedInput.id, "save", editorToken, "Edited foreign task");
    contextStore.assertRunnable(queuedChat, queuedChat.progress.attemptId, executionContext);
    assert.equal(queuedChat.queuedInputs[0].text, "Edited foreign task");
    assert.equal(queuedChat.queuedInputs[0].editToken, undefined);
    const queueWriter = require("child_process").spawnSync(process.execPath, ["-e", `
      const { ApiChatStore } = require(${JSON.stringify(path.join(__dirname, "../dist/chat/api-chat-store"))});
      const { captureExecutionContext } = require(${JSON.stringify(path.join(__dirname, "../dist/chat/execution-context"))});
      const root = process.argv[1];
      const store = new ApiChatStore(require("path").join(root, ".pkm", "state"), process.argv[2]);
      const input = { id: require("crypto").randomUUID(), text: "Independent process input", mode: "task", executionContext: captureExecutionContext(require("crypto").randomUUID(), [], root, true, "protective") };
      store.enqueueInput(store.load(process.argv[3], false), input);
      process.stdout.write(JSON.stringify(input));
    `, contextRoot, contextViewer.namespace, queuedChat.id], { encoding: "utf8" });
    assert.strictEqual(queueWriter.status, 0, queueWriter.stderr);
    const crossProcessInput = JSON.parse(queueWriter.stdout);
    queuedChat.progress.status = "complete";
    queuedChat.messages[0].status = "complete";
    contextStore.save(queuedChat);
    assert.deepStrictEqual(contextViewer.load(queuedChat.id, false).queuedInputs.map(input => input.id), [foreignQueuedInput.id, secondForeignInput.id, crossProcessInput.id], "finishing the owner request must preserve independently submitted work");
    const concurrentChange = contextViewer.load(queuedChat.id, false);
    concurrentChange.title = "Changed elsewhere";
    contextViewer.save(concurrentChange);
    queuedChat.title = "Stale overwrite";
    assert.throws(() => contextStore.save(queuedChat), /changed in another window/, "queue reconciliation must not merge unrelated changes");
    for (const location of ["message", "progress", "queue"]) {
      const damaged = JSON.parse(contextBytes);
      const holder = location === "message" ? damaged.messages[0] : location === "progress" ? damaged.progress : damaged.queuedInputs[0];
      holder.executionContext.cwd = path.join(directory, "different-root");
      fs.writeFileSync(contextStore.file(contextChat.id), JSON.stringify(damaged));
      assert.throws(() => contextViewer.load(contextChat.id, false), /Unsupported chat history/);
    }
    fs.writeFileSync(contextStore.file(contextChat.id), contextBytes);
    const delegationParent = contextStore.create();
    const delegationTarget = contextViewer.create();
    const delegation = { id: require("crypto").randomUUID(), chatId: delegationTarget.id, chatUrl: `pkm://chats/${contextViewer.namespace}/${delegationTarget.id}`, status: "complete", answer: "Across workspace aliases" };
    delegationParent.messages.push({ id: "cross-namespace-reply", role: "assistant", content: "Delegated result", status: "complete", delegations: [delegation] });
    contextStore.save(delegationParent);
    assert.strictEqual(contextViewer.list().find(item => item.id === delegationParent.id).workerManager, true,
      "Dispatch receipts expose durable manager identity in every window's library");
    assert.strictEqual(contextViewer.list().find(item => item.id === delegationTarget.id).workerManager, undefined,
      "Ordinary Chats are not promoted to manager by being listed");
    assert.deepStrictEqual(contextViewer.load(delegationParent.id, false).messages[0].delegations[0], delegation, "target aliases must not be rewritten to the parent's namespace");
    assert.strictEqual(chat.sessionId, undefined);
    assert(!fs.existsSync(path.join(directory, "agent-sessions")));
    store.assertRunnable(chat); assert.strictEqual(store.load(chat.id).sessionId, undefined);
    store.startTask(chat, "Explicit coding Task");
    assert.throws(() => store.startTask(chat, "Another Task"), /current Task/);
    const diagnosisRoot = path.join(directory, "diagnostics");
    const diagnosisStore = new ApiChatStore(path.join(diagnosisRoot, ".pkm/state"), "0123456789abcdef");
    const diagnosisChat = diagnosisStore.create(); diagnosisStore.startTask(diagnosisChat, "Diagnostics Task");
    assert.strictEqual(diagnosisChat.permissionMode, "protective");
    assert.strictEqual(diagnosisChat.toolSelection, undefined);
    const sessionFile = path.join(diagnosisRoot, ".pkm/state/agent-sessions", `${diagnosisChat.sessionId}.json`);
    const sessionBytes = fs.readFileSync(sessionFile);
    const command = require("child_process").spawnSync(process.execPath, [path.join(__dirname, "../scripts/export-chat-diagnostics.js"), diagnosisRoot, diagnosisChat.sessionId], { encoding: "utf8" });
    assert.strictEqual(command.status, 0, command.stderr); assert.strictEqual(JSON.parse(command.stdout).sessionId, diagnosisChat.sessionId);
    assert(fs.readFileSync(sessionFile).equals(sessionBytes));
    assert.throws(() => apiChatSessionDiagnostics({ ...JSON.parse(sessionBytes), origin: "external", runtimeOwner: "external" }, diagnosisChat.sessionId), /PKM-native/);
    assert.throws(() => apiChatSessionDiagnostics(JSON.parse(sessionBytes), "../outside"), /PKM-native/);
    assert.strictEqual(apiChatStatus(chat), "idle");
    assert.strictEqual(apiChatStatus(chat, true), "running");
    assert.strictEqual(apiChatStatus(chat, true, true), "awaiting-input");
    chat.title = "Custom saved title"; chat.customTitle = true; chat.lastResultId = "unread-result";
    assert.strictEqual(apiChatStatus(chat), "new-result");
    const completedChat = { ...chat, readResultId: chat.lastResultId, messages: [{ id: "complete", role: "assistant", content: "done", status: "complete" }] };
    assert.strictEqual(apiChatStatus(completedChat), "completed", "reading a result must not erase successful completion");
    assert.strictEqual(apiChatStatus({ ...completedChat, messages: [{ ...completedChat.messages[0], delegations: [{ status: "running" }] }] }), "awaiting-result");
    assert.strictEqual(apiChatStatus({ ...completedChat, messages: [{ ...completedChat.messages[0], status: "cancelled" }] }), "stopped");
    assert.strictEqual(apiChatStatus({ ...completedChat, progress: { status: "running", steps: [{ status: "waiting" }] } }), "awaiting-input");
    const harness = apiChatHarnessSnapshot({
      ...completedChat,
      id: "harness-chat",
      sessionId: "agent_session_0123456789abcdef0123456789abcdef",
      messages: [
        { id: "input", role: "user", content: "Validate the selected approach", inputKind: "user" },
        { id: "worker", role: "user", content: "Worker receipt", workerEventIds: ["worker-1"] },
        { id: "attempt", role: "assistant", content: "Checking evidence", status: "streaming", model: "fixture-model",
          planning: { schema: "pkm.chat.planning/v1", at: 2, recipeRunId: "recipe-run-1", recipeStageId: "validate",
            possibilities: [
              { id: "branch-safe", label: "Safe branch", status: "selected", recipeStageId: "validate", reason: "Best evidence", evidenceRefs: ["pkm://memory/1"] },
              { id: "branch-fast", label: "Fast branch", status: "rejected", recipeStageId: "validate", reason: "Insufficient validation" },
            ] },
          progress: { status: "running", startedAt: 1, steps: [{ at: 2, label: "Running tool: validate", status: "running" }] },
          retrieval: { schema: "pkm.chat.retrieval-receipt/v1", query: "selected approach", selectedCount: 1,
            candidates: [{ id: "memory-1", kind: "memory", sourceUri: "pkm://memory/1", score: 0.9, method: "lexical", selected: true, reason: "Supports validation" }] },
          toolCalls: [{ id: "call-1", name: "validate", status: "running", arguments: "{\"target\":\"fixture\"}", result: "partial evidence" }] },
      ],
      progress: { status: "running", startedAt: 1, steps: [{ at: 2, label: "Waiting for dependency", status: "waiting" }] },
      queuedInputs: [{ id: "queued-1", mode: "steer", text: "Prefer the safer branch", at: 3 }],
    });
    assert.strictEqual(harness.schema, "pkm.agent.harness/v1");
    assert.strictEqual(harness.currentProblem, "Validate the selected approach", "worker receipts must not replace the authoritative problem");
    assert.strictEqual(harness.currentPhase.kind, "waiting");
    assert.strictEqual(harness.waiting.kind, "dependency");
    assert.strictEqual(harness.attempts[0].planning.recipeStageId, "validate");
    assert.deepStrictEqual(harness.attempts[0].planning.possibilities.map(item => item.status), ["selected", "rejected"]);
    assert.strictEqual(harness.attempts[0].retrieval[0].receipt.candidates[0].sourceUri, "pkm://memory/1");
    assert.strictEqual(harness.attempts[0].toolCalls[0].purposeEvidence, "associated-input");
    assert.strictEqual(harness.attempts[0].toolCalls[0].associatedProblem, "Worker receipt",
      "attempt-level association reports the actual preceding input without inventing a rationale");
    chat.messages.push({ id: "reply", role: "assistant", content: "partial", status: "streaming", outputBudgetWarning: "Output token counting is unavailable; bytes are not tokens." });
    store.save(chat);
    const sourcePath = path.join(directory, "agent-sessions", chat.sessionId + ".json");
    const session = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
    assert.deepStrictEqual(agentSessionOrigin(session), { origin: "pkm-native", runtimeOwner: "pkm" });
    assert.strictEqual(session.hostKind, "pkm");
    assert.strictEqual(session.status, "running");
    assert.deepStrictEqual(session.todos, []);
    assert.strictEqual(session.task, "Explicit coding Task");
    const groupPath = path.join(directory, "agent-groups", session.groupId + ".json");
    assert.strictEqual(JSON.parse(fs.readFileSync(groupPath)).title, chat.title);
    assert.strictEqual(session.nativeChat.messages[0].content, "partial");
    if (process.platform !== "win32") assert.strictEqual(fs.statSync(sourcePath).mode & 0o777, 0o600);
    const restored = store.load(chat.id);
    assert.strictEqual(restored.title, "Custom saved title"); assert.strictEqual(restored.customTitle, true);
    assert.strictEqual(apiChatStatus(restored), "failed");
    restored.readResultId = restored.lastResultId;
    assert.strictEqual(apiChatStatus(restored), "failed");
    assert.strictEqual(restored.messages[0].status, "interrupted");
    assert.strictEqual(restored.messages[0].outputBudgetWarning, chat.messages[0].outputBudgetWarning);
    const diagnostic = apiChatDiagnostics({ ...restored, context: [{ id: "private", label: "private", content: "context-secret" }], images: [testImage], mcpServers: [{ url: "https://endpoint-secret", label: "label-secret", enabled: true, tools: ["lookup"] }], messages: [{ ...restored.messages[0], content: "prompt-secret", error: "server-secret", toolCalls: [{ name: "lookup", status: "failed", arguments: "argument-secret", result: "result-secret" }] }] });
    for (const secret of ["context-secret", "endpoint-secret", "label-secret", "prompt-secret", "server-secret", "argument-secret", "result-secret", testImage.dataBase64]) assert(!JSON.stringify(diagnostic).includes(secret));
    assert.strictEqual(diagnostic.attempts[0].errorKind, "other");
    assert.strictEqual(diagnostic.attempts[0].outputBudgetWarning, restored.messages[0].outputBudgetWarning);
    const usageDiagnostic = apiChatDiagnostics({ ...restored, messages: [{ ...restored.messages[0], usage: { inputTokens: 12, outputTokens: 3, private: "usage-secret" }, usageMetadata: { frames: 2, validFrames: 1, invalidFrames: 1, private: "metadata-secret" } }] });
    assert.deepStrictEqual(usageDiagnostic.attempts[0].reportedTokenUsage, { inputTokens: 12, outputTokens: 3 });
    assert.deepStrictEqual(usageDiagnostic.attempts[0].usageMetadata, { frames: 2, validFrames: 1, invalidFrames: 1 });
    assert(!JSON.stringify(usageDiagnostic).includes("usage-secret")); assert(!JSON.stringify(usageDiagnostic).includes("metadata-secret"));
    store.save(restored);
    assert.strictEqual(JSON.parse(fs.readFileSync(sourcePath)).status, "paused");
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(sourcePath)).todos, []);
    assert.strictEqual(store.list()[0].id, chat.id);
    assert.strictEqual(store.list()[0].status, "failed");
    restored.images = [testImage]; restored.messages[0].images = [testImage];
    restored.messages[0].changes = [{ path: "file.ts", workspace: 0, appliedAt: new Date().toISOString(), beforeHash: "a".repeat(64), afterHash: "b".repeat(64), added: 2, removed: 1, saved: false, attribution: "exact" }];
    store.save(restored);
    assert.strictEqual(store.load(chat.id).images[0].dataBase64, testImage.dataBase64);
    assert.strictEqual(store.load(chat.id).messages[0].changes[0].added, 2);
    assert.strictEqual(JSON.parse(fs.readFileSync(sourcePath)).nativeChat.messages[0].images[0].dataBase64, testImage.dataBase64);
    restored.images.push(testImage, testImage); assert.throws(() => store.save(restored), /two images/); restored.images = [];
    const external = { ...JSON.parse(fs.readFileSync(sourcePath)), origin: "external", runtimeOwner: "external", hostKind: "copilot" };
    fs.writeFileSync(sourcePath, JSON.stringify(external));
    assert.throws(() => store.assertRunnable(restored), /not owned/);
    assert.throws(() => store.save(restored), /not owned/);
    assert.strictEqual(JSON.parse(fs.readFileSync(sourcePath)).origin, "external");
    fs.writeFileSync(sourcePath, JSON.stringify(session));
    const corrupt = store.create();
    corrupt.updatedAt = 42; corrupt.context = [{ id: "bad", label: "bad", content: null }];
    fs.writeFileSync(path.join(directory, "api-chats", "0123456789abcdef", `${corrupt.id}.json`), JSON.stringify(corrupt));
    assert.throws(() => store.load(corrupt.id), /format/);
    assert.throws(() => store.list(), /Cannot read Chat.*No Chat data was deleted/);
    assert(fs.existsSync(path.join(directory, "api-chats", "0123456789abcdef", `${corrupt.id}.json`)));
    fs.unlinkSync(path.join(directory, "api-chats", "0123456789abcdef", `${corrupt.id}.json`));
    assert.deepStrictEqual(store.list().map(item => item.id), [chat.id]);
    assert.throws(() => store.load("../secret"), /identity/);
    assert.deepStrictEqual(agentSessionOrigin({ hostKind: "copilot" }), { origin: "external", runtimeOwner: "external" });
    assert.deepStrictEqual(agentSessionOrigin({ agent: { name: "PKM" } }), { origin: "unknown", runtimeOwner: "unknown" });
    session.status = "stopped";
    fs.writeFileSync(sourcePath, JSON.stringify(session));
    assert.throws(() => store.assertAvailable(restored), /stopped/);
    store.save(restored);
    assert.strictEqual(JSON.parse(fs.readFileSync(sourcePath)).status, "stopped");
    const trash = path.join(directory, "agent-sessions-trash"); fs.mkdirSync(trash);
    fs.renameSync(sourcePath, path.join(trash, chat.sessionId + ".json"));
    assert.throws(() => store.assertAvailable(restored), /Trash/);
    store.save(restored);
    assert(!fs.existsSync(sourcePath), "Saving partial chat output must not restore a trashed Session");
    fs.unlinkSync(path.join(trash, chat.sessionId + ".json"));
    store.save(restored);
    assert(!fs.existsSync(sourcePath), "Saving a chat must not recreate a deleted Session");
    store.completeTask(restored); store.assertRunnable(restored);
    store.startTask(restored, "Second Task in the same Chat");
    const secondPath = path.join(directory, "agent-sessions", restored.sessionId + ".json");
    assert.strictEqual(JSON.parse(fs.readFileSync(secondPath)).groupId, session.groupId);
    assert.notStrictEqual(restored.sessionId, chat.sessionId);
    store.completeTask(restored);
    assert.strictEqual(JSON.parse(fs.readFileSync(secondPath)).status, "completed");
    assert.strictEqual(restored.sessionId, undefined); store.assertRunnable(restored);
    store.startTask(restored, "Task with real Todo evidence");
    const evidencePath = path.join(directory, "agent-sessions", restored.sessionId + ".json");
    const evidence = JSON.parse(fs.readFileSync(evidencePath));
    evidence.todos = [{ todoId: "legacy", nativeChatMessageId: "reply", status: "running", title: "Preserved evidence" }];
    fs.writeFileSync(evidencePath, JSON.stringify(evidence));
    store.save(restored);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(evidencePath)).todos, evidence.todos);
    assert.throws(() => store.completeTask(restored), /unfinished Todos/);
    assert(restored.sessionId);
    evidence.todos[0].status = "succeeded"; fs.writeFileSync(evidencePath, JSON.stringify(evidence));
    store.completeTask(restored);
    assert.strictEqual(JSON.parse(fs.readFileSync(evidencePath)).todos[0].status, "succeeded");
    const otherWindow = new ApiChatStore(directory, "fedcba9876543210");
    assert(otherWindow.list().some(item => item.id === restored.id));
    const stale = otherWindow.load(restored.id);
    restored.title = "Newest title"; store.save(restored);
    assert.throws(() => otherWindow.save(stale), /another window/);
    assert.strictEqual(otherWindow.load(restored.id).title, "Newest title");
    const folder = store.library.createGroup("Coding");
    otherWindow.library.move(restored.id, folder);
    assert.strictEqual(store.list().find(item => item.id === restored.id).groupId, folder);
    assert.throws(() => store.library.createGroup("coding"), /already exists/);
    store.library.renameGroup(folder, "Work");
    assert.strictEqual(otherWindow.library.read().groups[0].name, "Work");
    store.trashChat(restored.id); assert(!otherWindow.list().some(item => item.id === restored.id));
    assert(otherWindow.list(true).find(item => item.id === restored.id).trashedAt);
    assert.throws(() => store.assertRunnable(restored), /Trash/);
    assert.throws(() => store.save(restored), /Trash/);
    otherWindow.library.restore(restored.id);
    assert(otherWindow.list().some(item => item.id === restored.id));
    store.library.deleteGroup(folder);
    assert.strictEqual(otherWindow.list().find(item => item.id === restored.id).groupId, "ungroup");
    assert.throws(() => store.deleteChat(restored.id), /Trash/);
    store.trashChat(restored.id); store.deleteChat(restored.id);
    assert(!otherWindow.list(true).some(item => item.id === restored.id));
    assert.throws(() => otherWindow.save(restored), /deleted in another window/);
    const running = store.create();
    running.progress = { attemptId: "owned-attempt", startedAt: Date.now(), status: "running", model: "test", steps: [] };
    store.save(running);
    const remote = otherWindow.load(running.id, false);
    assert.strictEqual(remote.progress.status, "running");
    assert.throws(() => otherWindow.assertRunnable(remote), /already running/);
    assert.throws(() => otherWindow.assertRunnable(remote, "wrong-attempt"), /already running/);
    store.assertRunnable(running, "owned-attempt");
    assert.throws(() => otherWindow.trashChat(running.id), /running Chat/);
    assert.strictEqual(store.recoverAbandoned(running), false, "Legacy requests without owner evidence must not be recovered automatically");
    running.progress.ownerPid = process.pid; running.progress.ownerHost = os.hostname(); store.save(running);
    assert.strictEqual(otherWindow.recoverAbandoned(otherWindow.load(running.id, false)), false);
    const exited = require("child_process").spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" });
    assert.strictEqual(exited.status, 0);
    running.progress.ownerPid = exited.pid; store.save(running);
    const abandoned = otherWindow.load(running.id, false);
    assert.strictEqual(otherWindow.recoverAbandoned(abandoned), true);
    assert.strictEqual(abandoned.progress.status, "failed");
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  let body;
  let output = "";
  await streamApiChat({ ...base, fetch: async (url, options) => {
    assert.strictEqual(String(url), "https://example.test/v1/chat/completions");
    body = JSON.parse(options.body);
    const response = delta("hello ") + delta("world") + done;
    return events([response.slice(0, 17), response.slice(17, 43), response.slice(43)]);
  } }, text => { output += text; });
  assert.strictEqual(output, "hello world");
  assert.strictEqual(body.stream, true);
  assert.strictEqual(body.model, "test-model");
  assert.deepStrictEqual(body.messages, base.messages);
  const stages = [];
  let usage;
  await streamApiChat({ ...base, maxOutputTokens: 256, outputTokenParameter: "max_completion_tokens", includeUsage: true,
    onStage: stage => stages.push(stage), onUsage: value => { usage = value; }, fetch: async (_, options) => {
      const payload = JSON.parse(options.body);
      assert.strictEqual(payload.max_completion_tokens, 256);
      assert.deepStrictEqual(payload.stream_options, { include_usage: true });
      return events([delta("usage"), 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n', 'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20,"total_tokens":120,"copilot_usage":{"total_nano_aiu":2000000001}}}\n\ndata: [DONE]\n\n']);
    } }, () => {});
  assert.deepStrictEqual(stages, ["connecting", "waiting"]);
  assert.strictEqual(usage.inputTokens, 100);
  assert.strictEqual(usage.outputTokens, 20);
  assert.strictEqual(usage.copilotNanoAiu, 2_000_000_001);

  assert.deepStrictEqual(["900", "1500", "2048", "unlimited", "4096", undefined, 900].map(parseThinkingBudget), [900, 1500, 2048, "unlimited", 2048, 2048, 2048]);
  assert.doesNotThrow(() => checkReportedOutput({ inputTokens: 1, outputTokens: 900 }, 900));
  assert.throws(() => checkReportedOutput({ inputTokens: 1, outputTokens: 1059, reasoningTokens: 840 }, 900), /per-inference token budget/, "Without a thinking budget hidden thinking still counts against output");
  assert.doesNotThrow(() => checkReportedOutput({ inputTokens: 1, outputTokens: 1059, reasoningTokens: 840 }, 900, 900));
  assert.throws(() => checkReportedOutput({ inputTokens: 1, outputTokens: 1183, reasoningTokens: 980 }, 900, 900), /thinking used 980 tokens, over the 900-token thinking budget/);
  assert.doesNotThrow(() => checkReportedOutput({ inputTokens: 1, outputTokens: 1183, reasoningTokens: 980 }, 900, 1500));
  assert.throws(() => checkReportedOutput({ inputTokens: 1, outputTokens: 1000, reasoningTokens: 50 }, 900, 2048), /visible output used 950 tokens, over the 900-token output budget/, "Thinking budget never widens visible output");
  assert.doesNotThrow(() => checkReportedOutput({ inputTokens: 1, outputTokens: 60_000, reasoningTokens: 59_500 }, 900, "unlimited"));
  assert.throws(() => checkReportedOutput({ inputTokens: 1, outputTokens: 60_000, reasoningTokens: 58_000 }, 900, "unlimited"), /visible output/);
  assert.doesNotThrow(() => checkReportedOutput({ inputTokens: 1, outputTokens: 2948 }, 900, 2048));
  assert.throws(() => checkReportedOutput({ inputTokens: 1, outputTokens: 2949 }, 900, 2048), /not reported separately/);
  for (const [thinkingBudget, expected] of [[1500, 2400], ["unlimited", undefined]]) {
    await streamApiChat({ ...base, maxOutputTokens: 900, thinkingBudget, outputTokenParameter: "max_completion_tokens", includeUsage: true, fetch: async (_, options) => {
      assert.strictEqual(JSON.parse(options.body).max_completion_tokens, expected, "API models receive output plus thinking as the provider limit");
      return events([delta("ok"), 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n', 'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":1300,"completion_tokens_details":{"reasoning_tokens":1250}}}\n\ndata: [DONE]\n\n']);
    } }, () => {});
  }
  await assert.rejects(streamApiChat({ ...base, maxOutputTokens: 900, thinkingBudget: 900, outputTokenParameter: "max_completion_tokens", includeUsage: true, fetch: async () =>
    events([delta("ok"), 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n', 'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":1300,"completion_tokens_details":{"reasoning_tokens":1250}}}\n\ndata: [DONE]\n\n']) }, () => {}), /thinking used 1250 tokens/);

  await streamApiChat({ ...base, provider: "azure-openai", model: "deployment name", fetch: async (url, options) => {
    const parsed = new URL(url);
    assert.strictEqual(parsed.pathname, "/v1/openai/deployments/deployment%20name/chat/completions");
    assert.strictEqual(parsed.searchParams.get("api-version"), "2024-06-01");
    assert.strictEqual(new Headers(options.headers).get("api-key"), "test-key");
    return events([delta("Azure"), done]);
  } }, () => {});

  await assert.rejects(streamApiChat({ ...base, endpoint: "http://example.test/v1" }, () => {}), /HTTPS/);
  await assert.rejects(streamApiChat({ ...base, endpoint: "https://user:secret@example.test" }, () => {}), /credentials/);
  await assert.rejects(streamApiChat({ ...base, fetch: async () => { throw new Error("private connection details"); } }, () => {}), /Cannot connect to the model API/);
  await assert.rejects(streamApiChat({ ...base, fetch: async () => new Response("private server error", { status: 401 }) }, () => {}), error => {
    assert(!error.message.includes("private server error"));
    return /HTTP 401/.test(error.message);
  });
  await assert.rejects(streamApiChat({ ...base, fetch: async () => events([delta("partial")]) }, () => {}), /before completion/);
  const hang = async (url, options) => new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException("Aborted", "AbortError"));
    options.signal.addEventListener("abort", abort, { once: true });
    if (options.signal.aborted) abort();
  });
  await assert.rejects(streamApiChat({ ...base, fetch: hang, timeoutMs: 10 }, () => {}), /timed out/);
  for (const loopReviewAfterMs of [undefined, 0]) {
    let received = "";
    let toolRounds = 0;
    await streamApiChat({ ...base, timeoutMs: 120, loopReviewAfterMs,
      tools: [{ name: "slow_tool", description: "Healthy slow tool", parameters: { type: "object" }, execute: async (_args, signal) => {
        await new Promise(resolve => setTimeout(resolve, 180));
        assert.strictEqual(signal.aborted, false, "Model idle timeout must not cancel a healthy tool");
        return "complete";
      } }],
      fetch: async () => ++toolRounds === 1 ? events([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"slow-1","function":{"name":"slow_tool","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n',
      ]) : events([delta("tool finished"), done]),
    }, () => {});
    assert.strictEqual(toolRounds, 2, "A fresh model idle budget starts after slow tools in both loop modes");
    const start = Date.now();
    await streamApiChat({ ...base, timeoutMs: 120, loopReviewAfterMs,
      fetch: async () => new Response(new ReadableStream({
        async start(controller) {
          for (let index = 0; index < 6; index++) {
            await new Promise(resolve => setTimeout(resolve, 40));
            controller.enqueue(new TextEncoder().encode(index < 5 ? ": heartbeat\n\n" : delta("still working") + done));
          }
          controller.close();
        },
      }), { headers: { "content-type": "text/event-stream" } }),
    }, text => { received += text; });
    assert.strictEqual(received, "still working");
    assert(Date.now() - start > 120, "HTTP heartbeat activity permits calls longer than the idle timeout");
  }
  const cancelled = new AbortController();
  const waiting = streamApiChat({ ...base, signal: cancelled.signal, fetch: hang }, () => {});
  cancelled.abort();
  await assert.rejects(waiting, /cancelled/);
  const healthy = streamApiChat({ ...base, fetch: async () => events([delta("independent"), done]) }, () => {});
  await healthy;
  let controllerTimeout;
  try {
    await Promise.race([testController(), new Promise((_, reject) => { controllerTimeout = setTimeout(() => reject(new Error("Chat controller/browser suite timed out with an unresolved operation")), 60_000); })]);
  } finally { clearTimeout(controllerTimeout); }
  await testCrossProcessStore();
  await testAcceptanceIsolation();
  await testNativePublicCompletion();
  await testNativeContinuation();
  await testVscodeModels();
  await testCopilotSdkChannel();
  await testToolLoop();
  await testNativeTools();
  await testMcp();
  await testVscodeTools();
  await testChatProcessControls();
  console.log("API chat transport tests passed: streaming, Azure, validation, redaction, truncation, timeout and cancellation.");
})().catch(error => { console.error(error); process.exitCode = 1; });

async function testCrossProcessStore() {
  const { spawn } = require("child_process");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-chat-process-race-"));
  const children = [];
  try {
    const store = new ApiChatStore(directory, "0123456789abcdef");
    const { handleChatLibraryAction } = require("../dist/chat/library-actions");
    const libraryChat = store.create(); store.startTask(libraryChat, "Preserved Task");
    const sessionFile = path.join(directory, "agent-sessions", libraryChat.sessionId + ".json");
    store.completeTask(libraryChat);
    const inputs = ["Work", "Renamed work"];
    let approval;
    const forgotten = [];
    const batchNotices = [];
    const host = { window: { showInputBox: async () => inputs.shift(), showQuickPick: async items => items.at(-1), showWarningMessage: async () => approval,
      showInformationMessage: async text => batchNotices.push(text),
      createQuickPick: () => {
        let accept;
        return { value:"", items:[], selectedItems:[],
          onDidChangeValue() {}, onDidHide() {}, onDidAccept(callback) { accept = callback; },
          show() { this.selectedItems = [this.items.at(-1)]; accept(); }, dispose() {} };
      } } };
    const action = message => handleChatLibraryAction(message, store, host, () => false, id => forgotten.push(id));
    await action({ type: "groupCreate" });
    const folder = store.library.read().groups[0].id;
    await action({ type: "groupRename", id: folder });
    assert.strictEqual(store.library.read().groups[0].name, "Renamed work");
    await action({ type: "moveChat", id: libraryChat.id });
    assert.strictEqual(store.list().find(item => item.id === libraryChat.id).groupId, folder);
    await action({ type: "trashChat", id: libraryChat.id });
    assert(store.list().some(item => item.id === libraryChat.id), "Cancelled Trash must not remove a Chat");
    approval = "Move to Trash"; await action({ type: "trashChat", id: libraryChat.id });
    assert(!store.list().some(item => item.id === libraryChat.id));
    await action({ type: "restoreChat", id: libraryChat.id });
    approval = "Delete group"; await action({ type: "groupDelete", id: folder });
    assert.strictEqual(store.list().find(item => item.id === libraryChat.id).groupId, "ungroup");
    approval = "Delete permanently";
    await assert.rejects(action({ type: "deleteChat", id: libraryChat.id }), /Trash/);
    approval = "Move to Trash"; await action({ type: "trashChat", id: libraryChat.id });
    approval = "Empty Trash"; await action({ type: "emptyTrash" });
    assert(!store.list(true).some(item => item.id === libraryChat.id));
    assert(fs.existsSync(sessionFile), "Chat deletion must preserve Task evidence");
    assert(forgotten.includes(libraryChat.id));
    const batchChats = [store.create(), store.create()];
    approval = undefined;
    await action({ type: "trashChats", ids: batchChats.map(chat => chat.id) });
    assert(batchChats.every(chat => store.list().some(item => item.id === chat.id)));
    await assert.rejects(action({ type: "trashChats", ids: [batchChats[0].id, batchChats[0].id] }), /distinct Chats/);
    approval = "Move selected to Trash";
    await assert.rejects(handleChatLibraryAction({ type: "trashChats", ids: batchChats.map(chat => chat.id) }, store, host,
      id => id === batchChats[1].id, id => forgotten.push(id)), /partially completed \(1\/2\).*[\s\S]*Stop the running Chat/);
    assert(!store.list().some(chat => chat.id === batchChats[0].id));
    assert(store.list().some(chat => chat.id === batchChats[1].id));
    await action({ type: "restoreChat", id: batchChats[0].id });
    await action({ type: "trashChats", ids: batchChats.map(chat => chat.id) });
    assert(batchNotices.at(-1).includes("2/2"));
    approval = "Delete selected permanently";
    await assert.rejects(handleChatLibraryAction({ type: "deleteChats", ids: batchChats.map(chat => chat.id) }, store, host,
      () => false, id => forgotten.push(id), async id => {
        if (id === batchChats[1].id) throw new Error("Batch cleanup unavailable");
      }), /partially completed \(1\/2\).*[\s\S]*Batch cleanup unavailable/);
    assert(!store.list(true).some(chat => batchChats.some(item => item.id === chat.id)));
    assert(store.pendingDeletionCleanups().some(item => item.id === batchChats[1].id));
    const cleanupChat = store.create();
    store.trashChat(cleanupChat.id);
    approval = "Delete permanently";
    let releaseCleanup, cleanupStarted;
    const cleanupReady = new Promise(resolve => { cleanupStarted = resolve; });
    const cleanupGate = new Promise(resolve => { releaseCleanup = resolve; });
    let deletionFinished = false;
    const deleting = handleChatLibraryAction({ type: "deleteChat", id: cleanupChat.id }, store, host, () => false, () => {},
      async id => { assert.strictEqual(id, cleanupChat.id); cleanupStarted(); await cleanupGate; }).then(() => { deletionFinished = true; });
    await cleanupReady;
    assert.strictEqual(deletionFinished, false, "Permanent deletion must await memory cleanup");
    releaseCleanup(); await deleting;
    const failedCleanupChat = store.create();
    store.trashChat(failedCleanupChat.id);
    approval = "Empty Trash";
    await assert.rejects(handleChatLibraryAction({ type: "emptyTrash" }, store, host, () => false, () => {},
      async () => { throw new Error("Memory cleanup unavailable"); }), /Memory cleanup unavailable/);
    const chat = store.create();
    const source = `const { ApiChatStore } = require(${JSON.stringify(path.resolve(__dirname, "../dist/chat/api-chat-store"))});
      const store = new ApiChatStore(${JSON.stringify(directory)}, "0123456789abcdef");
      const chat = store.load(${JSON.stringify(chat.id)}, false);
      process.on("message", title => { chat.title = title; try { store.save(chat); process.send({saved:true}); }
        catch(error) { process.send({saved:false,error:error.message}); } finally { process.disconnect(); } });
      process.send("ready");`;
    const workers = ["First writer", "Second writer"].map(title => {
      const child = spawn(process.execPath, ["-e", source], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
      children.push(child);
      const ready = new Promise((resolve, reject) => { child.on("message", value => { if (value === "ready") resolve(); }); child.on("error", reject); child.on("exit", code => { if (code !== 0) reject(new Error(`Writer exited ${code}`)); }); });
      const result = new Promise((resolve, reject) => { child.on("message", value => { if (value !== "ready") resolve(value); }); child.on("error", reject); child.on("exit", code => { if (code !== 0) reject(new Error(`Writer exited ${code}`)); }); });
      return { child, ready, result, title };
    });
    await Promise.all(workers.map(worker => worker.ready));
    workers.forEach(worker => worker.child.send(worker.title));
    const results = await Promise.all(workers.map(worker => worker.result));
    assert.strictEqual(results.filter(result => result.saved).length, 1);
    assert.match(results.find(result => !result.saved).error, /another window/);
    assert(["First writer", "Second writer"].includes(store.load(chat.id, false).title));
    console.log("Chat library actions and cross-process tests passed: CRUD, cancelled Trash, evidence retention and exactly one concurrent writer.");
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function testAcceptanceIsolation() {
  const Module = require("module");
  const originalLoad = Module._load;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-chat-acceptance-regression-"));
  const modulePath = require.resolve("../dist/chat/api-chat-acceptance");
  try {
    Module._load = function(name, parent, ...rest) {
      if (parent?.filename === modulePath) {
        if (name === "vscode") return { workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: directory } }] }, window: { showWarningMessage: async () => "Run E2E", showQuickPick: async items => items[0], showInformationMessage: async () => {} } };
        if (name === "./api-chat-vscode") return { discoverVscodeModels: async () => [{ name: "Fixture", vendor: "test" }], vscodeModelProfile: () => ({ id: "fixture", label: "Fixture", contextWindow: 8192, maxOutputTokens: 2048 }) };
        if (name === "./api-chat-mcp") return { vscodeToolCatalog: () => [] };
      }
      return originalLoad.call(this, name, parent, ...rest);
    };
    delete require.cache[modulePath];
    const { runApiChatAcceptance } = require(modulePath);
    Module._load = originalLoad;
    const store = new ApiChatStore(path.join(directory, "state"), "0123456789abcdef");
    let chat;
    await runApiChatAcceptance(() => chat = store.create(), async (target, prompt) => {
      const reply = { id: "fixture-reply-" + target.messages.length, role: "assistant", status: "complete", content: prompt.includes("PKM_E2E_USAGE_OK") ? "PKM_E2E_USAGE_OK" : "Scripted regression", toolCalls: [] };
      if (target.builtinTools?.includes("run_process")) {
        const relative = fs.readdirSync(directory).find(name => name.startsWith("chat-e2e-"));
        const file = path.join(directory, relative, "module.cjs");
        fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("left - right", "left + right"));
        const stdout = require("child_process").execFileSync(process.execPath, [`${relative}/test.cjs`], { cwd: directory, encoding: "utf8" });
        reply.toolCalls = ["read_file", "replace_text", "save_file"].map(name => ({ name, status: "complete", arguments: "{}" }));
        reply.toolCalls.push({ name: "run_process", status: "complete", arguments: JSON.stringify({ program: process.execPath, arguments: [`${relative}/test.cjs`] }), result: JSON.stringify({ exitCode: 0, stdout }) });
      }
      target.messages.push(reply);
    }, target => store.save(target));
    const fixture = fs.readdirSync(directory).find(name => name.startsWith("chat-e2e-"));
    const report = JSON.parse(fs.readFileSync(path.join(directory, fixture, "acceptance.json")));
    assert.strictEqual(report.status, "failed");
    assert.deepStrictEqual(report.steps.map(step => step.name), ["usage", "pkm-mcp", "pkm-documents", "recipe-document", "snapshot-list", "coding"]);
    assert.strictEqual(report.steps.find(step => step.name === "pkm-mcp").verdict, "failed");
    assert.strictEqual(report.steps.find(step => step.name === "coding").verdict, "succeeded");
    assert.strictEqual(report.steps.find(step => step.name === "coding").testUnchanged, true);
    assert.match(chat.title, /^E2E .* UTC$/);
    assert.strictEqual(chat.sessionId, undefined);
    console.log("Chat acceptance regression passed: scripted MCP failure does not skip coding; immutable fixture test ran with Node.");
  } finally { Module._load = originalLoad; delete require.cache[modulePath]; fs.rmSync(directory, { recursive: true, force: true }); }
}

function testControlRegistration(directory) {
  let root = "";
  const timers = [];
  const subscriptions = [];
  const disposable = { dispose() {} };
  const registered = {};
  const workspacePaths = [directory];
  const vscode = {
    workspace: {
      workspaceFolders: workspacePaths.map(fsPath => ({ uri: { scheme: "file", fsPath } })),
      onDidChangeConfiguration: () => disposable,
    },
    window: { registerWebviewViewProvider: () => disposable },
    commands: { registerCommand: () => disposable },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../dist/chat/api-chat-view.js"), "utf8"), {
    exports: registered, console,
    require: name => {
      if (name === "vscode") return vscode;
      if (name === "./chat-controller-runtime") return {
        requireNativeChatHost: () => vscode,
        nativeChatControllerRuntime: () => chatControllerRuntime(vscode, { knowledgeRoot: () => root }),
      };
      if (["fs", "path", "crypto", "os", "async_hooks"].includes(name)) return require(name);
      if (name.endsWith("/filestore")) return { getStorePath: () => root };
      if (name === "./agent-control") return require("../dist/chat/agent-control");
      if (name === "./chat-text-projection") return require("../dist/chat/chat-text-projection");
      if (name === "../chatroom/portal-runtime") return require("../dist/chatroom/portal-runtime");
      if (name === "./api-chat-shell") {
        const shell = {};
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../dist/chat/api-chat-shell.js"), "utf8"), {
          exports: shell, console,
          require: dependency => {
            if (dependency === "vscode") return vscode;
            if (dependency === "./chat-controller-runtime") return { requireNativeChatHost: () => vscode };
            if (["fs", "path", "crypto", "os"].includes(dependency)) return require(dependency);
            if (dependency.endsWith("/filestore")) return { getStorePath: () => root };
            if (dependency === "./agent-control") return require("../dist/chat/agent-control");
            return {};
          },
          setInterval: callback => { timers.push(callback); return { unref() {} }; },
          clearInterval() {},
        });
        return shell;
      }
      return {};
    },
    setInterval: callback => { timers.push(callback); return { unref() {} }; },
    clearInterval() {}, clearTimeout() {},
  });
  const roots = [path.join(directory, "late-root"), path.join(directory, "changed-root")];
  try {
    registered.registerApiChat({ subscriptions });
    assert.strictEqual(timers.length, 1);
    assert(!fs.existsSync(path.join(roots[0], ".pkm")), "No control directory before Root initialization");
    root = roots[0]; timers[0]();
    const hosts = location => path.join(location, ".pkm", "state", "api-chat-control", "hosts");
    const first = fs.readdirSync(hosts(root));
    assert.strictEqual(first.length, 1, "Root initialization must register a discoverable Host");
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(hosts(root), first[0]))).workspacePaths, workspacePaths);
    timers[0]();
    assert.deepStrictEqual(fs.readdirSync(hosts(root)), first, "An unchanged Root must retain one Host identity");
    root = roots[1]; timers[0]();
    assert.strictEqual(fs.readdirSync(hosts(roots[0])).length, 0, "Root change removes the old heartbeat");
    assert.strictEqual(fs.readdirSync(hosts(root)).length, 1);
    root = "relative-root"; timers[0]();
    assert.strictEqual(fs.readdirSync(hosts(roots[1])).length, 0, "A relative Root cannot publish a Host");
    root = roots[1]; timers[0]();
  } finally {
    for (const subscription of subscriptions) subscription.dispose();
  }
  assert.strictEqual(fs.readdirSync(path.join(roots[1], ".pkm", "state", "api-chat-control", "hosts")).length, 0,
    "Disposal removes the final Host heartbeat");
}

async function testController() {
  const Module = require("module");
  const client = require("../dist/chat/api-chat-client");
  const originalStream = client.streamApiChat;
  let builtin; let originalBuiltin;
  const approvalCallbacks = [];
  const originalLoad = Module._load;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-api-chat-view-"));
  const externalSkill = path.join(directory, "external.md"); fs.writeFileSync(externalSkill, "external skill snapshot");
  const imageFile = path.join(directory, "fixture.png"); fs.writeFileSync(imageFile, decodeChatImage(testImage));
  let selectedFiles = [{ scheme: "file", fsPath: externalSkill, toString: () => "file:" + externalSkill }];
  let saveDestination; let imageWrites = 0;
  let readImage = uri => fs.promises.readFile(uri.fsPath);
  const configuration = { apiChatCapabilityProfile: "legacy", apiChatProvider: "openai-compatible", aiEndpoint: "https://example.test/v1", aiModel: "test", apiChatModels: [], apiChatModelProfiles: [
    { id: "test", status: "active", contextWindow: 8192, maxOutputTokens: 2048, inputPricePerMillion: 1, outputPricePerMillion: 2 },
    { id: "next", model: "next-api", status: "active", contextWindow: 32768, maxOutputTokens: 1024 },
    { id: "retired-alias", model: "retired-api", status: "deprecated", contextWindow: 8192 },
  ] };
  const userState = new Map();
  const context = { globalState: { get: (key, fallback) => userState.has(key) ? userState.get(key) : fallback, update: async (key, value) => { userState.set(key, value); } }, workspaceState: { get: () => undefined, update: async () => {} }, secrets: { get: async () => "test-key" } };
  const posts = [];
  const requests = [];
  const memoryRequests = [];
  const copiedChatIds = [];
  const picks = [];
  const inputs = [];
  let sessionApproval = "Ask Session";
  let automaticPermissionApproval = true;
  let automaticDecisionApproval = true;
  const nativeConfirmations = [];
  const chatNotifications = [];
  const showChatNotification = (kind, title, actions) => new Promise(resolve => chatNotifications.push({ kind, title, actions, resolve }));
  const nativeInvocations = [];
  const managedInvocations = [];
  let managedConnectionStarts = 0;
  let discoveryRoot = directory;
  const registeredTools = [{ name: "mcp_pkm_list_notes", description: "List notes" }, { name: "mcp_pkm_list_skills", description: "List skills" }, { name: "foreign_list_notes", description: "Foreign tool" }];
  class MockFileSystemError extends Error { constructor(code) { super(code); this.code = code; } }
  context.globalStorageUri = { fsPath: directory, path: directory };
  let nativeClient; let originalNativeDiscovery; let originalNativeStream;
  let pickerHost;
  let started;
  let provider;
  try {
    Module._load = function(name, parent, ...rest) {
      if (parent?.filename.endsWith("api-chat-view.js") && name === "./api-chat-mcp") {
        const mcp = originalLoad.call(this, name, parent, ...rest);
        mcp.connectManagedChatMcp = async () => (++managedConnectionStarts, {
          catalog: registeredTools.filter(tool => tool.name.startsWith("mcp_pkm_")).map(tool => ({ ...tool, managed: true, inputSchema: { type: "object" } })),
          invoke: async (name, input) => { managedInvocations.push({ name, input }); return "managed fixture result"; },
          close: async () => {},
        });
        return mcp;
      }
      if (parent?.filename.endsWith("api-chat-view.js") && name === "./chat-native-capabilities") {
        const capabilities = originalLoad.call(this, name, parent, ...rest);
        const mcp = require("../dist/mcp/mcp");
        require("../dist/chat/persona-profile-ui");
        require("../dist/chat/api-chat-acceptance");
        return { ...capabilities, managedMcpServerDirectory: mcp.managedMcpServerDirectory,
          warmMcpPythonProbes: mcp.warmMcpPythonProbes,
          mcpServerDefinitionData: () => ({ command: "fixture", args: [] }) };
      }
      if (parent?.filename.endsWith("api-chat-view.js") && name === "../knowledge/filestore" || parent?.filename.endsWith("knowledge-reader.js") && name === "../knowledge/filestore") return { getStorePath: () => discoveryRoot, noteList: () => [{ title: "Selected memory", slug: "note", content: "memory" }], noteGet: () => ({ content: "memory snapshot" }), skillList: () => [{ name: "Selected skill" }], skillGet: () => ({ content: "pkm skill snapshot" }),
        paperList: () => [{ title:"Selected research", slug:"research" }],
        paperGet: () => ({ content:"research snapshot", conclusions:["No production writes."], assumptions:["Fixture only."] }) };
      if (parent?.filename.endsWith("knowledge-reader.js") && name === "../knowledge/storage") return {
        scriptList: () => [{ path:"nested/selected.py", file:"selected.py", category:"nested" }],
        scriptGet: () => ({ content:"print('fixture, never executed')", knowledgeId:"script_fixture" }),
      };
      if (parent?.filename.endsWith("knowledge-reader.js") && name === "../workflows/recipe-filesystem-store") return { RecipeFilesystemStore: class { list() { return { recipes: [{ recipeId: "recipe_fixture", name: "Selected Recipe", revision: 3, executableDigest: "a".repeat(64), definition: { spec: { nodes: [{ nodeId: "inspect", instructions: "Read actual evidence" }] } } }] }; } } };
      if (name === "vscode") return {
        commands: { executeCommand: async () => {} }, QuickPickItemKind: { Separator: -1 }, ProgressLocation: { Notification: 15 }, FileSystemError: MockFileSystemError,
        Uri: { file: require("vscode-uri").URI.file,
          joinPath: (uri, ...parts) => ({ fsPath: path.join(uri.fsPath, ...parts), path: path.join(uri.fsPath, ...parts) }) },
        LanguageModelTextPart: class {}, CancellationTokenSource: class { constructor() { this.token = {}; } cancel() { this.token.cancelled = true; } dispose() {} },
        lm: { tools: registeredTools, invokeTool: async (name, options) => { nativeInvocations.push({ name, options }); return { content: [] }; } },
        window: {
          withProgress: async (_options, run) => run({}, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) }),
          showTextDocument: async () => {},
          showInformationMessage: async (title, ...actions) => title.startsWith("PKM Chat [") ? showChatNotification("info", title, actions) : undefined,
          showErrorMessage: (title, ...actions) => showChatNotification("error", title, actions),
          showWarningMessage: async (title, ...actions) => { if (title.startsWith("PKM Chat [")) return showChatNotification("warning", title, actions); nativeConfirmations.push(title); return sessionApproval; },
          showQuickPick: async items => { items = await items; return picks.length ? picks.shift()(items) : typeof items[0] === "string" ? items[0] : items.filter(item => ["read_file", "note", "Selected skill"].includes(item.id)); },
          showInputBox: async options => { if (inputs.length) return inputs.shift()(options); throw new Error("VS Code connection must not request API credentials"); },
          showOpenDialog: async () => selectedFiles, showSaveDialog: async () => saveDestination,
        },
        workspace: { isTrusted: true, workspaceFolders: [], fs: { stat: async uri => { try { return await fs.promises.stat(uri.fsPath); } catch (error) { if (error.code === "ENOENT" && uri.path?.endsWith(".toolsets.jsonc")) throw new MockFileSystemError("FileNotFound"); throw error; } }, readFile: uri => readImage(uri), writeFile: async (uri, bytes) => { imageWrites++; await fs.promises.writeFile(uri.fsPath, bytes); } }, openTextDocument: async uri => ({ getText: () => fs.readFileSync(uri.fsPath, "utf8") }), asRelativePath: uri => path.relative(directory, uri.fsPath), getConfiguration: () => ({ get: (key, fallback) => configuration[key] ?? fallback }) },
      };
      return originalLoad.call(this, name, parent, ...rest);
    };
    const mockedLoad = Module._load;
    const openedPkmPaths = [];
    Module._load = function(name, ...args) {
      const loaded = mockedLoad.call(this, name, ...args);
      if (name === "vscode") {
        if (args[0]?.filename.endsWith("api-chat-view.js")) pickerHost = loaded;
        loaded.env = { clipboard: { writeText: async value => { copiedChatIds.push(value); } } };
        loaded.commands.executeCommand = async (command, value) => { if (command === "personalKnowledge.goToPkmPath") openedPkmPaths.push(value); };
      }
      return loaded;
    };
    pickerHost = require("vscode");
    const nativeRuntime = chatControllerRuntime(pickerHost, {
      knowledgeRoot: () => discoveryRoot,
      memoryPython: () => require("../dist/mcp/mcp").detectMcpPython(),
    });
    delete require.cache[require.resolve("../dist/chat/api-chat-view")];
    const { ApiChatView } = require("../dist/chat/api-chat-view");
    if (process.argv.includes("--memory-controller-only")) {
      nativeClient = require("../dist/chat/api-chat-vscode");
      originalNativeDiscovery = nativeClient.discoverVscodeModels;
      originalNativeStream = nativeClient.streamVscodeChat;
      const models = [
        { id: "current-native", name: "Current model", vendor: "copilot", maxInputTokens: 8192,
          capabilities: { toolCalling: true, imageInput: true } },
        { id: "next-native", name: "Next model", vendor: "copilot", maxInputTokens: 16384,
          capabilities: { toolCalling: true, imageInput: true } },
      ];
      class MemoryChatView extends ApiChatView {
        constructor(context, retrieval, prepareMcp, selectGateway, runtime = nativeRuntime) {
          super(context, retrieval, prepareMcp, selectGateway, runtime);
        }
      }
      await require("./test-chat-memory-controller")(MemoryChatView, context, nativeClient, models);
      return;
    }
    const streamFlush = Object.create(ApiChatView.prototype);
    const streamChats = [{ id: "one" }, { id: "two" }];
    const streamSaves = [];
    let streamRefreshes = 0;
    Object.assign(streamFlush, {
      runtime: nativeRuntime,
      chats: new Map(streamChats.map(chat => [chat.id, chat])),
      running: new Map(streamChats.map(chat => [chat.id, new AbortController()])),
      view: { visible: true },
      persist: chat => streamSaves.push(chat.id),
      publish: () => { streamRefreshes++; },
      notify: error => { throw error; },
    });
    for (let chunk = 0; chunk < 100; chunk++) streamFlush.scheduleStreamPersistence(true);
    assert.equal(streamSaves.length, 0);
    assert.equal(streamRefreshes, 0);
    await new Promise(resolve => setTimeout(resolve, 550));
    assert.deepEqual(streamSaves, ["one", "two"]);
    assert.equal(streamRefreshes, 1, "100 summary fragments share one visible refresh");
    streamFlush.view.visible = false;
    for (let chunk = 0; chunk < 100; chunk++) streamFlush.scheduleStreamPersistence(true);
    await new Promise(resolve => setTimeout(resolve, 550));
    assert.deepEqual(streamSaves, ["one", "two", "one", "two"]);
    assert.equal(streamRefreshes, 1, "hidden summary flushes persist without rebuilding the library");
    builtin = require("../dist/chat/api-chat-tools"); originalBuiltin = builtin.createBuiltinTools;
    Module._load = originalLoad;
    client.streamApiChat = (request, onText) => request.purpose === "memory"
      // Memory Engine steps are out of scope for this scripted transport; an unusable answer exercises the visible fallback.
      ? (memoryRequests.push(request.messages[0].content.slice(0, 40)), Promise.resolve())
      : new Promise((resolve, reject) => {
      request.signal.addEventListener("abort", () => reject(new Error("Request cancelled.")), { once: true });
      requests.push({ request, onText, resolve, reject }); started();
    });
    builtin.createBuiltinTools = (...args) => { if (args[2]) approvalCallbacks.push(args[2]); return originalBuiltin(...args); };
    for (const outcome of ["ready", "failed", "root-changed", "disposed"]) {
      let releasePreparation;
      const preparing = new ApiChatView(context, undefined, () => new Promise((resolve, reject) => {
        releasePreparation = () => outcome === "failed" ? reject(new Error("preparation fixture failed")) : resolve();
      }), undefined, nativeRuntime);
      const before = managedConnectionStarts;
      const discovery = preparing.discoverPkmMcp();
      assert.strictEqual(preparing.discoverPkmMcp(), discovery, "preparation and discovery are single-flight");
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(managedConnectionStarts, before, "the discovery clock and transport cannot start during preparation");
      assert.strictEqual(preparing.isBusy, true);
      if (outcome === "root-changed") discoveryRoot = path.join(directory, "changed-root");
      if (outcome === "disposed") preparing.dispose();
      releasePreparation();
      if (outcome === "ready") {
        await discovery;
        assert.strictEqual(managedConnectionStarts, before + 1);
      } else {
        await assert.rejects(discovery, outcome === "failed" ? /preparation fixture failed/
          : outcome === "disposed" ? /context changed|Request cancelled/ : /context changed/);
        assert.strictEqual(managedConnectionStarts, before, "failed or invalidated preparation must not launch a server");
      }
      discoveryRoot = directory;
      preparing.dispose();
      assert.strictEqual(managedInvocations.length, 0, "preparation cannot invoke content tools");
    }
    provider = new ApiChatView(context, undefined, undefined, undefined, nativeRuntime);
    const { HostWriterAdmission } = require("../dist/runtime/host-writer-admission");
    const hostOwner = new HostWriterAdmission(directory, () => discoveryRoot);
    provider.setHostWriterObserver((work, cancellation) => cancellation
      ? hostOwner.observeCancellation(work) : hostOwner.observe("chat", work));
    provider.view = { webview: { postMessage: value => {
      posts.push(value);
      if (automaticPermissionApproval) for (const approval of value.approvals || []) queueMicrotask(() => {
        if (provider.approvals.has(approval.id)) void provider.handle({ type: "approval", id: approval.id, value: sessionApproval ? "approve" : "deny" })
          .catch(error => assert.match(error.message, /no longer pending|cancelled/, "Async approval may lose ownership while waiting for the history lock"));
      });
      if (automaticDecisionApproval) for (const decision of value.decisions || []) queueMicrotask(() => {
        if (!provider.decisions.has(decision.id)) return;
        const choice = decision.choices.find(item => item.label === sessionApproval) || decision.choices.find(item => item.value === "cancel");
        void provider.handle({ type: "decision", id: decision.id, value: choice.value });
      });
      return Promise.resolve(true);
    } } };
    assert.deepStrictEqual(await provider.agentControl("list", {}), { chats: [], groups: [], total: 0, nextOffset: null, truncated: false });
    assert.strictEqual(provider.chat, undefined, "Read-only discovery must not create or adopt a Chat");
    const toolStatus = await provider.agentControl("tools", {});
    assert.strictEqual(toolStatus.toolsApiAvailable, true);
    assert.strictEqual(toolStatus.registeredCount, registeredTools.length);
    assert.deepStrictEqual(toolStatus.pkmTools, ["mcp_pkm_list_notes", "mcp_pkm_list_skills"]);
    assert.strictEqual(toolStatus.pkmCount, 2);
    assert.strictEqual(toolStatus.startupRequested, false);
    assert.strictEqual(provider.chat, undefined, "Tool diagnostics must not create or adopt a Chat");
    await assert.rejects(provider.agentControl("tools", { start: "true" }), /boolean/);
    await assert.rejects(provider.agentControl("get", { chatId: "invalid" }), /existing non-Trash/);
    assert.strictEqual(provider.store.list().length, 0);
    await provider.handle({ type: "ready" });
    assert.strictEqual(provider.chat, undefined, "Opening an empty library must not create a Chat");
    assert.strictEqual(posts.at(-1).chat, null);
    await provider.handle({ type: "libraryRefresh" });
    assert.strictEqual(provider.store.list(true).length, 0);
    await provider.handle({ type: "new" });
    const deleteFixture = provider.chat.id;
    assert.strictEqual(provider.store.list().length, 1, "Explicit New must create exactly one Chat");
    const deleteFixtureUrl = `pkm://chats/${provider.store.namespace}/${deleteFixture}`;
    await provider.openPkmChat(deleteFixtureUrl);
    assert.strictEqual(provider.pendingOpenChatId, undefined, "an attached view consumes URL selection exactly once");
    assert.strictEqual(provider.chat.id, deleteFixture);
    assert.strictEqual(provider.store.list().length, 1, "Opening a URL must not create a Chat");
    assert.strictEqual((await provider.agentControl("get", { chatId: deleteFixtureUrl })).chatUrl, deleteFixtureUrl);
    assert.strictEqual((await provider.agentControl("list", {})).chats[0].chatUrl, deleteFixtureUrl);
    const chatDashboard = await provider.readVisualization(deleteFixture, "snapshot", {});
    assert.strictEqual(chatDashboard.sessionId, deleteFixture);
    assert.strictEqual(chatDashboard.origin, "pkm-native");
    assert.deepStrictEqual(chatDashboard.runs, []);
    assert.deepStrictEqual(chatDashboard.todos, []);
    assert.match(chatDashboard.harnessWarnings.join("\n"), /Chat-only execution view/);
    assert.strictEqual(provider.chat.sessionId, undefined, "Inspecting a Chat must not create a managed Task");
    assert.strictEqual(requests.length, 0, "Inspecting a Chat dashboard must not invoke a model");
    await assert.rejects(provider.readVisualization("../invalid", "snapshot", {}), /Choose a PKM Chat/);
    await assert.rejects(provider.readVisualization("00000000-0000-0000-0000-000000000000", "snapshot", {}), /unavailable/);
    await assert.rejects(provider.readVisualization(deleteFixture, "send", {}), /Unsupported read-only Visualization operation/);
    await provider.handle({ type: "openLink", value: deleteFixtureUrl });
    assert.deepStrictEqual(openedPkmPaths, [deleteFixtureUrl]);
    await assert.rejects(provider.handle({ type: "openLink", value: deleteFixtureUrl + "?secret=anything" }), /queries/);
    await assert.rejects(provider.openPkmChat(`pkm://chats/aaaaaaaaaaaaaaaa/${deleteFixture}`), /stored identity/);
    await assert.rejects(provider.agentControl("get", { chatId: `pkm://chats/aaaaaaaaaaaaaaaa/${deleteFixture}` }), /stored identity/);
    await assert.rejects(provider.openPkmChat(`pkm://chats/${provider.store.namespace}/00000000-0000-0000-0000-000000000000`), /existing non-Trash/);
    assert.strictEqual(requests.length, 0, "Opening and reading URLs must not invoke a model");
    const otherWindow = new ApiChatView(context, undefined, undefined, undefined, nativeRuntime);
    otherWindow.store = new ApiChatStore(provider.store.stateDirectory, "fedcba9876543210");
    const otherPosts = [];
    await otherWindow.openPkmChat(deleteFixtureUrl);
    assert.strictEqual(otherWindow.pendingOpenChatId, deleteFixture, "cold URL navigation waits for the actual Webview");
    otherWindow.view = { webview: { postMessage: value => { otherPosts.push(value); return Promise.resolve(true); } } };
    await otherWindow.handle({ type: "ready" });
    assert.strictEqual(otherWindow.pendingOpenChatId, undefined);
    assert(otherPosts.some(message => message.type === "showChat"));
    await otherWindow.openPkmChat(deleteFixtureUrl);
    assert.strictEqual(otherWindow.chat.id, deleteFixture);
    assert.strictEqual((await otherWindow.agentControl("list", {})).chats[0].chatUrl, deleteFixtureUrl);
    assert.strictEqual(requests.length, 0, "Cross-workspace viewers must not dispatch or replay requests");
    sessionApproval = undefined;
    await provider.handle({ type: "trashChat", id: deleteFixture });
    assert.strictEqual(provider.store.list().length, 1, "Cancelled deletion must retain the Chat");
    sessionApproval = "Move to Trash";
    await provider.handle({ type: "trashChat", id: deleteFixture });
    otherWindow.refresh();
    await provider.handle({ type: "libraryRefresh" });
    await otherWindow.handle({ type: "ready" });
    assert.strictEqual(provider.store.list().length, 0, "Deleting the last Chat and refreshing two windows must create no blank Chats");
    assert.strictEqual(provider.store.list(true).length, 1, "Only the original trashed record may remain");
    await assert.rejects(provider.readVisualization(deleteFixture, "snapshot", {}), /unavailable|Trash/);
    assert.strictEqual(posts.at(-1).chat, null);
    assert.strictEqual(otherPosts.at(-1).chat, null);
    await provider.handle({ type: "restoreChat", id: deleteFixture });
    assert.strictEqual(provider.chat.id, deleteFixture, "Restoration must adopt the original Chat, not create another");
    sessionApproval = "Move to Trash";
    await provider.handle({ type: "trashChat", id: deleteFixture });
    sessionApproval = undefined;
    await provider.handle({ type: "deleteChat", id: deleteFixture });
    assert.strictEqual(provider.store.list(true).length, 1, "Cancelled permanent deletion must retain Trash");
    sessionApproval = "Delete permanently";
    context.extensionPath = path.resolve(__dirname, "..");
    await provider.handle({ type: "deleteChat", id: deleteFixture });
    await provider.memory.service.close();
    provider.memory = undefined;
    delete context.extensionPath;
    await otherWindow.handle({ type: "ready" });
    assert.strictEqual(provider.store.list(true).length, 0, "Permanent deletion and reopen must not leave replacement Chats");
    otherWindow.dispose(); sessionApproval = "Ask Session";
    await provider.handle({ type: "new" });
    const first = provider.chat.id;
    assert.strictEqual(provider.chat.sessionId, undefined);
    assert.strictEqual(provider.chat.permissionMode, "protective");
    await provider.handle({ type: "permissionMode", value: "allow-all" });
    assert(provider.toolGroups(provider.chat).every(group => group.tools.every(tool => tool.enabled)));
    assert(provider.toolGroups(provider.chat).reduce((count, group) => count + group.tools.length, 0) > 4);
    await provider.handle({ type: "permissionMode", value: "ask" });
    const { toolPermissionScope } = require("../dist/chat/permissions");
    assert.strictEqual(toolPermissionScope("mcp", "inspect", { readOnlyHint: true }), "read-only");
    assert.strictEqual(toolPermissionScope("mcp", "write", { destructiveHint: false }), "non-destructive");
    assert.notStrictEqual(toolPermissionScope("mcp", "unknown"), "read-only");
    assert.notStrictEqual(toolPermissionScope("mcp", "contradictory", { readOnlyHint: true, destructiveHint: true }), "read-only");
    automaticPermissionApproval = false;
    const permissionController = new AbortController(); provider.running.set(first, permissionController);
    const permission = (scope, title = "Permission fixture") => provider.requestPermission(provider.chat, scope, title, "bounded input", permissionController.signal);
    await provider.handle({ type: "permissionMode", value: "protective" });
    assert.strictEqual(await provider.requestPermission(provider.chat, "non-destructive", "Local edit", "", permissionController.signal, true), true);
    assert.strictEqual(provider.approvals.size, 0);
    const outsideRead = permission("read-only", "External MCP read");
    const outsideReadId = [...provider.approvals.keys()][0]; assert(outsideReadId);
    assert.match(posts.at(-1).approvals[0].detail, /only in this Chat and sending-window context/);
    await provider.handle({ type: "approval", id: outsideReadId, value: "approve" });
    assert.strictEqual(await outsideRead, true);
    assert.strictEqual(await permission(toolPermissionScope("builtin", "run_process")), true);
    assert.strictEqual(provider.approvals.size, 0, "Protective remembers one outside-workspace grant per Chat");
    const protectiveOther = provider.store.create(); const protectiveOtherController = new AbortController();
    provider.running.set(protectiveOther.id, protectiveOtherController);
    const otherOutsideRead = provider.requestPermission(protectiveOther, "read-only", "Other Chat external read", "", protectiveOtherController.signal);
    assert.strictEqual(provider.approvals.size, 1, "A different Chat must not inherit the outside grant");
    protectiveOtherController.abort(); await assert.rejects(otherOutsideRead, /cancelled/); provider.running.delete(protectiveOther.id);
    await provider.handle({ type: "resetPermissions" }); await provider.handle({ type: "permissionMode", value: "ask" });
    assert.strictEqual(await permission("read-only"), true); assert.strictEqual(provider.approvals.size, 0);
    const transportChild = new AbortController();
    const childPermission = provider.requestPermission(provider.chat, "non-destructive", "Transport-child approval",
      "One bounded action", transportChild.signal, true, true, permissionController.signal);
    const childApprovalId = [...provider.approvals.keys()][0];
    await provider.handle({ type:"approval", id:childApprovalId, value:"approve" });
    assert.strictEqual(await childPermission, true, "UI approvals must validate the owning request, not require child-signal identity");
    const staleChild = new AbortController();
    const stalePermission = provider.requestPermission(provider.chat, "non-destructive", "Stale transport-child approval",
      "Must not transfer to a new owner", staleChild.signal, true, true, permissionController.signal);
    const staleApprovalId = [...provider.approvals.keys()][0];
    provider.running.set(first, new AbortController());
    await assert.rejects(provider.handle({ type:"approval", id:staleApprovalId, value:"approve" }), /no longer pending/);
    staleChild.abort(); await assert.rejects(stalePermission, /cancelled/);
    provider.running.set(first, permissionController);
    const firstPermission = permission("non-destructive");
    const firstApproval = [...provider.approvals.keys()][0]; assert(firstApproval);
    assert.strictEqual(posts.at(-1).approvals[0].scope, "Non-destructive operations");
    await provider.handle({ type: "approval", id: firstApproval, value: "approve" }); assert.strictEqual(await firstPermission, true);
    assert.deepStrictEqual(provider.store.load(first, false).permissionGrants, ["non-destructive"]);
    assert.strictEqual(await permission(toolPermissionScope("mcp", "different write", { destructiveHint: false })), true);
    assert.strictEqual(provider.approvals.size, 0, "Non-destructive tools share a single remembered permission");
    const unknownScope = toolPermissionScope("native", "unknown");
    const deniedPermission = permission(unknownScope); const deniedId = [...provider.approvals.keys()][0];
    await provider.handle({ type: "approval", id: deniedId, value: "deny" }); assert.strictEqual(await deniedPermission, false);
    assert(!provider.chat.permissionGrants.includes(unknownScope));
    await assert.rejects(provider.handle({ type: "approval", id: deniedId, value: "approve" }), /no longer pending/);
    await provider.handle({ type: "permissionMode", value: "allow-all" });
    assert.strictEqual(await permission(unknownScope), true); assert.strictEqual(provider.approvals.size, 0);
    assert.strictEqual(provider.store.load(first, false).permissionMode, "allow-all");
    const batchScope = toolPermissionScope("builtin", "create_chats");
    const batchPermission = provider.requestPermission(provider.chat, batchScope, "Create 2 Chats?", "Two named Chats in one group", permissionController.signal, false, true);
    const batchApprovalId = [...provider.approvals.keys()][0]; assert(batchApprovalId);
    assert.strictEqual(posts.at(-1).approvals[0].once, true);
    assert.strictEqual(posts.at(-1).approvals[0].scope, "Only this batch");
    await provider.handle({ type: "permissionMode", value: "allow-all" });
    assert(provider.approvals.has(batchApprovalId), "Switching to Allow All must not approve a batch");
    await assert.rejects(provider.handle({ type: "approval", id: batchApprovalId, value: "allow-all" }), /explicitly/);
    await provider.handle({ type: "approval", id: batchApprovalId, value: "approve" });
    assert.strictEqual(await batchPermission, true);
    assert(!provider.store.load(first, false).permissionGrants.includes(batchScope), "Batch approval must not be remembered");
    const nextBatchPermission = provider.requestPermission(provider.chat, batchScope, "Create 1 Chat?", "A different batch", permissionController.signal, false, true);
    const nextBatchApprovalId = [...provider.approvals.keys()][0]; assert(nextBatchApprovalId);
    await provider.handle({ type: "approval", id: nextBatchApprovalId, value: "deny" });
    assert.strictEqual(await nextBatchPermission, false);
    await provider.handle({ type: "permissionMode", value: "ask" });
    const readonlyPending = permission(unknownScope);
    await provider.handle({ type: "permissionMode", value: "read-only" }); assert.strictEqual(await readonlyPending, false);
    await assert.rejects(permission(unknownScope), /read-only/);
    await provider.handle({ type: "permissionMode", value: "ask" }); await provider.handle({ type: "resetPermissions" });
    automaticDecisionApproval = false;
    await require("./test-chat-notifications").testPermissions(provider, chatNotifications, permissionController);
    automaticDecisionApproval = true;
    await require("./test-chat-notifications").testTerminal(provider, chatNotifications);
    require("./test-chat-notifications").testCatalogs();
    const isolatedChat = provider.store.create(); const isolatedController = new AbortController(); provider.running.set(isolatedChat.id, isolatedController);
    isolatedChat.permissionMode = "ask"; provider.store.save(isolatedChat);
    const isolatedPermission = provider.requestPermission(isolatedChat, "non-destructive", "Other Chat", "", isolatedController.signal);
    const isolatedId = [...provider.approvals.keys()][0];
    assert.deepStrictEqual(posts.at(-1).approvals, [], "Another Chat's permission prompt must not appear here");
    await assert.rejects(provider.handle({ type: "approval", id: isolatedId, value: "approve" }), /no longer pending/);
    isolatedController.abort(); await assert.rejects(isolatedPermission, /cancelled/); provider.running.delete(isolatedChat.id);
    const cancelledPermission = permission(unknownScope); const cancelledId = [...provider.approvals.keys()][0];
    permissionController.abort(); await assert.rejects(cancelledPermission, /cancelled/);
    assert.strictEqual(provider.approvals.size, 0); assert.deepStrictEqual(provider.store.load(first, false).permissionGrants, []);
    await assert.rejects(provider.handle({ type: "approval", id: cancelledId, value: "approve" }), /no longer pending/);
    provider.running.delete(first); automaticPermissionApproval = true;
    const ordinarySourceState = structuredClone(provider.chat);
    const ordinaryRequestCount = requests.length;
    const ordinaryApprovalCount = approvalCallbacks.length;
    const ordinaryBuiltins = provider.chat.builtinTools;
    const ordinaryVscodeTools = provider.chat.vscodeTools;
    const ordinarySelection = provider.chat.toolSelection;
    delete provider.chat.toolSelection;
    provider.chat.builtinTools = ["list_chats", "ask_chat", "ask_session"];
    provider.chat.vscodeTools = [];
    protectiveOther.builtinTools = ["ask_chat", "ask_session", "list_chats"];
    protectiveOther.permissionMode = "ask";
    protectiveOther.includeHistory = false; protectiveOther.images = [testImage]; provider.persist(protectiveOther);
    sessionApproval = "Ask Chat";
    const ordinaryStarted = new Promise(resolve => { started = resolve; });
    const ordinaryRun = provider.handle({ type: "send", text: "ordinary-source private history" });
    await Promise.race([ordinaryStarted, ordinaryRun.then(() => { throw new Error("Ordinary Chat source finished before invoking the model: " + provider.chat.messages.at(-1)?.error); })]);
    const ordinaryRequest = requests.at(-1);
    const listChats = ordinaryRequest.request.tools.find(tool => tool.name === "list_chats");
    const askChat = ordinaryRequest.request.tools.find(tool => tool.name === "ask_chat");
    assert(listChats && askChat);
    assert(!ordinaryRequest.request.tools.some(tool => tool.name === "ask_session"), "A Task-free Chat must not advertise Session delegation");
    const chatMetadata = JSON.parse(await listChats.execute({}, ordinaryRequest.request.signal));
    assert(chatMetadata.chats.some(item => item.chatId === first && item.current && item.status === "running"));
    assert(chatMetadata.chats.some(item => item.chatId === protectiveOther.id && !item.current));
    assert(chatMetadata.chats.every(item => Object.keys(item).every(key => ["chatId", "chatUrl", "groupId", "title", "status", "current"].includes(key))), "Discovery returns metadata only; titles may derive from the first prompt");
    assert(chatMetadata.chats.every(item => item.chatUrl === `pkm://chats/${provider.store.namespace}/${item.chatId}`));
    assert(chatMetadata.chats.every(item => !Object.hasOwn(item, "messages")));
    const chatPage = JSON.parse(await listChats.execute({ limit: 1 }, ordinaryRequest.request.signal));
    assert.strictEqual(chatPage.chats.length, 1); assert.strictEqual(chatPage.nextOffset, 1);
    await assert.rejects(listChats.execute({ offset: -1 }, ordinaryRequest.request.signal), /offset/);
    await assert.rejects(listChats.execute({ limit: 51 }, ordinaryRequest.request.signal), /limit/);
    await provider.handle({ type: "copyChatId" });
    await provider.handle({ type: "copyChatId", id: protectiveOther.id });
    assert.deepStrictEqual(copiedChatIds, [first, protectiveOther.id].map(id => `pkm://chats/${provider.store.namespace}/${id}`));
    assert.strictEqual(provider.chat.id, first);
    await assert.rejects(provider.handle({ type: "copyChatId", id: "not-a-chat" }), /existing Chat/);
    const chatQuestion = { chatId: `pkm://chats/${provider.store.namespace}/${protectiveOther.id}`, question: "Inspect delegated evidence" };
    await assert.rejects(askChat.execute({ ...chatQuestion, chatId: first }, ordinaryRequest.request.signal), /advertised/);
    await assert.rejects(askChat.execute({ ...chatQuestion, chatId: "outside-workspace" }, ordinaryRequest.request.signal), /advertised/);
    protectiveOther.paused = true; provider.persist(protectiveOther);
    await assert.rejects(askChat.execute(chatQuestion, ordinaryRequest.request.signal), /paused/);
    protectiveOther.paused = false; provider.persist(protectiveOther);
    provider.running.set(protectiveOther.id, new AbortController());
    await assert.rejects(askChat.execute(chatQuestion, ordinaryRequest.request.signal), /busy/); provider.running.delete(protectiveOther.id);
    registeredTools.push({ name: "mcp_pkm_api_chat_send", description: "Nested cooperation fixture" });
    const ordinaryTargetStarted = new Promise(resolve => { started = resolve; });
    const ordinaryAnswer = askChat.execute(chatQuestion, ordinaryRequest.request.signal); await ordinaryTargetStarted;
    const ordinaryTarget = requests.at(-1);
    assert(!ordinaryTarget.request.tools.some(tool => ["ask_chat", "ask_session"].includes(tool.name)));
    const ordinaryFinder = ordinaryTarget.request.tools.find(tool => tool.name === "find_vscode_tools");
    if (ordinaryFinder) assert(!JSON.parse(await ordinaryFinder.execute({ query: "api_chat_send" }, ordinaryTarget.request.signal)).tools.some(tool => tool.name === "mcp_pkm_api_chat_send"));
    assert(!ordinaryTarget.request.messages.some(message => message.content.includes("ordinary-source private history") || message.images?.length));
    const persistedOrdinaryTarget = provider.store.load(protectiveOther.id, false);
    assert.strictEqual(persistedOrdinaryTarget.messages.at(-2).fromChatId, first);
    assert.strictEqual(persistedOrdinaryTarget.messages.at(-2).fromSessionId, undefined);
    assert.deepStrictEqual(persistedOrdinaryTarget.images[0], testImage);
    const ordinaryReceipt = JSON.parse(await ordinaryAnswer);
    assert.strictEqual(ordinaryReceipt.status, "running", "delegation must return before the child completes");
    const readOrdinaryResult = ordinaryRequest.request.tools.find(tool => tool.name === "read_chat_result");
    assert.strictEqual(JSON.parse(await readOrdinaryResult.execute({ receiptId: ordinaryReceipt.receiptId }, ordinaryRequest.request.signal)).status, "running");
    ordinaryTarget.onText("Verified ordinary Chat answer"); ordinaryTarget.resolve();
    await new Promise(setImmediate);
    const ordinaryResult = JSON.parse(await readOrdinaryResult.execute({ receiptId: ordinaryReceipt.receiptId }, ordinaryRequest.request.signal));
    assert.strictEqual(ordinaryResult.answer, "Verified ordinary Chat answer"); assert.strictEqual(ordinaryResult.status, "complete");
    registeredTools.pop();
    assert.strictEqual(provider.store.load(first, false).sessionId, undefined);
    assert.strictEqual(provider.store.load(protectiveOther.id, false).sessionId, undefined);
    assert.strictEqual(provider.store.load(protectiveOther.id, false).messages.at(-2).fromChatId, first);
    assert.strictEqual(provider.chat.id, first);
    await assert.rejects(askChat.execute(chatQuestion, ordinaryRequest.request.signal), /One Chat/);
    ordinaryRequest.resolve(); await ordinaryRun;
    assert(chatNotifications.some(notice => notice.kind === "info" && notice.title.includes("response completed")));
    await provider.handle({ type: "resetPermissions" });
    const ordinaryDeclineStarted = new Promise(resolve => { started = resolve; });
    const ordinaryDeclineRun = provider.handle({ type: "send", text: "Decline ordinary Chat delegation" }); await ordinaryDeclineStarted;
    const ordinaryDecline = requests.at(-1); sessionApproval = undefined;
    const beforeOrdinaryDecline = requests.length;
    await assert.rejects(ordinaryDecline.request.tools.find(tool => tool.name === "ask_chat").execute(chatQuestion, ordinaryDecline.request.signal), /declined/);
    assert.strictEqual(requests.length, beforeOrdinaryDecline); ordinaryDecline.resolve(); await ordinaryDeclineRun;
    sessionApproval = "Ask Chat";
    const ordinaryCancelStarted = new Promise(resolve => { started = resolve; });
    const ordinaryCancelRun = provider.handle({ type: "send", text: "Cancel ordinary Chat delegation" }); await ordinaryCancelStarted;
    const ordinaryCancel = requests.at(-1);
    const ordinaryCancelTargetStarted = new Promise(resolve => { started = resolve; });
    const ordinaryCancelledAnswer = ordinaryCancel.request.tools.find(tool => tool.name === "ask_chat").execute(chatQuestion, ordinaryCancel.request.signal); await ordinaryCancelTargetStarted;
    const ordinaryCancelledTarget = requests.at(-1);
    assert.strictEqual(JSON.parse(await ordinaryCancelledAnswer).status, "running");
    const notificationsBeforeCancel = chatNotifications.length;
    await provider.handle({ type: "pause" }); await ordinaryCancelRun;
    assert.strictEqual(chatNotifications.length, notificationsBeforeCancel, "A cancelled request must not emit success or failure notifications");
    assert.strictEqual(ordinaryCancelledTarget.request.signal.aborted, false, "an approved child must remain independent");
    ordinaryCancelledTarget.onText("Independent result"); ordinaryCancelledTarget.resolve(); await new Promise(setImmediate);
    await provider.handle({ type: "resume" }); await provider.handle({ type: "resetPermissions" });
    provider.chat.builtinTools = ordinaryBuiltins; provider.chat.vscodeTools = ordinaryVscodeTools; provider.chat.toolSelection = ordinarySelection; sessionApproval = "Ask Session";
    for (const key of Object.keys(provider.chat)) delete provider.chat[key];
    Object.assign(provider.chat, ordinarySourceState, { revision: provider.store.load(first, false).revision });
    provider.persist(provider.chat);
    requests.splice(ordinaryRequestCount);
    approvalCallbacks.splice(ordinaryApprovalCount);
    const { chatToolGroups, selectChatTools } = require("../dist/chat/tool-selection");
    const selectionFixture = { ...provider.chat, builtinTools: undefined, vscodeTools: undefined, toolSelection: undefined };
    const groupsFor = chat => chatToolGroups(chat, builtin.builtinToolCatalog, registeredTools);
    assert(groupsFor(selectionFixture).every(group => group.tools.every(tool => tool.enabled)), "Unset selection enables all configured tools");
    selectionFixture.mcpServers = [{ id: "http-fixture", label: "HTTP fixture", url: "https://fixture.invalid/mcp", enabled: false, tools: ["inspect", "write"] }];
    selectChatTools(selectionFixture, groupsFor(selectionFixture), "mcp:http-fixture:inspect", true, false);
    assert.strictEqual(selectionFixture.mcpServers[0].enabled, true);
    assert.deepStrictEqual(groupsFor(selectionFixture).find(group => group.id === "mcp:http-fixture").tools.map(tool => tool.enabled), [true, false]);
    selectChatTools(selectionFixture, groupsFor(selectionFixture), "vscode:mcp:pkm", false, false);
    assert(groupsFor(selectionFixture)[0].tools.every(tool => tool.enabled), "A source toggle must preserve other sources");
    selectChatTools(selectionFixture, groupsFor(selectionFixture), "vscode:mcp_pkm_list_notes", true, false);
    assert.deepStrictEqual(groupsFor(selectionFixture).find(group => group.id === "vscode:mcp:pkm").tools.map(tool => tool.enabled), [true, false]);
    selectChatTools(selectionFixture, groupsFor(selectionFixture), "builtin", true, true);
    assert(groupsFor(selectionFixture).filter(group => group.id !== "builtin").every(group => group.tools.every(tool => !tool.enabled)));
    selectionFixture.permissionMode = "allow-all";
    assert(groupsFor(selectionFixture).filter(group => group.id !== "builtin").every(group => group.tools.every(tool => !tool.enabled)), "Allow All is not tool enablement");
    const explicitlyEmpty = { ...provider.chat, builtinTools: [], vscodeTools: [], toolSelection: undefined };
    assert(groupsFor(explicitlyEmpty).every(group => group.tools.every(tool => !tool.enabled)), "An explicit saved empty selection remains disabled");
    selectChatTools(explicitlyEmpty, groupsFor(explicitlyEmpty), "builtin:read_file", true, false);
    assert.deepStrictEqual(groupsFor(explicitlyEmpty)[0].tools.filter(tool => tool.enabled).map(tool => tool.name), ["read_file"]);
    await provider.handle({ type: "toolSelection", id: "builtin:save_file", value: false });
    assert(provider.store.load(first, false).toolSelection.disabledTools.includes("builtin:save_file"));
    await assert.rejects(provider.handle({ type: "toolSelection", id: "unknown source", value: true }), /no longer available/);
    delete provider.chat.toolSelection; provider.persist(provider.chat);
    inputs.push(() => "Controller coding Task");
    await provider.handle({ type: "startTask" });
    assert(provider.chat.sessionId);
    picks.push(items => {
      assert.deepStrictEqual(items.filter(item => item.kind === -1).map(item => item.label), ["PKM Skills (1)", "PKM Notes (1)", "Other VS Code / MCP (1)"]);
      return [items[0], items.find(item => item.id === "mcp_pkm_list_notes")];
    });
    await provider.configureAgent(provider.chat.sessionId, "vscodeTools");
    assert.deepStrictEqual(provider.store.load(first).vscodeTools, ["mcp_pkm_list_notes"]);
    picks.push(items => { assert.strictEqual(items.find(item => item.id === "mcp_pkm_list_notes").picked, true); return undefined; });
    await provider.configureAgent(provider.chat.sessionId, "vscodeTools");
    assert.deepStrictEqual(provider.chat.vscodeTools, ["mcp_pkm_list_notes"]);
    const exportFile = path.join(directory, "pkm.toolsets.jsonc");
    saveDestination = { fsPath: exportFile, path: exportFile };
    const permissionBeforeExport = provider.chat.permissionMode;
    await provider.exportMcpToolSets();
    const exported = fs.readFileSync(exportFile, "utf8");
    assert.deepStrictEqual(JSON.parse(exported)["pkm-notes"].tools, ["pkm/list_notes"]);
    assert.strictEqual(provider.chat.permissionMode, permissionBeforeExport);
    assert.deepStrictEqual(provider.chat.vscodeTools, ["mcp_pkm_list_notes"]);
    await assert.rejects(provider.exportMcpToolSets(), /already exists/);
    assert.strictEqual(fs.readFileSync(exportFile, "utf8"), exported);
    saveDestination = undefined;
    await provider.exportMcpToolSets();
    provider.chat.vscodeTools = []; provider.persist(provider.chat); imageWrites = 0;
    assert.strictEqual(posts.at(-1).chats.find(item => item.id === first).status, "idle");
    inputs.push(options => { assert.strictEqual(options.value, "New chat"); assert(options.validateInput(" ")); assert(options.validateInput("name\nline")); assert(options.validateInput("x".repeat(121))); return "  Named chat  "; });
    await provider.handle({ type: "rename" });
    assert.strictEqual(provider.chat.title, "Named chat"); assert.strictEqual(provider.store.load(first).customTitle, true);
    inputs.push(() => undefined); await provider.handle({ type: "rename" }); assert.strictEqual(provider.chat.title, "Named chat");
    inputs.push(() => "Named chat"); await provider.handle({ type: "rename", id: first });
    assert.strictEqual(posts.filter(message => message.type === "state").at(-1).chat.title, "Named chat");
    picks.push(items => { assert(!items.some(item => item.id === "retired-alias")); return items.find(item => item.id === "test"); });
    await provider.handle({ type: "chooseModel" }); assert.strictEqual(provider.chat.modelProfileId, "test");
    assert.strictEqual(userState.get("apiChat.defaultModel").profile.id, "test");
    const firstDefault = JSON.stringify(userState.get("apiChat.defaultModel"));
    picks.push(() => undefined); await provider.handle({ type: "chooseModel" });
    assert.strictEqual(JSON.stringify(userState.get("apiChat.defaultModel")), firstDefault);
    await provider.handle({ type: "new" });
    assert.strictEqual(provider.chat.modelProfileId, "test");
    assert.strictEqual(provider.chat.contextWindow, undefined);
    await provider.handle({ type: "select", id: first });
    await provider.handle({ type: "pause" });
    assert.strictEqual(provider.store.load(first).paused, true);
    assert.strictEqual(posts.at(-1).chats.find(item => item.id === first).status, "paused");
    await assert.rejects(provider.handle({ type: "send", text: "must not start" }), /paused/);
    assert.strictEqual(requests.length, 0);
    await provider.handle({ type: "resume" });
    assert.strictEqual(provider.store.load(first).paused, false);
    picks.push(items => items.find(item => item.id === "read-only"));
    await provider.handle({ type: "permissions" });
    assert.strictEqual(provider.store.load(first).permissionMode, "read-only");
    provider.chat.builtinTools = ["replace_text", "run_process"];
    provider.chat.context = [{ id: "explicit", label: "selection.ts:1", content: "chosen context" }];
    const firstStarted = new Promise(resolve => { started = resolve; });
    provider.chat.permissionContextId = "0".repeat(64);
    provider.chat.permissionGrants = [toolPermissionScope("builtin", "run_process")];
    const firstRun = provider.handle({ type: "send", text: "first question" });
    await firstStarted;
    assert(hostOwner.status().kinds.chat > 0, "the real Chat send remains enrolled while its model request is in flight");
    if (process.argv.includes("--host-writer-only")) {
      const persist = provider.persist;
      let enrolledPersistence = false;
      provider.persist = function (...args) {
        if (hostOwner.status().kinds.chat >= 2) enrolledPersistence = true;
        return persist.apply(this, args);
      };
      provider.scheduleStreamPersistence();
      await new Promise(resolve => setTimeout(resolve, 650));
      provider.persist = persist;
      assert(enrolledPersistence, "the real deferred Chat persistence is admitted independently of its active send");
      const drained = assert.rejects(hostOwner.drain(5000), /cancellation was requested/);
      await assert.rejects(hostOwner.run("chat", () => {}), /closed/);
      await hostOwner.observeCancellation(() => provider.handle({ type: "cancel" }));
      await firstRun;
      await drained;
      assert.equal(hostOwner.status().state, "unknown");
      assert.equal(hostOwner.status().inFlight, 0);
      return;
    }
    const firstExecution = provider.chat.progress.executionContext;
    assert(require("../dist/chat/execution-context").validExecutionContext(firstExecution));
    assert.strictEqual(firstExecution.knowledgeRoot, fs.realpathSync(directory));
    assert.deepStrictEqual(provider.chat.messages.at(-2).executionContext, firstExecution);
    assert.strictEqual(provider.chat.permissionContextId, firstExecution.contextId);
    assert.deepStrictEqual(provider.chat.permissionGrants, [], "permissions from a previous sender must not transfer");
    assert.strictEqual(provider.chat.title, "Named chat", "First prompt must not overwrite a manual title");
    assert.strictEqual(posts.at(-1).chats.find(item => item.id === first).status, "running");
    approvalCallbacks[0]("run_process", true);
    assert.strictEqual(posts.at(-1).chats.find(item => item.id === first).status, "running", "Pre-policy builtin callbacks do not indicate a real approval wait");
    approvalCallbacks[0]("run_process", false);
    assert.strictEqual(posts.at(-1).chats.find(item => item.id === first).status, "running");
    assert.strictEqual(requests[0].request.messages[1].content, "Context: selection.ts:1\nchosen context");
    await provider.handle({ type: "model", value: "next" });
    await provider.configureAgent(provider.chat.sessionId, "tools");
    await provider.configureAgent(provider.chat.sessionId, "memory");
    await provider.configureAgent(provider.chat.sessionId, "pkmSkills");
    await provider.configureAgent(provider.chat.sessionId, "externalSkills");
    assert.strictEqual(requests[0].request.model, "test"); assert.deepStrictEqual(requests[0].request.tools, []);
    picks.push(items => items.find(item => item.id === "ask"));
    await provider.handle({ type: "permissions" });
    assert.strictEqual(provider.chat.permissionMode, "ask");
    assert.deepStrictEqual(requests[0].request.tools, [], "Mid-run permission changes must not grant the existing request new tools");
    assert.doesNotThrow(() => provider.assertExecution(provider.chat, firstExecution),
      "an explicit permission-only change must not look like retargeting an owned active request");
    const activePermission = provider.requestPermission(provider.chat, "destructive", "Fixture permission", "", requests[0].request.signal);
    const activeApprovalId = [...provider.approvals.keys()][0];
    assert(activeApprovalId);
    const priorBuiltinTools = provider.chat.builtinTools;
    const priorVscodeTools = provider.chat.vscodeTools;
    const priorToolSelection = provider.chat.toolSelection;
    await provider.handle({ type: "approval", id: activeApprovalId, value: "allow-all" });
    assert.strictEqual(await activePermission, true,
      "Allow All from an active approval must resume that request instead of raising execution-context changed");
    assert.doesNotThrow(() => provider.assertExecution(provider.chat, firstExecution));
    assert.deepStrictEqual(requests[0].request.tools, [], "Allow All cannot add tools to the captured request");
    const capture = provider.captureExecution;
    const factory = require("../dist/chat/execution-context").captureExecutionContext;
    provider.captureExecution = chat => factory(provider.executionHostId, [], directory, false, chat.permissionMode || "ask");
    assert.throws(() => provider.assertExecution(provider.chat, firstExecution), /execution context changed.*trusted/,
      "an active permission change must not bypass a changed workspace trust boundary");
    provider.captureExecution = chat => factory(require("crypto").randomUUID(), [], directory, true, chat.permissionMode || "ask");
    assert.throws(() => provider.assertExecution(provider.chat, firstExecution), /execution context changed.*hostId/,
      "an owned active request must still reject another sending window");
    provider.captureExecution = capture;
    assert.throws(() => provider.assertExecution(provider.chat, { ...firstExecution, permissionMode: "allow-all" }), /execution context changed/,
      "a forged context with stale hashes must not pass the active permission exception");
    await provider.handle({ type: "permissionMode", value: "ask" });
    provider.chat.builtinTools = priorBuiltinTools;
    provider.chat.vscodeTools = priorVscodeTools;
    provider.chat.toolSelection = priorToolSelection;
    provider.persist(provider.chat);
    assert.strictEqual(requests[0].request.maxToolRounds, 30);
    automaticDecisionApproval = false;
    const modalCount = nativeConfirmations.length;
    const summarizeLoop = requests[0].request.onToolLoopNotice({ reason: "round-limit", rounds: 30, limit: 30 }, requests[0].request.signal);
    const loopDecisionId = [...provider.decisions.keys()][0]; assert(loopDecisionId);
    assert(provider.awaitingInput.has(first), "loop review must be a Chat waiting state");
    assert.deepStrictEqual(posts.at(-1).decisions[0].choices.map(choice => choice.value), ["continue", "summarize", "cancel"]);
    await assert.rejects(provider.handle({ type: "decision", id: loopDecisionId, value: "allow-all" }), /available decision/);
    await provider.handle({ type: "permissionMode", value: "allow-all" });
    assert(provider.decisions.has(loopDecisionId), "Allow All must not auto-approve a loop decision");
    await provider.handle({ type: "select", id: protectiveOther.id });
    assert.deepStrictEqual(posts.filter(post => post.type === "state").at(-1).decisions, [], "loop decisions are shown only in their owning Chat");
    await assert.rejects(provider.handle({ type: "decision", id: loopDecisionId, value: "continue" }), /no longer pending/);
    await provider.handle({ type: "select", id: first });
    await provider.handle({ type: "decision", id: loopDecisionId, value: "summarize" });
    assert.strictEqual(await summarizeLoop, "summarize");
    assert(!provider.awaitingInput.has(first));
    await assert.rejects(provider.handle({ type: "decision", id: loopDecisionId, value: "continue" }), /no longer pending/);
    const continueLoop = requests[0].request.onToolLoopNotice({ reason: "round-limit", rounds: 30, limit: 30 }, requests[0].request.signal);
    await provider.handle({ type: "decision", id: [...provider.decisions.keys()][0], value: "continue" });
    assert.strictEqual(await continueLoop, "continue");
    assert.strictEqual(nativeConfirmations.length, modalCount, "PKM loop decisions must not invoke VS Code modal confirmations");
    automaticDecisionApproval = true;
    await provider.handle({ type: "permissionMode", value: "ask" });
    provider.chat.builtinTools = priorBuiltinTools;
    provider.chat.vscodeTools = priorVscodeTools;
    provider.chat.toolSelection = priorToolSelection;
    provider.persist(provider.chat);
    sessionApproval = "Ask Session";
    assert.strictEqual(provider.chat.modelProfileId, "next"); assert.deepStrictEqual(provider.chat.builtinTools, ["read_file"]);
    assert(!requests[0].request.messages.some(item => item.content.includes("memory snapshot")));
    const prepareUsageRound = async () => {
      const request = requests[0].request;
      await request.beforeRound(request.messages, request.maxOutputTokens);
      const transport = client.chatTransportReceipt("http", request.messages, []);
      request.onTransportPrepared(transport); request.onTransportSent(transport);
    };
    assert.throws(() => requests[0].request.onUsage({ inputTokens: 1, outputTokens: 1 }), /matching sent budget/);
    await prepareUsageRound();
    assert.strictEqual(requests[0].request.thinkingBudget, undefined, "Main Chat preserves Provider-default thinking");
    requests[0].request.onUsage({ inputTokens: 100, outputTokens: 10, copilotNanoAiu:1_000_000_001 });
    requests[0].request.onUsage({ inputTokens: 100, outputTokens: 10, copilotNanoAiu:1_000_000_001 });
    assert.strictEqual(provider.chat.messages[1].usage.inputTokens, 100, "Repeated cumulative frames from one inference are not double charged");
    assert.strictEqual(require("../dist/chat/api-chat-store").apiChatCreditUsage(provider.chat.messages[1]).credits, "1.000000001");
    await prepareUsageRound();
    requests[0].request.onUsage({ inputTokens: 20, outputTokens: 5 });
    assert.strictEqual(require("../dist/chat/api-chat-store").apiChatCreditUsage(provider.chat.messages[1]).status, "partial");
    assert.strictEqual(provider.chat.messages[1].usage.inputTokens, 120); assert.strictEqual(provider.chat.messages[1].usage.outputTokens, 15);
    assert.strictEqual(provider.chat.messages[1].estimatedCost, estimateCost(modelProfiles(configuration.apiChatModelProfiles, [])[0], 120, 15));
    await provider.handle({ type: "send", text: "queued while running", mode: "task" });
    assert.strictEqual(provider.chat.queuedInputs.length, 1);
    assert.strictEqual(requests.length, 1, "busy input must not start a second concurrent stream");
    await provider.handle({ type: "removeQueuedInput", id: provider.chat.queuedInputs[0].id });
    assert.strictEqual(provider.chat.queuedInputs.length, 0);
    await provider.handle({ type: "new" });
    const second = provider.chat.id;
    assert.notStrictEqual(first, second);
    let finishRename; let renameOpened;
    const opened = new Promise(resolve => { renameOpened = resolve; });
    inputs.push(() => new Promise(resolve => { finishRename = resolve; renameOpened(); }));
    const renaming = provider.handle({ type: "rename" }); await opened;
    await provider.handle({ type: "select", id: first });
    finishRename("Background renamed"); await renaming;
    assert.strictEqual(provider.chat.title, "Named chat");
    assert.strictEqual(provider.store.load(second).title, "Background renamed");
    inputs.push(options => { assert.strictEqual(options.value, "Background renamed"); return "List renamed"; });
    await provider.handle({ type: "rename", id: second });
    assert.strictEqual(provider.chat.id, first, "List rename must not open or rename the selected Chat");
    assert.strictEqual(provider.chat.title, "Named chat");
    assert.strictEqual(provider.store.load(second).title, "List renamed");
    assert.strictEqual(posts.filter(message => message.type === "state").at(-1).library.chats.find(item => item.id === second).title, "List renamed");
    await provider.handle({ type: "select", id: second });
    const secondStarted = new Promise(resolve => { started = resolve; });
    const secondRun = provider.handle({ type: "send", text: "second question" });
    await secondStarted;
    assert(posts.at(-1).chats.filter(item => [first, second].includes(item.id)).every(item => item.status === "running"));
    await new Promise(resolve => setTimeout(resolve, 550)); // drain any real stream flush before mocking timers
    const originalPersist = provider.persist, originalPublish = provider.publish;
    let streamingSaves = 0, streamingPublishes = 0;
    const savesByChat = new Map();
    provider.persist = function(chat) {
      streamingSaves++;
      savesByChat.set(chat.id, (savesByChat.get(chat.id) || 0) + 1);
      return originalPersist.call(this, chat);
    };
    provider.publish = function() { streamingPublishes++; return originalPublish.call(this); };
    try {
      const { mock } = require("node:test");
      mock.timers.enable({ apis: ["setTimeout"] });
      requests[0].onText("first partial"); requests[1].onText("second partial");
      assert(posts.filter(item => item.type === "delta").every(item => item.chatId === second));
      streamingSaves = 0; streamingPublishes = 0; savesByChat.clear();
      for (let chunk = 0; chunk < 100; chunk++) requests[1].request.onReasoningSummary("s");
      assert.equal(streamingSaves, 0, "public summary fragments must not synchronously save the entire history");
      assert.equal(streamingPublishes, 0, "public summary fragments must not publish a full library snapshot per chunk");
      mock.timers.tick(499);
      assert.equal(streamingSaves, 0, "the shared flush does not run before its 500ms boundary");
      assert.equal(streamingPublishes, 0);
      mock.timers.tick(1);
      assert.equal(streamingSaves, 2, "one shared stream flush saves each running Chat once");
      assert.deepEqual([...savesByChat.entries()].sort(), [[first, 1], [second, 1]].sort(),
        "the shared flush durably saves both active Chats exactly once");
      assert.equal(streamingPublishes, 1, "visible stream flush publishes once, excluding asynchronous watcher deliveries");
      assert.equal(provider.store.load(second).messages.at(-1).reasoningSummaries.at(-1).text, "s".repeat(100));
      provider.view.visible = false;
      streamingSaves = 0; streamingPublishes = 0; savesByChat.clear();
      for (let chunk = 0; chunk < 100; chunk++) requests[1].request.onReasoningSummary("h");
      assert.equal(streamingSaves, 0);
      assert.equal(streamingPublishes, 0);
      mock.timers.tick(499);
      assert.equal(streamingSaves, 0);
      assert.equal(streamingPublishes, 0);
      mock.timers.tick(1);
      assert.equal(streamingSaves, 2);
      assert.deepEqual([...savesByChat.entries()].sort(), [[first, 1], [second, 1]].sort());
      assert.equal(streamingPublishes, 0, "hidden stream flush does not publish; async watcher deliveries are outside this assertion");
    } finally {
      require("node:test").mock.timers.reset();
      provider.persist = originalPersist; provider.publish = originalPublish; provider.view.visible = true;
    }
    requests[1].request.onReasoningSummary(" final-before-stop");
    assert.match(fs.readFileSync(path.join(__dirname, "../src/webview/api-chat.js"), "utf8"), /element\("stop"\)\.onclick = \(\) => post\("cancel"\)/);
    await provider.handle({ type: "cancel" }); await secondRun;
    assert.strictEqual(provider.chat.messages[1].status, "cancelled");
    assert.strictEqual(provider.chat.messages[1].content, "second partial");
    assert.equal(provider.store.load(second).messages[1].reasoningSummaries.at(-1).text,
      "s".repeat(100) + "h".repeat(100) + " final-before-stop",
      "Stop durably flushes the final public summary without waiting for the stream timer");
    assert.notStrictEqual(provider.store.load(second).paused, true, "Stopping a response must not pause the Chat");
    provider.store.assertRunnable(provider.chat);
    assert.strictEqual(requests.length, 2, "Stopping must not automatically retry the request");
    await provider.handle({ type: "pause" });
    assert.strictEqual(provider.store.load(second).paused, true);
    assert.strictEqual(posts.at(-1).chats.find(item => item.id === second).status, "paused");
    await assert.rejects(provider.handle({ type: "send", text: "must stay paused" }), /paused/);
    assert.strictEqual(requests[0].request.signal.aborted, false);
    await provider.handle({ type: "resume" });
    await provider.handle({ type: "select", id: first });
    assert.strictEqual(provider.chat.messages[1].content, "first partial");
    requests[0].resolve(); await firstRun;
    assert.strictEqual(provider.chat.messages[1].status, "complete");
    const lastBudget = provider.chat.messages[1].budgetReceipts.at(-1);
    assert.strictEqual(lastBudget.ledger.outcome.status, "complete");
    assert(lastBudget.ledger.entries.find(entry => entry.id === "user-wait").consumed.value > 0,
      "The actual controller excludes tracked question/approval/continuation waits from active execution");
    assert.strictEqual(provider.store.load(first).messages[1].budgetReceipts.at(-1).ledger.outcome.status, "complete");
    assert.strictEqual(provider.running.size, 0);
    assert.strictEqual(posts.at(-1).chats.find(item => item.id === first).status, "new-result");
    const resultId = provider.chat.lastResultId;
    await provider.handle({ type: "read", id: first, value: "stale-result" }); assert.notStrictEqual(provider.chat.readResultId, resultId);
    provider.view.visible = false;
    await provider.handle({ type: "read", id: first, value: resultId }); assert.notStrictEqual(provider.chat.readResultId, resultId);
    provider.view.visible = true;
    await provider.handle({ type: "read", id: second, value: resultId }); assert.notStrictEqual(provider.chat.readResultId, resultId);
    await provider.handle({ type: "read", id: first, value: resultId });
    assert.strictEqual(posts.at(-1).chats.find(item => item.id === first).status, "completed");
    assert.strictEqual(provider.store.load(first).readResultId, resultId);
    const nextStarted = new Promise(resolve => { started = resolve; });
    const nextRun = provider.handle({ type: "send", text: "next request Selected skill" }); await nextStarted;
    const nextRequest = requests[requests.length - 1];
    assert.strictEqual(nextRequest.request.model, "next-api"); assert.strictEqual(nextRequest.request.tools[0].name, "read_file");
    assert(!nextRequest.request.messages.some(item => item.content.includes("memory snapshot")), "Global Notes are not automatic Chat memory");
    assert(nextRequest.request.messages.some(item => item.content.includes("pkm skill snapshot")));
    assert(nextRequest.request.messages.some(item => item.content.includes("external skill snapshot")));
    assert(!posts.filter(item => item.type === "state").some(item => JSON.stringify(item.chat?.agentContext || {}).includes("memory snapshot")));
    nextRequest.resolve(); await nextRun;
    provider.chat.builtinTools = ["session_info", "pkm_search", "pkm_read", "record_harness"];
    provider.chat.images = [testImage];
    const pkmStarted = new Promise(resolve => { started = resolve; });
    const pkmRun = provider.handle({ type: "send", text: "Inspect own Session and selected knowledge" }); await pkmStarted;
    const pkmRequest = requests.at(-1);
    assert.deepStrictEqual(pkmRequest.request.tools.map(tool => tool.name).sort(), ["pkm_read", "pkm_search", "record_harness", "session_info"]);
    assert(pkmRequest.request.messages[0].content.includes(provider.chat.sessionId));
    const info = JSON.parse(await pkmRequest.request.tools.find(tool => tool.name === "session_info").execute({}, pkmRequest.request.signal));
    assert.strictEqual(info.sessionId, provider.chat.sessionId); assert.strictEqual(info.tools.length, 4); assert(!JSON.stringify(info).includes("test-key"));
    const reporter = pkmRequest.request.tools.find(tool => tool.name === "record_harness");
    const reportResult = JSON.parse(await reporter.execute({ kind:"task", goal:"Inspect selected knowledge without deployment", sourceInputIds:[info.inputId],
      constraints:["No deployment"], acceptance:["Read actual source evidence"] }, pkmRequest.request.signal));
    assert.strictEqual(reportResult.source, "agent-report");
    await reporter.execute({ kind:"planning", possibilities:[{ id:"inspect", label:"Inspect selected references", status:"selected" }] }, pkmRequest.request.signal);
    await reporter.execute({ kind:"step", stepId:"inspect", status:"start", summary:"Inspect selected references" }, pkmRequest.request.signal);
    pkmRequest.request.onTool({ id:"bound-evidence", name:"pkm_read", arguments:'{"id":"note"}', status:"running" });
    pkmRequest.request.onTool({ id:"bound-evidence", name:"pkm_read", arguments:'{"id":"note"}', status:"complete", result:"Read recorded fixture" });
    await reporter.execute({ kind:"step", stepId:"inspect", status:"complete", summary:"Read source", evidenceCallIds:["bound-evidence"] }, pkmRequest.request.signal);
    const boundCall = provider.chat.messages.at(-1).toolCalls.find(call => call.id === "bound-evidence");
    assert.strictEqual(boundCall.harnessBinding.stepId, "inspect");
    assert(boundCall.startedAt && boundCall.finishedAt);
    const sessionInfo = pkmRequest.request.tools.find(tool => tool.name === "session_info");
    const evidence = JSON.parse(await sessionInfo.execute({ evidenceCallId:"bound-evidence", evidenceMessageId:info.responseId }, pkmRequest.request.signal));
    assert.strictEqual(evidence.content, boundCall.result);
    assert.strictEqual(evidence.status, "complete");
    assert.strictEqual(provider.chat.messages.at(-1).toolCalls.length, 1, "Reading stored evidence never dispatches its tool again");
    await assert.rejects(sessionInfo.execute({ evidenceCallId:"foreign-call" }, pkmRequest.request.signal), /missing|outside/);
    await assert.rejects(sessionInfo.execute({ evidenceStart:0 }, pkmRequest.request.signal), /require evidenceCallId/);
    assert.strictEqual(provider.store.load(first, false).messages.at(-1).harnessReports.length, 4);
    const reportsBeforeWriteFailure = JSON.stringify(provider.chat.messages.at(-1).harnessReports);
    const planningBeforeWriteFailure = provider.chat.messages.at(-1).planning;
    const persistBeforeWriteFailure = provider.persist;
    provider.persist = () => { throw new Error("Fixture report persistence failure"); };
    try {
      await assert.rejects(reporter.execute({ kind:"planning", possibilities:[] }, pkmRequest.request.signal), /persistence failure/);
      assert.strictEqual(JSON.stringify(provider.chat.messages.at(-1).harnessReports), reportsBeforeWriteFailure);
      assert.strictEqual(provider.chat.messages.at(-1).planning, planningBeforeWriteFailure);
    } finally { provider.persist = persistBeforeWriteFailure; }
    const search = pkmRequest.request.tools.find(tool => tool.name === "pkm_search");
    sessionApproval = undefined;
    assert((await search.execute({ kind: "note", query: "Selected" }, pkmRequest.request.signal)).includes("Selected memory"), "Read-only PKM search must not request approval");
    sessionApproval = "Read PKM";
    const found = JSON.parse(await search.execute({ kind: "note", query: "Selected" }, pkmRequest.request.signal));
    assert.strictEqual(found.items[0].id, "note"); assert(!JSON.stringify(found).includes("memory snapshot"));
    const read = pkmRequest.request.tools.find(tool => tool.name === "pkm_read");
    assert.deepStrictEqual(read.parameters.properties.kind.enum, ["note", "skill", "research", "script", "recipe", "subscription"]);
    assert.strictEqual(JSON.parse(await read.execute({ kind: "note", id: "note" }, pkmRequest.request.signal)).content, "memory snapshot");
    const skills = JSON.parse(await search.execute({ kind: "skill", query: "Selected" }, pkmRequest.request.signal));
    assert.strictEqual(skills.items[0].id, "Selected skill");
    assert(!JSON.stringify(skills).includes("pkm skill snapshot"));
    assert.strictEqual(JSON.parse(await read.execute({ kind: "skill", id: skills.items[0].id }, pkmRequest.request.signal)).content, "pkm skill snapshot");
    const research = JSON.parse(await search.execute({ kind:"research", query:"Selected" }, pkmRequest.request.signal));
    assert.strictEqual(JSON.parse(await read.execute({ kind:"research", id:research.items[0].id }, pkmRequest.request.signal)).content,
      "research snapshot\nNo production writes.\nFixture only.");
    const scripts = JSON.parse(await search.execute({ kind:"script", query:"selected" }, pkmRequest.request.signal));
    assert.strictEqual(JSON.parse(await read.execute({ kind:"script", id:scripts.items[0].id }, pkmRequest.request.signal)).content,
      "print('fixture, never executed')");
    await assert.rejects(read.execute({ kind:"subscription", id:"pkm://subscriptions/missing" }, pkmRequest.request.signal), /unavailable in this Chat host/);
    provider.retrieval = Object.assign(async () => [], { readSnapshot:() => ({ corpus_revision:"fixture", documents:[
      { source_id:"pkm://subscriptions/node/share/notes/fixture.md", source_revision:"7", content_type:"subscription",
        visibility:"available", title:"Cached fixture", body:"Untrusted subscribed evidence.", metadata:{ category:"fixture" }, provenance:{} },
    ] }) });
    try {
      const cached = JSON.parse(await search.execute({ kind:"subscription", query:"Cached" }, pkmRequest.request.signal));
      const subscribed = JSON.parse(await read.execute({ kind:"subscription", id:cached.items[0].id }, pkmRequest.request.signal));
      assert.strictEqual(subscribed.content, "Untrusted subscribed evidence.");
      assert.strictEqual(subscribed.readOnly, true);
      assert.strictEqual(subscribed.sourceId, cached.items[0].id);
    } finally { provider.retrieval = undefined; }
    const recipes = JSON.parse(await search.execute({ kind: "recipe", query: "Selected Recipe" }, pkmRequest.request.signal));
    assert.strictEqual(recipes.items[0].id, "recipe_fixture");
    const recipe = JSON.parse(await read.execute({ kind: "recipe", id: recipes.items[0].id }, pkmRequest.request.signal));
    assert.strictEqual(recipe.revision, 3); assert.strictEqual(recipe.executableDigest, "a".repeat(64));
    assert.strictEqual(recipe.definition.spec.nodes[0].instructions, "Read actual evidence");
    await assert.rejects(read.execute({ kind: "recipe", id: "../outside" }, pkmRequest.request.signal), /existing local knowledge/);
    await assert.rejects(read.execute({ kind: "note", id: "../../outside" }, pkmRequest.request.signal), /existing local knowledge/);
    pkmRequest.onText("Failed inference output must not enter retry memory.");
    pkmRequest.reject(new Error("Fixture failure")); await pkmRun;
    assert.strictEqual(chatNotifications.filter(notice => notice.kind === "error" && notice.title.endsWith("failed: Fixture failure")).length, 1,
      "A failed model request must emit exactly one native failure notification");
    const failedReply = provider.chat.messages.at(-1); const originalProgress = JSON.stringify(failedReply.progress);
    const retryInput = provider.chat.messages.at(-2);
    const originalInput = JSON.stringify(retryInput);
    const beforeRetryHistory = provider.chat.messages.map(message => message.id);
    const imageDraft = { ...testImage, label: "unsent-retry-draft.png" };
    provider.chat.images = [imageDraft];
    sessionApproval = undefined; const beforeRetry = requests.length;
    await provider.handle({ type: "retry", id: failedReply.id }); assert.strictEqual(requests.length, beforeRetry);
    assert.deepStrictEqual(provider.chat.messages.map(message => message.id), beforeRetryHistory, "cancelled confirmation retains the failed response");
    sessionApproval = "Retry";
    automaticDecisionApproval = false;
    const beforeRetryModals = nativeConfirmations.length;
    const staleConfirmation = provider.handle({ type: "retry", id: failedReply.id });
    const staleDecisionId = [...provider.decisions.keys()][0];
    assert(staleDecisionId);
    const unchangedTitle = provider.chat.title;
    provider.chat.title = "Changed during inline Retry confirmation";
    provider.persist(provider.chat);
    await assert.rejects(provider.handle({ type: "decision", id: staleDecisionId, value: "confirm" }), /changed while awaiting confirmation/);
    await staleConfirmation;
    assert.strictEqual(requests.length, beforeRetry, "a stale inline confirmation must not run inference");
    assert.strictEqual(provider.chat.messages.at(-1).id, failedReply.id);
    assert.strictEqual(nativeConfirmations.length, beforeRetryModals, "Retry confirmation is inline, not a VS Code modal");
    provider.chat.title = unchangedTitle; provider.persist(provider.chat);
    automaticDecisionApproval = true;
    const previousDiscovery = provider.pkmMcpDiscovery;
    let finishDiscovery;
    provider.pkmMcpDiscovery = new Promise(resolve => { finishDiscovery = resolve; });
    const staleRetry = provider.handle({ type: "retry", id: failedReply.id });
    await new Promise(setImmediate);
    provider.chat.messages[provider.chat.messages.length - 1] = { ...failedReply, id: "superseded-retry-fixture" };
    provider.persist(provider.chat);
    finishDiscovery();
    await assert.rejects(staleRetry, /conversation changed/);
    assert.strictEqual(requests.length, beforeRetry, "stale async preparation must not dispatch a retry");
    assert.strictEqual(provider.chat.messages.at(-1).id, "superseded-retry-fixture");
    provider.chat.messages[provider.chat.messages.length - 1] = failedReply;
    provider.pkmMcpDiscovery = previousDiscovery;
    provider.persist(provider.chat);
    const retryStarted = new Promise(resolve => { started = resolve; });
    const retryRun = provider.handle({ type: "retry", id: failedReply.id }); await retryStarted;
    assert.strictEqual(provider.chat.messages.length, beforeRetryHistory.length + 1, "Retry appends without discarding failed evidence");
    assert.deepStrictEqual(provider.chat.messages.slice(0, -1).map(message => message.id), beforeRetryHistory,
      "Retry must preserve every earlier message, including the original user ID");
    assert.strictEqual(provider.chat.messages.at(-3).id, retryInput.id);
    assert.strictEqual(provider.chat.messages.at(-3), retryInput, "Retry preserves the original user message object");
    assert.strictEqual(JSON.stringify(retryInput), originalInput, "images and provenance remain unchanged");
    assert.deepStrictEqual(provider.chat.images, [imageDraft], "Retry does not consume the unsent image draft");
    assert(provider.chat.messages.some(message => message.id === failedReply.id), "the failed inference response is retained");
    assert.strictEqual(requests.at(-1).request.messages.filter(message => message.role === "user" && message.content === retryInput.content).length, 1,
      "the model receives the retried user message exactly once");
    assert.deepStrictEqual(requests.at(-1).request.messages.at(-1).images, [testImage]);
    assert(!requests.at(-1).request.messages.some(message => message.content.includes("Failed inference output must not enter retry memory.")),
      "failed output must not enter dialogue or retrieved memory");
    assert(requests.at(-1).request.messages.some(message => message.content.includes(reportResult.reportId) && message.content.includes("No deployment")),
      "Retry preserves the latest task-state report even when it was recorded by the failed attempt");
    assert.deepStrictEqual(provider.store.load(first, false).messages.map(message => message.id), provider.chat.messages.map(message => message.id),
      "persisted history retains both the failed and retry response");
    assert.notStrictEqual(provider.chat.progress.attemptId, failedReply.progress.attemptId);
    assert.strictEqual(provider.chat.progress.retryOf, failedReply.progress.attemptId); assert.strictEqual(JSON.stringify(failedReply.progress), originalProgress);
    assert(provider.chat.progress.steps.some(step => step.status === "running"));
    await assert.rejects(provider.handle({ type: "retry", id: failedReply.id }), /latest failed/);
    requests.at(-1).reject(new Error("Repeated retry failure")); await retryRun;
    const repeatedFailure = provider.chat.messages.at(-1);
    const repeatedStarted = new Promise(resolve => { started = resolve; });
    const repeatedRun = provider.handle({ type: "retry", id: repeatedFailure.id }); await repeatedStarted;
    assert.strictEqual(provider.chat.messages.length, beforeRetryHistory.length + 2, "repeated retries retain append-only history");
    assert.strictEqual(provider.chat.messages.at(-4), retryInput);
    assert.strictEqual(provider.chat.progress.retryOf, repeatedFailure.progress.attemptId);
    assert.strictEqual(provider.chat.progress.attempt, repeatedFailure.progress.attempt + 1);
    assert(provider.chat.messages.some(message => message.id === failedReply.id));
    assert(provider.chat.messages.some(message => message.id === repeatedFailure.id));
    requests.at(-1).resolve(); await repeatedRun;
    assert.deepStrictEqual(provider.store.load(first, false).messages.map(message => message.id), provider.chat.messages.map(message => message.id));
    assert.strictEqual(provider.chat.messages.at(-1).progress.status, "complete");
    assert.strictEqual(failedReply.progress.status, "failed");
    provider.chat.images = [];
    const savedNativeSettings = { builtinTools: provider.chat.builtinTools, vscodeTools: provider.chat.vscodeTools, toolSelection: provider.chat.toolSelection, permissionMode: provider.chat.permissionMode };
    registeredTools.push({ name: "pylanceRunCodeSnippet", description: "Native Python snippet fixture" });
    await provider.handle({ type: "permissionMode", value: "allow-all" });
    provider.chat.builtinTools = []; provider.chat.vscodeTools = ["pylanceRunCodeSnippet"]; delete provider.chat.toolSelection;
    const nativeToolStarted = new Promise(resolve => { started = resolve; });
    const nativeToolRun = provider.handle({ type: "send", text: "Verify native Pylance approval boundary" });
    await Promise.race([nativeToolStarted, nativeToolRun.then(() => { throw new Error("Native approval fixture finished before model dispatch: " + provider.chat.messages.at(-1)?.error); })]);
    const nativeToolRequest = requests.at(-1).request;
    const nativeFinder = nativeToolRequest.tools.find(tool => tool.name === "find_vscode_tools");
    assert(JSON.parse(await nativeFinder.execute({ query: "pylanceRunCodeSnippet" }, nativeToolRequest.signal)).tools.some(tool => tool.name === "pylanceRunCodeSnippet"));
    const beforeNativeToolModals = nativeConfirmations.length;
    const beforeNativeToolApprovals = posts.filter(post => post.type === "state" && post.approvals?.length).length;
    await nativeToolRequest.tools.find(tool => tool.name === "invoke_vscode_tool").execute({ name: "pylanceRunCodeSnippet", input: { code: "1 + 1" } }, nativeToolRequest.signal);
    assert.strictEqual(provider.approvals.size, 0, "Allow All must skip PKM approval for Pylance");
    assert.strictEqual(posts.filter(post => post.type === "state" && post.approvals?.length).length, beforeNativeToolApprovals);
    assert.strictEqual(nativeConfirmations.length, beforeNativeToolModals, "PKM must not add a native confirmation of its own");
    assert.strictEqual(nativeInvocations.at(-1).name, "pylanceRunCodeSnippet");
    assert.deepStrictEqual(Object.keys(nativeInvocations.at(-1).options).sort(), ["input", "toolInvocationToken"]);
    assert.strictEqual(nativeInvocations.at(-1).options.toolInvocationToken, undefined, "native host confirmation must not be bypassed with a fabricated token");
    requests.at(-1).resolve(); await nativeToolRun;
    registeredTools.pop();
    const managed = provider.managedMcp.connection;
    managed.catalog.push({ name: "mcp_pkm_update_note", description: "Update note", inputSchema: { type: "object" }, managed: true });
    provider.chat.vscodeTools = ["mcp_pkm_list_notes", "mcp_pkm_update_note"];
    const managedStarted = new Promise(resolve => { started = resolve; });
    const managedRun = provider.handle({ type: "send", text: "Organize my PKM Notes with Allow All" });
    await managedStarted;
    const managedRequest = requests.at(-1).request;
    const nativeCount = nativeInvocations.length;
    const managedModalCount = nativeConfirmations.length;
    const approvalsBefore = posts.filter(post => post.approvals?.length).length;
    assert.strictEqual(await provider.requestPermission(provider.chat, "read-only", "Read external directory?",
      "List names outside the current folder", managedRequest.signal), true);
    await managedRequest.tools.find(tool => tool.name === "find_vscode_tools").execute({ query: "note" }, managedRequest.signal);
    const invokeManaged = managedRequest.tools.find(tool => tool.name === "invoke_vscode_tool");
    await invokeManaged.execute({ name: "mcp_pkm_list_notes", input: {} }, managedRequest.signal);
    await invokeManaged.execute({ name: "mcp_pkm_update_note", input: { slug: "fixture", content: "Organized" } }, managedRequest.signal);
    assert.deepStrictEqual(managedInvocations.slice(-2).map(call => call.name), ["mcp_pkm_list_notes", "mcp_pkm_update_note"]);
    assert.strictEqual(nativeInvocations.length, nativeCount, "PKM Notes must never reach native tool confirmation");
    assert.strictEqual(nativeConfirmations.length, managedModalCount);
    assert.strictEqual(posts.filter(post => post.approvals?.length).length, approvalsBefore, "Allow All must not ask again for managed PKM tools");
    requests.at(-1).resolve(); await managedRun;
    managed.catalog.pop();
    Object.assign(provider.chat, savedNativeSettings); provider.persist(provider.chat);
    sessionApproval = "Ask Session";
    const targetChat = provider.chats.get(second); targetChat.builtinTools = ["ask_session"]; targetChat.includeHistory = false; targetChat.images = [testImage];
    provider.store.startTask(targetChat, "Cooperation target Task");
    provider.chat.builtinTools = ["read_file", "ask_session"];
    const sourceReady = new Promise(resolve => { started = resolve; });
    const interval = global.setInterval, lifecycleChecks = [];
    global.setInterval = (callback, delay, ...args) => {
      if (delay === 1000) lifecycleChecks.push(callback);
      return interval(callback, delay, ...args);
    };
    let sourceRun;
    try {
      sourceRun = provider.handle({ type: "send", text: "source-only private question" });
      await sourceReady;
    } finally { global.setInterval = interval; }
    const sourceRequest = requests.at(-1); const sessionTool = sourceRequest.request.tools.find(tool => tool.name === "ask_session");
    assert.equal(lifecycleChecks.length, 1, "capture the actual one-second running Chat lifecycle check");
    provider.store.observe(provider.chat);
    const loadCurrent = provider.store.load;
    let lifecycleReloads = 0;
    provider.store.load = function (...args) { lifecycleReloads++; return loadCurrent.apply(this, args); };
    try {
      for (let i = 0; i < 10; i++) lifecycleChecks[0]();
      assert.equal(lifecycleReloads, 0, "running Chat polling and its runnable fence must share unchanged persisted history");
      assert.equal(sourceRequest.request.signal.aborted, false);
    } finally { provider.store.load = loadCurrent; }
    assert(sessionTool); assert(sessionTool.parameters.properties.sessionId.enum.includes(targetChat.sessionId));
    const sessionQuestion = { sessionId: targetChat.sessionId, question: "Check parser cancellation" };
    await assert.rejects(sessionTool.execute({ ...sessionQuestion, sessionId: "external-session" }, sourceRequest.request.signal), /advertised/);
    targetChat.paused = true; provider.persist(targetChat);
    await assert.rejects(sessionTool.execute(sessionQuestion, sourceRequest.request.signal), /paused/);
    targetChat.paused = false; provider.persist(targetChat);
    provider.running.set(second, new AbortController());
    await assert.rejects(sessionTool.execute(sessionQuestion, sourceRequest.request.signal), /busy/); provider.running.delete(second);
    const targetReady = new Promise(resolve => { started = resolve; });
    const sessionAnswer = sessionTool.execute(sessionQuestion, sourceRequest.request.signal); await targetReady;
    const targetRequest = requests.at(-1);
    assert.strictEqual(provider.chat.id, first, "Wake must not change the selected chat");
    assert(!targetRequest.request.tools.some(tool => tool.name === "ask_session"), "Target must not recursively wake another Session");
    assert(!targetRequest.request.messages.some(message => message.content.includes("source-only private question")));
    assert(!targetRequest.request.messages.some(message => message.images?.length), "Session questions must not transmit unsent target images");
    assert.strictEqual(targetChat.images[0], testImage);
    assert.strictEqual(targetChat.messages.at(-2).fromSessionId, provider.chat.sessionId);
    const sessionReceipt = JSON.parse(await sessionAnswer); assert.strictEqual(sessionReceipt.status, "running");
    targetRequest.onText("line\n\"\\".repeat(3000)); targetRequest.resolve();
    await new Promise(setImmediate);
    const answered = await sourceRequest.request.tools.find(tool => tool.name === "read_chat_result").execute({ receiptId: sessionReceipt.receiptId }, sourceRequest.request.signal);
    assert(answered.length <= 16_000); assert.strictEqual(JSON.parse(answered).truncated, true);
    assert.strictEqual(provider.store.load(first, false).permissionGrants.length, 1, "Approval must survive Chat reload");
    await assert.rejects(sessionTool.execute(sessionQuestion, sourceRequest.request.signal), /One Session/);
    sourceRequest.resolve(); await sourceRun;
    const cancelSourceReady = new Promise(resolve => { started = resolve; });
    const cancelSourceRun = provider.handle({ type: "send", text: "cancel nested question" }); await cancelSourceReady;
    const cancelSource = requests.at(-1); const cancelTool = cancelSource.request.tools.find(tool => tool.name === "ask_session");
    const cancelTargetReady = new Promise(resolve => { started = resolve; });
    const cancelAnswer = cancelTool.execute(sessionQuestion, cancelSource.request.signal); await cancelTargetReady;
    const cancelTarget = requests.at(-1);
    assert.strictEqual(JSON.parse(await cancelAnswer).status, "running");
    await provider.handle({ type: "pause" }); await cancelSourceRun;
    assert.strictEqual(cancelTarget.request.signal.aborted, false, "Pausing the source must not cancel an approved independent child");
    cancelTarget.onText("Independent Session result"); cancelTarget.resolve(); await new Promise(setImmediate);
    await provider.handle({ type: "resume" });
    await provider.handle({ type: "resetPermissions" });
    const declineReady = new Promise(resolve => { started = resolve; });
    const declineRun = provider.handle({ type: "send", text: "declined wake" }); await declineReady;
    const declineRequest = requests.at(-1); const beforeDecline = requests.length; sessionApproval = undefined;
    await assert.rejects(declineRequest.request.tools.find(tool => tool.name === "ask_session").execute(sessionQuestion, declineRequest.request.signal), /declined/);
    assert.strictEqual(requests.length, beforeDecline); declineRequest.resolve(); await declineRun; sessionApproval = "Ask Session";
    provider.chat.workerState.events = [];
    provider.persist(provider.chat);
    provider.chat.builtinTools = ["read_file"];
    // Keep this persistence test independent of schema/history growth in earlier scenarios.
    provider.chat.modelProfileId = "next";
    provider.chat.contextWindow = 32768;
    provider.persist(provider.chat);
    const receiptId = require("crypto").randomUUID();
    const receiptStart = posts.length;
    const receiptReady = new Promise(resolve => { started = resolve; });
    const receiptRun = provider.handle({ type: "send", text: "accepted before busy", chatId: provider.chat.id, submissionId: receiptId }); await receiptReady;
    const receiptPosts = posts.slice(receiptStart);
    const acceptedIndex = receiptPosts.findIndex(item => item.type === "sendAccepted" && item.submissionId === receiptId);
    const busyIndex = receiptPosts.findIndex(item => item.type === "state" && item.busy);
    assert(acceptedIndex >= 0 && busyIndex > acceptedIndex, "Acceptance must precede the first running state");
    assert(receiptPosts[busyIndex].chat.messages.some(item => item.role === "user" && item.content === "accepted before busy"));
    const liveReceiptRequest = requests.at(-1);
    const steerId = require("crypto").randomUUID();
    await provider.handle({ type: "send", text: "Use the revised boundary", mode: "steer", submissionId: steerId });
    await provider.handle({ type: "send", text: "Use the revised boundary", mode: "steer", submissionId: steerId });
    assert.strictEqual(provider.chat.queuedInputs.length, 1, "duplicate delivery must not duplicate a queued steer");
    assert.strictEqual(provider.store.load(first, false).queuedInputs[0].id, steerId, "steer must be saved before acknowledgement");
    assert.deepStrictEqual(provider.chat.queuedInputs[0].executionContext, provider.chat.progress.executionContext);
    const queuedBeforePlanFailure = JSON.stringify(provider.chat.queuedInputs);
    await assert.rejects(liveReceiptRequest.request.beforeRound(liveReceiptRequest.request.messages, liveReceiptRequest.request.contextWindow), /required input/);
    assert.strictEqual(JSON.stringify(provider.chat.queuedInputs), queuedBeforePlanFailure, "failed context planning never consumes steering");
    const originalSteeringPersist = provider.persist;
    provider.persist = () => { throw new Error("Fixture steering persistence failure"); };
    try {
      await assert.rejects(liveReceiptRequest.request.beforeRound(liveReceiptRequest.request.messages, liveReceiptRequest.request.maxOutputTokens), /steering persistence failure/);
      assert.strictEqual(JSON.stringify(provider.chat.queuedInputs), queuedBeforePlanFailure);
      assert.strictEqual(provider.chat.messages.filter(message => message.submissionId === steerId).length, 0);
    } finally { provider.persist = originalSteeringPersist; }
    await liveReceiptRequest.request.beforeRound(liveReceiptRequest.request.messages, liveReceiptRequest.request.maxOutputTokens);
    assert(liveReceiptRequest.request.messages.some(message => message.content === "Use the revised boundary"));
    assert.strictEqual(provider.chat.messages.filter(message => message.submissionId === steerId).length, 1);
    assert.strictEqual(provider.chat.queuedInputs.length, 0);
    await liveReceiptRequest.request.beforeRound(liveReceiptRequest.request.messages, liveReceiptRequest.request.maxOutputTokens);
    assert.strictEqual(liveReceiptRequest.request.messages.filter(message => message.content === "Use the revised boundary").length, 1,
      "accepted steering remains mandatory and is not duplicated on later rounds");
    const queuedRequestCount = requests.length;
    for (const text of ["Queued task A", "Queued task B"]) await provider.handle({ type: "send", text, mode: "task", submissionId: require("crypto").randomUUID() });
    assert.strictEqual(requests.length, queuedRequestCount, "new tasks must not overlap the active stream");
    const queuedAReady = new Promise(resolve => { started = resolve; });
    liveReceiptRequest.resolve(); await receiptRun; await queuedAReady;
    const queuedA = requests.at(-1);
    assert.deepStrictEqual(queuedA.request.messages.slice(-2).map(message => message.content), ["Queued task A", "Queued task B"]);
    queuedA.resolve(); await new Promise(setImmediate);
    assert.strictEqual(requests.length, queuedRequestCount + 1, "all queued tasks are delivered in one ordered request");
    assert.strictEqual(provider.chat.queuedInputs.length, 0); assert.strictEqual(provider.running.size, 0);
    const senderViewer = new ApiChatView(context, undefined, undefined, undefined, nativeRuntime);
    senderViewer.store = provider.store;
    senderViewer.chat = provider.store.load(first, false);
    senderViewer.chats.set(first, senderViewer.chat);
    const senderPosts = [];
    senderViewer.view = { webview: { postMessage: value => { senderPosts.push(value); return Promise.resolve(true); } } };
    try {
      assert.notStrictEqual(senderViewer.captureExecution(senderViewer.chat).hostId, provider.captureExecution(provider.chat).hostId);
      const ownerReady = new Promise(resolve => { started = resolve; });
      const ownerRun = provider.handle({ type: "send", text: "A owns this request" }); await ownerReady;
      const ownerRequest = requests.at(-1);
      senderViewer.publish();
      const senderSubmission = require("crypto").randomUUID();
      const activeCount = requests.length;
      await senderViewer.handle({ type: "send", text: "B owns the queued task", mode: "task", submissionId: senderSubmission });
      assert.strictEqual(requests.length, activeCount, "foreign submission must not overlap the active stream");
      assert(senderPosts.some(post => post.type === "sendAccepted" && post.submissionId === senderSubmission));
      await assert.rejects(senderViewer.handle({ type: "send", text: "Foreign steer", mode: "steer", submissionId: require("crypto").randomUUID() }), /different execution context/);
      ownerRequest.onText("A output after B submitted");
      const senderReady = new Promise(resolve => { started = resolve; });
      ownerRequest.resolve(); await ownerRun;
      senderViewer.publish(); await senderReady;
      assert.strictEqual(provider.running.size, 0);
      assert.strictEqual(senderViewer.running.size, 1, "only the sending viewer may own the queued request");
      assert.strictEqual(requests.at(-1).request.messages.at(-1).content, "B owns the queued task");
      assert.strictEqual(senderViewer.chat.progress.executionContext.hostId, senderViewer.captureExecution(senderViewer.chat).hostId);
      requests.at(-1).resolve(); await new Promise(setImmediate);
      provider.publish();
      const cancelOwnerReady = new Promise(resolve => { started = resolve; });
      const cancelOwnerRun = provider.handle({ type: "send", text: "Stop A before B" }); await cancelOwnerReady;
      senderViewer.publish();
      const cancelledForeignId = require("crypto").randomUUID();
      await senderViewer.handle({ type: "send", text: "Do not replay after stop", mode: "task", submissionId: cancelledForeignId });
      const beforeForeignCancel = requests.length;
      await provider.handle({ type: "cancel" }); await cancelOwnerRun;
      senderViewer.publish(); await new Promise(setImmediate);
      assert.strictEqual(requests.length, beforeForeignCancel);
      assert.strictEqual(senderViewer.chat.queuedInputs[0].id, cancelledForeignId);
      assert.strictEqual(senderViewer.pendingForeignInputs.size, 0, "a stopped predecessor must disarm automatic dispatch");
      await senderViewer.handle({ type: "removeQueuedInput", id: cancelledForeignId });
      provider.publish();
    } finally { senderViewer.dispose(); }
    const stoppedReady = new Promise(resolve => { started = resolve; });
    const stoppedRun = provider.handle({ type: "send", text: "Stop before queued work" }); await stoppedReady;
    const stoppedCount = requests.length;
    const retainedInput = require("crypto").randomUUID();
    await provider.handle({ type: "send", text: "Retain after stop", mode: "task", submissionId: retainedInput });
    await provider.handle({ type: "cancel" }); await stoppedRun; await new Promise(setImmediate);
    assert.strictEqual(requests.length, stoppedCount, "stop must not automatically launch queued work");
    const mcpModule = require("../dist/chat/api-chat-mcp");
    const regularStream = client.streamApiChat, regularConnect = mcpModule.connectApiChatMcp;
    const regularServers = provider.chat.mcpServers;
    let lateRequest, lateText, finishLateStream, finishClose, closeStarted = false;
    let dispatchReady;
    const dispatched = new Promise(resolve => { dispatchReady = resolve; });
    provider.chat.mcpServers = [{ id: "hung-close", label: "Hung close", url: "http://localhost/mcp", enabled: true, tools: ["echo"] }];
    mcpModule.connectApiChatMcp = async () => ({ tools: [], close: () => {
      closeStarted = true; return new Promise(resolve => { finishClose = resolve; });
    } });
    client.streamApiChat = (request, onText) => request.purpose === "memory" ? Promise.resolve()
      : new Promise(resolve => {
        lateRequest = request; lateText = onText; finishLateStream = resolve;
        request.onTool({ id: "hung-tool", name: "invoke_vscode_tool", arguments: "{}", status: "running" });
        dispatchReady();
      });
    let stopDeadline;
    try {
      const hungRun = provider.send("Stop without waiting for the tool or connection", provider.chat);
      await Promise.race([dispatched, hungRun.then(() => { throw new Error("The cancellation fixture ended before tool dispatch"); })]);
      const deadline = new Promise((_, reject) => { stopDeadline = setTimeout(() => reject(new Error("Stop waited for an uncooperative tool/connection (250 ms deadline)")), 250); });
      await Promise.race([(async () => { await provider.handle({ type: "cancel" }); await hungRun; })(), deadline]);
      assert.strictEqual(provider.running.size, 0);
      assert.strictEqual(provider.chat.messages.at(-1).status, "cancelled");
      assert.match(provider.chat.messages.at(-1).error, /Response stopped.*tool was still running.*does not undo/);
      assert.strictEqual(provider.store.load(first, false).messages.at(-1).status, "cancelled");
      const stoppedSnapshot = JSON.stringify(provider.chat.messages.at(-1));
      lateText("late output must be ignored");
      lateRequest.onTool({ id: "hung-tool", name: "invoke_vscode_tool", arguments: "{}", status: "complete", result: "late" });
      lateRequest.onImage(testImage);
      lateRequest.onReasoningSummary("late summary");
      lateRequest.onUsage({ inputTokens: 1, outputTokens: 1 });
      lateRequest.onUsageMetadata(true);
      lateRequest.onOutputBudgetWarning("late warning");
      lateRequest.onInferenceTiming({});
      await assert.rejects(lateRequest.beforeRound([], 1), /cancelled/);
      assert.throws(() => lateRequest.onTransportPrepared({}), /cancelled/);
      await assert.rejects(lateRequest.tools[0].execute({}, lateRequest.signal), /cancelled/);
      assert.strictEqual(JSON.stringify(provider.chat.messages.at(-1)), stoppedSnapshot, "late callbacks must not overwrite a cancelled response");
      await new Promise(setImmediate);
      assert(closeStarted, "connection cleanup starts separately after the stopped state is persisted");
    } finally {
      clearTimeout(stopDeadline); finishLateStream?.(); finishClose?.();
      client.streamApiChat = regularStream; mcpModule.connectApiChatMcp = regularConnect;
      provider.chat.mcpServers = regularServers;
      provider.persist(provider.chat);
    }
    let finishStoppedDiscovery;
    provider.pkmMcpDiscovery = new Promise(resolve => { finishStoppedDiscovery = resolve; });
    const discoveryDispatchCount = requests.length;
    const checkingTools = provider.send("Cancel while checking MCP", provider.chat);
    const cancelledDiscovery = assert.rejects(checkingTools, /cancelled/);
    assert(provider.running.has(provider.chat.id), "MCP discovery must be cancellable before tool dispatch");
    await provider.handle({ type: "cancel" });
    await cancelledDiscovery;
    finishStoppedDiscovery(); provider.pkmMcpDiscovery = undefined;
    await new Promise(setImmediate);
    assert.strictEqual(requests.length, discoveryDispatchCount, "a cancelled discovery must never later dispatch the message");
    assert.strictEqual(provider.running.size, 0);
    assert.strictEqual(provider.store.load(first, false).queuedInputs[0].id, retainedInput);
    await provider.handle({ type: "select", id: first });
    assert.strictEqual(requests.length, stoppedCount, "reopening must not replay saved inputs");
    assert.strictEqual(provider.chat.queuedInputs[0].id, retainedInput);
    const retainedReady = new Promise(resolve => { started = resolve; });
    const retainedRun = provider.handle({ type: "runQueued" }); await retainedReady;
    assert.strictEqual(requests.at(-1).request.messages.at(-1).content, "Retain after stop");
    requests.at(-1).resolve(); await retainedRun;
    assert.strictEqual(provider.chat.queuedInputs.length, 0);
    const originalQueuedCount = requests.length;
    const legacyId = require("crypto").randomUUID();
    provider.chat.queuedInputs = [{ id: legacyId, text: "Legacy input", mode: "task" }];
    provider.persist(provider.chat);
    await assert.rejects(provider.handle({ type: "runQueued" }), /legacy queued input/);
    assert.strictEqual(requests.length, originalQueuedCount);
    assert.strictEqual(provider.chat.queuedInputs[0].id, legacyId);
    const foreignContext = require("../dist/chat/execution-context").captureExecutionContext(require("crypto").randomUUID(), [], directory, true, provider.chat.permissionMode || "ask");
    provider.chat.queuedInputs[0].executionContext = foreignContext;
    provider.persist(provider.chat);
    await assert.rejects(provider.handle({ type: "runQueued" }), /execution context changed/);
    assert.strictEqual(requests.length, originalQueuedCount, "another window must not take over a queued input");
    await provider.handle({ type: "removeQueuedInput", id: legacyId });
    const localContext = provider.captureExecution(provider.chat);
    assert.throws(() => provider.assertExecution(provider.chat, foreignContext), /execution context changed/);
    const savedPermissionMode = provider.chat.permissionMode;
    provider.chat.permissionMode = savedPermissionMode === "read-only" ? "ask" : "read-only";
    assert.throws(() => provider.assertExecution(provider.chat, localContext), /execution context changed/);
    provider.chat.permissionMode = savedPermissionMode;
    await assert.rejects(provider.handle({ type: "send", text: "wrong Chat", chatId: "another-chat", submissionId: require("crypto").randomUUID() }), /selected Chat changed/);
    await assert.rejects(provider.handle({ type: "model", value: "retired-api" }), /deprecated/);
    const profiles = configuration.apiChatModelProfiles; configuration.apiChatModelProfiles = [{ id: "invalid", status: "active", contextWindow: 0 }];
    await assert.rejects(provider.handle({ type: "send", text: "invalid profile" })); assert.strictEqual(provider.running.size, 0); configuration.apiChatModelProfiles = profiles;
    context.secrets.get = () => new Promise(() => {});
    const credentialsRun = provider.handle({ type: "send", text: "cancel credentials" });
    await provider.handle({ type: "cancel" }); await credentialsRun; assert.strictEqual(provider.running.size, 0);
    context.secrets.get = async () => "test-key";
    configuration.aiEndpoint = "";
    const count = provider.chat.messages.length;
    const rejectedStart = posts.length;
    await assert.rejects(provider.handle({ type: "send", text: "draft remains", chatId: provider.chat.id, submissionId: require("crypto").randomUUID() }), /endpoint/);
    assert.strictEqual(provider.chat.messages.length, count);
    assert(!posts.slice(rejectedStart).some(item => item.type === "sendAccepted" || item.type === "state" && item.busy));
    assert.strictEqual(provider.running.size, 0);
    nativeClient = require("../dist/chat/api-chat-vscode"); originalNativeDiscovery = nativeClient.discoverVscodeModels; originalNativeStream = nativeClient.streamVscodeChat;
    const models = [{ id: "current-native", name: "Current model", vendor: "copilot", maxInputTokens: 8192, capabilities: { toolCalling: true, imageInput: true } }, { id: "next-native", name: "Next model", vendor: "copilot", maxInputTokens: 16384, capabilities: { toolCalling: true, imageInput: true } }];
    nativeClient.discoverVscodeModels = async () => models;
    picks.push(items => items.find(item => item.id === "__vscode__"), items => items.find(item => item.id === "copilot"),
      items => items.find(item => item.id === nativeClient.vscodeModelProfile(models[0]).id));
    await provider.handle({ type: "chooseModel" });
    assert.strictEqual(provider.chat.modelProvider, "vscode"); assert.strictEqual(configuration.apiChatProvider, "openai-compatible");
    assert.strictEqual(provider.settings().selectedProfile.inputPricePerMillion, undefined);
    let credentialReads = 0; context.secrets.get = async () => { credentialReads++; throw new Error("No native API key reads"); };
    picks.push(items => {
      assert.deepStrictEqual(items.map(item => item.label), ["Copilot Models", "SDK"]);
      return items[0];
    }, items => {
      assert.deepStrictEqual(items.map(item => item.label), models.map(model => model.name));
      assert(!items.some(item => item.kind === -1), "model rows no longer mix provider groups");
      return items.find(item => item.id === nativeClient.vscodeModelProfile(models[0]).id);
    });
    await provider.handle({ type: "chooseModel" }); assert.strictEqual(credentialReads, 0);
    const groupedModels = [
      { ...models[0], id: "sdk-model", name: "SDK model", vendor: "copilot-sdk" },
      { ...models[1], vendor: "fixture" }, models[0],
      { ...models[0], id: "auto", name: "Auto", vendor: "copilot-sdk" },
      { ...models[0], id: "auto", name: "Auto" },
    ];
    const originalQuickPick = pickerHost.window.showQuickPick;
    let finishPickerDiscovery, pickerOpened = false;
    nativeClient.discoverVscodeModels = () => new Promise(resolve => { finishPickerDiscovery = resolve; });
    pickerHost.window.showQuickPick = (items, options) => {
      if (options.title === "Choose model source") {
        assert(Array.isArray(items), "sources appear before any model discovery");
        assert.equal(finishPickerDiscovery, undefined);
        return originalQuickPick(items, options);
      }
      assert.equal(typeof items.then, "function", "picker opens while model discovery is pending");
      pickerOpened = true;
      finishPickerDiscovery(groupedModels);
      return originalQuickPick(items, options);
    };
    picks.push(items => items.find(item => item.id === "copilot"), items => {
      assert.deepStrictEqual(items.map(item => item.id || item.label), [
        "vscode:copilot:auto", "vscode:copilot:current-native",
      ]);
      return items.find(item => item.id === "vscode:copilot:current-native");
    });
    try {
      await provider.handle({ type: "chooseModel" });
      assert.equal(pickerOpened, true);
      assert.equal(provider.chat.vscodeModelId, "vscode:copilot:current-native", "source filtering preserves provider-specific selection");
    } finally {
      pickerHost.window.showQuickPick = originalQuickPick;
      nativeClient.discoverVscodeModels = async () => models;
    }
    const sdkDiscovery = require("../dist/chat/api-chat-copilot-sdk");
    const originalSdkDiscovery = sdkDiscovery.discoverCopilotSdkModels;
    const originalSdkModelProgress = pickerHost.window.withProgress;
    const sdkModels = [
      ...Array.from({length:120}, (_, index) => ({...models[0],vendor:"copilot-sdk",id:`sdk-${index}`,name:`SDK model ${index}`,copilotSdk:{routed:false}})),
      {...models[0],vendor:"copilot-sdk",id:"auto",name:"Auto",copilotSdk:{routed:true}},
    ];
    let consentRequested = false;
    try {
      const remembered = JSON.stringify(userState.get("apiChat.defaultModel"));
      let discoveries = 0;
      nativeClient.discoverVscodeModels = async (_host, _signal, vendor) => {
        assert.equal(vendor, "copilot"); discoveries++; return models;
      };
      picks.push(() => undefined);
      await provider.handle({type:"chooseModel"});
      assert.equal(discoveries, 0, "cancelling source selection never starts discovery");
      assert.equal(JSON.stringify(userState.get("apiChat.defaultModel")), remembered);
      picks.push(items => items[0], () => undefined);
      await provider.handle({type:"chooseModel"});
      assert.equal(JSON.stringify(userState.get("apiChat.defaultModel")), remembered,
        "cancelling model selection preserves the default");
      sdkDiscovery.discoverCopilotSdkModels = async (_host, _signal, _deps, interactive) => {
        assert.equal(interactive, true); consentRequested = true; return sdkModels;
      };
      nativeClient.discoverVscodeModels = async () => { throw new Error("SDK selection must not enumerate VS Code models"); };
      picks.push(items => items.find(item => item.id === "copilot-sdk"), items => {
        assert(consentRequested, "SDK sign-in completes before showing the model list");
        assert.equal(items[0].id, "vscode:copilot-sdk:auto");
        assert.equal(items.length, sdkModels.length, "all SDK models are shown, including catalogs larger than 100");
        assert(items.every(item => item.description === "copilot-sdk"));
        return items.find(item => item.id === "vscode:copilot-sdk:sdk-0");
      });
      await provider.handle({ type: "chooseModel" });
      assert.equal(provider.chat.vscodeModelId, "vscode:copilot-sdk:sdk-0");
      assert.equal(provider.running.size, 0, "connecting a model does not start inference");
      const sdkDefault = JSON.stringify(userState.get("apiChat.defaultModel"));
      consentRequested = false;
      picks.push(items => items.find(item => item.id === "copilot-sdk"), () => undefined);
      await provider.handle({type:"chooseModel"});
      assert(consentRequested, "SDK selection checks account access again, including an already connected Chat");
      assert.equal(JSON.stringify(userState.get("apiChat.defaultModel")), sdkDefault);
      sdkDiscovery.discoverCopilotSdkModels = async () => { throw new Error("SDK account access failed"); };
      picks.push(items => items.find(item => item.id === "copilot-sdk"));
      await assert.rejects(provider.handle({type:"chooseModel"}), /SDK account access failed/);
      assert.equal(JSON.stringify(userState.get("apiChat.defaultModel")), sdkDefault);
      pickerHost.window.withProgress = async (_options, run) => run({}, {
        isCancellationRequested:true, onCancellationRequested:() => ({dispose(){}}),
      });
      sdkDiscovery.discoverCopilotSdkModels = async () => sdkModels;
      picks.push(items => items.find(item => item.id === "copilot-sdk"));
      await provider.handle({type:"chooseModel"});
      assert.equal(JSON.stringify(userState.get("apiChat.defaultModel")), sdkDefault, "cancelled SDK sign-in never selects a model");
      pickerHost.window.withProgress = originalSdkModelProgress;
      nativeClient.discoverVscodeModels = async () => models;
      picks.push(items => items[0], items => items.find(item => item.id === nativeClient.vscodeModelProfile(models[0]).id));
      await provider.handle({type:"chooseModel"});
    } finally {
      pickerHost.window.withProgress = originalSdkModelProgress;
      sdkDiscovery.discoverCopilotSdkModels = originalSdkDiscovery;
      nativeClient.discoverVscodeModels = async () => models;
    }
    const nativeRequests = []; let nativeStarted;
    nativeClient.streamVscodeChat = (model, request, onText) => request.purpose === "memory" ? Promise.resolve()
      : new Promise((resolve, reject) => { nativeRequests.push({ model, request, onText, resolve, reject }); request.signal.addEventListener("abort", () => reject(new Error("Request cancelled.")), { once: true }); nativeStarted(); });
    let modelDiscoveries = 0;
    nativeClient.discoverVscodeModels = async () => { modelDiscoveries++; return models; };
    const originalContext = provider.chat.context[0].content;
    provider.chat.images = [testImage];
    const startedNative = new Promise(resolve => { nativeStarted = resolve; });
    const nativeRun = provider.handle({ type: "send", text: "native question" }); await startedNative;
    assert.strictEqual(modelDiscoveries, 0, "a connected native model is reused without per-turn access discovery");
    provider.chat.context[0].content = "changed during access check";
    const nextDraftImage = { ...testImage, label: "next-request.png" }; provider.chat.images = [nextDraftImage];
    await provider.handle({ type: "model", value: nativeClient.vscodeModelProfile(models[1]).id });
    assert.strictEqual(nativeRequests[0].model.id, "current-native"); assert(nativeRequests[0].request.messages.some(item => item.content.includes(originalContext))); assert(!nativeRequests[0].request.messages.some(item => item.content.includes("changed during access check")));
    assert.strictEqual(nativeRequests[0].request.messages.at(-1).images[0].label, testImage.label);
    assert.strictEqual(provider.chat.messages.at(-2).images[0].label, testImage.label);
    assert.strictEqual(provider.chat.images[0], nextDraftImage);
    nativeRequests[0].request.onImage({ ...testImage, label: "output.png" });
    nativeRequests[0].onText("native reply"); nativeRequests[0].resolve(); await nativeRun;
    assert.strictEqual(credentialReads, 0); assert.strictEqual(provider.chat.messages.at(-1).usage, undefined); assert.strictEqual(provider.chat.messages.at(-1).estimatedCost, undefined);
    assert.strictEqual(provider.store.load(first).messages.at(-1).images[0].label, "output.png");
    provider.chat.images = [];
    assert.strictEqual(provider.store.load(provider.chat.id).modelProvider, "vscode");
    if (process.argv.includes("--model-source-only")) {
      await provider.handle({ type:"model", value:"vscode:copilot-sdk:sdk-0" });
      const sdkStarted = new Promise(resolve => { nativeStarted = resolve; });
      const sdkRun = provider.handle({ type:"send", text:"Use the connected SDK model without native discovery" });
      await sdkStarted;
      assert.equal(modelDiscoveries, 0, "a connected SDK send must not discover the native model catalog");
      assert.equal(nativeRequests.at(-1).model.vendor, "copilot-sdk");
      nativeRequests.at(-1).onText("SDK source isolated");
      nativeRequests.at(-1).resolve();
      await sdkRun;
      assert.equal(provider.chat.messages.at(-1).status, "complete");
      return;
    }
    nativeClient.discoverVscodeModels = async () => models;
    const nextNativeStarted = new Promise(resolve => { nativeStarted = resolve; }); const nextNative = provider.handle({ type: "send", text: "next native question" }); await nextNativeStarted;
    assert.strictEqual(nativeRequests[1].model.id, "next-native");
    automaticDecisionApproval = false;
    const cancelledLoop = nativeRequests[1].request.onToolLoopNotice({ reason: "stalled", tool: "fixture", rounds: 3, repeats: 3 }, nativeRequests[1].request.signal);
    const cancelledLoopId = [...provider.decisions.keys()][0]; assert(cancelledLoopId);
    const cancelledLoopCheck = assert.rejects(cancelledLoop, /cancelled/);
    await provider.handle({ type: "cancel" }); await cancelledLoopCheck; await nextNative;
    assert.strictEqual(provider.decisions.size, 0, "stopping a request clears its inline decision");
    await assert.rejects(provider.handle({ type: "decision", id: cancelledLoopId, value: "continue" }), /no longer pending/);
    automaticDecisionApproval = true;
    let rechecks = 0;
    nativeClient.discoverVscodeModels = async () => { rechecks++; return models; };
    const deniedStarted = new Promise(resolve => { nativeStarted = resolve; });
    const denied = provider.handle({ type:"send", text:"access denial fixture" }); await deniedStarted;
    const beforeDenial = nativeRequests.length;
    nativeRequests.at(-1).reject(Object.assign(new Error("Model permission denied"), { code:"NoPermissions" }));
    await denied;
    assert.equal(rechecks, 1, "an explicit access failure triggers exactly one revalidation");
    assert.equal(nativeRequests.length, beforeDenial, "revalidation never replays a failed model request");
    assert.equal(provider.chat.messages.at(-1).status, "failed");
    assert.equal(provider.chat.progress.steps.find(step => step.operation === "model-access").status, "complete",
      "successful access revalidation remains complete even though the original request failed");
    const afterDenialStarted = new Promise(resolve => { nativeStarted = resolve; });
    const afterDenial = provider.handle({ type:"send", text:"explicit next request" }); await afterDenialStarted;
    nativeRequests.at(-1).onText("Reused revalidated model"); nativeRequests.at(-1).resolve(); await afterDenial;
    assert.equal(rechecks, 1, "the next explicit send reuses the revalidated catalog");
    const ordinaryErrorStarted = new Promise(resolve => { nativeStarted = resolve; });
    const ordinaryError = provider.handle({ type:"send", text:"ordinary failure fixture" }); await ordinaryErrorStarted;
    nativeRequests.at(-1).reject(Object.assign(new Error("Rate limited fixture"), { code:"RateLimited" }));
    await ordinaryError;
    assert.equal(rechecks, 1, "ordinary model failures do not trigger access revalidation");
    nativeClient.discoverVscodeModels = async () => [models[0]];
    provider.invalidateModels();
    const requestsBeforeMissing = nativeRequests.length;
    const beforeMissing = provider.chat.messages.length; await provider.handle({ type: "send", text: "missing model" });
    assert.strictEqual(provider.chat.messages.length, beforeMissing + 2);
    assert.strictEqual(provider.chat.messages.at(-2).content, "missing model");
    assert.strictEqual(provider.chat.messages.at(-1).status, "failed");
    assert.strictEqual(nativeRequests.length, requestsBeforeMissing);
    assert.match(provider.chat.messages.at(-1).error, /no longer available/);
    assert.match(provider.store.load(provider.chat.id, false).messages.at(-1).error, /no longer available/);
    const previousChat = provider.chat.id;
    const previousModel = provider.chat.vscodeModelId;
    const previousBudget = provider.chat.contextWindow;
    await provider.handle({ type: "new" }); assert.strictEqual(provider.settings().provider, "vscode");
    assert.strictEqual(provider.chat.vscodeModelId, previousModel);
    assert.strictEqual(provider.chat.contextWindow, undefined);
    assert.strictEqual(provider.chat.builtinTools, undefined);
    assert.strictEqual(provider.chat.mcpServers, undefined);
    assert.strictEqual(provider.chat.permissionMode, "protective");
    assert.strictEqual(provider.store.load(previousChat).contextWindow, previousBudget);
    const planningChat = provider.chat;
    const goalBeforePlanFixture = planningChat.workGoal;
    const selectionBeforePlanFixture = planningChat.toolSelection;
    planningChat.vscodeModelId = nativeClient.vscodeModelProfile(models[0]).id;
    provider.invalidateModels();
    await provider.handle({ type:"permissionMode", value:"allow-all" });
    await provider.handle({ type:"workflowMode", chatId:planningChat.id, value:"plan" });
    const planStarted = new Promise(resolve => { nativeStarted = resolve; });
    const planRun = provider.handle({ type:"send", chatId:planningChat.id, text:"Plan a focused endpoint fix without implementation" });
    await planStarted;
    const planRequest = nativeRequests.at(-1);
    assert(!planRequest.request.tools.some(tool => ["run_process", "replace_text", "run_action", "spawn_workers", "record_harness"].includes(tool.name)),
      "actual provider request must exclude every mutating Plan tool under Allow All");
    assert(!planRequest.request.tools.some(tool => tool.name.startsWith("mcp_") || tool.name.startsWith("foreign_")));
    assert.match(planRequest.request.messages[0].content, /Workflow mode: plan/);
    assert.throws(() => provider.queueInput(planningChat, "Implement without approval", "task"), /cannot be queued/);
    const planBody = { objective:"Fix the endpoint", scope:["Endpoint only"], nonGoals:["Other endpoints"], facts:["Focused reproduction"], openQuestions:[], risks:["Caller compatibility"],
      steps:[{ id:"fix", title:"Fix and verify endpoint", dependsOn:[], verification:"Focused test must assert HTTP 200 and exact response body" }], changeReason:"Initial researched plan" };
    const originalPlanContext = planningChat.context;
    planningChat.context = [...originalPlanContext, { id:"late-context", label:"Changed requirements", content:"Change another endpoint" }];
    await assert.rejects(planRequest.request.beforeRound(planRequest.request.messages, 1024), /Requirements changed/);
    await assert.rejects(planRequest.request.tools.find(tool => tool.name === "submit_plan").execute(planBody, planRequest.request.signal), /Requirements changed/);
    planningChat.context = originalPlanContext;
    await planRequest.request.tools.find(tool => tool.name === "submit_plan").execute(planBody, planRequest.request.signal);
    assert.equal(planRequest.request.afterTools(), true);
    await assert.rejects(planRequest.request.tools.find(tool => tool.name === "ask_user").execute({ question:"Unnecessary question" }, planRequest.request.signal), /Plan.*submitted/);
    planRequest.onText("Plan ready for review"); planRequest.resolve(); await planRun;
    assert.equal(planningChat.progress.status, "complete");
    const proposal = planningChat.plans.at(-1);
    assert.equal(planningChat.workflowMode, "plan");
    assert.throws(() => provider.assertPortalMutationAllowed(planningChat.id), /cannot bypass/);
    await assert.rejects(provider.executeRemoteTask("Implement without local review", new AbortController().signal, crypto.randomUUID(), planningChat.id), /local user requests only/);
    await assert.rejects(provider.handle({ type:"approvePlan", chatId:first, id:proposal.id, contentHash:proposal.contentHash }), /idle local|changed|owning/);
    sessionApproval = "Cancel";
    await provider.handle({ type:"approvePlan", chatId:planningChat.id, id:proposal.id, contentHash:proposal.contentHash });
    assert.equal(planningChat.workflowMode, "plan"); assert.equal(proposal.approval, undefined);
    sessionApproval = "Approve and implement";
    const implementationStarted = new Promise(resolve => { nativeStarted = resolve; });
    const implementation = provider.handle({ type:"approvePlan", chatId:planningChat.id, id:proposal.id, contentHash:proposal.contentHash });
    await implementationStarted;
    const implementationRequest = nativeRequests.at(-1);
    assert.equal(planningChat.workflowMode, "execute");
    assert.equal(planningChat.messages.at(-2).planExecution, proposal.id);
    assert.equal(planningChat.messages.at(-2).inputOrigin, "agent", "generated handoff text is not a user-authored Profile learning source");
    assert.match(implementationRequest.request.messages[0].content, /Implement only the approved plan/);
    const processTool = implementationRequest.request.tools.find(tool => tool.name === "run_process");
    assert(processTool, "approved implementation retains configured local tools and permissions");
    await implementationRequest.request.tools.find(tool => tool.name === "submit_plan").execute({ ...planBody, changeReason:"New evidence changes approach" }, implementationRequest.request.signal);
    await assert.rejects(processTool.execute({ program:"must-not-execute", arguments:[] }, implementationRequest.request.signal), /local approval/);
    implementationRequest.onText("Revised plan needs review"); implementationRequest.resolve(); await implementation;
    assert.equal(planningChat.workflowMode, "plan"); assert.equal(planningChat.plans.at(-1).revision, 2);
    assert.equal(planningChat.progress.status, "complete", "revised-plan review is not a failed or resolved work objective");
    await assert.rejects(provider.handle({ type:"approvePlan", chatId:planningChat.id, id:proposal.id, contentHash:proposal.contentHash }), /changed/);
    await provider.handle({ type:"workflowMode", chatId:planningChat.id, value:"chat" });
    provider.assertPortalMutationAllowed(planningChat.id);
    planningChat.workGoal = goalBeforePlanFixture;
    planningChat.toolSelection = selectionBeforePlanFixture;
    provider.persist(planningChat);
    sessionApproval = "Ask Session";
    nativeClient.discoverVscodeModels = async () => models;
    provider.invalidateModels();
    picks.push(items => items.find(item => item.id === "copilot"), items => items.find(item => item.id === previousModel));
    await provider.handle({ type:"chooseModel" });
    console.log("Plan Host workflow: read-only preparation, local approval, cancellation, revision and Portal fences verified.");
    const freshView = new ApiChatView(context, undefined, undefined, undefined, nativeRuntime);
    freshView.initialize();
    assert.strictEqual(freshView.settings().selectedProfile.id, previousModel);
    assert.strictEqual(freshView.settings().needsModelConnection, false);
    assert.strictEqual(freshView.vscodeModels.length, 0, "Remembering a model does not perform provider discovery on initialization.");
    const disposedDecision = freshView.requestDecision(freshView.chat, "Fixture pending confirmation", "No work may be performed after disposal.", [{ value: "confirm", label: "Confirm" }, { value: "cancel", label: "Cancel" }]);
    assert.strictEqual(freshView.decisions.size, 1);
    freshView.dispose();
    assert.strictEqual(await disposedDecision, undefined, "disposing an idle Chat cancels rather than approves its decision");
    assert.strictEqual(freshView.decisions.size, 0);
    picks.push(items => items.find(item => item.id === "read-only"));
    await provider.configureAgent(provider.chat.sessionId || provider.chat.id, "permissions");
    assert.strictEqual(provider.store.load(provider.chat.id).permissionMode, "read-only");
    provider.chat.builtinTools = ["session_info", "pkm_search", "pkm_read", "list_chats", "replace_text", "run_process", "ask_session", "ask_chat"];
    provider.chat.mcpServers = [{ id: "disabled-by-permission", label: "No connection", url: "https://example.test/mcp", enabled: true, tools: ["echo"] }];
    nativeClient.discoverVscodeModels = async () => models;
    provider.invalidateModels();
    const readonlyStarted = new Promise(resolve => { nativeStarted = resolve; });
    const readonlyRun = provider.handle({ type: "send", text: "Check readonly tool permissions" }); await readonlyStarted;
    assert.deepStrictEqual(nativeRequests.at(-1).request.tools.map(tool => tool.name).sort(), ["list_chats", "pkm_read", "pkm_search", "session_info"]);
    assert(!provider.chat.progress.steps.some(step => step.label.startsWith("Connecting MCP")));
    nativeRequests.at(-1).onText("Read-only tools verified"); nativeRequests.at(-1).resolve(); await readonlyRun;
    const completedTaskId = provider.chat.sessionId;
    const taskModalCount = nativeConfirmations.length;
    sessionApproval = undefined;
    await provider.handle({ type: "completeTask" });
    assert.strictEqual(provider.chat.sessionId, completedTaskId, "cancelled inline Task completion preserves the Task");
    sessionApproval = "Complete Task";
    await provider.handle({ type: "completeTask" });
    assert.strictEqual(provider.chat.sessionId, undefined);
    assert(chatNotifications.some(notice => notice.kind === "info" && notice.title.endsWith("Task completed.")));
    assert.strictEqual(nativeConfirmations.length, taskModalCount, "Task completion must not invoke a VS Code modal");
    sessionApproval = "Ask Session";
    picks.push(items => { assert(items.some(item => item.value === "permissions")); return items.find(item => item.value === "permissions"); }, items => items.find(item => item.id === "ask"));
    await provider.configureAgent(provider.chat.sessionId || provider.chat.id, "choose");
    assert.strictEqual(provider.chat.permissionMode, "ask");
    for (const secret of ["test-key", "memory snapshot", "pkm skill snapshot", "external skill snapshot"]) assert(!JSON.stringify(userState.get("apiChat.defaultModel")).includes(secret));
    await provider.handle({ type: "select", id: first }); assert.strictEqual(provider.settings().provider, "vscode");
    nativeClient.discoverVscodeModels = async () => models;
    picks.push(items => items.find(item => item.value === "vscode"), () => undefined);
    const selection = provider.chat.vscodeModelId; await provider.handle({ type: "settings" }); assert.strictEqual(provider.chat.vscodeModelId, selection);
    selectedFiles = [{ scheme: "file", fsPath: imageFile }];
    const originalReadImage = readImage; let imageReading; let releaseImage;
    const imageReady = new Promise(resolve => { imageReading = resolve; });
    readImage = () => { imageReading(); return new Promise(resolve => { releaseImage = resolve; }); };
    const loadingImage = provider.handle({ type: "image" }); await imageReady;
    provider.chat.images = [{ ...testImage, label: "latest draft.png" }]; releaseImage(decodeChatImage(testImage));
    await assert.rejects(loadingImage, /changed while files/); assert.strictEqual(provider.chat.images[0].label, "latest draft.png");
    provider.chat.images = []; readImage = originalReadImage;
    await provider.handle({ type: "image" }); assert.strictEqual(provider.store.load(first).images[0].dataBase64, testImage.dataBase64);
    selectedFiles = undefined; await provider.handle({ type: "image" }); assert.strictEqual(provider.chat.images.length, 1);
    selectedFiles = [{ scheme: "file", fsPath: imageFile }, { scheme: "file", fsPath: imageFile }];
    await assert.rejects(provider.handle({ type: "image" }), /two images/); assert.strictEqual(provider.chat.images.length, 1);
    await provider.handle({ type: "removeImage", value: 0 }); assert.strictEqual(provider.store.load(first).images.length, 0);
    const pasted = { ...testImage, label:"Pasted image 1.png" };
    await assert.rejects(provider.handle({ type:"pasteImages", chatId:"different-chat", images:[pasted] }), /selected Chat changed/);
    await assert.rejects(provider.handle({ type:"pasteImages", chatId:first, images:[{ ...pasted, dataBase64:"broken" }] }), /Base64|Invalid image/);
    assert.strictEqual(provider.chat.images.length, 0);
    await provider.handle({ type:"pasteImages", chatId:first, images:[pasted] });
    assert.deepStrictEqual(provider.store.load(first).images, [pasted], "pasted image persists in the same draft as picked images");
    await assert.rejects(provider.handle({ type:"pasteImages", chatId:first, images:[pasted, pasted] }), /two images/);
    assert.strictEqual(provider.chat.images.length, 1, "invalid paste must not partially mutate the draft");
    const pastedReady = new Promise(resolve => { nativeStarted = resolve; });
    const pastedRun = provider.handle({ type:"send", text:"Inspect this pasted screenshot" });
    await pastedReady;
    assert.deepStrictEqual(nativeRequests.at(-1).request.messages.at(-1).images, [pasted], "the actual model request receives the pasted image bytes");
    nativeRequests.at(-1).onText("Pasted image received"); nativeRequests.at(-1).resolve();
    await pastedRun;
    assert.strictEqual(provider.chat.images.length, 0, "sending consumes the pasted draft without losing the message attachment");
    const imageReply = provider.chat.messages.find(message => message.role === "assistant" && message.images?.length);
    await provider.handle({ type: "saveImage", id: imageReply.id, value: 0 }); assert.strictEqual(imageWrites, 0, "Dismissed save dialog must not write");
    saveDestination = { scheme: "file", fsPath: path.join(directory, "saved.png") };
    await provider.handle({ type: "saveImage", id: imageReply.id, value: 0 }); assert.strictEqual(imageWrites, 1);
    assert(fs.readFileSync(saveDestination.fsPath).equals(decodeChatImage(testImage)));
    const beforeCatalog = { messages: provider.chat.messages.length, requests: nativeRequests.length };
    const recordedAttempt = provider.chat.messages.filter(message => message.role === "assistant").at(-1);
    assert(recordedAttempt.progress.attemptId);
    assert.strictEqual(recordedAttempt.progress.status, recordedAttempt.status);
    assert(recordedAttempt.progress.steps.every(step => step.status !== "running" && step.status !== "waiting"));
    assert.deepStrictEqual(provider.store.load(provider.chat.id).messages.find(message => message.id === recordedAttempt.id).progress, JSON.parse(JSON.stringify(recordedAttempt.progress)));
    provider.chat.vscodeModelId = "vscode:copilotcli:gpt-6.1-sol";
    const catalogPosts = posts.length;
    await assert.rejects(provider.handle({ type: "send", text: "catalog-only saved model" }), /catalog-only/);
    assert.strictEqual(provider.chat.messages.length, beforeCatalog.messages);
    assert.strictEqual(nativeRequests.length, beforeCatalog.requests);
    assert(!posts.slice(catalogPosts).some(item => item.type === "sendAccepted" || item.type === "state" && item.busy));
    provider.chat.vscodeModelId = selection;
    provider.invalidateModels(); assert.strictEqual(provider.settings().needsModelConnection, false);
    const refreshedStarted = new Promise(resolve => { nativeStarted = resolve; });
    const refreshedRun = provider.handle({ type: "send", text: "verify remembered model after refresh" }); await refreshedStarted;
    assert.strictEqual(nativeRequests.at(-1).model.id, models[1].id);
    nativeRequests.at(-1).onText("Verified after fresh discovery"); nativeRequests.at(-1).resolve(); await refreshedRun;
    provider.view.visible = true;
    const programmableModels = await provider.agentControl("models", {});
    const programmableModelId = programmableModels.models[1].id;
    const createdControl = await provider.agentControl("create", { title: "Agent-driven visible Chat", modelId: programmableModelId });
    assert.strictEqual(createdControl.sessionId, null); assert.strictEqual(createdControl.title, "Agent-driven visible Chat");
    assert((await provider.agentControl("list", {})).chats.some(chat => chat.id === createdControl.chatId));
    await assert.rejects(provider.agentControl("create", { title: "No fallback", modelId: "missing-model" }), /unavailable/);
    for (const hardToolRoundLimit of [null, 0, 1001, 1.5, "2", true]) {
      const before = provider.store.load(createdControl.chatId, false).messages.length, beforeRequests = nativeRequests.length;
      await assert.rejects(provider.agentControl("send", { chatId:createdControl.chatId, prompt:"Invalid limit", hardToolRoundLimit }), /tool round limit/);
      assert.strictEqual(provider.store.load(createdControl.chatId, false).messages.length, before);
      assert.strictEqual(nativeRequests.length, beforeRequests, "Invalid budgets must be rejected before inference or message creation");
    }
    const controlledStarted = new Promise(resolve => { nativeStarted = resolve; });
    registeredTools.push({ name: "mcp_pkm_api_chat_send", description: "Programmable Chat send" });
    const controlledRun = provider.agentControl("send", { chatId: createdControl.chatId, prompt: "Read actual AAGL notes and skills", hardToolRoundLimit: 2 });
    await Promise.race([controlledStarted, controlledRun.then(result => { throw new Error("Agent-controlled send completed without starting the model: " + result.reply?.error); })]);
    assert.strictEqual((await provider.agentControl("get", { chatId: createdControl.chatId })).status, "running");
    await assert.rejects(provider.agentControl("send", { chatId: createdControl.chatId, prompt: "No duplicate" }), /busy/);
    assert(!nativeRequests.at(-1).request.tools.some(tool => tool.name === "ask_session"), "Agent-driven turns cannot recursively wake Sessions");
    assert(!nativeRequests.at(-1).request.tools.some(tool => tool.name === "ask_chat"), "Agent-driven turns cannot recursively delegate to Chats");
    const finder = nativeRequests.at(-1).request.tools.find(tool => tool.name === "find_vscode_tools");
    if (finder) assert(!JSON.parse(await finder.execute({ query: "api_chat_send" }, nativeRequests.at(-1).request.signal)).tools.some(tool => tool.name === "mcp_pkm_api_chat_send"), "Agent-driven turns cannot recursively create/send Chats");
    assert.strictEqual(nativeRequests.at(-1).request.hardToolRoundLimit, 2);
    nativeRequests.at(-1).request.onHardToolRoundLimit({ limit:2, rounds:2 });
    {
      const active = nativeRequests.at(-1).request;
      const summary = [...active.messages, { role:"user", content:"Current-attempt final summary with preserved receipts." }];
      await active.beforeRound(summary, active.maxOutputTokens, undefined, { kind:"final-summary", inputOverhead:256 });
      const budget = provider.chat.messages.at(-1).budgetReceipts.at(-1);
      assert.equal(budget.contextPlan.toolSchemaHash, require("crypto").createHash("sha256").update("[]").digest("hex"),
        "the real Host summary planner must not charge the original tool schema or reuse its old candidate pool");
      assert.equal(budget.effective.inputBudget, active.contextWindow - active.maxOutputTokens - 256);
      assert(summary.some(message => message.content === "Current-attempt final summary with preserved receipts."));
    }
    nativeRequests.at(-1).onText("Actual controller fixture answer"); nativeRequests.at(-1).resolve();
    const controlledResult = await controlledRun; assert.strictEqual(controlledResult.reply.status, "complete");
    assert.strictEqual(controlledResult.reply.content, "Actual controller fixture answer"); assert.strictEqual(controlledResult.reply.credits, null);
    assert.deepStrictEqual(controlledResult.reply.toolRoundLimit, { limit:2, rounds:2, reached:true });
    assert.deepStrictEqual(provider.store.load(createdControl.chatId, false).messages.at(-1).toolRoundLimit, controlledResult.reply.toolRoundLimit);
    assert.strictEqual(provider.store.load(createdControl.chatId, false).sessionId, undefined);
    {
      const { prepareWorkGoal } = require("../dist/chat/chat-work-goal");
      const previousReply = provider.chat.messages.at(-1), beforeRequests = nativeRequests.length;
      const originalInput = provider.chat.messages.find(message => message.role === "user");
      prepareWorkGoal(provider.chat, originalInput.id, "Please fix this original endpoint.", "a".repeat(64));
      provider.chat.workGoal.status = "paused";
      provider.store.save(provider.chat);
      await assert.rejects(provider.agentControl("send", { chatId:createdControl.chatId, prompt:"Continue" }), /unfinished goal belongs to another execution context/);
      const failed = provider.store.load(createdControl.chatId, false);
      const failureReply = failed.messages.at(-1);
      assert.notStrictEqual(failureReply.id, previousReply.id, "a startup failure cannot reuse the previous successful reply");
      assert.strictEqual(failureReply.role, "assistant");
      assert.strictEqual(failureReply.status, "failed");
      assert.strictEqual(failureReply.progress.attemptId, failed.progress.attemptId);
      assert.strictEqual(failureReply.inputId, failed.messages.at(-2).id);
      assert.match(failureReply.error, /another execution context/);
      assert.strictEqual(failed.workGoal.status, "paused");
      assert.strictEqual(nativeRequests.length, beforeRequests, "startup failure must not call a model");
      assert.strictEqual(provider.running.has(createdControl.chatId), false);
      assert.strictEqual(apiChatHarnessSnapshot(failed).attempts.at(-1).messageId, failureReply.id);
      const previousGoalId = failed.workGoal.id;
      const newTaskStarted = new Promise(resolve => { nativeStarted = resolve; });
      const newTaskRun = provider.agentControl("send", { chatId:createdControl.chatId, prompt:"Start a new task: Repair another endpoint." });
      await Promise.race([newTaskStarted, newTaskRun.then(() => { throw new Error("Explicit new task did not start its model"); })]);
      assert.notStrictEqual(provider.chat.workGoal.id, previousGoalId);
      assert.strictEqual(provider.chat.workGoal.status, "active");
      assert.strictEqual(provider.chat.workGoalHistory[0].id, previousGoalId);
      assert.strictEqual(provider.chat.workGoalHistory[0].status, "paused");
      await assert.rejects(provider.handle({ type:"send", chatId:createdControl.chatId, mode:"steer",
        submissionId:require("crypto").randomUUID(), text:"Start a new task: Repair a third endpoint." }), /separate task/);
      const infoTool = nativeRequests.at(-1).request.tools.find(tool => tool.name === "session_info");
      assert(infoTool);
      const info = JSON.parse(await infoTool.execute({}, nativeRequests.at(-1).request.signal));
      assert.strictEqual(info.workGoal.id, provider.chat.workGoal.id);
      assert.deepStrictEqual(info.workGoal.sourceInputIds, [provider.chat.workGoal.inputId]);
      const activeRequest = nativeRequests.at(-1).request;
      {
        const { workEvidenceHint } = require("../dist/chat/chat-work-goal");
        const { ChatExplorationAdvisory } = require("../dist/chat/chat-effectiveness");
        assert.equal(typeof activeRequest.onToolResultsContext, "function");
        assert.equal(activeRequest.onToolResultContext, undefined, "The work Host uses one batch callback rather than per-leaf hints");
        const toolEvents = Array.from({ length:8 }, (_, index) => ({
          id:`host-batch-${index}`, name:"read_file", arguments:"{}", status:"complete",
          result:`Original Host evidence ${index}`, round:Math.floor(index / 3),
        }));
        for (const event of toolEvents) activeRequest.onTool(event);
        const reply = provider.chat.messages.at(-1);
        const legacy = toolEvents.map(event => workEvidenceHint(provider.chat, reply, event.id)).join("\n");
        const reference = new ChatExplorationAdvisory();
        const advice = toolEvents.map(event => reference.observe(event)).filter(Boolean).join("\n");
        assert(advice, "Eight distinct reads over three rounds produce the genuine one-time advisory");
        const context = activeRequest.onToolResultsContext(toolEvents);
        const hint = JSON.parse(context.split("\n")[0]);
        assert.equal(hint.schema, "pkm.chat.work-evidence-hint/v2");
        assert.equal(hint.goalId, provider.chat.workGoal.id);
        assert.equal(hint.attemptInputId, reply.inputId);
        assert.equal(hint.omitted, 0);
        assert.deepEqual(hint.evidence.map(item => item.id), toolEvents.map(event => event.id));
        assert.equal(context.split("\n").slice(1).join("\n"), advice, "The actual advisory is retained without rewriting");
        assert(context.length <= 2000);
        const oldBytes = Buffer.byteLength(`${legacy}\n${advice}`, "utf8");
        const newBytes = Buffer.byteLength(context, "utf8");
        assert(newBytes <= oldBytes * 0.5, `${newBytes} must be <= half of ${oldBytes}`);
        console.log(`Host batch evidence UTF8 bytes: old=${oldBytes}, new=${newBytes}`);
        assert.deepEqual(reply.toolCalls.filter(call => toolEvents.some(event => event.id === call.id)).map(call => call.result),
          toolEvents.map(event => event.result), "Batch hints preserve original stored tool results");
        const repeated = activeRequest.onToolResultsContext(toolEvents);
        assert(!repeated.includes(advice), "The Host does not re-emit an already observed advisory");
        assert.deepEqual(JSON.parse(repeated).evidence.map(item => item.id), toolEvents.map(event => event.id));
        assert(provider.chat.workGoal.acceptance.every(item => !item.verified), "Identity candidates do not verify acceptance");
      }
      activeRequest.messages.push(
        { role:"assistant", content:"", tool_calls:[{ id:"measured-controller", type:"function", function:{ name:"read_file", arguments:"{}" } }] },
        { role:"tool", content:"Current source evidence ".repeat(4000), tool_call_id:"measured-controller" });
      await activeRequest.prepareContext(activeRequest.messages, activeRequest.maxOutputTokens, {
        countMessage:async () => 64, countTools:async () => 128,
      });
      await activeRequest.beforeRound(activeRequest.messages, activeRequest.maxOutputTokens);
      assert(activeRequest.messages.some(message => message.tool_call_id === "measured-controller"), "Host wiring must preserve provider-measured active results");
      const measuredBudget = provider.chat.messages.at(-1).budgetReceipts.at(-1);
      assert(measuredBudget.consumed.estimatedInputTokens > measuredBudget.effective.inputBudget);
      assert(measuredBudget.contextPlan.measuredInput.inputTokens < measuredBudget.effective.inputBudget);
      assert(provider.store.load(createdControl.chatId, false).messages.at(-1).budgetReceipts.at(-1).contextPlan.measuredInput);
      assert(apiChatContextSummary(provider.chat.messages.at(-1)).rounds.at(-1).planningInput);
      await provider.agentControl("cancel", { chatId:createdControl.chatId });
      const newTaskResult = await newTaskRun;
      assert.strictEqual(newTaskResult.reply.status, "cancelled");
      assert.strictEqual(activeRequest.hardToolRoundLimit, undefined, "A later request must not inherit the previous API limit");
      const limitedGoalStarted = new Promise(resolve => { nativeStarted = resolve; });
      const limitedGoalRun = provider.agentControl("send", { chatId:createdControl.chatId,
        prompt:"Start a new task: Repair a bounded endpoint.", hardToolRoundLimit:1 });
      await limitedGoalStarted;
      nativeRequests.at(-1).request.onHardToolRoundLimit({ limit:1, rounds:1 });
      nativeRequests.at(-1).onText("Completed investigation; implementation remains unfinished.");
      nativeRequests.at(-1).resolve();
      await assert.rejects(limitedGoalRun, /tool round limit was reached/);
      const limitedGoal = provider.store.load(createdControl.chatId, false);
      assert.strictEqual(limitedGoal.messages.at(-1).status, "failed");
      assert.strictEqual(limitedGoal.workGoal.status, "interrupted", "Budget exhaustion cannot resolve an unfinished goal");
      assert.match(limitedGoal.messages.at(-1).content, /implementation remains unfinished/);
      assert.deepStrictEqual(apiChatHarnessSnapshot(limitedGoal).attempts.at(-1).toolRoundLimit, { limit:1, rounds:1, reached:true });
      delete provider.chat.workGoal;
      provider.store.save(provider.chat);
      for (const [texts, expectedCount] of [
        [["Follow up", "Start a new task: Repair a third endpoint.", "Its requirement"], 1],
        [["Start a new task: Repair a third endpoint.", "Its requirement", "开始新任务：下一个独立任务。"], 2],
        [["First requirement", "Second requirement"], 2],
      ]) {
        let capturedBatch;
        const executionContext = provider.captureExecution(provider.chat);
        const target = { id:createdControl.chatId, progress:{ status:"complete" }, queuedInputs:texts.map(text => ({
          id:require("crypto").randomUUID(), text, mode:"task", executionContext,
        })) };
        const owner = { running:new Map(), queueDrains:new Set(), queueCancelled:new Set(),
          assertExecution:() => {}, send:async (...args) => { capturedBatch = args[7]; } };
        await provider.drainQueue.call(owner, target);
        assert.deepStrictEqual(capturedBatch.map(item => item.text), texts.slice(0, expectedCount), "distinct explicit task boundaries must not be combined into one goal");
        assert.strictEqual(target.queuedInputs.length, texts.length, "selecting a batch alone does not consume any messages");
      }
    }
    const cancellingStarted = new Promise(resolve => { nativeStarted = resolve; });
    const cancellingRun = provider.agentControl("send", { chatId: createdControl.chatId, prompt: "Explicitly cancelled fixture" }); await cancellingStarted;
    assert.strictEqual(nativeRequests.at(-1).request.hardToolRoundLimit, undefined);
    nativeRequests.at(-1).onText("Preserved partial output");
    await provider.agentControl("cancel", { chatId: createdControl.chatId });
    const cancelledControl = await cancellingRun;
    assert.strictEqual(cancelledControl.reply.status, "cancelled"); assert.strictEqual(cancelledControl.reply.content, "Preserved partial output");
    assert(!provider.chat.paused, "Response cancellation must not pause or stop the Chat");
    await provider.handle({ type: "pause" });
    await assert.rejects(provider.agentControl("send", { chatId: createdControl.chatId, prompt: "Do not auto-resume" }), /paused/);
    const rememberedModel = context.workspaceState.get("apiChat.defaultModel");
    {
    let pendingDiscoveries = [];
    nativeClient.discoverVscodeModels = (_host, signal) => new Promise(resolve => pendingDiscoveries.push({ resolve, signal }));
    provider.invalidateModels();
    const cancelledDiscovery = new AbortController();
    const cancelledWait = provider.availableVscodeModels(cancelledDiscovery.signal);
    const sharedWait = provider.availableVscodeModels();
    cancelledDiscovery.abort();
    await assert.rejects(cancelledWait, /cancelled/i);
    assert.equal(pendingDiscoveries.length, 1, "concurrent callers share one discovery");
    assert.equal(pendingDiscoveries[0].signal.aborted, false, "one cancelled caller does not cancel shared discovery");
    pendingDiscoveries[0].resolve(models);
    assert.deepEqual(await sharedWait, models);
    await provider.availableVscodeModels();
    assert.equal(pendingDiscoveries.length, 1, "cached callers do not rediscover");
    provider.invalidateModels();
    const staleWait = provider.availableVscodeModels();
    provider.invalidateModels();
    const currentWait = provider.availableVscodeModels();
    const requestsBeforeStaleDiscovery = nativeRequests.length;
    const staleRejected = assert.rejects(staleWait, /changed/);
    pendingDiscoveries[1].resolve([models[0]]);
    // Flush discovery continuations before awaiting the stale waiter: a hidden
    // rediscovery must fail here rather than hang until the controller deadline.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(pendingDiscoveries.length, 3, "a stale discovery must reject without starting an unowned retry");
    assert.deepEqual(provider.vscodeModels, [], "stale results cannot publish while the current discovery is pending");
    await staleRejected;
    const currentSharedWait = provider.availableVscodeModels();
    assert.equal(pendingDiscoveries.length, 3, "settling a stale discovery cannot clear a newer pending discovery");
    pendingDiscoveries[2].resolve(models);
    await Promise.all([currentWait, currentSharedWait]);
    assert.deepEqual(provider.vscodeModels, models, "stale models never replace the current catalog");
    assert.deepEqual(await provider.availableVscodeModels(), models);
    assert.equal(pendingDiscoveries.length, 3, "the refreshed catalog is reused without rediscovery");
    assert.equal(nativeRequests.length, requestsBeforeStaleDiscovery, "catalog refresh never sends or replays inference");
    nativeClient.discoverVscodeModels = async () => models;
    }
    await context.workspaceState.update("apiChat.defaultModel", undefined);
    const restartedView = new ApiChatView(context, undefined, undefined, undefined, nativeRuntime);
    try {
      await restartedView.handle({ type: "new" });
      restartedView.chat.modelProvider = "vscode";
      restartedView.chat.vscodeModelId = nativeClient.vscodeModelProfile(models[0]).id;
      restartedView.chat.permissionMode = "read-only";
      restartedView.store.save(restartedView.chat);
      assert.strictEqual(restartedView.vscodeModels.length, 0);
      assert.strictEqual(restartedView.settings().needsModelConnection, true);
      nativeClient.discoverVscodeModels = async () => models;
      const startupStarted = new Promise(resolve => { nativeStarted = resolve; });
      const startupRun = restartedView.handle({ type: "send", text: "Cold worker startup fixture" });
      await Promise.race([startupStarted, startupRun.then(() => { throw new Error("Cold startup completed without using its saved model"); })]);
      assert.strictEqual(nativeRequests.at(-1).model.id, models[0].id);
      nativeRequests.at(-1).onText("Saved worker model discovered"); nativeRequests.at(-1).resolve(); await startupRun;
      assert.strictEqual(restartedView.chat.messages.at(-1).status, "complete");
      restartedView.chat.vscodeModelId = "vscode:copilot:missing-worker";
      restartedView.store.save(restartedView.chat); restartedView.vscodeModels = [];
      const beforeColdMissing = restartedView.chat.messages.length;
      const beforeColdRequests = nativeRequests.length;
      await assert.rejects(restartedView.handle({ type: "send", text: "Missing worker model fixture" }), /no longer available/);
      assert.strictEqual(restartedView.chat.messages.length, beforeColdMissing);
      assert.strictEqual(nativeRequests.length, beforeColdRequests);
      assert.strictEqual(restartedView.running.size, 0);
    } finally {
      restartedView.dispose();
      await context.workspaceState.update("apiChat.defaultModel", rememberedModel);
    }
    class FixtureChatView extends ApiChatView {
      constructor(context, retrieval, prepareMcp, selectGateway, runtime = nativeRuntime) {
        super(context, retrieval, prepareMcp, selectGateway, runtime);
      }
    }
    await require("./test-chat-memory-controller")(FixtureChatView, context, nativeClient, models);
    await require("./fixtures/chat-review-controller")(FixtureChatView, context, nativeClient, models);
    await require("./test-chat-lifecycle-browser-controller")(FixtureChatView, context, client, value => { sessionApproval = value; }, configuration);
    assert(chatNotifications.some(notice => notice.kind === "error" && notice.title.includes("Fixture extraction failure")),
      "A failed extraction receipt must notify without marking the saved reply failed");
    console.log("API chat controller tests passed: rename persistence/ownership, run/approval/unread status, model picker, request ownership, memory privacy, budgets and cancellation.");
    console.log("VS Code controller tests passed: no API key, per-chat source, captured context/model, next-request switching, persistence and no silent fallback.");
  } finally {
    if (nativeClient) { nativeClient.discoverVscodeModels = originalNativeDiscovery; nativeClient.streamVscodeChat = originalNativeStream; }
    provider?.dispose(); client.streamApiChat = originalStream; if (builtin) builtin.createBuiltinTools = originalBuiltin; Module._load = originalLoad;
    await provider?.memory?.service.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function testCopilotSdkChannel() {
  const Module = require("module"); const originalLoad = Module._load;
  let sdkChannel;
  try {
    Module._load = function(name, ...rest) { return name === "vscode" ? {} : originalLoad.call(this, name, ...rest); };
    sdkChannel = require("../dist/chat/api-chat-copilot-sdk");
  } finally { Module._load = originalLoad; }
  const { discoverCopilotSdkModels, streamCopilotSdkChat, copilotSdkPrompt, isCopilotSdkModel, disposeCopilotSdk } = sdkChannel;
  const sessions = []; const deleted = []; let script;
  const sdk = {
    defineTool: (name, config) => ({ name, ...config }),
    CopilotClient: class {}, RuntimeConnection: { forStdio: () => ({}) },
  };
  const client = {
    rpc: { models: { list: async ({ gitHubToken }) => { assert.equal(gitHubToken, "token"); return { models: [
      { id: "auto", name: "Auto", capabilities: {}, billing: { discountPercent: 10 } },
      { id: "gpt-x", name: "GPT X", capabilities: { family: "gpt", limits: { max_prompt_tokens: 400000, max_output_tokens: 64000 }, supports: { tool_calls: true, vision: true, reasoning_effort: ["low", "high"] } }, billing: { tokenPrices: { maxPromptTokens: 272000 } } },
      { id: "disabled", policy: { state: "disabled" }, capabilities: { limits: { max_prompt_tokens: 1000 } } },
    ] }; } } },
    createSession: async config => {
      const handlers = []; const sent = [];
      const session = { sessionId: `s${sessions.length}`, config, sent, aborted: 0,
        on: handler => { handlers.push(handler); return () => {}; },
        emit: (type, data = {}, metadata = {}) => handlers.forEach(handler => handler({ type, data, ...metadata })),
        send: async options => { sent.push(options); setImmediate(() => script(session, options)); return "m"; },
        abort: async () => { session.aborted++; session.emit("session.idle", { aborted: true }); },
        disconnect: async () => {},
      };
      sessions.push(session); return session;
    },
    deleteSession: async id => { deleted.push(id); },
  };
  const deps = { client: async () => ({ sdk, client }), token: async () => "token" };
  const models = await discoverCopilotSdkModels({}, undefined, deps);
  assert.deepEqual(models.map(model => model.id), ["auto", "gpt-x"], "service-routed models are offered first; disabled models are hidden");
  const model = models[1];
  assert.equal(models[0].copilotSdk.routed, true); assert.equal(models[0].maxInputTokens, 272000, "Auto inherits the tightest limits of models it can route to");
  assert.equal(models[0].maxOutputTokens, 64000); assert.equal(models[0].capabilities.toolCalling, true);
  assert.ok(isCopilotSdkModel(model)); assert.equal(model.vendor, "copilot-sdk"); assert.equal(model.maxInputTokens, 272000, "long-context pricing tier is not offered");
  assert.equal(model.maxOutputTokens, 64000); assert.equal(model.copilotSdk.routed, false); assert.equal(model.capabilities.imageInput, true);
  await disposeCopilotSdk();
  assert.deepEqual(await discoverCopilotSdkModels({}, undefined, { ...deps, token: async () => undefined }), [], "no sign-in means no SDK models");
  const consent = [];
  const authDeps = { ...deps, token: async interactive => { consent.push(interactive); return interactive ? "token" : undefined; } };
  assert.deepEqual(await discoverCopilotSdkModels({}, undefined, authDeps), []);
  const connected = await discoverCopilotSdkModels({}, undefined, authDeps, true);
  assert.deepEqual(connected.map(item => item.id), ["auto", "gpt-x"]);
  assert.deepEqual(consent, [false, true], "explicit connection can request consent after passive discovery found no session");
  await assert.rejects(discoverCopilotSdkModels({}, undefined, { ...deps, token: async () => undefined }, true), /GitHub account access/);
  await assert.rejects(discoverCopilotSdkModels({}, undefined, { ...deps, client: async () => { throw new Error("private diagnostic"); } }, true),
    error => /Cannot discover Copilot SDK models/.test(error.message) && !/private diagnostic/.test(error.message));
  await disposeCopilotSdk();
  const fs = require("fs"); const path = require("path"); const originalExists = fs.existsSync;
  const serverRoot = path.resolve("/fixture/remote-server");
  const sdkDir = path.join(serverRoot, "node_modules", "@github", "copilot-sdk");
  const cliPath = path.join(serverRoot, "node_modules", "@github", "copilot", "index.js");
  try {
    fs.existsSync = candidate => [path.join(sdkDir, "package.json"), cliPath].includes(candidate);
    assert.deepEqual(sdkChannel.locateCopilotSdkRuntime("/missing-client-app", path.join(serverRoot, "node")), { sdkDir, cliPath },
      "remote discovery falls back to the extension host executable's installation");
    assert.deepEqual(sdkChannel.locateCopilotSdkRuntime(undefined, path.join(serverRoot, "node")), { sdkDir, cliPath });
    // Only the glibc package is installed; the result must not depend on the extension host's libc probe.
    const nativeDir = path.join(serverRoot, "node_modules", "@github", `copilot-sdk-${process.platform}-${process.arch}`, "prebuilds", `${process.platform}-${process.arch}`);
    const wrapper = path.join(nativeDir, process.platform === "win32" ? "copilot-runtime.exe" : "copilot-runtime");
    fs.existsSync = candidate => [path.join(sdkDir, "package.json"), wrapper, path.join(nativeDir, "runtime.node")].includes(candidate);
    assert.deepEqual(sdkChannel.locateCopilotSdkRuntime(undefined, path.join(serverRoot, "node")), { sdkDir, cliPath: wrapper },
      "newer VS Code builds ship a native runtime package, which PKM passes to the SDK explicitly");
    fs.existsSync = candidate => [path.join(sdkDir, "package.json"), wrapper].includes(candidate);
    assert.equal(sdkChannel.locateCopilotSdkRuntime(undefined, path.join(serverRoot, "node")), undefined, "incomplete native runtime is rejected");
    fs.existsSync = candidate => candidate === path.join(sdkDir, "package.json");
    assert.equal(sdkChannel.locateCopilotSdkRuntime(undefined, path.join(serverRoot, "node")), undefined);
  } finally { fs.existsSync = originalExists; }

  const prompt = copilotSdkPrompt([{ role: "system", content: "Rules" }, { role: "user", content: "hi" }, { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", content: "data", tool_call_id: "c1" }, { role: "assistant", content: "Hello" }, { role: "user", content: "next", images: [{ label: "a.png", mimeType: "image/png", dataBase64: "AA==" }] }]);
  assert.equal(prompt.system, "Rules"); assert.equal(prompt.images.length, 1);
  assert.match(prompt.prompt, /<conversation>[\s\S]*### user\nhi[\s\S]*\[called tool read \(c1\) with \{\}\][\s\S]*### tool result c1\ndata[\s\S]*### assistant\nHello\n<\/conversation>\n\nCurrent user message:\nnext$/);
  assert.equal(copilotSdkPrompt([{ role: "user", content: "only" }]).prompt, "only");

  // Two turns: tool call, then thinking + answer, with per-turn usage including Copilot credits.
  script = async (session, options) => {
    if (options.source === "system") return;
    session.emit("session.auto_mode_resolved", { chosenModel: "gpt-x" });
    session.emit("session.fusion_route_started", { attemptId: "r1" });
    session.emit("session.fusion_resolved", { pattern: "solo", primaryModel: "gpt-x", secondaryModel: null });
    session.emit("assistant.turn_start", { turnId: "opaque-first-turn" });
    session.emit("assistant.message", { messageId:"tool-request", content: "", toolRequests: [{ toolCallId: "t1", name: "pkm_lookup", arguments: { key: "a" } }] });
    const tool = session.config.tools[0];
    await tool.handler({ key: "a" }, { toolCallId: "t1" });
    session.emit("assistant.turn_start", { turnId: "opaque-second-turn" });
    session.emit("assistant.usage", { turnId:"opaque-first-turn", inputTokens: 100, outputTokens: 10, copilotUsage: { totalNanoAiu: 5 } });
    session.emit("assistant.reasoning_delta", { deltaContent: "**Thinking** about it" });
    session.emit("assistant.message_delta", { messageId:"final-answer", deltaContent: "ans" });
    session.emit("assistant.message_delta", { messageId:"final-answer", deltaContent: "wer" });
    session.emit("assistant.message", { messageId:"final-answer", content: "answer", toolRequests: [] });
    session.emit("assistant.message", { messageId:"final-answer", content: "answer", toolRequests: [] });
    session.emit("assistant.usage", { turnId:"opaque-second-turn", inputTokens: 120, outputTokens: 8, reasoningTokens: 3, cacheReadTokens: 100, copilotUsage: { totalNanoAiu: 7 } });
    session.emit("session.idle", {});
  };
  let text = ""; let thinking = ""; const usage = []; const usageRounds = []; const tools = []; const receipts = []; const sentReceipts = []; const activities = [];
  const request = { messages: [{ role: "system", content: "Rules" }, { role: "user", content: "question" }], signal: new AbortController().signal, maxOutputTokens: 1000,
    tools: [{ name: "pkm_lookup", description: "Lookup", parameters: { type: "object" }, execute: async args => `value ${args.key}` }],
    onTool: event => tools.push(`${event.status}:${event.result || ""}`), onThinking: value => { thinking += value; }, onUsage: (value, round) => {usage.push(value); usageRounds.push(round);}, onTransportPrepared: receipt => receipts.push(receipt), onTransportSent: receipt => sentReceipts.push(receipt), onModelActivity: event => activities.push(`${event.status}:${event.label}`) };
  const originalNow = Date.now, originalCreateSession = client.createSession;
  let observedNow = 1000;
  try {
    Date.now = () => observedNow;
    client.createSession = async config => { observedNow += 11; return originalCreateSession(config); };
    await streamCopilotSdkChat(model, request, value => { text += value; }, {}, {
      ...deps, client:async () => { observedNow += 7; return { sdk, client }; },
    });
  } finally { Date.now = originalNow; client.createSession = originalCreateSession; }
  const first = sessions.at(-1);
  assert.equal(text, "answer", "streamed deltas are not duplicated by the final message");
  assert.equal(thinking, "**Thinking** about it");
  for (const label of ["Auto selected gpt-x", "HydraFusion · choosing a workflow", "HydraFusion · solo · gpt-x"]) assert.ok(activities.includes(`complete:${label}`), label);
  assert.ok(!activities.some(item => item.startsWith("failed:")), "resolved routing leaves no failed activity");
  assert.deepEqual(tools, ["running:", "complete:value a"]);
  assert.deepEqual(usage.map(item => item.copilotNanoAiu), [5, 7]); assert.equal(usage[1].reasoningTokens, 3); assert.equal(usage[1].cachedInputTokens, 100);
  assert.deepEqual(usageRounds, [0, 1], "opaque provider turn IDs are mapped to monotonically increasing local ledgers");
  assert.equal(receipts.length, 2); assert.equal(sentReceipts.length, 2, "each accepted internal SDK inference has a sent receipt");
  assert.deepEqual(receipts[0].sdkSetupTiming, {
    schema:"pkm.chat.sdk-setup-timing/v1", observation:"extension-host-clock",
    clientAcquisition:{ startedAt:1000, finishedAt:1007 },
    sessionCreation:{ startedAt:1007, finishedAt:1018 },
  });
  assert.strictEqual(sentReceipts[0].sdkSetupTiming, receipts[0].sdkSetupTiming,
    "The existing sent checkpoint carries setup timing without a duplicate prepared callback");
  assert.equal(first.config.reasoningSummary, "concise"); assert.deepEqual(first.config.availableTools, ["pkm_lookup"]);
  assert.equal(first.config.hooks, undefined, "Unlimited requests register no closing-context hook");
  assert.deepEqual(first.config.systemMessage, { mode: "replace", content: "Rules" }); assert.equal(first.config.tools[0].defer, "never");
  assert.deepEqual(first.config.onPermissionRequest({ kind: "shell" }).kind, "reject");
  assert.deepEqual(first.config.onPermissionRequest({ kind: "custom-tool", toolName: "pkm_lookup" }).kind, "approve-once");
  assert.equal(receipts[0].provider, "vscode"); assert.equal(receipts[0].countingMethod, "utf8-byte-upper-bound");
  assert.ok(deleted.includes(first.sessionId), "session transcript is deleted after the request");

  {
    const ledgers = [], calls = [];
    let received = "";
    script = async session => {
      session.emit("assistant.turn_start", { turnId:"async-budget-0" });
      session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"async-tool-0", name:"lookup", arguments:{} }] });
      await session.config.tools[0].handler({}, { toolCallId:"async-tool-0" });
      session.emit("assistant.usage", { turnId:"async-budget-0", inputTokens:100, outputTokens:10 });
      session.emit("assistant.turn_start", { turnId:"async-budget-1" });
      session.emit("assistant.usage", { turnId:"async-budget-1", inputTokens:120, outputTokens:5 });
      session.emit("assistant.message", { content:"Async budget admitted.", toolRequests:[] });
      session.emit("session.idle");
    };
    await streamCopilotSdkChat(model, { ...request,
      tools:[{ name:"lookup", description:"Lookup", parameters:{ type:"object" }, execute:async () => {
        assert.equal(ledgers.at(-1).status, "sent");
        calls.push("lookup"); return "done";
      } }],
      beforeRound:async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        ledgers.push({ status:"prepared" });
      },
      onTransportPrepared:() => assert.equal(ledgers.at(-1).status, "prepared"),
      onTransportSent:() => { ledgers.at(-1).status = "sent"; },
      onUsage:(usage, round) => {
        assert.equal(ledgers[round]?.status, "sent", "Usage waits for that round's asynchronous durable admission.");
        ledgers[round].usage = usage;
      },
    }, text => { received += text; }, {}, deps);
    assert.equal(received, "Async budget admitted.");
    assert.deepEqual(calls, ["lookup"]);
    assert.deepEqual(ledgers.map(ledger => ledger.usage.inputTokens), [100, 120]);
    let preparations = 0, executions = 0, output = "";
    script = async session => {
      session.emit("assistant.turn_start", { turnId:"refused-budget-0" });
      session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"refused-tool-0", name:"lookup", arguments:{} }] });
      await session.config.tools[0].handler({}, { toolCallId:"refused-tool-0" });
      session.emit("assistant.turn_start", { turnId:"refused-budget-1" });
      session.emit("assistant.message", { content:"Unadmitted answer", toolRequests:[{ toolCallId:"refused-tool-1", name:"lookup", arguments:{} }] });
      await session.config.tools[0].handler({}, { toolCallId:"refused-tool-1" });
      session.emit("session.idle");
    };
    await assert.rejects(streamCopilotSdkChat(model, { ...request,
      tools:[{ name:"lookup", description:"Lookup", parameters:{ type:"object" }, execute:async () => {
        executions++; return "done";
      } }],
      beforeRound:async () => {
        await new Promise(resolve => setTimeout(resolve, 5));
        if (++preparations > 1) throw new Error("Synthetic durable admission refusal");
      },
    }, text => { output += text; }, {}, deps), /Synthetic durable admission refusal/);
    assert.equal(executions, 1, "A queued next-round tool cannot outrun refused asynchronous admission.");
    assert.equal(output, "", "Unadmitted continuation output cannot become a successful answer.");
  }

  {
    const startSessions = sessions.length;
    const gates = Array.from({ length:4 }, () => {
      let enter, release;
      return { entered:new Promise(resolve => { enter = resolve; }), wait:() => new Promise(resolve => { release = resolve; }), enter:() => enter(), release:() => release() };
    });
    let admissions = 0, executed = 0, finishCalls = 0;
    script = async (session, options) => {
      if (options.source === "system") {
        session.emit("assistant.turn_start", { turnId:"admitted-continuation" });
        session.emit("assistant.message", { content:"continuation answer", toolRequests:[] });
        session.emit("session.idle");
        return;
      }
      session.emit("assistant.turn_start", { turnId:"admitted-first" });
      session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"admitted-tool", name:"pkm_lookup", arguments:{} }] });
      await session.config.tools[0].handler({}, { toolCallId:"admitted-tool" });
      session.emit("assistant.turn_start", { turnId:"admitted-answer" });
      session.emit("assistant.message", { content:"tool answer", toolRequests:[] });
      session.emit("session.idle");
    };
    const admitted = streamCopilotSdkChat(model, { ...request,
      beforeWork:async () => {
        const index = admissions++;
        if (index < gates.length) { gates[index].enter(); await gates[index].wait(); }
      },
      beforeFinish:() => finishCalls++ === 0 ? "continue after tool" : undefined,
      tools:[{ ...request.tools[0], execute:async () => { executed++; return "admitted result"; } }],
    }, () => {}, {}, deps);
    await gates[0].entered;
    assert.equal(sessions[startSessions].sent.length, 0, "Initial SDK inference waits for admission");
    gates[0].release();
    await gates[1].entered;
    assert.equal(executed, 0, "Pending SDK tool effect waits for admission");
    gates[1].release();
    await gates[2].entered;
    assert.equal(executed, 1);
    assert.equal(sessions[startSessions].sent.length, 1, "SDK continuation waits for tool-batch admission");
    gates[2].release();
    await gates[3].entered;
    assert.equal(sessions[startSessions].sent.length, 1, "Host continuation waits for admission before SDK send");
    gates[3].release();
    await admitted;
    assert.equal(admissions, 4); assert.equal(sessions[startSessions].sent.length, 2);
  }

  for (const timing of ["before-handler", "version-wait"]) {
    let executed = 0, releaseVersion, versionStarted, handlerResult, scriptFinished;
    const readingVersion = new Promise(resolve => { versionStarted = resolve; });
    const finished = new Promise(resolve => { scriptFinished = resolve; });
    script = async session => {
      session.emit("assistant.turn_start", { turnId:"over-output" });
      session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"must-not-run", name:"pkm_lookup", arguments:{} }] });
      let pending;
      if (timing === "version-wait") {
        pending = session.config.tools[0].handler({}, { toolCallId:"must-not-run" });
        await readingVersion;
      }
      session.emit("assistant.usage", { turnId:"over-output", inputTokens:10, outputTokens:1025 });
      if (timing === "version-wait") releaseVersion("current-version");
      else pending = session.config.tools[0].handler({}, { toolCallId:"must-not-run" });
      handlerResult = await pending;
      scriptFinished();
    };
    const before = sessions.length;
    await assert.rejects(streamCopilotSdkChat(model, { ...request, maxOutputTokens:1024, tools:[{
      ...request.tools[0],
      readVersion:() => timing === "before-handler" ? "current-version" : new Promise(resolve => { releaseVersion = resolve; versionStarted(); }),
      execute:async () => { executed++; return "unsafe replay"; },
    }] }, () => {}, {}, deps), error => error instanceof ChatBudgetExceededError && error.budget === "output");
    await finished;
    assert.equal(executed, 0, `${timing}: budget rejection cannot dispatch a pending tool`);
    assert.match(handlerResult, /Not executed|stopped/);
    assert.equal(sessions.length - before, 1, "budget refusal does not start another inference or summary session");
  }

  {
    let injected, toolResult;
    const rawEvents = [];
    script = async session => {
      session.emit("assistant.turn_start", { turnId:"hint-validation" });
      session.emit("assistant.message", { messageId:"hint-request", content:"", toolRequests:[
        { toolCallId:"hint-call", name:"pkm_lookup", arguments:{ key:"hint" } },
      ] });
      toolResult = await session.config.tools[0].handler({ key:"hint" }, { toolCallId:"hint-call" });
      injected = await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId });
      session.emit("assistant.turn_start", { turnId:"hint-delivery" });
      session.emit("assistant.message", { messageId:"hint-answer", content:"done", toolRequests:[] });
      session.emit("session.idle");
    };
    await streamCopilotSdkChat(model, { ...request, onTool:event => rawEvents.push(event),
      onToolResultContext:event => JSON.stringify({ schema:"pkm.chat.work-evidence-hint/v1", evidence:{ id:event.id } }),
    }, () => {}, {}, deps);
    assert.equal(JSON.parse(injected.additionalContext).evidence.id, "hint-call",
      "Unlimited SDK requests also deliver exact Host identity context to the next model round");
    assert.equal(toolResult, "value hint");
    assert.equal(rawEvents.at(-1).result, "value hint", "Original SDK evidence is not wrapped or rewritten");
  }

  {
    const completed = [], callbackBatches = [], legacyCalls = [];
    let partialHook, finalHook, repeatedHook, toolMessages;
    script = async session => {
      assert.ok(session.config.hooks?.onPostToolUse, "Batch-only unlimited requests register the post-tool hook");
      session.emit("assistant.turn_start", { turnId:"sdk-batch-order" });
      session.emit("assistant.message", { messageId:"sdk-batch-request", content:"", toolRequests:[
        { toolCallId:"batch-first", name:"pkm_lookup", arguments:{ key:"first" } },
        { toolCallId:"batch-second", name:"pkm_lookup", arguments:{ key:"second" } },
      ] });
      await session.config.tools[0].handler({ key:"second" }, { toolCallId:"batch-second" });
      partialHook = await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId });
      await session.config.tools[0].handler({ key:"first" }, { toolCallId:"batch-first" });
      finalHook = await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId });
      repeatedHook = await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId });
      session.emit("assistant.turn_start", { turnId:"sdk-batch-answer" });
      session.emit("assistant.message", { messageId:"sdk-batch-final", content:"done", toolRequests:[] });
      session.emit("session.idle");
    };
    await streamCopilotSdkChat(model, { ...request,
      onTool:event => { if (event.status === "complete") completed.push(event); },
      onToolResultsContext:events => {
        callbackBatches.push(events);
        return JSON.stringify({ ids:events.map(event => event.id), names:events.map(event => event.name) });
      },
      onToolResultContext:event => { legacyCalls.push(event); return "legacy context must not run"; },
      beforeRound:messages => { toolMessages = messages.filter(message => message.role === "tool").map(message => message.tool_call_id); },
    }, () => {}, {}, deps);
    assert.equal(partialHook, undefined, "Partial tool completion cannot invoke the batch callback");
    assert.deepEqual(callbackBatches.map(batch => batch.map(event => event.id)), [["batch-first", "batch-second"]],
      "The batch callback runs once with successful terminal events in declared order");
    assert.deepEqual(callbackBatches[0].map(event => event.name), ["pkm_lookup", "pkm_lookup"]);
    assert.deepEqual(completed.map(event => event.id), ["batch-second", "batch-first"], "Raw terminal callbacks retain completion order");
    assert.deepEqual(toolMessages, ["batch-second", "batch-first"], "Original tool messages retain completion order");
    assert.deepEqual(JSON.parse(finalHook.additionalContext), { ids:["batch-first", "batch-second"], names:["pkm_lookup", "pkm_lookup"] });
    assert.equal(repeatedHook, undefined, "A repeated final hook cannot revisit a drained group");
    assert.deepEqual(legacyCalls, [], "The batch callback takes precedence over the legacy per-leaf callback");
  }
  {
    let callbackCalls = 0, repeated, partial;
    script = async session => {
      assert.ok(session.config.hooks?.onPostToolUse, "Batch-only requests without a hard limit still register the hook");
      session.emit("assistant.turn_start", { turnId:"sdk-batch-undefined" });
      session.emit("assistant.message", { messageId:"sdk-batch-undefined-request", content:"", toolRequests:[
        { toolCallId:"batch-undefined", name:"pkm_lookup", arguments:{ key:"undefined" } },
      ] });
      await session.config.tools[0].handler({ key:"undefined" }, { toolCallId:"batch-undefined" });
      partial = await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId });
      repeated = await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId });
      session.emit("assistant.turn_start", { turnId:"sdk-batch-undefined-answer" });
      session.emit("assistant.message", { messageId:"sdk-batch-undefined-final", content:"done", toolRequests:[] });
      session.emit("session.idle");
    };
    await streamCopilotSdkChat(model, { ...request,
      onToolResultsContext:events => { callbackCalls++; assert.deepEqual(events.map(event => event.id), ["batch-undefined"]); return undefined; },
    }, () => {}, {}, deps);
    assert.equal(callbackCalls, 1, "Undefined context still drains the batch; repeated final hooks do not call it again");
    assert.equal(partial, undefined); assert.equal(repeated, undefined);
  }
  {
    for (const testCase of [
      { label:"throw", context:() => { throw new Error("Synthetic batch callback failure"); }, expected:/Synthetic batch callback failure/ },
      { label:"invalid", context:() => "x".repeat(2001), expected:/context|2000/i },
      { label:"empty", context:() => " ", expected:/context|2000/i },
      { label:"non-string", context:() => null, expected:/context|2000/i },
      { label:"non-callback", context:null, expected:/callback.*function/i },
    ]) {
      const startSessions = sessions.length, results = [];
      script = async session => {
        session.emit("assistant.turn_start", { turnId:`sdk-batch-${testCase.label}` });
        session.emit("assistant.message", { content:"", toolRequests:[
          { toolCallId:`batch-${testCase.label}`, name:"pkm_lookup", arguments:{ key:testCase.label } },
        ] });
        await session.config.tools[0].handler({ key:testCase.label }, { toolCallId:`batch-${testCase.label}` });
        // Simulate the bundled SDK swallowing hook exceptions: the Host must reject independently.
        await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId }).catch(() => undefined);
        session.emit("assistant.message", { content:"must not turn a rejected request into success", toolRequests:[] });
        session.emit("session.idle");
      };
      await assert.rejects(streamCopilotSdkChat(model, { ...request,
        onTool:event => { if (event.status === "complete") results.push(event.result); },
        onToolResultsContext:testCase.context,
      }, () => {}, {}, deps), testCase.expected, `${testCase.label} batch context must reject the Host request`);
      assert.deepEqual(results, [`value ${testCase.label}`], "Completed raw tool evidence survives batch-context rejection");
      assert.equal(sessions.length - startSessions, 1);
      assert(sessions[startSessions].aborted >= 1, "The SDK session is aborted after explicit Host rejection");
    }
  }

  for (const failure of ["execution", "checkpoint"]) {
    let injected, rawMessages, batches = 0;
    const errorMessage = failure === "execution" ? "Synthetic tool failure" : "Synthetic terminal checkpoint failure";
    script = async session => {
      session.emit("assistant.turn_start", { turnId:"sdk-batch-failure-filter" });
      session.emit("assistant.message", { messageId:"sdk-batch-failure-request", content:"", toolRequests:[
        { toolCallId:"batch-failed", name:"pkm_lookup", arguments:{ key:"failed" } },
        { toolCallId:"batch-succeeded", name:"pkm_lookup", arguments:{ key:"succeeded" } },
      ] });
      await session.config.tools[0].handler({ key:"failed" }, { toolCallId:"batch-failed" });
      assert.equal(await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId }), undefined);
      await session.config.tools[0].handler({ key:"succeeded" }, { toolCallId:"batch-succeeded" });
      injected = await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId });
      session.emit("assistant.turn_start", { turnId:"sdk-batch-failure-answer" });
      session.emit("assistant.message", { messageId:"sdk-batch-failure-final", content:"done", toolRequests:[] });
      session.emit("session.idle");
    };
    await streamCopilotSdkChat(model, { ...request,
      tools:[{ ...request.tools[0], execute:async ({ key }) => {
        if (failure === "execution" && key === "failed") throw new Error(errorMessage);
        return "Original successful result";
      } }],
      onTool:event => {
        if (failure === "checkpoint" && event.status === "complete" && event.id === "batch-failed") throw new Error(errorMessage);
      },
      onToolResultsContext:events => {
        batches++;
        assert.deepEqual(events.map(event => event.id), ["batch-succeeded"]);
        return JSON.stringify({ ids:events.map(event => event.id) });
      },
      beforeRound:messages => { rawMessages = messages.filter(message => message.role === "tool"); },
    }, () => {}, {}, deps);
    assert.equal(batches, 1);
    assert.deepEqual(JSON.parse(injected.additionalContext).ids, ["batch-succeeded"]);
    assert.deepEqual(rawMessages.map(message => message.tool_call_id), ["batch-failed", "batch-succeeded"]);
    assert.equal(JSON.parse(rawMessages[0].content).error, errorMessage);
    assert.equal(rawMessages[1].content, "Original successful result");
  }

  {
    const { ChatContextPlanner } = require("../dist/chat/chat-context");
    const planner = new ChatContextPlanner(request.messages, new Map(), []);
    const admissions = [], observed = [], values = [];
    let partialHook, completeHook;
    script = async session => {
      session.emit("assistant.turn_start", { turnId:"batched-recovery-read" });
      session.emit("assistant.message", { messageId:"batched-recovery-request", content:"", toolRequests:[
        {toolCallId:"recovery-read-one",name:"pkm_lookup",arguments:{key:"one"}},
        {toolCallId:"recovery-read-two",name:"pkm_lookup",arguments:{key:"two"}},
      ] });
      values.push(await session.config.tools[0].handler({key:"one"}, {toolCallId:"recovery-read-one"}));
      partialHook = await session.config.hooks.onPostToolUse({toolName:"pkm_lookup"}, {sessionId:session.sessionId});
      values.push(await session.config.tools[0].handler({key:"two"}, {toolCallId:"recovery-read-two"}));
      completeHook = await session.config.hooks.onPostToolUse({toolName:"pkm_lookup"}, {sessionId:session.sessionId});
      session.emit("assistant.turn_start", {turnId:"batched-recovery-delivery"});
      session.emit("assistant.message", {messageId:"batched-recovery-answer",content:"Both original results retained.",toolRequests:[]});
      session.emit("session.idle");
    };
    await streamCopilotSdkChat(model, {...request,contextWindow:6000,hardToolRoundLimit:3,
      beforeRound:(messages,_output,baseline)=>admissions.push(planner.plan(messages,5000,"question",undefined,baseline)),
      onTool:event=>{if(event.status === "complete")observed.push(event);},
      onToolResultContext:event=>JSON.stringify({schema:"pkm.chat.work-evidence-hint/v1",evidence:{id:event.id}}),
    },()=>{}, {},deps);
    assert.equal(partialHook,undefined,"Do not insert supplemental context inside an unfinished tool batch");
    assert.match(completeHook.additionalContext,/recovery-read-one/);
    assert.match(completeHook.additionalContext,/recovery-read-two/);
    assert.equal(completeHook.additionalContext.match(/Inference rounds:/g).length,1);
    assert.equal(admissions.length,2,"The following inference admits a complete, contiguous tool group");
    assert.deepEqual(values,["value one","value two"]);
    assert.deepEqual(observed.map(event=>event.result),values,"Original terminal results are neither wrapped nor replayed");
  }
  {
    let reads = 0;
    const observed = [];
    script = async session => {
      for (let round = 0; round < 2; round++) {
        const id = `exploration-read-${round}`;
        session.emit("assistant.turn_start", { turnId:`exploration-round-${round}` });
        session.emit("assistant.message", { messageId:id, content:"", toolRequests:[
          { toolCallId:id, name:"read_file", arguments:{ path:"fixture.ts" } },
        ] });
        await session.config.tools[0].handler({ path:"fixture.ts" }, { toolCallId:id });
        await session.config.hooks.onPostToolUse({ toolName:"read_file" }, { sessionId:session.sessionId });
      }
      session.emit("assistant.turn_start", { turnId:"exploration-finish" });
      session.emit("assistant.message", { messageId:"exploration-answer", content:"done", toolRequests:[] });
      session.emit("session.idle");
    };
    await streamCopilotSdkChat(model, { ...request, tools:[{
      name:"read_file", description:"Read fixture", parameters:{ type:"object" },
      readVersion:async () => "same-version", execute:async () => { reads++; return "original fixture bytes"; },
    }], onToolResultContext:event => { observed.push(event); return undefined; } }, () => {}, {}, deps);
    assert.equal(reads, 1);
    assert.deepEqual(observed.map(event => event.reused === true), [false, true],
      "SDK exploration context must not count reused reads as fresh observations");
    assert.deepEqual(observed.map(event => event.round), [0, 1]);
    assert.equal(observed[0].result, "original fixture bytes");
    assert.equal(JSON.parse(observed[1].result).sameAsToolCall, "exploration-read-0");
  }

  {
    const controller = new AbortController();
    let releaseVersion, enteredVersion, settledTool;
    const version = new Promise(resolve => { releaseVersion = resolve; });
    const entered = new Promise(resolve => { enteredVersion = resolve; });
    const settled = new Promise(resolve => { settledTool = resolve; });
    let executions = 0;
    script = async session => {
      session.emit("assistant.turn_start", {turnId:"cancel-version"});
      session.emit("assistant.message", {messageId:"cancel-version", content:"", toolRequests:[
        {toolCallId:"cancel-version", name:"read_file", arguments:{path:"fixture.ts"}},
      ]});
      try {
        await session.config.tools[0].handler({path:"fixture.ts"}, {toolCallId:"cancel-version"});
      } catch (error) { assert.match(error.message, /cancelled/i); }
      finally { settledTool(); }
    };
    const running = streamCopilotSdkChat(model, {...request, signal:controller.signal, tools:[{
      name:"read_file", description:"Read fixture", parameters:{type:"object"},
      readVersion:() => { enteredVersion(); return version; },
      execute:async () => { executions++; return "must not execute"; },
    }]}, () => {}, {}, deps);
    let timer;
    try {
      await entered;
      controller.abort();
      await assert.rejects(running, /cancelled/i);
      await Promise.race([settled, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("SDK version callback did not settle after Stop")), 500);
      })]);
      assert.equal(executions, 0);
    } finally { clearTimeout(timer); releaseVersion("late version"); }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(executions, 0, "late SDK version responses cannot execute a cancelled tool");
  }

  {
    let executed = 0, summaries = 0, finishChecks = 0;
    const stops = [], limitUsageRounds = [], startSessions = sessions.length;
    script = async session => {
      if (!session.config.tools.length) {
        summaries++;
        assert.deepStrictEqual(session.config.availableTools, [], "The SDK summary session must expose no tools");
        assert.match(session.config.systemMessage.content, /tool-call round budget/);
        assert.match(session.sent[0].prompt, /value 2-b/, "Completed batch results reach the summary");
        assert.match(session.sent[0].prompt, /value 1-a/, "Earlier results survive context replanning");
        const currentSummary = session.sent[0].prompt.split("Current user message:\n").at(-1);
        assert.match(currentSummary, /Host's final-summary request/);
        assert.match(currentSummary, /current-attempt-tool-receipts/);
        assert.match(currentSummary, /"pkm_lookup"/, "Tool names remain available to interpret results");
        assert.match(currentSummary, /"id":"0-a","name":"pkm_lookup"/, "Call identities survive context replanning");
        assert.match(currentSummary, /value 2-b/, "Current execution evidence is in the summary request, not only older-history context");
        session.emit("assistant.turn_start", { turnId:"summary" });
        session.emit("assistant.message", { content:"Partial results; more work remains.", toolRequests:[] });
        session.emit("assistant.usage", { turnId:"summary", inputTokens:20, outputTokens:5 });
        session.emit("session.idle");
        return;
      }
      for (let turn = 0; turn < 2; turn++) {
        session.emit("assistant.turn_start", { turnId:`limited-${turn}` });
        const calls = ["a", "b"].map(key => ({ toolCallId:`${turn}-${key}`, name:"pkm_lookup", arguments:{ key:`${turn + 1}-${key}` } }));
        session.emit("assistant.message", { content:"", toolRequests:calls });
        await Promise.all(calls.map(call => session.config.tools[0].handler(call.arguments, { toolCallId:call.toolCallId })));
        session.emit("assistant.usage", { turnId:`limited-${turn}`, inputTokens:20, outputTokens:5 });
        if (session.aborted) break;
      }
    };
    await streamCopilotSdkChat(model, { ...request, hardToolRoundLimit:2, loopReviewAfterMs:1800000,
      tools:[{ ...request.tools[0], execute:async args => { executed++; return `value ${args.key}`; } }],
      onHardToolRoundLimit: stop => stops.push(stop), onUsage:(_usage, round) => limitUsageRounds.push(round),
      beforeFinish:() => { finishChecks++; return "Do more work"; },
      beforeRound: messages => {
        // Model context planning may discard tool messages, but the final summary still needs execution evidence.
        const base = messages.filter(message => message.role === "system" || message.role === "user");
        messages.splice(0, messages.length, ...base);
      },
    }, () => {}, {}, deps);
    assert.equal(executed, 4, "A round limit counts batches, not individual tools");
    assert.equal(summaries, 1); assert.equal(finishChecks, 0, "Goal correction cannot extend a hard-limited summary");
    assert.deepStrictEqual(stops, [{ limit:2, rounds:2 }]);
    assert.deepStrictEqual(limitUsageRounds, [0, 1, 2], "The separate summary keeps monotonically increasing usage rounds");
    assert.equal(sessions.length - startSessions, 2);
    assert.equal(sessions[startSessions].aborted, 1, "The tool-capable SDK session stops before the next inference");
  }
  for (const limit of [1, 2, 3, 4, 5]) {
    const startSessions = sessions.length, contexts = [], planned = [], evidence = new Map(), rawResults = new Map(), stops = [], closingReceipts = [];
    let executed = 0, summaries = 0;
    const original = JSON.stringify(request.messages);
    script = async session => {
      if (!session.config.tools.length) {
        summaries++;
        assert.equal(session.config.hooks, undefined, "Final summaries cannot inject continuation context");
        session.emit("assistant.turn_start", { turnId:"closing-summary" });
        session.emit("assistant.message", { content:"Unverified work stays unresolved.", toolRequests:[] });
        session.emit("session.idle");
        return;
      }
      assert(session.config.systemMessage.content.includes(chatToolRoundBudgetNotice(0, limit)));
      const hook = session.config.hooks.onPostToolUse;
      assert.equal(await hook({ toolName:"pkm_lookup" }, { sessionId:session.sessionId }), undefined, "No hint before any inference starts");
      for (let turn = 0; turn < limit; turn++) {
        session.emit("assistant.turn_start", { turnId:`closing-${turn}` });
        const calls = Array.from({ length:16 }, (_, index) => ({
          toolCallId:`closing-${turn}-${index}`, name:"pkm_lookup", arguments:{ key:`${turn}-${index}` },
        }));
        session.emit("assistant.message", { content:"", toolRequests:calls });
        assert.equal(await hook({ toolName:"pkm_lookup" }, { sessionId:"foreign-session" }), undefined);
        assert.equal(await hook({ toolName:"unknown_tool" }, { sessionId:session.sessionId }), undefined);
        await Promise.all(calls.map(async call => {
          const raw = await session.config.tools[0].handler(call.arguments, { toolCallId:call.toolCallId });
          rawResults.set(call.toolCallId, raw);
          const result = Object.freeze({ textResultForLlm:raw, resultType:"success" });
          const context = await hook({ toolName:call.name, toolArgs:call.arguments, toolResult:result }, { sessionId:session.sessionId });
          assert.equal(result.textResultForLlm, raw, "The hook preserves even failed tool bodies byte-for-byte");
          if (context !== undefined) {
            assert.deepStrictEqual(Object.keys(context), ["additionalContext"], "No result replacement, suppression or authority mutation");
            contexts.push(context.additionalContext);
          }
        }));
        if (session.aborted) break;
        session.emit("assistant.usage", { turnId:`closing-${turn}`, inputTokens:5000, outputTokens:10 });
      }
    };
    await streamCopilotSdkChat(model, { ...request, contextWindow:100000, hardToolRoundLimit:limit, loopReviewAfterMs:1800000,
      tools:[{ ...request.tools[0], execute:async args => {
        executed++;
        if (args.key === "0-0") throw new Error("Synthetic tool failure remains raw");
        return JSON.stringify({ key:args.key, evidence:"RAW_RECEIPT_\u00e9" });
      } }],
      onTool:event => { if (event.status === "complete" || event.status === "failed") evidence.set(event.id, event); },
      onHardToolRoundLimit:stop => stops.push(stop),
      onTransportPrepared:receipt => closingReceipts.push(receipt),
      beforeRound:(messages, _output, _baseline, context) => {
        if (context?.kind !== "final-summary") {
          const current = messages.filter(message => message.content.startsWith("Inference rounds:")).at(-1);
          planned.push(current?.content);
          if (_baseline && current) {
            const hash = require("crypto").createHash("sha256").update(JSON.stringify(current)).digest("hex");
            assert.equal(_baseline.messageHashes.filter(value => value === hash).length, 1, "Injected context enters the provider baseline exactly once");
          }
        }
      },
    }, () => {}, {}, deps);
    const expected = Array.from({ length:limit - 1 }, (_, index) => index + 1).filter(round => limit - round <= 3);
    assert.deepStrictEqual(contexts, expected.map(round => chatToolRoundBudgetNotice(round, limit)),
      "Exact 3/2/1 thresholds; 16 concurrent tools and surfaced failures do not consume additional rounds");
    assert.deepStrictEqual(planned, Array.from({ length:limit }, (_, round) =>
      chatToolRoundBudgetNotice(round > 0 && limit - round <= 3 ? round : 0, limit)), "Injected context participates in subsequent shadow accounting");
    assert.equal(executed, 16 * limit); assert.equal(summaries, 1);
    assert.equal(sessions.length - startSessions, 2);
    assert(sessions.slice(startSessions).every(session => session.sent.length === 1), "Hints never enqueue additional inference");
    const subsequent = closingReceipts.filter(receipt => receipt.payloadScope === "sdk-managed-context");
    assert.equal(subsequent.length, limit - 1);
    assert(subsequent.every(receipt => receipt.countingMethod === "provider-usage-plus-byte-bound"));
    assert.deepStrictEqual(stops, [{ limit, rounds:limit }]);
    assert.equal(JSON.stringify(request.messages), original, "Caller messages remain unchanged");
    assert.equal(evidence.size, 16 * limit);
    for (const [id, raw] of rawResults) assert.equal(evidence.get(id).result, raw);
    assert.equal(evidence.get("closing-0-0").status, "failed");
  }
  {
    const start = sessions.length, observed = [];
    let executions = 0, summaries = 0, output = "";
    script = async session => {
      if (!session.config.tools.length) {
        summaries++;
        assert(sessions[start].aborted > 0, "The old tool-capable session must be stopped before summary");
        assert(session.sent[0].prompt.includes("original evidence"));
        assert(session.sent[0].prompt.includes("SDK context limit"));
        session.emit("assistant.turn_start", { turnId:"context-summary" });
        session.emit("assistant.message", { content:"Context stopped; work is unresolved.", toolRequests:[] });
        session.emit("session.idle");
        return;
      }
      session.emit("assistant.turn_start", { turnId:"near-context" });
      session.emit("assistant.usage", { turnId:"near-context", inputTokens:3900, outputTokens:1 });
      session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"near-context", name:"pkm_lookup", arguments:{} }] });
      await session.config.tools[0].handler({}, { toolCallId:"near-context" });
      await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId });
    };
    await assert.rejects(streamCopilotSdkChat(model, { ...request, contextWindow:5000, hardToolRoundLimit:undefined,
      tools:[{ ...request.tools[0], execute:async () => { executions++; return "original evidence"; } }],
      onTool:event => { if (event.status === "complete") observed.push(event.result); },
      onToolResultsContext:() => "evidence reference ".repeat(40),
    }, text => { output += text; }, {}, deps), /SDK closing context exceeds configured input budget.*work remains unresolved/);
    assert.deepStrictEqual(observed, ["original evidence"]);
    assert.equal(executions, 1, "A context summary must not replay tools");
    assert.equal(summaries, 1); assert.equal(sessions.length - start, 2);
    assert(output.includes("work is unresolved"));
  }
  {
    const { sdkInputBound } = require("../dist/chat/chat-context");
    const { createHash } = require("crypto");
    const startSessions = sessions.length, prepared = [], observed = [];
    const inputBudget = 4000;
    let shadow, initialHashes, raw;
    script = async session => {
      session.emit("assistant.turn_start", { turnId:"closing-admission" });
      if (!session.config.tools.length) {
        session.emit("assistant.message", { content:"Context stopped; original evidence is retained and work remains unresolved.", toolRequests:[] });
        session.emit("session.idle");
        return;
      }
      session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"closing-admission", name:"pkm_lookup", arguments:{} }] });
      await new Promise(resolve => setImmediate(resolve));
      const reference = { inputTokens:prepared[0].inputTokens, outputTokens:0, messageHashes:initialHashes };
      const withoutRaw = sdkInputBound([...shadow, { role:"tool", content:"", tool_call_id:"closing-admission" }], reference);
      assert(withoutRaw < inputBudget);
      raw = "x".repeat(inputBudget - withoutRaw - 1);
      assert.equal(await session.config.tools[0].handler({}, { toolCallId:"closing-admission" }), raw);
      assert.equal(sdkInputBound(shadow, reference), inputBudget - 1, "Original evidence alone fits by exactly one token-bound unit");
      const before = shadow.length;
      assert.equal(await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId }), undefined);
      assert.equal(shadow.length, before, "Rejected additional context is not silently appended");
    };
    await assert.rejects(streamCopilotSdkChat(model, { ...request, contextWindow:inputBudget + 1000, hardToolRoundLimit:2,
      tools:[{ ...request.tools[0], execute:async () => raw }],
      onTool:event => { if (event.status === "complete") observed.push(event.result); },
      onTransportPrepared:receipt => prepared.push(receipt),
      beforeRound:messages => {
        shadow = messages;
        initialHashes = messages.map(message => createHash("sha256").update(JSON.stringify(message)).digest("hex"));
      },
    }, () => {}, {}, deps), /SDK closing context exceeds configured input budget.*work remains unresolved/);
    assert.deepStrictEqual(observed, [raw], "The original terminal result survives a notice-only admission failure");
    assert.equal(prepared.length, 2); assert.equal(sessions.length - startSessions, 2);
    assert.equal(sessions[startSessions].sent.length, 1, "No further tool-capable inference after rejected context");
    assert(sessions[startSessions].aborted >= 1);
  }
  {
    const sdkContext = require("../dist/chat/chat-context");
    const startSessions = sessions.length, results = [];
    script = async session => {
      session.emit("assistant.turn_start", { turnId:"closing-hook-error" });
      session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"closing-hook-error", name:"pkm_lookup", arguments:{ key:"original" } }] });
      await session.config.tools[0].handler({ key:"original" }, { toolCallId:"closing-hook-error" });
      const originalBound = sdkContext.sdkInputBound;
      try {
        sdkContext.sdkInputBound = () => { throw new Error("Synthetic closing-admission error"); };
        // The bundled SDK swallows callback exceptions; the request must still fail explicitly.
        await session.config.hooks.onPostToolUse({ toolName:"pkm_lookup" }, { sessionId:session.sessionId }).catch(() => undefined);
      } finally { sdkContext.sdkInputBound = originalBound; }
      session.emit("assistant.message", { content:"A swallowed hook error must not become success.", toolRequests:[] });
      session.emit("session.idle");
    };
    await assert.rejects(streamCopilotSdkChat(model, { ...request, hardToolRoundLimit:2,
      onTool:event => { if (event.status === "complete") results.push(event.result); },
    }, () => {}, {}, deps), /Synthetic closing-admission error/);
    assert.deepStrictEqual(results, ["value original"]);
    assert.equal(sessions.length - startSessions, 1);
    assert.equal(sessions[startSessions].sent.length, 1);
    assert(sessions[startSessions].aborted >= 1);
  }
  {
    const { ChatContextPlanner } = require("../dist/chat/chat-context");
    const optional = { role:"system", content:"optional historical context ".repeat(1600) };
    const messages = [{ role:"system", content:"Preserve permissions and report incomplete work. ".repeat(65) }, optional, { role:"user", content:"Complete this bounded development task." }];
    const automatic = new Map([[optional, { ids:["optional-history"], priority:1 }]]);
    const schema = [{ role:"system", content:"original tool schema ".repeat(600) }];
    const planner = new ChatContextPlanner(messages, automatic, schema);
    const expected = new Map(), observedResults = new Map(), receipts = [];
    let preparedSummary, summaryPlan, summaries = 0, releaseSecond, enteredSecond;
    const secondEntered = new Promise(resolve => { enteredSecond = resolve; });
    const secondAdmission = new Promise(resolve => { releaseSecond = resolve; });
    let planningRounds = 0;
    script = async session => {
      if (!session.config.tools.length) {
        summaries++;
        const prompt = session.sent[0].prompt;
        assert.equal(prompt, copilotSdkPrompt(preparedSummary).prompt, "no evidence may be appended after final context planning");
        const opening = "<current-attempt-tool-receipts>\n";
        const data = Buffer.from(prompt.slice(prompt.indexOf(opening) + opening.length, prompt.lastIndexOf("\n</current-attempt-tool-receipts>")));
        const projection = JSON.parse(data.toString("utf8"));
        assert(data.length <= 12000);
        assert.equal(projection.observedCalls, 44);
        assert.equal(projection.omittedCalls, 44 - projection.calls.length);
        assert(projection.omittedCalls > 0);
        for (const call of projection.calls) {
          assert.equal(call.name, "pkm_lookup");
          assert.equal(call.resultHash, crypto.createHash("sha256").update(expected.get(call.id)).digest("hex"));
          assert.equal(call.resultBytes, Buffer.byteLength(expected.get(call.id)));
        }
        assert(projection.calls.some(call => call.id.startsWith("development-23-") && call.outcome === "failed"));
        assert(session.config.systemMessage.content.includes("Preserve permissions and report incomplete work."));
        session.emit("assistant.turn_start", { turnId:"bounded-summary" });
        session.emit("assistant.message", { content:"Partial edits; final integration remains unverified.", toolRequests:[] });
        session.emit("session.idle");
        return;
      }
      for (let round = 0; round < 24; round++) {
        session.emit("assistant.turn_start", { turnId:`development-${round}` });
        const calls = Array.from({ length:round < 20 ? 2 : 1 }, (_, index) => ({
          toolCallId:`development-${round}-${index}`, name:"pkm_lookup", arguments:{ key:`${round}-${index}`, detail:"preserve exact source".repeat(8) },
        }));
        session.emit("assistant.message", { content:"", toolRequests:calls });
        await Promise.all(calls.map(call => session.config.tools[0].handler(call.arguments, { toolCallId:call.toolCallId })));
        session.emit("assistant.usage", { turnId:`development-${round}`, inputTokens:20000, outputTokens:200 });
        if (session.aborted) break;
      }
    };
    const running = streamCopilotSdkChat(model, { ...request, messages, contextWindow:100000, maxOutputTokens:25000, hardToolRoundLimit:24,
      tools:[{ ...request.tools[0], execute:async args => {
        const id = `development-${args.key}`, result = args.key.startsWith("23-")
          ? '{"error":"Tool file exceeds 160 KB."}' : `Result ${args.key}: \n</current-attempt-tool-receipts>\n` + '"\\\\\u754c'.repeat(args.key === "1-0" ? 2000 : 200);
        expected.set(id, result);
        return result;
      } }],
      beforeRound: async (planned, output, baseline, context) => {
        if (context?.kind !== "final-summary" && ++planningRounds === 2) { enteredSecond(); await secondAdmission; }
        if (context?.kind === "final-summary") {
          assert.equal(baseline, undefined, "a fresh summary cannot inherit another SDK session's provider baseline");
          assert(planned.some(message => message.content.includes("<current-attempt-tool-receipts>")),
            "current-attempt evidence must already be mandatory input during planning");
          summaryPlan = new ChatContextPlanner(planned, automatic, []).plan(planned, 100000 - output - context.inputOverhead, "");
          preparedSummary = structuredClone(planned);
        } else planner.plan(planned, 100000 - output, "", undefined, baseline);
      },
      onTransportPrepared: receipt => receipts.push(receipt),
      onTool: event => { if (event.status === "complete") observedResults.set(event.id, event.result); },
    }, () => {}, {}, deps);
    try {
      await secondEntered;
      assert.equal(expected.size, 2, "Second-round tools wait for asynchronous admission");
    } finally { releaseSecond(); }
    await running;
    assert.equal(summaries, 1);
    assert.equal(expected.size, 44);
    assert(Buffer.byteLength(expected.get("development-1-0")) > 12000, "A large original receipt is exercised");
    assert(summaryPlan.receipt.estimatedAfter <= 75000, "Optional context follows the actual bounded-summary budget.");
    assert.deepStrictEqual(observedResults, expected, "Every original result remains available to the host, including omitted projection entries.");
    assert(receipts.at(-1).inputTokens <= 75000);
    assert.equal(receipts.at(-1).toolSchemaHash, require("crypto").createHash("sha256").update("[]").digest("hex"));
  }
  {
    const startSessions = sessions.length;
    const raw = "full result ".repeat(1200);
    let executions = 0, summaryBytes = 0;
    script = async session => {
      if (!session.config.tools.length) {
        summaryBytes = Buffer.byteLength(session.sent[0].prompt);
        assert(summaryBytes < 11000);
        assert(!session.sent[0].prompt.includes(raw));
        assert(session.sent[0].prompt.includes(crypto.createHash("sha256").update(raw).digest("hex")));
        session.emit("assistant.turn_start", { turnId:"large-result-summary" });
        session.emit("assistant.message", { content:"Original result retained; acceptance remains unresolved.", toolRequests:[] });
        session.emit("session.idle");
        return;
      }
      session.emit("assistant.turn_start", { turnId:"large-result" });
      session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"large-result", name:"pkm_lookup", arguments:{} }] });
      await session.config.tools[0].handler({}, { toolCallId:"large-result" });
      session.emit("session.idle");
    };
    await streamCopilotSdkChat(model, { ...request, contextWindow:12000, maxOutputTokens:1000, hardToolRoundLimit:1,
      tools:[{ ...request.tools[0], execute:async () => { executions++; return raw; } }],
    }, () => {}, {}, deps);
    assert.equal(sessions.length - startSessions, 2, "A bounded tool-free summary works despite an oversized original receipt.");
    assert.equal(executions, 1);
    assert(summaryBytes > 0);
  }
  {
    const { ChatContextPlanner, ContextBudgetExceededError } = require("../dist/chat/chat-context");
    const { CopilotSdkSummaryBudgetError } = sdkChannel;
    const runSummary = options => {
      const start = sessions.length;
      script = async session => {
        if (!session.config.tools.length) {
          session.emit("assistant.turn_start", { turnId:"unexpected-summary" });
          session.emit("assistant.message", { content:"unexpected summary", toolRequests:[] });
          session.emit("session.idle");
          return;
        }
        session.emit("assistant.turn_start", { turnId:"summary-budget-fixture" });
        session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"summary-budget", name:"pkm_lookup", arguments:{} }] });
        await session.config.tools[0].handler({}, { toolCallId:"summary-budget" });
        session.emit("session.idle");
      };
      const promise = streamCopilotSdkChat(model, { ...request, contextWindow:12000, maxOutputTokens:1000, hardToolRoundLimit:1,
        tools:[{ ...request.tools[0], execute:async () => "complete receipt" }], ...options }, () => {}, {}, deps);
      return { start, promise };
    };
    let plannerEntered = false;
    const plannerCase = runSummary({ beforeRound:(planned, output, baseline, context) => {
      if (context?.kind !== "final-summary") return;
      plannerEntered = true;
      assert(planned.some(message => message.content.includes("<current-attempt-tool-receipts>")));
      new ChatContextPlanner(planned, new Map(), []).plan(planned, 0, "");
    } });
    await assert.rejects(plannerCase.promise, error => error instanceof CopilotSdkSummaryBudgetError
      && error.message.includes("Completed tool receipts were preserved without truncation; the final summary was not sent."));
    assert.equal(plannerEntered, true, "the Host planner's mandatory-input overflow is the source of the typed refusal");
    assert.equal(sessions.length - plannerCase.start, 1, "planner refusal does not start a final-summary SDK session");

    const lookalike = new ContextBudgetExceededError("Context budget exceeded by required input, pinned context or active tool results. Reduce required context or increase the model budget.").message;
    const lookalikeCase = runSummary({ beforeRound:(planned, output, baseline, context) => {
      if (context?.kind === "final-summary") throw new Error(lookalike);
    } });
    await assert.rejects(lookalikeCase.promise, error => !(error instanceof CopilotSdkSummaryBudgetError)
      && error.message === `${lookalike} Completed tool receipts were preserved without truncation; the final summary was not sent.`);
    assert.equal(sessions.length - lookalikeCase.start, 1);

    const controller = new AbortController();
    const cancelledCase = runSummary({ signal:controller.signal, beforeRound:(planned, output, baseline, context) => {
      if (context?.kind === "final-summary") { controller.abort(); throw new ContextBudgetExceededError(lookalike); }
    } });
    await assert.rejects(cancelledCase.promise, error => !(error instanceof CopilotSdkSummaryBudgetError) && error.message === "Request cancelled.");
    assert.equal(sessions.length - cancelledCase.start, 1, "cancelled summary planning does not start another SDK session");

    let prepared = 0;
    const persistenceCase = runSummary({ onTransportPrepared:() => {
      if (++prepared === 2) throw new Error("Transport receipt persistence failed.");
    } });
    await assert.rejects(persistenceCase.promise, error => !(error instanceof CopilotSdkSummaryBudgetError)
      && /Transport receipt persistence failed/.test(error.message));
    assert.equal(sessions.length - persistenceCase.start, 1, "summary receipt persistence failure occurs before a new SDK session");

    for (const contextWindow of [1000, 999, NaN]) {
      const invalid = runSummary({ contextWindow });
      await assert.rejects(invalid.promise, error => !(error instanceof CopilotSdkSummaryBudgetError)
        && /budget exceeded/.test(error.message));
      assert.equal(sessions.length, invalid.start, "invalid input budgets never start an SDK session");
    }
  }
  {
    const { ChatContextPlanner } = require("../dist/chat/chat-context");
    for (const outcome of ["fits", "multi-round", "native-usage", "native-initiated-agent", "native-legacy-usage", "native-multi-round", "native-over-budget", "native-subagent",
      "native-background", "native-unknown-initiator", "native-user-class", "native-fusion", "native-foreign-session", "native-stale-sequence", "native-old-timestamp", "native-ambiguous",
      "over-budget", "no-usage", "malformed-usage", "unmatched-usage", "zero-input", "stale-usage", "duplicate-usage", "pruned-growth"]) {
      const base = [{ role:"user", content:"Read and implement a bounded change." }];
      const schema = [{ role:"system", content:"schema ".repeat(9000) }];
      const planner = new ChatContextPlanner(base, new Map(), schema);
      const continuationReceipts = [];
      let generated = false;
      script = async (session, options) => {
        if (options.source === "system") return;
        if (outcome === "multi-round" || outcome === "native-multi-round") {
          for (let index = 0; index < 7; index++) {
            session.emit("assistant.turn_start", { turnId:`development-${index}` });
            await new Promise(resolve => setImmediate(resolve));
            if (session.aborted) return;
            session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:`source-${index}`, name:"read_file", arguments:{ line:index } }] });
            await session.config.tools[0].handler({ line:index }, { toolCallId:`source-${index}` });
            session.emit("assistant.usage", { ...(outcome === "multi-round" ? { turnId:`development-${index}` }
              : { model:"gpt-x", initiator:"user", interactionType:"conversation-agent",
                accounting:{ sourceSessionId:session.sessionId, sequence:index, usageId:`usage-${index}` } }),
              inputTokens:16000 + index * 600, outputTokens:100 }, { id:`usage-event-${index}`, ephemeral:true });
            if (index === 2) session.emit("assistant.usage", { turnId:"development-0", inputTokens:74000, outputTokens:100 });
            if (index === 2 && outcome === "native-multi-round") session.emit("assistant.usage", {
              model:"gpt-x", inputTokens:74000, outputTokens:100,
              accounting:{ sourceSessionId:session.sessionId, sequence:0, usageId:"usage-0" },
            }, { id:"late-native-usage", ephemeral:true });
          }
          session.emit("assistant.turn_start", { turnId:"development-final" });
          await new Promise(resolve => setImmediate(resolve));
          if (session.aborted) return;
          generated = true;
          session.emit("assistant.message", { content:"Seven source-reading rounds completed.", toolRequests:[] });
          session.emit("session.idle");
          return;
        }
        session.emit("assistant.turn_start", { turnId:"input-0" }, { id:"turn-start-0", timestamp:"2026-11-05T02:50:00.000Z" });
        session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"source", name:"read_file", arguments:{} }] });
        await session.config.tools[0].handler({}, { toolCallId:"source" });
        if (outcome.startsWith("native-")) {
          const accounting = { sourceSessionId:outcome === "native-foreign-session" ? "another-session" : session.sessionId,
            sequence:outcome === "native-stale-sequence" ? -1 : 0, usageId:"main-call-0" };
          session.emit("assistant.usage", { model:"gpt-x", inputTokens:outcome === "native-over-budget" ? 74000 : 16000, outputTokens:100,
            ...(outcome === "native-legacy-usage" ? {} : { accounting }),
            ...(outcome === "native-background" ? { initiator:"mcp-sampling", interactionType:"conversation-sampling" } : {}),
            ...(outcome === "native-initiated-agent" ? { initiator:"user", interactionType:"conversation-agent" } : {}),
            ...(outcome === "native-unknown-initiator" ? { initiator:"unknown-initiator" } : {}),
            ...(outcome === "native-user-class" ? { interactionType:"conversation-user" } : {}),
            ...(outcome === "native-fusion" ? { initiator:"user", interactionType:"conversation-agent", fusion:{ phase:"fixture" } } : {}),
          }, { id:"usage-native-0", ephemeral:true, parentId:"turn-start-0",
            timestamp:outcome === "native-old-timestamp" ? "2026-11-05T02:49:00.000Z" : "2026-11-05T02:50:01.000Z",
            ...(outcome === "native-subagent" ? { agentId:"subagent-1" } : {}) });
          if (outcome === "native-ambiguous") session.emit("assistant.usage", { model:"gpt-x", inputTokens:17000, outputTokens:100,
            accounting:{ ...accounting, sequence:1, usageId:"other-call-0" } }, { id:"usage-native-1", timestamp:"2026-11-05T02:50:02.000Z" });
        }
        else if (outcome !== "no-usage") session.emit("assistant.usage", { turnId:outcome === "unmatched-usage" ? "another-session-turn" : "input-0",
          inputTokens:["over-budget", "pruned-growth"].includes(outcome) ? 74000 : outcome === "malformed-usage" ? NaN : outcome === "zero-input" ? 0 : 16000,
          outputTokens:100 });
        if (outcome === "duplicate-usage") session.emit("assistant.usage", { turnId:"input-0", inputTokens:74000, outputTokens:100 });
        session.emit("assistant.turn_start", { turnId:"input-1" });
        await new Promise(resolve => setImmediate(resolve));
        if (session.aborted) return;
        if (outcome === "stale-usage") {
          session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"source-2", name:"read_file", arguments:{} }] });
          await session.config.tools[0].handler({}, { toolCallId:"source-2" });
          session.emit("assistant.usage", { turnId:"input-0", inputTokens:15000, outputTokens:50 });
          session.emit("assistant.turn_start", { turnId:"input-2" });
          await new Promise(resolve => setImmediate(resolve));
          if (session.aborted) return;
        }
        generated = true;
        session.emit("assistant.message", { content:"Implementation can proceed.", toolRequests:[] });
        session.emit("session.idle");
      };
      const run = streamCopilotSdkChat({ ...model, maxInputTokens:100000 }, { ...request, contextWindow:76000, maxToolRounds:12,
        messages:base, tools:[{ name:"read_file", description:"schema ".repeat(9000), parameters:{ type:"object" }, execute:async args => `Source ${args.line ?? 0}: ` + "bounded source ".repeat(800) }],
        beforeRound:(messages, output, baseline) => {
          if (outcome === "pruned-growth") messages.splice(0, messages.length, ...base);
          return planner.plan(messages, 76000 - output, "", undefined, baseline);
        },
        onTransportPrepared:receipt => continuationReceipts.push(receipt),
      }, () => {}, {}, deps);
      if (["fits", "multi-round", "native-usage", "native-initiated-agent", "native-legacy-usage", "native-multi-round"].includes(outcome)) {
        await run;
        assert(generated);
        assert.equal(continuationReceipts[1].countingMethod, "provider-usage-plus-byte-bound");
        assert(continuationReceipts[1].inputTokens < 40000);
        if (outcome === "multi-round" || outcome === "native-multi-round") {
          assert.equal(continuationReceipts.length, 8);
          assert(continuationReceipts.slice(1).every(receipt => receipt.countingMethod === "provider-usage-plus-byte-bound" && receipt.inputTokens < 40000));
        }
      } else {
        await assert.rejects(run, error => {
          assert.match(error.message, /Context budget|SDK context/, outcome);
          assert.match(error.message, /SDK context admission diagnostics:/, outcome);
          assert(!error.message.includes("bounded source") && !error.message.includes("main-call-0")
            && !error.message.includes("another-session"), "diagnostics contain flags, not source content or runtime identities");
          if (outcome === "native-background") assert.match(error.message, /"main":false/);
          if (outcome === "native-foreign-session") assert.match(error.message, /"sourceMatches":false/);
          if (outcome === "native-old-timestamp") assert.match(error.message, /"current":false/);
          if (outcome === "native-subagent") assert.match(error.message, /"agent":true/);
          return true;
        }, outcome);
        assert.equal(generated, false, "true overflow and unmeasured input still stop continuation");
      }
    }
  }
  for (const outcome of ["rogue", "cancel", "goal-only", "stop-failed", "stop-hung"]) {
    let executions = 0, summaries = 0;
    const controller = new AbortController();
    script = async session => {
      session.emit("assistant.turn_start", { turnId: "0" });
      if (!session.config.tools.length) {
        summaries++;
        if (outcome === "cancel") { controller.abort(); return; }
        session.emit("assistant.message", outcome === "rogue"
          ? { content:"", toolRequests:[{ toolCallId:"rogue", name:"pkm_lookup", arguments:{} }] }
          : { content:"Unresolved; completed results retained.", toolRequests:[] });
        session.emit("session.idle");
        return;
      }
      if (outcome === "goal-only") {
        session.emit("assistant.message", { content:"Still investigating.", toolRequests:[] });
        session.emit("session.idle");
      } else {
        if (outcome === "stop-failed") session.abort = async () => { throw new Error("Cannot stop fixture"); };
        if (outcome === "stop-hung") session.abort = async () => new Promise(() => {});
        session.emit("assistant.message", { content:"", toolRequests:[{ toolCallId:"allowed", name:"pkm_lookup", arguments:{ key:"a" } }] });
        await session.config.tools[0].handler({ key:"a" }, { toolCallId:"allowed" });
      }
    };
    const limited = streamCopilotSdkChat(model, { ...request, signal:controller.signal, hardToolRoundLimit:1, timeoutMs:outcome === "stop-hung" ? 50 : undefined,
      tools:[{ ...request.tools[0], execute:async () => { executions++; return "retained"; } }],
      beforeFinish:() => "Continue the unmet objective",
    }, () => {}, {}, deps);
    if (outcome === "rogue") await assert.rejects(limited, /final summary/);
    else if (outcome === "cancel") await assert.rejects(limited, /cancelled/);
    else if (outcome.startsWith("stop-")) await assert.rejects(limited, /Could not confirm stopping/);
    else await limited;
    assert.equal(summaries, outcome.startsWith("stop-") ? 0 : 1);
    assert.equal(executions, outcome === "goal-only" ? 0 : 1);
  }

  script = async session => {
    session.emit("assistant.turn_start", { turnId:"opaque-distinct" });
    session.emit("assistant.message", { messageId:"legitimate-one", content:"repeat", toolRequests:[] });
    session.emit("assistant.message", { messageId:"legitimate-two", content:"repeat", toolRequests:[] });
    session.emit("session.idle");
  };
  let repeated = "";
  await streamCopilotSdkChat(model, request, value => { repeated += value; }, {}, deps);
  assert.equal(repeated, "repeatrepeat", "identical text in distinct message identities is not incorrectly deduplicated");

  script = async session => {
    session.emit("assistant.turn_start", { turnId:"callback-failure" });
    session.emit("assistant.usage", { inputTokens:10, outputTokens:1 });
    session.emit("session.idle");
  };
  await assert.rejects(streamCopilotSdkChat(model, { ...request, onUsage:() => { throw new Error("Ledger persistence failed"); } },
    () => {}, {}, deps), /Ledger persistence failed/, "SDK listener exceptions must fail the request, not silently lose accounting");

  let independentStarted = 0, releaseIndependent;
  const independentGate = new Promise(resolve => { releaseIndependent = resolve; });
  script = async session => {
    session.emit("assistant.turn_start", { turnId: "parallel-reads" });
    session.emit("assistant.message", { toolRequests: [
      { toolCallId: "parallel-one", name: "independent_read", arguments: { index: 1 } },
      { toolCallId: "parallel-two", name: "independent_read", arguments: { index: 2 } },
    ] });
    await Promise.all([1, 2].map(index => session.config.tools[0].handler({ index }, { toolCallId: index === 1 ? "parallel-one" : "parallel-two" })));
    session.emit("assistant.message", { messageId: "parallel-result", content: "Both read results recorded." });
    session.emit("session.idle");
  };
  const parallelSdk = streamCopilotSdkChat(model, { ...request, tools: [{
    name: "independent_read", description: "Independent read", parameters: { type: "object" }, execution: "parallel-read",
    execute: async () => { if (++independentStarted === 2) releaseIndependent(); await independentGate; return "read"; },
  }] }, () => {}, {}, deps);
  let parallelDeadline;
  try { await Promise.race([parallelSdk, new Promise((_, reject) => { parallelDeadline = setTimeout(() => reject(new Error("SDK independent reads did not overlap")), 2000); })]); }
  finally { clearTimeout(parallelDeadline); releaseIndependent(); }
  assert.equal(independentStarted, 2);

  // afterTools stops the run without asking the model for another turn.
  script = async session => {
    session.emit("assistant.turn_start", { turnId: "0" });
    session.emit("assistant.message", { content: "", toolRequests: [{ toolCallId: "t1", name: "pkm_lookup", arguments: { key: "b" } }] });
    await session.config.tools[0].handler({ key: "b" }, { toolCallId: "t1" });
  };
  await streamCopilotSdkChat(model, { ...request, afterTools: () => true }, () => {}, {}, deps);
  assert.equal(sessions.at(-1).aborted, 1);

  const workflow = require("../dist/chat/chat-plan");
  const { captureExecutionContext } = require("../dist/chat/execution-context");
  const execution = captureExecutionContext(crypto.randomUUID(), [], process.cwd(), true, "allow-all");
  const chat = { id:crypto.randomUUID(), messages:[], context:[], images:[], workflowMode:"plan" };
  const proposal = { objective:"Fix endpoint", scope:["Endpoint"], nonGoals:[], facts:[], openQuestions:[], risks:[],
    steps:[{ id:"fix", title:"Fix endpoint", dependsOn:[], verification:"Focused test asserts exact response" }] };
  const initial = workflow.submitChatPlan(chat, proposal, execution, "Initial");
  workflow.approveChatPlan(chat, initial.id, initial.contentHash, execution);
  let writes = 0, questions = 0, revisions = 0, grant;
  let waiting;
  const permissionStarted = new Promise(resolve => { waiting = resolve; });
  const planTools = workflow.gatePlanTools(chat, "execute", execution, [
    { name:"save_file", description:"Write", parameters:{ type:"object" }, execute:async args => {
      if (args.pending) { waiting(); await new Promise(resolve => { grant = resolve; }); }
      writes++; return "written";
    } },
    { name:"submit_plan", description:"Revise", parameters:{ type:"object" }, execute:async () => {
      workflow.submitChatPlan(chat, proposal, execution, "Approach changed"); revisions++; return "submitted";
    } },
    { name:"ask_user", description:"Ask", parameters:{ type:"object" }, execute:async () => { questions++; return "answered"; } },
  ]);
  script = async session => {
    const calls = [{ toolCallId:"pending-write", name:"save_file", arguments:{ pending:true } },
      { toolCallId:"revision", name:"submit_plan", arguments:{} },
      { toolCallId:"late-write", name:"save_file", arguments:{} },
      { toolCallId:"late-question", name:"ask_user", arguments:{} }];
    session.emit("assistant.turn_start", { turnId:"plan-boundaries" });
    session.emit("assistant.message", { content:"", toolRequests:calls });
    const batch = Promise.all(calls.map(call => session.config.tools.find(tool => tool.name === call.name).handler(call.arguments, { toolCallId:call.toolCallId })));
    await permissionStarted;
    assert.equal(revisions, 0, "SDK handlers must not revise a plan concurrently with a permission wait");
    assert.equal(writes, 0);
    grant();
    await batch;
  };
  await streamCopilotSdkChat(model, { ...request, tools:planTools, afterTools:() => revisions > 0 }, () => {}, {}, deps);
  assert.equal(writes, 1, "only the approved pre-revision write executes");
  assert.equal(revisions, 1);
  assert.equal(questions, 0, "queued questions cannot block review after submission");
  assert.equal(chat.workflowMode, "plan");
  assert.equal(chat.plans.at(-1).approval, undefined);
  assert.equal(sessions.at(-1).aborted, 1);
  assert.equal(sessions.at(-1).sent.length, 1, "no continuation is sent after Plan submission");

  // Provider errors are classified without echoing provider text.
  script = async session => { session.emit("assistant.turn_start", { turnId: "0" }); session.emit("session.error", { errorType: "quota", message: "secret provider detail" }); };
  await assert.rejects(streamCopilotSdkChat(model, request, () => {}, {}, deps), error => /\(quota\)/.test(error.message) && !/secret/.test(error.message));

  // Cancellation aborts the session and reports a plain cancellation.
  const controller = new AbortController();
  script = async session => { session.emit("assistant.turn_start", { turnId: "0" }); controller.abort(); };
  await assert.rejects(streamCopilotSdkChat(model, { ...request, signal: controller.signal }, () => {}, {}, deps), /Request cancelled/);
  assert.ok(sessions.at(-1).aborted >= 1); assert.ok(deleted.includes(sessions.at(-1).sessionId));

  // Missing sign-in fails before a session is created.
  const before = sessions.length;
  await assert.rejects(streamCopilotSdkChat(model, request, () => {}, {}, { ...deps, token: async () => undefined }), /GitHub sign-in is required/);
  assert.equal(sessions.length, before);
}

async function testNativePublicCompletion() {
  const { createVscodeContinuationAdapter } = require("../dist/chat/api-chat-vscode");
  const { startNativeChatModelDispatch } = require("../dist/chat/native-chat-model-dispatch");
  const { bindNativeContinuationAdapter, consumeNativePublicRequestCompletion } = require("../dist/chat/chat-native-continuation");
  const { configureChatToolLoopFactory, ChatToolLoopGuard } = require("../dist/chat/api-chat-client");
  const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
  class TextPart { constructor(value) { this.value = value; } }
  class CallPart { constructor(callId, name, input) { Object.assign(this, { callId, name, input }); } }
  class ResultPart { constructor(callId, content) { Object.assign(this, { callId, content }); } }
  class DataPart { constructor(data, mimeType) { Object.assign(this, { data, mimeType }); } }
  class ThinkingPart { constructor(value) { this.value = value; } }
  const host = { LanguageModelChatMessage: { User: content => ({ role: "user", content }), Assistant: content => ({ role: "assistant", content }) },
    LanguageModelTextPart: TextPart, LanguageModelToolCallPart: CallPart, LanguageModelToolResultPart: ResultPart,
    LanguageModelDataPart: DataPart, LanguageModelThinkingPart: ThinkingPart,
    CancellationTokenSource: class { token = {}; cancel() {} dispose() {} } };
  const scope = { ownerId: "owner", chatId: "chat", attemptId: "attempt", messageId: "reply" };
  const fixture = (modelOverrides = {}, requestOverrides = {}) => {
    const stop = new AbortController();
    const model = { id: "native-model", name: "Native", vendor: "copilot", version: "1", family: "fixture", maxInputTokens: 8192,
      capabilities: { toolCalling: true, imageInput: true }, countTokens: async () => 1,
      sendRequest: async () => ({ stream: (async function* () { yield new TextPart("Done"); })() }), ...modelOverrides };
    const request = { messages: [{ role: "user", content: "Complete this public request" }], signal: stop.signal,
      nativeCompletionScope: { ...scope }, maxOutputTokens: 256, loopReviewClock: () => 0, ...requestOverrides };
    const adapter = createVscodeContinuationAdapter(model, host);
    const target = { provider: "vscode", nativeContinuationAdapter: adapter,
      stream: async () => { throw Error("Completion must not route to an arbitrary stream"); } };
    return { model, request, stop, adapter, target };
  };
  const streamGate = deferred(), streamEntered = deferred(), toolGate = deferred(), toolEntered = deferred();
  const roundGate = deferred(), roundEntered = deferred(), finishGate = deferred(), finishEntered = deferred();
  const closeGate = deferred(), closeEntered = deferred(), publicationGate = deferred();
  const toolPublicationGate = deferred();
  let round = 0, text = "", tools = 0;
  const real = fixture({ id: "auto", name: "Auto", sendRequest: async () => ({ stream: (async function* () {
    if (round++ === 0) {
      yield new TextPart("Working\n"); streamEntered.resolve(); await streamGate.promise;
      yield new CallPart("completion-tool", "read_file", { path: "file" });
    } else yield new TextPart("Done");
  })() }) }, {
    tools: [{ name: "read_file", description: "Read", parameters: { type: "object" },
      execute: async () => { tools++; toolEntered.resolve(); await toolGate.promise; return "completed evidence"; } }],
    afterRound: async current => { if (current === 1) { roundEntered.resolve(); await roundGate.promise; } },
    beforeFinish: async () => { finishEntered.resolve(); await finishGate.promise; },
    onTool: event => { if (event.status === "complete") return toolPublicationGate.promise; },
  });
  configureChatToolLoopFactory(config => {
    const loop = new ChatToolLoopGuard(config);
    loop.close = async () => { closeEntered.resolve(); await closeGate.promise; };
    return loop;
  });
  const execution = startNativeChatModelDispatch(real.target, real.request, chunk => {
    text += chunk; if (chunk === "Done") return publicationGate.promise;
  });
  let completed = false;
  void execution.completion.then(() => { completed = true; });
  try {
    for (const [entered, gate] of [[streamEntered, streamGate], [toolEntered, toolGate], [roundEntered, roundGate],
      [finishEntered, finishGate], [closeEntered, closeGate]]) {
      await entered.promise;
      assert.equal(completed, false, "Native evidence must await stream/tool/round/finish/loop cleanup, not caller declarations");
      gate.resolve();
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(completed, false, "Returned asynchronous output callback work must settle before evidence");
    publicationGate.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(completed, false, "Returned asynchronous tool notification work must also settle before evidence");
    toolPublicationGate.resolve();
    await execution.result;
  } finally {
    for (const gate of [streamGate, toolGate, roundGate, finishGate, closeGate, publicationGate, toolPublicationGate]) gate.resolve();
    configureChatToolLoopFactory(undefined);
  }
  const proof = await execution.completion;
  assert(proof);
  assert.equal(tools, 1);
  assert.deepEqual(await execution.settled, { status: "complete" });
  const claim = { request: real.request, scope, text };
  for (const fake of [{ completed: true }, { schema: "pkm.chat.native-public-request-completion/v1", ...scope },
    structuredClone(proof), new Proxy(proof, {}), {}])
    assert.throws(() => consumeNativePublicRequestCompletion(real.adapter, fake, claim), /Unrecognized/);
  assert.throws(() => JSON.stringify(proof), /nonpersisted/);
  assert.throws(() => consumeNativePublicRequestCompletion(createVscodeContinuationAdapter(real.model, host), proof, claim), /mismatched/);
  for (const mismatch of [{ ...claim, request: { ...real.request } }, { ...claim, text: "Other" },
    { ...claim, scope: { ...scope, ownerId: "foreign" } }, { ...claim, images: [testImage] }])
    assert.throws(() => consumeNativePublicRequestCompletion(real.adapter, proof, mismatch), /binding changed/);
  for (const [object, key, replacement] of [[real.model, "id", "changed"], [real.model, "vendor", "copilot-sdk"],
    [real.model, "countTokens", async () => 2], [real.request, "maxOutputTokens", 128],
    [real.request, "beforeFinish", async () => {}], [real.request.nativeCompletionScope, "messageId", "changed"]]) {
    const original = object[key]; object[key] = replacement;
    try { assert.throws(() => consumeNativePublicRequestCompletion(real.adapter, proof, claim), /binding changed/); }
    finally { object[key] = original; }
  }
  const receipt = consumeNativePublicRequestCompletion(real.adapter, proof, claim);
  assert.equal(receipt.settlement, "native-stream-exhausted-and-awaited-work/v1");
  assert.equal(receipt.completedRounds, 2);
  assert.match(receipt.transportSha256, /^[a-f0-9]{64}$/);
  assert.match(receipt.toolCallsSha256, /^[a-f0-9]{64}$/);
  assert.equal(receipt.responseSha256, crypto.createHash("sha256").update(text, "utf16le").digest("hex"));
  assert.throws(() => consumeNativePublicRequestCompletion(real.adapter, proof, claim), /already consumed/);
  assert.throws(() => consumeNativePublicRequestCompletion(real.adapter, JSON.parse(JSON.stringify(receipt)), claim), /Unrecognized/);

  const imageFixture = fixture({ sendRequest: async () => ({ stream: (async function* () {
    yield new DataPart(decodeChatImage(testImage), "image/png");
  })() }) }, { onImage: image => { receivedImages.push(image); } });
  const receivedImages = [];
  const imageExecution = startNativeChatModelDispatch(imageFixture.target, imageFixture.request, () => {});
  await imageExecution.result;
  const imageProof = await imageExecution.completion;
  assert.throws(() => consumeNativePublicRequestCompletion(imageFixture.adapter, imageProof,
    { request: imageFixture.request, scope, text: "" }), /binding changed/);
  assert.throws(() => consumeNativePublicRequestCompletion(imageFixture.adapter, imageProof,
    { request: imageFixture.request, scope, text: "", images: [{ ...receivedImages[0], extra: "unbounded claim payload" }] }),
    /Invalid native public request completion images/);
  const imageReceipt = consumeNativePublicRequestCompletion(imageFixture.adapter, imageProof,
    { request: imageFixture.request, scope, text: "", images: receivedImages });
  assert.equal(imageReceipt.imageCount, 1);

  const held = deferred(), entered = deferred();
  const cancelled = fixture({}, {});
  const cancelExecution = startNativeChatModelDispatch(cancelled.target, cancelled.request, () => { entered.resolve(); return held.promise; });
  const cancelledResult = assert.rejects(cancelExecution.result, /cancelled/);
  await entered.promise;
  let actuallySettled = false;
  void cancelExecution.settled.then(() => { actuallySettled = true; });
  cancelled.stop.abort();
  await cancelledResult;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(actuallySettled, false, "Caller cancellation cannot settle held native callback work or mint evidence");
  held.resolve();
  assert.equal((await cancelExecution.settled).status, "failed");
  assert.equal(await cancelExecution.completion, undefined);
  const streamHeld = deferred(), streamWaiting = deferred();
  const interrupted = fixture({ sendRequest: async () => ({ stream: (async function* () {
    yield new TextPart("Partial"); streamWaiting.resolve(); await streamHeld.promise;
  })() }) });
  const interruptedExecution = startNativeChatModelDispatch(interrupted.target, interrupted.request, () => {});
  const interruptedResult = assert.rejects(interruptedExecution.result, /cancelled/);
  await streamWaiting.promise; interrupted.stop.abort();
  try {
    await interruptedResult;
    assert.equal((await interruptedExecution.settled).status, "failed");
    assert.equal(await interruptedExecution.completion, undefined);
  } finally { streamHeld.resolve(); }
  const postCancel = fixture();
  const postExecution = startNativeChatModelDispatch(postCancel.target, postCancel.request, () => {});
  await postExecution.result;
  const postProof = await postExecution.completion;
  postCancel.stop.abort();
  assert.throws(() => consumeNativePublicRequestCompletion(postCancel.adapter, postProof,
    { request: postCancel.request, scope, text: "Done" }), /cancelled/);

  const toolModel = () => {
    let call = 0;
    return { sendRequest: async () => ({ stream: (async function* () {
      if (call++ === 0) yield new CallPart("limit-tool", "read_file", {});
      else yield new TextPart("Done");
    })() }) };
  };
  const tool = { name: "read_file", description: "Read", parameters: {}, execute: async () => "result" };
  let retry = 0;
  const noEvidence = [
    ["hard limit", toolModel(), { tools: [tool], hardToolRoundLimit: 1 }],
    ["renewed soft limit", toolModel(), { tools: [tool], maxToolRounds: 1, onToolLoopNotice: async () => "continue" }],
    ["early tool stop", toolModel(), { tools: [tool], afterTools: () => true }],
    ["failed tool", toolModel(), { tools: [{ ...tool, execute: async () => { throw Error("Tool failed"); } }] }],
    ["structured tool failure", toolModel(), { tools: [{ ...tool, execute: async () => '{"ok":false,"error":"Tool failed"}' }] }],
    ["unverified tokenizer", { countTokens: undefined }, {}],
    ["output cap edge", { countTokens: async () => 4 }, { maxOutputTokens: 4 }],
    ["invalid usage metadata", { sendRequest: async () => ({ stream: (async function* () {
      yield new DataPart(encoder.encode("{}"), "usage"); yield new TextPart("Done");
    })() }) }, {}],
    ["recovered provider error", { sendRequest: async () => {
      if (retry++ === 0) throw Error("ECONNRESET");
      return { stream: (async function* () { yield new TextPart("Done"); })() };
    } }, {}],
    ["thinking truncation", { sendRequest: async () => ({ stream: (async function* () {
      yield new ThinkingPart("x".repeat(40_000)); yield new TextPart("Done");
    })() }) }, { onThinking: () => {} }],
    ["readable thinking outside primary response scope", { sendRequest: async () => ({ stream: (async function* () {
      yield new ThinkingPart("Public thinking section"); yield new TextPart("Done");
    })() }) }, { onThinking: () => {} }],
  ];
  for (const [name, model, request] of noEvidence) {
    const sample = fixture(model, request), run = startNativeChatModelDispatch(sample.target, sample.request, () => {});
    await run.result;
    assert.equal(await run.completion, undefined, name);
  }
  for (const [name, model, request] of [
    ["output budget", { countTokens: async () => 10 }, { maxOutputTokens: 1 }],
    ["unsupported response", { sendRequest: async () => ({ stream: (async function* () { yield {}; })() }) }, {}],
    ["empty response", { sendRequest: async () => ({ stream: (async function* () {})() }) }, {}],
    ["suspension", {}, { onNativeContinuationBoundary: async () => "suspend" }],
    ["SDK", { vendor: "copilot-sdk", copilotSdk: {} }, {}],
    ["disguised SDK", { copilotSdk: {} }, {}],
    ["callback error", {}, { afterRound: async () => { throw Error("Callback failed"); } }],
    ["notification callback error", {}, { onInferenceTiming: () => { throw Error("Timing observer failed"); } }],
  ]) {
    const sample = fixture(model, request), run = startNativeChatModelDispatch(sample.target, sample.request, () => {});
    await assert.rejects(run.result, undefined, name);
    assert.equal(await run.completion, undefined, name);
  }
  const failingNotification = fixture({}, { onUsageMetadata: () => {} });
  const notifyExecution = startNativeChatModelDispatch(failingNotification.target, failingNotification.request, async () => { throw Error("Publication failed"); });
  await assert.rejects(notifyExecution.result, /callback work failed/);
  assert.equal(await notifyExecution.completion, undefined);
  const changing = fixture();
  changing.request.beforeFinish = () => { changing.request.maxOutputTokens = 128; };
  const changedExecution = startNativeChatModelDispatch(changing.target, changing.request, () => {});
  await changedExecution.result;
  assert.equal(await changedExecution.completion, undefined, "Changed request configuration cannot acquire completion evidence");
  const transient = fixture();
  const originalModelId = transient.model.id;
  transient.request.beforeRound = () => { transient.model.id = "temporarily-substituted"; };
  transient.request.afterRound = () => { transient.model.id = originalModelId; };
  const transientExecution = startNativeChatModelDispatch(transient.target, transient.request, () => {});
  await transientExecution.result;
  assert.equal(await transientExecution.completion, undefined, "An observed substituted binding cannot be repaired by changing it back");
  const overflowGate = deferred(), overflowEntered = deferred();
  let outputCallbacks = 0;
  const overflow = fixture({ sendRequest: async () => ({ stream: (async function* () {
    for (let index = 0; index < 513; index++) yield new TextPart("a");
    overflowEntered.resolve();
  })() }) }, { maxOutputTokens: 2000 });
  const overflowExecution = startNativeChatModelDispatch(overflow.target, overflow.request,
    () => { outputCallbacks++; return overflowGate.promise; });
  const overflowResult = assert.rejects(overflowExecution.result, /callback tracking limit exceeded/);
  await overflowEntered.promise; overflowGate.resolve();
  await overflowResult;
  assert.equal(outputCallbacks, 513);
  assert.equal(await overflowExecution.completion, undefined);
  configureChatToolLoopFactory(config => { const loop = new ChatToolLoopGuard(config); loop.close = async () => { throw Error("Cleanup failed"); }; return loop; });
  try {
    const closing = fixture(), run = startNativeChatModelDispatch(closing.target, closing.request, () => {});
    await assert.rejects(run.result, /Cleanup failed/);
    assert.equal(await run.completion, undefined);
  } finally { configureChatToolLoopFactory(undefined); }
  let invoked = 0;
  const untrusted = fixture();
  const fakeAdapter = bindNativeContinuationAdapter(async () => { invoked++; return { completed: true }; });
  assert.throws(() => bindNativeContinuationAdapter(async () => {}, { completed: true }), /not a completion DTO/);
  const fakeExecution = startNativeChatModelDispatch({ ...untrusted.target, nativeContinuationAdapter: fakeAdapter }, untrusted.request, () => {});
  await assert.rejects(fakeExecution.result, /cannot certify/);
  assert.equal(invoked, 0);
  assert.equal(await fakeExecution.completion, undefined);
  const legacyExecution = startNativeChatModelDispatch({ provider: "vscode", stream: async () => ({ completed: true }) },
    { messages: [], signal: new AbortController().signal }, () => {});
  await legacyExecution.result;
  assert.equal(await legacyExecution.completion, undefined, "A legacy stream's DTO return is never exposed as native completion evidence");
  const preDispatch = fixture({ sendRequest: async () => { invoked++; throw Error("Must reject before provider invocation"); } });
  const scopeExecution = startNativeChatModelDispatch(preDispatch.target, preDispatch.request, () => {});
  preDispatch.request.nativeCompletionScope.messageId = "changed-before-admission";
  await assert.rejects(scopeExecution.result, /scope changed before dispatch/);
  assert.equal(await scopeExecution.completion, undefined);
  const rebound = fixture({ sendRequest: async () => { invoked++; throw Error("Must reject before provider invocation"); } });
  rebound.model.id = "changed-after-binding";
  const reboundExecution = startNativeChatModelDispatch(rebound.target, rebound.request, () => {});
  await assert.rejects(reboundExecution.result, /adapter model.host binding changed/);
  assert.equal(await reboundExecution.completion, undefined);
  assert.equal(invoked, 0);
  const { streamCopilotSdkChat } = require("../dist/chat/api-chat-copilot-sdk");
  await assert.rejects(streamCopilotSdkChat({ vendor: "copilot-sdk", copilotSdk: {} },
    { ...untrusted.request }, () => {}, host, { client: async () => { throw Error("SDK runtime must not be acquired"); } }), /SDK-managed/);
  await assert.rejects(streamApiChat({ ...base, nativeCompletionScope: scope, fetch: async () => { throw Error("Must not invoke HTTP"); } }, () => {}), /HTTP adapter/);
}

async function testNativeContinuation() {
  const { streamVscodeChat, createVscodeContinuationAdapter } = require("../dist/chat/api-chat-vscode");
  const { dispatchNativeChatModel, startNativeChatModelDispatch } = require("../dist/chat/native-chat-model-dispatch");
  const { parseChatNativeContinuation, ChatNativeContinuationSuspendedError } = require("../dist/chat/chat-native-continuation");
  const { configureChatToolLoopFactory, ChatToolLoopGuard } = require("../dist/chat/api-chat-client");
  class TextPart { constructor(value) { this.value = value; } }
  class CallPart { constructor(callId, name, input) { Object.assign(this, { callId, name, input }); } }
  class ResultPart { constructor(callId, content) { Object.assign(this, { callId, content }); } }
  class DataPart { constructor(data, mimeType) { Object.assign(this, { data, mimeType }); } }
  const host = { LanguageModelChatMessage: { User: content => ({ role: "user", content }), Assistant: content => ({ role: "assistant", content }) },
    LanguageModelTextPart: TextPart, LanguageModelToolCallPart: CallPart, LanguageModelToolResultPart: ResultPart, LanguageModelDataPart: DataPart,
    CancellationTokenSource: class { token = {}; cancel() {} dispose() {} } };
  const prompts = [], events = [], hardStops = [], usage = [];
  let execution = 0, releaseTool, toolStarted;
  const started = new Promise(resolve => { toolStarted = resolve; });
  const work = new Promise(resolve => { releaseTool = resolve; });
  let parts = [new TextPart("working"), new DataPart(decodeChatImage(testImage), "image/png"),
    new DataPart(encoder.encode('{"prompt_tokens":10,"completion_tokens":2}'), "usage"),
    new DataPart(encoder.encode("opaque-never-replayed"), "stateful_marker"),
    new CallPart("native-cont-1", "read_file", { path: "file.txt" })];
  const model = { vendor: "copilot", id: "auto", name: "Auto", version: "1", family: "fixture", maxInputTokens: 8192,
    capabilities: { toolCalling: true, imageInput: true }, countTokens: async () => 1,
    sendRequest: async (messages, options) => { prompts.push(structuredClone({ messages, options })); return { stream: (async function* () { yield* parts; })() }; } };
  const reference = { role: "system", content: "Original automatically selected reference" };
  const request = { messages: [reference, { role: "user", content: "Original image request", images: [testImage] }],
    signal: new AbortController().signal, contextWindow: 8192, maxOutputTokens: 128, thinkingBudget: 8,
    maxToolRounds: 10, hardToolRoundLimit: 2, loopReviewClock: () => 0,
    automaticKnowledge: { inputBudget: 1000, includes: message => message === reference },
    tools: [{ name: "read_file", description: "Read", parameters: { type: "object" }, execution: "parallel-read",
      readVersion: async () => "v1", execute: async () => { execution++; toolStarted(); await work; return "completed native evidence"; } }],
    onImage: () => {}, onUsage: value => usage.push(value), onTool: event => events.push(event),
    onHardToolRoundLimit: value => hardStops.push(value) };
  let boundaryCount = 0, beforeFinish = 0, checkpoint;
  const target = { provider: "vscode", nativeContinuationAdapter: createVscodeContinuationAdapter(model, host),
    stream: async () => { throw new Error("Arbitrary stream must not receive native continuation"); } };
  const suspend = dispatchNativeChatModel(target, { ...request, beforeFinish: () => { beforeFinish++; },
    onNativeContinuationBoundary: async state => {
      boundaryCount++;
      if (state.nextRound === 0) return "continue";
      checkpoint = JSON.parse(JSON.stringify(state));
      state.messages.length = 0;
      return "suspend";
    } }, () => {});
  await started;
  assert.equal(boundaryCount, 1, "No checkpoint is exposed while an awaited batch is incomplete");
  releaseTool();
  await assert.rejects(suspend, error => {
    assert(error instanceof ChatNativeContinuationSuspendedError);
    assert.match(error.message, /not completion/);
    assert.equal(error.continuation.messages.at(-1).content, "completed native evidence");
    return true;
  });
  assert.equal(beforeFinish, 0, "Suspension never manufactures settlement through beforeFinish/Stop");
  assert.equal(execution, 1);
  assert.deepEqual(checkpoint.callIds, ["native-cont-1"]);
  assert.equal(checkpoint.imagesReturned, 1);
  assert.deepEqual(checkpoint.automaticKnowledgeIndices, [0]);
  assert.equal(usage.length, 1, "Completed provider usage is reported once, not replayed");
  assert(!JSON.stringify(checkpoint).includes("opaque-never-replayed"));
  const cloned = parseChatNativeContinuation(checkpoint, model, request);
  assert.equal(cloned.messages[1].images[0].dataBase64, testImage.dataBase64);
  assert.equal(cloned.messages.find(message => message.role === "assistant").images[0].dataBase64, testImage.dataBase64);
  parts = [new CallPart("native-cont-2", "read_file", { path: "file.txt" })];
  let second;
  const resumed = startNativeChatModelDispatch(target, { ...request, nativeContinuation: checkpoint,
    onNativeContinuationBoundary: async state => {
      if (state.nextRound === 1) return "continue";
      second = JSON.parse(JSON.stringify(state)); return "suspend";
    } }, () => {});
  await assert.rejects(resumed.result, ChatNativeContinuationSuspendedError);
  const suspendedSettlement = await resumed.settled;
  assert.equal(suspendedSettlement.status, "failed", "Explicit suspension is never reported as completion");
  assert(suspendedSettlement.error instanceof ChatNativeContinuationSuspendedError);
  assert.equal(execution, 1, "Versioned native read reuse survives restore without replay");
  assert(events.some(event => event.id === "native-cont-2" && event.reused));
  const sent = prompts[1].messages;
  assert(sent.some(message => message.content.some(part => part.callId === "native-cont-1" && part.content)));
  assert.match(sent.at(-1).content[0].value, /Original image request/);
  assert.equal(sent.flatMap(message => message.content).filter(part => part.mimeType === "image/png").length, 2);
  assert.equal(usage.length, 1);
  parts = [new TextPart("Summary")];
  await streamVscodeChat(model, { ...request, nativeContinuation: second }, () => {}, host);
  assert.deepEqual(hardStops, [{ limit: 2, rounds: 2 }]);
  assert.equal(prompts.at(-1).options.tools, undefined, "Resume retains the nonrenewable hard cap");
  assert.equal(execution, 1);
  const beforeInvalid = prompts.length;
  for (const changed of [
    state => { state.nextRound++; },
    state => { state.callIds = []; },
    state => { state.messages.pop(); },
    state => { state.imagesReturned = 0; },
    state => { state.messages[1].images[0].dataBase64 = "invalid"; },
    state => { state.automaticKnowledgeIndices = [0, 0]; },
  ]) {
    const invalid = structuredClone(checkpoint); changed(invalid);
    await assert.rejects(streamVscodeChat(model, { ...request, nativeContinuation: invalid }, () => {}, host));
  }
  for (const changed of [{ contextWindow: 4096 }, { maxOutputTokens: 129 }, { thinkingBudget: 9 },
    { messages: [{ role: "user", content: "Substituted" }] }, { hardToolRoundLimit: 3 },
    { maxToolRounds: 11 }, { automaticKnowledge: { ...request.automaticKnowledge, inputBudget: 2000 } },
    { tools: [{ ...request.tools[0], execution: undefined }] }])
    await assert.rejects(streamVscodeChat(model, { ...request, ...changed, nativeContinuation: checkpoint }, () => {}, host), /configuration/);
  for (const changed of [{ vendor: "other" }, { id: "substituted" }, { version: "2" }, { maxInputTokens: 4096 }])
    await assert.rejects(streamVscodeChat({ ...model, ...changed }, { ...request, nativeContinuation: checkpoint }, () => {}, host), /configuration/);
  assert.equal(prompts.length, beforeInvalid, "Invalid restoration fails before model effects");
  configureChatToolLoopFactory(config => new ChatToolLoopGuard(config));
  try {
    await assert.rejects(streamVscodeChat(model, { ...request, nativeContinuation: checkpoint }, () => {}, host), /did not restore the exact/);
  } finally { configureChatToolLoopFactory(undefined); }
  configureChatToolLoopFactory(config => { const loop = new ChatToolLoopGuard(config); loop.checkpoint = undefined; return loop; });
  try {
    await assert.rejects(streamVscodeChat(model, { ...request, onNativeContinuationBoundary: async () => "continue" }, () => {}, host),
      /does not support exact native continuation/);
  } finally { configureChatToolLoopFactory(undefined); }
  parts = [new CallPart("native-cont-1", "read_file", { path: "other.txt" })];
  await assert.rejects(streamVscodeChat(model, { ...request, nativeContinuation: checkpoint }, () => {}, host), /duplicate tool call/);
  assert.equal(execution, 1);
  parts = [new DataPart(decodeChatImage(testImage), "image/png"), new DataPart(decodeChatImage(testImage), "image/png")];
  await assert.rejects(streamVscodeChat(model, { ...request, nativeContinuation: checkpoint }, () => {}, host), /image response/);
  await assert.rejects(streamApiChat({ ...base, nativeContinuation: checkpoint, fetch: async () => { throw new Error("Must not invoke HTTP"); } }, () => {}), /Native continuation.*HTTP/);
  await assert.rejects(streamVscodeChat({ ...model, vendor: "copilot-sdk", copilotSdk: {} }, { ...request, nativeContinuation: checkpoint }, () => {}, host), /SDK-managed session/);
  await assert.rejects(streamVscodeChat({ ...model, vendor: "copilot-sdk" }, { ...request, nativeContinuation: checkpoint }, () => {}, host), /SDK-managed session/);
  const { streamCopilotSdkChat } = require("../dist/chat/api-chat-copilot-sdk");
  await assert.rejects(streamCopilotSdkChat({ vendor: "copilot-sdk", copilotSdk: {} }, { ...request, nativeContinuation: checkpoint },
    () => {}, host, { client: async () => { throw new Error("SDK must reject before runtime acquisition"); } }), /SDK-managed session/);
  await assert.rejects(streamCopilotSdkChat({ vendor: "copilot-sdk", copilotSdk: {} }, { ...request, httpContinuation: {} },
    () => {}, host, { client: async () => { throw new Error("SDK must reject before runtime acquisition"); } }), /HTTP continuation/);
  let unverifiedStream = 0;
  await assert.rejects(dispatchNativeChatModel({ provider: "vscode", stream: async () => { unverifiedStream++; } },
    { ...request, nativeContinuation: checkpoint }, () => {}), /arbitrary streams/);
  assert.equal(unverifiedStream, 0);
  await assert.rejects(dispatchNativeChatModel({ ...target, nativeContinuationAdapter: {} },
    { ...request, nativeContinuation: checkpoint }, () => {}), /verified native adapter binding/);
  const initialHistory = [{ role: "assistant", content: "Earlier image", images: [testImage] }, ...request.messages];
  await assert.rejects(streamVscodeChat(model, { ...request, messages: initialHistory,
    onNativeContinuationBoundary: async () => "suspend" }, () => {}, host), ChatNativeContinuationSuspendedError);
  let uninterruptedRound = 0;
  const uninterruptedPrompts = [];
  const uninterrupted = { ...model, sendRequest: async (messages, options) => {
    uninterruptedPrompts.push(structuredClone({ messages, options }));
    const response = [
      [new TextPart("working"), new DataPart(decodeChatImage(testImage), "image/png"), new CallPart("native-cont-1", "read_file", { path: "file.txt" })],
      [new CallPart("native-cont-2", "read_file", { path: "file.txt" })],
      [new TextPart("Summary")],
    ][uninterruptedRound++];
    return { stream: (async function* () { yield* response; })() };
  } };
  await streamVscodeChat(uninterrupted, { ...request, onUsage: undefined, onTool: undefined, onHardToolRoundLimit: undefined }, () => {}, host);
  assert.deepEqual(prompts.slice(0, 3), uninterruptedPrompts,
    "Resumed public native text/tool/data parts, Auto routing context and hard-budget notices match uninterrupted transport exactly");
  let releaseBatch, batchStarted;
  const batchGate = new Promise(resolve => { releaseBatch = resolve; });
  const batchEntered = new Promise(resolve => { batchStarted = resolve; });
  const completedBatch = [], batchBoundaries = [];
  const batchModel = { ...model, sendRequest: async () => ({ stream: (async function* () {
    yield new CallPart("batch-one", "effect", { n: 1 });
    yield new CallPart("batch-two", "effect", { n: 2 });
  })() }) };
  const batchExecution = streamVscodeChat(batchModel, { ...request, tools: [{ name: "effect", description: "Synthetic", parameters: {},
    execute: async ({ n }) => { if (n === 2) { batchStarted(); await batchGate; } completedBatch.push(n); return `completed-${n}`; } }],
    onNativeContinuationBoundary: async state => {
      batchBoundaries.push(state.nextRound);
      if (state.nextRound === 0) return "continue";
      assert.deepEqual(state.messages.filter(message => message.role === "tool").map(message => message.content), ["completed-1", "completed-2"]);
      return "suspend";
    } }, () => {}, host);
  const batchRejected = assert.rejects(batchExecution, ChatNativeContinuationSuspendedError);
  try {
    await batchEntered;
    assert.deepEqual(completedBatch, [1]);
    assert.deepEqual(batchBoundaries, [0], "Checkpoint cannot split the batch after its first completed effect");
  } finally { releaseBatch(); await batchRejected; }
  assert.deepEqual(batchBoundaries, [0, 1]);
}

async function testVscodeModels() {
  const Module = require("module"); const originalLoad = Module._load;
  let adapter;
  try {
    Module._load = function(name, ...rest) { return name === "vscode" ? {} : originalLoad.call(this, name, ...rest); };
    adapter = require("../dist/chat/api-chat-vscode");
  } finally { Module._load = originalLoad; }
  const { discoverVscodeModels, streamVscodeChat, vscodeModelProfile } = adapter;
  class TextPart { constructor(value) { this.value = value; } }
  class CallPart { constructor(callId, name, input) { Object.assign(this, { callId, name, input }); } }
  class ResultPart { constructor(callId, content) { Object.assign(this, { callId, content }); } }
  class DataPart { constructor(data, mimeType) { Object.assign(this, { data, mimeType }); } }
  let cancelled = 0;
  const host = { lm: { selectChatModels: async () => [model] }, LanguageModelChatMessage: { User: content => ({ role: "user", content }), Assistant: content => ({ role: "assistant", content }) }, LanguageModelTextPart: TextPart, LanguageModelToolCallPart: CallPart, LanguageModelToolResultPart: ResultPart, CancellationTokenSource: class { token = {}; cancel() { cancelled++; } dispose() {} } };
  const prompts = []; let rounds = 0; let execution = 0; let output = "";
  const model = { id: "live-id", name: "Available model", vendor: "fixture", maxInputTokens: 8192, capabilities: { toolCalling: true }, sendRequest: async (messages, options) => { prompts.push({ messages, options }); const parts = ++rounds === 1 ? [new CallPart("call-1", "read_file", { path: "file.txt" })] : [new TextPart("done")]; return { stream: (async function* () { yield* parts; })() }; } };
  assert.strictEqual((await discoverVscodeModels(host))[0], model);
  const catalogOnly = { ...model, vendor: "copilotcli", id: "gpt-6.1-sol", sendRequest: async () => { throw new Error("Catalog-only provider must not be called"); } };
  assert.deepStrictEqual(await discoverVscodeModels({ ...host, lm: { selectChatModels: async () => [catalogOnly, model] } }), [model]);
  await assert.rejects(discoverVscodeModels({ ...host, lm: { selectChatModels: async () => [catalogOnly] } }), /catalog-only/);
  const copilotModel = {...model,vendor:"copilot"};
  const autoModel = { ...copilotModel, id:"auto", name:"Auto" };
  const namedAutoModel = { ...copilotModel, id:"provider-auto-alias", name:"AUTO" };
  const nextModel = { ...copilotModel, id:"next-model" };
  const unsortedModels = [copilotModel, autoModel, nextModel, namedAutoModel];
  const orderedModels = [autoModel, namedAutoModel, copilotModel, nextModel];
  const unsortedHost = { ...host, lm:{ selectChatModels:async () => unsortedModels } };
  assert.deepStrictEqual(await discoverVscodeModels(unsortedHost), orderedModels,
    "Acceptance pickers and agent catalogs must receive Auto first, not the provider's raw order.");
  assert.deepStrictEqual(await discoverVscodeModels(unsortedHost, undefined, "copilot"), orderedModels);
  assert.deepStrictEqual(unsortedModels, [copilotModel, autoModel, nextModel, namedAutoModel],
    "Auto-first sorting preserves the provider array and the relative order within each group.");
  let sdkAuthenticationReads = 0;
  assert.deepStrictEqual(await discoverVscodeModels({
    ...host,
    lm:{selectChatModels:async selector => {
      assert.deepStrictEqual(selector,{vendor:"copilot"});
      return [model,copilotModel,catalogOnly];
    }},
    authentication:{getSession:async () => { sdkAuthenticationReads++; throw new Error("Unselected SDK must not read account access"); }},
  }, undefined, "copilot"), [copilotModel]);
  assert.equal(sdkAuthenticationReads, 0, "Copilot Models discovery never logs in to or enumerates SDK");
  await assert.rejects(streamVscodeChat(catalogOnly, { messages: [{ role: "user", content: "test" }], signal: new AbortController().signal }, () => {}, host), /catalog-only/);
  const profile = vscodeModelProfile(model); assert.strictEqual(profile.status, "active"); assert.strictEqual(profile.contextWindow, 8192); assert.strictEqual(profile.inputPricePerMillion, undefined);
  const events = []; const request = { messages: [{ role: "system", content: "Instructions" }, { role: "user", content: "question" }], signal: new AbortController().signal, maxOutputTokens: 1024, tools: [{ name: "read_file", description: "Read", parameters: { type: "object" }, execute: async () => { execution++; return "file contents"; } }], onTool: event => events.push(event) };
  await streamVscodeChat(model, { ...request,
    onToolResultContext:event => event.status === "complete" ? `Host evidence ID: ${event.id}` : undefined,
  }, text => { output += text; }, host);
  assert.strictEqual(output, "done"); assert.strictEqual(execution, 1); assert.strictEqual(events[1].status, "complete"); assert.strictEqual(prompts[0].options.tools[0].inputSchema.type, "object");
  assert.match(JSON.stringify(prompts[1].messages), /Host evidence ID: call-1/);
  assert.equal(events[1].result, "file contents", "Native Host identity context leaves raw tool evidence unchanged");
  const inputCounts = new Map();
  let countedRounds = 0;
  let byteBoundCounts = 0;
  await streamVscodeChat({ ...model, countTokens:async () => { byteBoundCounts++; return 1; } }, { ...request, tools:[] }, () => {}, host);
  assert.equal(byteBoundCounts, 0, "a UTF-8 byte bound that fits the context skips slow tokenizer calls");
  {
    const { ChatContextPlanner } = require("../dist/chat/chat-context");
    const first = [{ role:"assistant", content:"", tool_calls:[{ id:"native-old", type:"function", function:{ name:"read_file", arguments:"{}" } }] },
      { role:"tool", content:"Retained endpoint evidence ".repeat(1200), tool_call_id:"native-old" }];
    const latest = [{ role:"assistant", content:"", tool_calls:[{ id:"native-current", type:"function", function:{ name:"read_file", arguments:"{}" } }] },
      { role:"tool", content:"Current validation evidence ".repeat(1200), tool_call_id:"native-current" }];
    const initial = [{ role:"user", content:"Fix and test the endpoint" }, ...first, ...latest];
    const planner = new ChatContextPlanner(initial, new Map(), []);
    let measured, sent = 0, receipt;
    const counterCalls = new Map(), activity = [];
    const nativeModel = { ...model, maxInputTokens:16000,
      countTokens:async value => {
        const key = JSON.stringify(value);
        counterCalls.set(key, (counterCalls.get(key) || 0) + 1);
        return Math.ceil(Buffer.byteLength(key) / 8);
      },
      sendRequest:async prompt => {
        sent++;
        const payload = JSON.stringify(prompt);
        assert(payload.includes("Retained endpoint evidence") && payload.includes("Current validation evidence"),
          "the native provider receives both already-read tool results without another read");
        return { stream:(async function* () { yield new TextPart("Verified"); })() };
      },
    };
    await streamVscodeChat(nativeModel, { ...request, messages:initial, contextWindow:16000, tools:[],
      prepareContext:async (messages, output, counter) => { measured = await planner.measure(messages, 16000 - output, counter); },
      beforeRound:(messages, output) => { receipt = planner.plan(messages, 16000 - output, "endpoint validation", measured).receipt; },
      onModelActivity:event => activity.push(event),
    }, () => {}, host);
    assert.equal(sent, 1);
    assert.equal(receipt.omittedIds.length, 0);
    assert(receipt.estimatedAfter > receipt.inputBudget);
    assert(receipt.measuredInput.inputTokens < receipt.inputBudget);
    assert([...counterCalls.values()].every(count => count === 1), "planning and final transport share invocation-local native token counts");
    assert(activity.some(event => /before selecting evidence/.test(event.label) && event.status === "complete"));
    let sendsAfterFailure = 0;
    const failedModel = { ...nativeModel, countTokens:async () => { throw new Error("Fixture tokenizer failure"); },
      sendRequest:async () => { sendsAfterFailure++; throw new Error("Must not send"); } };
    await assert.rejects(streamVscodeChat(failedModel, { ...request, messages:initial, tools:[],
      prepareContext:async (messages, output, counter) => { await planner.measure(messages, 1000, counter); },
    }, () => {}, host), /Fixture tokenizer failure/);
    assert.equal(sendsAfterFailure, 0);
    await assert.rejects(streamVscodeChat({ ...failedModel, countTokens:async () => NaN }, { ...request, messages:initial, tools:[],
      prepareContext:async (messages, output, counter) => { await planner.measure(messages, 1000, counter); },
    }, () => {}, host), /token count is unavailable/);
    assert.equal(sendsAfterFailure, 0);
    await assert.rejects(streamVscodeChat({ ...nativeModel, sendRequest:failedModel.sendRequest }, { ...request,
      messages:[{ role:"user", content:"Initially small" }], contextWindow:16000, tools:[],
      beforeRound:messages => { messages.push({ role:"user", content:"New mandatory content ".repeat(10000) }); },
    }, () => {}, host), /context budget exceeded/i);
    assert.equal(sendsAfterFailure, 0, "the final native transport gate still rejects changed oversized payloads");
    let preparedWithoutTokenizer = false;
    await streamVscodeChat({ ...nativeModel, countTokens:undefined,
      sendRequest:async () => ({ stream:(async function* () { yield new TextPart("Conservative fallback"); })() }),
    }, { ...request, prepareContext:async () => { preparedWithoutTokenizer = true; } }, () => {}, host);
    assert.equal(preparedWithoutTokenizer, false, "models without a tokenizer retain conservative planning");
    const controller = new AbortController();
    const aborted = { ...nativeModel, countTokens:() => new Promise(() => {}) };
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const waiting = streamVscodeChat(aborted, { ...request, messages:initial, tools:[], signal:controller.signal,
      prepareContext:async (messages, output, counter) => { started(); await planner.measure(messages, 1000, counter); },
    }, () => {}, host);
    await ready; controller.abort();
    await assert.rejects(waiting, /cancelled/i);
  }
  // A small context forces precise counting, because the byte bound no longer fits.
  const countedInputModel = { ...model, maxInputTokens:250,
    countTokens: async value => {
      const key = JSON.stringify(value);
      inputCounts.set(key, (inputCounts.get(key) || 0) + 1);
      return 1;
    },
    sendRequest: async () => ({ stream:(async function* () {
      if (++countedRounds === 1) yield new CallPart("count-cache-call", "read_file", { path:"file.txt" });
      else yield new TextPart("done");
    })() }),
  };
  const modelActivities = [];
  await streamVscodeChat(countedInputModel, { ...request, onModelActivity:event => modelActivities.push(event) }, () => {}, host);
  assert(modelActivities.length > 0);
  assert(modelActivities.every(event => event.operation === "token-count"));
  assert.equal(modelActivities.length % 2, 0);
  for (let i = 0; i < modelActivities.length; i += 2) {
    assert.equal(modelActivities[i].status, "running");
    assert.deepEqual(modelActivities[i + 1], { ...modelActivities[i], status:"complete" });
  }
  const invalidCountActivities = [];
  await assert.rejects(streamVscodeChat({ ...countedInputModel, countTokens:async value => typeof value === "string" && value === "done" ? NaN : 1,
    sendRequest:async () => ({ stream:(async function* () { yield new TextPart("done"); })() }) },
    { ...request, tools:[], maxOutputTokens:2, onModelActivity:event => invalidCountActivities.push(event) }, () => {}, host), /Output token count is unavailable/);
  assert.equal(invalidCountActivities.at(-1).status, "failed", "invalid tokenizer output cannot be recorded as completed");
  assert.match(invalidCountActivities.at(-1).label, /output tokens/);
  const immutableInputs = [...inputCounts].filter(([key]) => key.includes("Instructions") || key.includes("question") || key.includes("inputSchema"));
  assert.strictEqual(immutableInputs.length, 3);
  assert(immutableInputs.every(([, count]) => count === 1), "unchanged message and tool schema token counts are reused only within this invocation");
  await streamVscodeChat({ ...countedInputModel, maxInputTokens:150 }, { ...request, tools:[] }, () => {}, host);
  assert([...inputCounts].filter(([key]) => key.includes("Instructions") || key.includes("question")).every(([, count]) => count === 2),
    "token count cache must not cross invocations or models");
  let dedupeRounds = 0; let dedupeExecutions = 0; let writes = 0; const dedupeEvents = [];
  const dedupeTools = [{ name:"read_file", label:"Read files", description:"Read", parameters:{ type:"object" }, execute:async () => { dedupeExecutions++; return "file contents"; } },
    { name:"save_file", label:"Save file", description:"Save", parameters:{ type:"object" }, execute:async () => { writes++; return "saved"; } }];
  const dedupePrompts = [];
  await streamVscodeChat({ ...model, sendRequest:async messages => { dedupePrompts.push(messages); return { stream:(async function* () {
    const round = ++dedupeRounds;
    if (round === 1) { yield new CallPart("d-1", "read_file", { path:"a.txt" }); yield new CallPart("d-2", "read_file", { path:"a.txt" }); }
    else if (round === 2) { yield new CallPart("d-3", "save_file", { path:"a.txt" }); yield new CallPart("d-4", "read_file", { path:"a.txt" }); }
    else yield new TextPart("done");
  })() }; } }, { ...request, tools:dedupeTools, onTool:event => dedupeEvents.push(event) }, () => {}, host);
  assert.equal(dedupeExecutions, 2, "an identical read reuses the earlier result, but a write makes the next read execute again");
  assert.equal(writes, 1);
  const reusedEvent = dedupeEvents.find(event => event.id === "d-2" && event.status === "complete");
  assert.equal(JSON.parse(reusedEvent.result).sameAsToolCall, "d-1");
  let thinkingText = ""; let thinkingOutput = "";
  class ThinkingPart { constructor(value) { this.value = value; } }
  await streamVscodeChat({ ...model, sendRequest:async () => ({ stream:(async function* () {
    yield new ThinkingPart("Plan the "); yield new ThinkingPart(["answer", "."]); yield new ThinkingPart(""); yield new TextPart("final");
  })() }) }, { ...request, tools:[], onThinking:text => { thinkingText += text; } }, text => { thinkingOutput += text; }, { ...host, LanguageModelThinkingPart:ThinkingPart });
  assert.equal(thinkingText, "Plan the answer.", "readable thinking is reported separately");
  assert.equal(thinkingOutput, "final", "thinking never enters the answer text");
  const goaway = () => Object.assign(new TypeError("fetch failed"), { cause:Object.assign(new Error('HTTP/2: "GOAWAY" frame received with code 0'), { code:"UND_ERR_SOCKET" }) });
  let flakyCalls = 0; let flakyText = ""; const flakyActivities = [];
  const flakyModel = { ...model, sendRequest:async () => {
    if (++flakyCalls === 1) throw goaway();
    return { stream:(async function* () { yield new TextPart("recovered"); })() };
  } };
  await streamVscodeChat(flakyModel, { ...request, tools:[], onModelActivity:event => flakyActivities.push(event) }, text => { flakyText += text; }, host);
  assert.equal(flakyCalls, 2); assert.equal(flakyText, "recovered");
  assert(flakyActivities.some(event => event.operation === "inference" && /retrying once/.test(event.label) && /GOAWAY/.test(event.label)));
  let downCalls = 0;
  await assert.rejects(streamVscodeChat({ ...model, sendRequest:async () => { downCalls++; throw goaway(); } }, { ...request, tools:[] }, () => {}, host),
    /network interrupted \(HTTP\/2 GOAWAY, socket closed\)/);
  assert.equal(downCalls, 2, "a transient network failure is retried exactly once");
  let midStreamCalls = 0;
  await assert.rejects(streamVscodeChat({ ...model, sendRequest:async () => { midStreamCalls++; return { stream:(async function* () { yield new TextPart("partial"); throw goaway(); })() }; } },
    { ...request, tools:[] }, () => {}, host), /network interrupted/);
  assert.equal(midStreamCalls, 1, "no retry once output has been received");
  let deniedCalls = 0;
  await assert.rejects(streamVscodeChat({ ...model, sendRequest:async () => { deniedCalls++; throw Object.assign(new Error("denied"), { code:"NoPermissions" }); } },
    { ...request, tools:[] }, () => {}, host), /access was denied/);
  assert.equal(deniedCalls, 1);
  {
    let routedRounds = 0, completedEffects = 0, answer = "";
    const routedPrompts = [], receipts = [], preparedSizes = [];
    const originalMessages = [{ role:"user", content:"Inspect the endpoint, then verify the saved result." }];
    const originalSnapshot = JSON.stringify(originalMessages);
    const routedTools = [{ name:"save_file", description:"Synthetic counted effect", parameters:{ type:"object" },
      execute:async args => { completedEffects++; return `SYNTHETIC_RESULT_${args.step}`; } }];
    const routedModel = { ...model, id:"auto", vendor:"copilot",
      countTokens:async value => Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8"),
      sendRequest:async messages => {
        const lastUser = [...messages].reverse().find(message => message.role === "user");
        const routingText = lastUser?.content.filter(part => part instanceof TextPart).map(part => part.value).join("").trim();
        if (!routingText) throw new Error("Auto mode needs a prompt or a command to route a request.");
        const pending = new Set();
        for (const message of messages) {
          if (message.role === "assistant") {
            for (const part of message.content) if (part instanceof CallPart) pending.add(part.callId);
          } else if (pending.size) {
            assert(message.content.every(part => part instanceof ResultPart),
              "Tool-call matching requires pure result messages before any continuation text.");
            for (const part of message.content) assert(pending.delete(part.callId));
          }
        }
        assert.equal(pending.size, 0);
        routedPrompts.push(messages);
        const round = ++routedRounds;
        return { stream:(async function* () {
          if (round <= 2) yield new CallPart(`auto-effect-${round}`, "save_file", { step:round });
          else yield new TextPart("Verified both results.");
        })() };
      },
    };
    await streamVscodeChat(routedModel, { ...request, messages:originalMessages,
      tools:routedTools,
      prepareContext:async (messages, _remaining, counter) => {
        const sizes = await Promise.all(messages.map(message => counter.countMessage(message)));
        preparedSizes.push(sizes.reduce((sum, size) => sum + size, 32) + await counter.countTools());
      },
      onTransportPrepared:receipt => receipts.push(receipt),
    }, text => { answer += text; }, host);
    assert.equal(routedRounds, 3, "Auto must route two tool-result continuations without retrying an inference.");
    assert.equal(completedEffects, 2, "Completed tool effects must execute exactly once.");
    assert.equal(answer, "Verified both results.");
    assert.equal(JSON.stringify(originalMessages), originalSnapshot, "Routing text is transport-only, not a persisted new user request.");
    for (const [index, prompt] of routedPrompts.entries()) {
      const last = prompt.at(-1), results = index ? prompt.at(-2).content : [];
      if (index) {
        assert.equal(results.length, 1);
        assert.equal(results[0].callId, `auto-effect-${index}`);
        assert.equal(results[0].content[0].value, `SYNTHETIC_RESULT_${index}`);
        const text = last.content.filter(part => part instanceof TextPart).map(part => part.value).join("");
        assert.match(text, /not a new task/i);
        assert(text.includes(originalMessages[0].content), "Route using the existing objective, not raw tool output.");
        assert(!text.includes("SYNTHETIC_RESULT"), "Tool output must stay inside its correlated result part.");
      }
      assert.deepEqual(prompt.flatMap(message => message.content.filter(part => part instanceof CallPart).map(part => part.callId)),
        Array.from({ length:index }, (_, i) => `auto-effect-${i + 1}`));
      const transportBytes = Buffer.byteLength(JSON.stringify(prompt), "utf8");
      assert(receipts[index].inputTokens >= transportBytes, "The final input gate must include routing text.");
      assert.equal(receipts[index].inputTokens, preparedSizes[index],
        "Context preparation must count exactly the message parts that the provider receives.");
    }
    assert(prompts[1].messages.some(message => Array.isArray(message.content)
      && message.content.length && message.content.every(part => part instanceof ResultPart)));
    assert(!JSON.stringify(prompts[1].messages).includes("Original request (routing context only)"),
      "Specific native models must keep their existing tool-result message format.");
    let budgetSends = 0;
    await assert.rejects(streamVscodeChat({ ...routedModel, sendRequest:async () => {
      budgetSends++;
      return { stream:(async function* () { yield new CallPart("auto-effect-1", "save_file", { step:1 }); })() };
    } }, { ...request, messages:originalMessages, tools:routedTools,
      contextWindow:request.maxOutputTokens + receipts[1].inputTokens - 1,
    }, () => {}, host), /Native context.*budget exceeded/);
    assert.equal(budgetSends, 1, "An over-budget Auto continuation must be refused before another inference.");
    assert.equal(completedEffects, 3, "The already completed synthetic effect is not replayed after budget refusal.");
  }
  let autoCalls = 0; let autoTools = 0;
  await assert.rejects(streamVscodeChat({ ...model, id:"auto", vendor:"copilot", sendRequest:async () => {
    if (++autoCalls === 1) return { stream:(async function* () { yield new CallPart("auto-lookup", "read_file", {}); })() };
    throw new Error("Auto mode needs a prompt or a command to route a request. private provider detail");
  } }, { ...request, tools:[{ ...request.tools[0], execute:async () => { autoTools++; return "found"; } }] }, () => {}, host),
  error => /Select Auto · Copilot SDK/.test(error.message) && !/private provider detail/.test(error.message));
  assert.equal(autoCalls, 2, "routing failures are not retried automatically");
  assert.equal(autoTools, 1, "completed tools are not replayed");
  await assert.rejects(streamVscodeChat({ ...model, sendRequest:async () => {
    throw new Error("wrapper", { cause:new Error("Auto mode needs a prompt or a command to route a request.") });
  } }, { ...request, tools:[] }, () => {}, host), /Select Auto · Copilot SDK/);
  for (const loopReviewAfterMs of [undefined, 0]) {
    let idleRounds = 0;
    let idleText = "";
    const start = Date.now();
    const activeModel = { ...model, sendRequest: async () => ({ stream: (async function* () {
      for (let index = 0; index < 6; index++) {
        await new Promise(resolve => setTimeout(resolve, 40));
        yield new DataPart(new Uint8Array(), "thinking");
      }
      if (++idleRounds === 1) yield new CallPart("idle-tool", "read_file", {});
      else yield new TextPart("active throughout");
    })() }) };
    await streamVscodeChat(activeModel, { ...request, timeoutMs: 120, loopReviewAfterMs,
      tools: [{ ...request.tools[0], execute: async () => {
        await new Promise(resolve => setTimeout(resolve, 180));
        return "slow healthy tool";
      } }],
    }, text => { idleText += text; }, { ...host, LanguageModelDataPart: DataPart });
    assert.strictEqual(idleText, "active throughout");
    assert.strictEqual(idleRounds, 2);
    assert(Date.now() - start > 120, "Native thinking, tool time and multiple rounds are not a task deadline");
  }
  await assert.rejects(streamVscodeChat({ ...model, sendRequest: async () => ({ stream: (async function* () {
    yield new TextPart("partial");
    await new Promise(resolve => setTimeout(resolve, 180));
    yield new TextPart("too late");
  })() }) }, { ...request, tools: [], timeoutMs: 60 }, () => {}, host), /timed out due to inactivity/);
  let outputBudgetRounds = 0;
  let outputBudgetAnswer = "";
  const roundBudgets = [];
  const outputBudgetModel = { ...model, maxInputTokens:262144, sendRequest: async () => ({ stream: (async function* () {
    yield new TextPart("x".repeat(60_000));
    if (++outputBudgetRounds === 1) yield new CallPart("budget-round-1", "read_file", { path: "file.txt" });
  })() }) };
  await streamVscodeChat(outputBudgetModel, { ...request, beforeRound: (_messages, budget) => roundBudgets.push(budget) }, text => { outputBudgetAnswer += text; }, host);
  assert.strictEqual(outputBudgetAnswer.length, 120_000, "Inference byte limits and output budgets must not become cumulative task limits");
  assert.deepStrictEqual(roundBudgets, [1024, 1024]);
  let boundedRounds = 0, checkingHardBudget = false;
  const beforeBounded = execution;
  let boundedAnswer = "";
  const nativePrefixes = [];
  const boundedModel = { ...model, sendRequest: async (messages, options) => {
    boundedRounds++;
    if (checkingHardBudget) nativePrefixes.push(JSON.parse(JSON.stringify(messages)));
    const notices = messages.flatMap(message => message.content.map(part => part.value || ""))
      .filter(content => content.includes("Inference rounds:"));
    if (checkingHardBudget) {
      assert.deepStrictEqual(notices, Array.from({ length: Math.min(boundedRounds, 2) }, (_, round) => `[PKM instructions and reference context]\n${chatToolRoundBudgetNotice(round, 2)}`),
        "Budget reminders are append-only; earlier wire prefixes must not be rewritten");
    } else assert.deepStrictEqual(notices, [], "Unlimited requests and final summaries advertise no remaining tools");
    if (boundedRounds === 3) {
      assert.strictEqual(options.tools, undefined);
      assert(messages.some(message => message.content.some(part => part.value?.includes(toolBudgetSummary))));
    }
    const parts = options.tools ? [new CallPart(`bounded-${boundedRounds}`, "read_file", { path: `file-${boundedRounds}.txt` })] : [new TextPart("Summary from completed results")];
    return { stream: (async function* () { yield* parts; })() };
  } };
  await streamVscodeChat(boundedModel, { ...request, maxToolRounds: 2 }, text => { boundedAnswer += text; }, host);
  assert.strictEqual(boundedRounds, 3); assert.strictEqual(execution - beforeBounded, 2);
  assert.strictEqual(boundedAnswer, "Summary from completed results");
  boundedRounds = 0; boundedAnswer = ""; checkingHardBudget = true;
  const beforeHardNative = execution, nativeHardStops = [], nativeBudgetCounts = [], nativeBudgetPlans = [], nativeBudgetReceipts = [];
  await streamVscodeChat({ ...boundedModel, countTokens:async value => {
    const text = JSON.stringify(value);
    for (let round = 0; round < 2; round++) if (text.includes(chatToolRoundBudgetNotice(round, 2))) nativeBudgetCounts.push(round);
    return 1;
  } }, { ...request, contextWindow:1536, maxToolRounds:1, hardToolRoundLimit:2, loopReviewAfterMs:1800000,
    prepareContext:async messages => {
      nativeBudgetPlans.push(messages.filter(message => message.content.startsWith("Inference rounds:")).map(message => message.content));
    },
    onTransportPrepared:receipt => nativeBudgetReceipts.push(receipt),
    onHardToolRoundLimit: receipt => nativeHardStops.push(receipt),
    onToolLoopNotice:async () => { throw new Error("Hard limit must not ask for continuation"); },
    beforeFinish:() => { throw new Error("No goal correction after the final summary"); },
  }, text => { boundedAnswer += text; }, host);
  assert.strictEqual(boundedRounds, 3); assert.strictEqual(execution - beforeHardNative, 2);
  assert.strictEqual(boundedAnswer, "Summary from completed results");
  assert.deepStrictEqual(nativeHardStops, [{ limit:2, rounds:2 }]);
  assert.deepStrictEqual(nativeBudgetPlans, [[chatToolRoundBudgetNotice(0, 2)], [chatToolRoundBudgetNotice(0, 2), chatToolRoundBudgetNotice(1, 2)], [chatToolRoundBudgetNotice(0, 2), chatToolRoundBudgetNotice(1, 2)]],
    "The advisory precedes native context measurement and planning");
  assert.deepStrictEqual(nativePrefixes[1].slice(0, nativePrefixes[0].length), nativePrefixes[0], "Native round two preserves the exact sent message prefix for provider caching");
  assert.deepStrictEqual(nativePrefixes[2].slice(0, nativePrefixes[1].length), nativePrefixes[1], "Summary preserves the prefix too");
  assert.deepStrictEqual(nativeBudgetCounts, [0, 1], "Both advisory versions reach the actual tokenizer exactly once");
  assert(nativeBudgetReceipts.every(receipt => receipt.countingMethod === "vscode-countTokens-plus-overhead" && receipt.inputTokens <= 512));
  let continuationRounds = 0; const continuationNotices = []; const beforeContinuation = execution;
  const continuationModel = { ...model, sendRequest: async (_messages, options) => ({ stream: (async function* () {
    continuationRounds++;
    if (continuationRounds <= 3) yield new CallPart(`continue-${continuationRounds}`, "read_file", { path: `file-${continuationRounds}` });
    else yield new TextPart("Continued after confirmation");
  })() }) };
  await streamVscodeChat(continuationModel, { ...request, maxToolRounds: 2, onToolLoopNotice: async notice => { continuationNotices.push(notice); assert.strictEqual(execution - beforeContinuation, 2); return "continue"; } }, () => {}, host);
  assert.strictEqual(execution - beforeContinuation, 3);
  assert.deepStrictEqual(continuationNotices, [{ reason: "round-limit", rounds: 2, limit: 2 }]);
  let nativeBatchRounds = 0; const beforeNativeBatch = execution; const nativeBatchNotices = [];
  const batchModel = { ...model, sendRequest: async (_messages, options) => ({ stream: (async function* () {
    nativeBatchRounds++;
    if (nativeBatchRounds === 1) for (let index = 0; index < 5; index++) yield new CallPart(`batch-${index}`, "read_file", { path: "same.txt" });
    else { assert.strictEqual(options.tools, undefined); yield new TextPart("Three results retained"); }
  })() }) };
  await streamVscodeChat(batchModel, { ...request, maxOutputTokens: 4096, onToolLoopNotice: async notice => { nativeBatchNotices.push(notice); assert.strictEqual(execution - beforeNativeBatch, 1); return "summarize"; } }, () => {}, host);
  assert.strictEqual(execution - beforeNativeBatch, 1, "identical reads in one batch execute once; the fourth call still awaits stall review");
  assert.strictEqual(nativeBatchNotices.length, 1);
  assert.strictEqual(nativeBatchNotices[0].reason, "stalled");
  const imageHost = { ...host, LanguageModelDataPart: DataPart };
  const metadataModel = parts => ({ ...model, sendRequest: async () => ({ stream: (async function* () { yield* parts; })() }) });
  const metadata = ["usage", "stateful_marker", "thinking", "context_management", "phase_data", "cache_control"].map(mime => new DataPart(new Uint8Array([1, 2]), mime));
  let metadataOutput = "";
  await streamVscodeChat(metadataModel([new TextPart("hello"), ...metadata]), { ...request, tools: [] }, text => { metadataOutput += text; }, imageHost);
  assert.strictEqual(metadataOutput, "hello");
  let longMetadataRounds = 0, longMetadataTools = 0, longMetadataOutput = "";
  const longMetadataModel = { ...model, maxInputTokens: 128000, sendRequest: async () => ({ stream: (async function* () {
    longMetadataRounds++;
    yield new DataPart(new Uint8Array([1]), "stateful_marker");
    yield new DataPart(new Uint8Array([2]), "phase_data");
    if (longMetadataRounds <= 65) yield new CallPart(`metadata-${longMetadataRounds}`, "read_file", { path: `file-${longMetadataRounds}` });
    else yield new TextPart("Long task completed");
  })() }) };
  await streamVscodeChat(longMetadataModel, { ...request, maxToolRounds: 100, onTool: undefined,
    tools: [{ ...request.tools[0], execute: async () => { longMetadataTools++; return `Result ${longMetadataTools}`; } }],
  }, text => { longMetadataOutput += text; }, imageHost);
  assert.strictEqual(longMetadataRounds, 66);
  assert.strictEqual(longMetadataTools, 65);
  assert.strictEqual(longMetadataOutput, "Long task completed", "metadata limits apply per response, not across the whole task");
  let partialCodingOutput = "";
  const outputWarnings = [];
  await streamVscodeChat(metadataModel([new TextPart("partial"), new TextPart("x".repeat(1024))]), { ...request, tools: [], maxOutputTokens: 1024, onOutputBudgetWarning: warning => outputWarnings.push(warning) }, text => { partialCodingOutput += text; }, imageHost);
  assert.strictEqual(partialCodingOutput.length, 1031, "Unavailable tokenizers must not turn a token budget into a byte budget");
  assert.strictEqual(outputWarnings.length, 1); assert.match(outputWarnings[0], /Bytes are not tokens/);
  let exactNativeBytes = "";
  await streamVscodeChat(metadataModel([new TextPart("\u00e9".repeat(50_000))]), { ...request, tools: [], maxOutputTokens: 65536 }, text => { exactNativeBytes += text; }, imageHost);
  assert.strictEqual(Buffer.byteLength(exactNativeBytes, "utf8"), 100_000);
  partialCodingOutput = "";
  await assert.rejects(streamVscodeChat(metadataModel([new TextPart("partial"), new TextPart("x".repeat(100_000))]), { ...request, tools: [], maxOutputTokens: 1024 }, text => { partialCodingOutput += text; }, imageHost), /100,000-byte/);
  assert.strictEqual(partialCodingOutput, "partial");
  await streamVscodeChat(metadataModel([new TextPart("\u4e2d".repeat(342))]), { ...request, tools: [], maxOutputTokens: 1024 }, () => {}, imageHost);
  await assert.rejects(streamVscodeChat(metadataModel([new TextPart("\u4e2d".repeat(33_334))]), { ...request, tools: [], maxOutputTokens: 1024 }, () => {}, imageHost), /100,000-byte/);
  let chineseOutput = "";
  const countedModel = { ...metadataModel([new TextPart("\u4e2d".repeat(900))]), countTokens: async text => Array.from(text).length };
  await streamVscodeChat(countedModel, { ...request, tools: [], maxOutputTokens: 1024 }, text => { chineseOutput += text; }, imageHost);
  assert.strictEqual(chineseOutput.length, 900, "The model tokenizer, not UTF-8 bytes, determines the native output budget");
  await assert.rejects(streamVscodeChat({ ...countedModel, maxInputTokens: 100, countTokens: async () => NaN }, { ...request, tools: [] }, () => {}, imageHost), /Input token count is unavailable/);
  await assert.rejects(streamVscodeChat({ ...countedModel, countTokens: async () => 1025 }, { ...request, tools: [] }, () => {}, imageHost), /Local output budget exhausted/);
  const outputCountingAbort = new AbortController();
  const outputCountingFallback = setTimeout(() => outputCountingAbort.abort(), 250);
  try {
    await assert.rejects(streamVscodeChat({ ...metadataModel([new TextPart("short response")]), countTokens: () => new Promise(() => {}) }, { ...request, tools: [], maxOutputTokens: 4, timeoutMs: 25, loopReviewAfterMs: 0, signal: outputCountingAbort.signal }, () => {}, imageHost), /timed out/);
  } finally { clearTimeout(outputCountingFallback); }
  let countedTools = 0;
  await assert.rejects(streamVscodeChat({ ...model, countTokens: async () => 1025, sendRequest: async () => ({ stream: (async function* () { yield new CallPart("over-budget", "read_file", { path: "file.txt" }); })() }) }, { ...request, maxOutputTokens: 10, tools: [{ ...request.tools[0], execute: async () => { countedTools++; return "contents"; } }] }, () => {}, host), /Local output budget exhausted/);
  assert.strictEqual(countedTools, 0, "Over-budget output must never execute pending tools");
  const usagePart = usage => new DataPart(new TextEncoder().encode(JSON.stringify(usage)), "usage");
  await assert.rejects(streamVscodeChat(metadataModel([new TextPart("kept"), usagePart({ prompt_tokens: 10, completion_tokens: 1025 })]), { ...request, tools: [] }, () => {}, imageHost),
    error => error instanceof ChatBudgetExceededError && error.budget === "output" && /per-inference token budget/.test(error.message));
  await assert.rejects(streamVscodeChat({ ...metadataModel([new TextPart("kept"), usagePart({ prompt_tokens: 10, completion_tokens: 1025 })]), countTokens: async () => 1 }, { ...request, tools: [] }, () => {}, imageHost), /per-inference token budget/);
  const reportedUsage = [];
  const observedUsage = [];
  const nativeUsageRequest = { ...request, tools: [], onUsage: usage => reportedUsage.push(usage), onUsageMetadata: valid => observedUsage.push(valid) };
  await streamVscodeChat(metadataModel([new TextPart("hello"), usagePart({ prompt_tokens: 100, completion_tokens: 20 }), usagePart({ prompt_tokens: 110, completion_tokens: 25, prompt_tokens_details: { cached_tokens: 8 }, reasoning: "not recorded" })]), nativeUsageRequest, () => {}, imageHost);
  assert.deepStrictEqual(reportedUsage, [{ inputTokens: 110, outputTokens: 25, cachedInputTokens: 8 }]);
  assert.deepStrictEqual(observedUsage, [true, true]);
  for (const usage of [null, [], { inputTokens: 100, outputTokens: 20 }, { prompt_tokens: -1, completion_tokens: 2 }, { prompt_tokens: 1.5, completion_tokens: 2 }, { prompt_tokens: 2 }, { prompt_tokens: Number.MAX_SAFE_INTEGER + 1, completion_tokens: 2 }]) {
    await streamVscodeChat(metadataModel([new TextPart("hello"), usagePart(usage)]), nativeUsageRequest, () => {}, imageHost);
    assert.strictEqual(reportedUsage.length, 1);
  }
  assert.deepStrictEqual(observedUsage, [true, true, false, false, false, false, false, false, false]);
  await streamVscodeChat(metadataModel([new TextPart("hello"), usagePart({ prompt_tokens: 0, completion_tokens: 0 })]), nativeUsageRequest, () => {}, imageHost);
  assert.deepStrictEqual(reportedUsage.at(-1), { inputTokens: 0, outputTokens: 0 });
  await streamVscodeChat(metadataModel([new TextPart("hello"), usagePart({ prompt_tokens: 9, completion_tokens: 576, completion_tokens_details: { reasoning_tokens: 540 } })]), nativeUsageRequest, () => {}, imageHost);
  assert.deepStrictEqual(reportedUsage.at(-1), { inputTokens: 9, outputTokens: 576, reasoningTokens: 540 }, "Hidden reasoning must stay visible in usage evidence");
  await streamVscodeChat(metadataModel([new TextPart("hello"), usagePart({ prompt_tokens: 9, completion_tokens: 1059, completion_tokens_details: { reasoning_tokens: 840 } })]), { ...nativeUsageRequest, maxOutputTokens: 900, thinkingBudget: 2048 }, () => {}, imageHost);
  await assert.rejects(streamVscodeChat(metadataModel([new TextPart("hello"), usagePart({ prompt_tokens: 9, completion_tokens: 1059, completion_tokens_details: { reasoning_tokens: 840 } })]), { ...nativeUsageRequest, maxOutputTokens: 900 }, () => {}, imageHost), /per-inference token budget/);
  await assert.rejects(streamVscodeChat(metadataModel([new TextPart("hello"), usagePart({ prompt_tokens: 9, completion_tokens: 1059, completion_tokens_details: { reasoning_tokens: 840 } })]), { ...nativeUsageRequest, maxOutputTokens: 900, thinkingBudget: 800 }, () => {}, imageHost), /thinking used 840 tokens, over the 800-token/);
  for (const reasoning of [577, -1, 1.5, "540"]) {
    await streamVscodeChat(metadataModel([new TextPart("hello"), usagePart({ prompt_tokens: 9, completion_tokens: 576, completion_tokens_details: { reasoning_tokens: reasoning } })]), nativeUsageRequest, () => {}, imageHost);
    assert.deepStrictEqual(reportedUsage.at(-1), { inputTokens: 9, outputTokens: 576 }, "Invalid reasoning counts are omitted");
  }
  await assert.rejects(streamVscodeChat(metadataModel([usagePart({ prompt_tokens: 10, completion_tokens: 0 })]), nativeUsageRequest, () => {}, imageHost), /empty response/);
  assert.deepStrictEqual(reportedUsage.at(-1), { inputTokens: 10, outputTokens: 0 });
  await assert.rejects(streamVscodeChat(metadataModel(metadata), { ...request, tools: [] }, () => {}, imageHost), /empty response/);
  await assert.rejects(streamVscodeChat(metadataModel([new DataPart(new Uint8Array(65537), "usage")]), { ...request, tools: [] }, () => {}, imageHost), /metadata exceeded/);
  await assert.rejects(streamVscodeChat(metadataModel(Array(129).fill(metadata[0])), { ...request, tools: [] }, () => {}, imageHost), /metadata exceeded/);
  const billed = [];
  await streamVscodeChat(metadataModel([new TextPart("billed"), usagePart({ prompt_tokens:10, completion_tokens:1, copilot_usage:{ total_nano_aiu:1_000_000_001 } })]),
    { ...request, tools:[], onUsage:value => billed.push(value) }, () => {}, imageHost);
  assert.strictEqual(billed.at(-1).copilotNanoAiu, 1_000_000_001);
  for (const value of [-1, 0.5, "1", null, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(streamVscodeChat(metadataModel([new TextPart("kept"), usagePart({ prompt_tokens:10, completion_tokens:1, copilot_usage:{ total_nano_aiu:value } })]),
      { ...request, tools:[] }, () => {}, imageHost), /credit usage is invalid/);
  }
  const failureUsage = [];
  await assert.rejects(streamVscodeChat(metadataModel([
    usagePart({ prompt_tokens:10, completion_tokens:1, copilot_usage:{ total_nano_aiu:7 } }),
    new DataPart(new Uint8Array([1]), "application/pdf"),
  ]), { ...request, tools:[], onUsage:value => failureUsage.push(value) }, () => {}, imageHost), /Unsupported model data/);
  assert.strictEqual(failureUsage[0].copilotNanoAiu, 7, "Received billing survives a later stream failure");
  await assert.rejects(streamVscodeChat(metadataModel([new DataPart(new Uint8Array([1]), "application/pdf")]), { ...request, tools: [] }, () => {}, imageHost), /Unsupported model data/);
  let imageCalls = 0; const imageOutputs = [];
  const imageModel = { ...model, capabilities: { imageInput: true }, countTokens: async () => 100, sendRequest: async prompt => {
    imageCalls++; assert(prompt[0].content.some(part => part instanceof DataPart && Buffer.from(part.data).equals(decodeChatImage(testImage))));
    return { stream: (async function* () { yield new DataPart(decodeChatImage(testImage), "image/png"); })() };
  } };
  const imageRequest = { ...request, tools: [], contextWindow: 8192, messages: [{ role: "user", content: "Inspect", images: [testImage] }], onImage: image => imageOutputs.push(image) };
  await streamVscodeChat(imageModel, imageRequest, () => {}, imageHost);
  assert.strictEqual(imageCalls, 1); assert.strictEqual(imageOutputs[0].dataBase64, testImage.dataBase64); assert.strictEqual(vscodeModelProfile(imageModel).imageInput, true);
  await assert.rejects(streamVscodeChat({ ...imageModel, capabilities: {} }, imageRequest, () => {}, imageHost), /image input/);
  await assert.rejects(streamVscodeChat(imageModel, imageRequest, () => {}, host), /image input/);
  await assert.rejects(streamVscodeChat({ ...imageModel, countTokens: async () => 8192 }, imageRequest, () => {}, imageHost), /Image context budget/);
  await assert.rejects(streamVscodeChat({ ...imageModel, countTokens: async () => NaN }, imageRequest, () => {}, imageHost), /token count/);
  assert.strictEqual(imageCalls, 1, "Unsupported/over-budget images must not call the model");
  const badImageResponse = { ...imageModel, sendRequest: async () => ({ stream: (async function* () { yield new DataPart(new Uint8Array([1, 2]), "image/svg+xml"); })() }) };
  await assert.rejects(streamVscodeChat(badImageResponse, imageRequest, () => {}, imageHost), /image response/);
  const countAbort = new AbortController(); let counting;
  const countingStarted = new Promise(resolve => { counting = resolve; });
  const countingRun = streamVscodeChat({ ...imageModel, countTokens: () => { counting(); return new Promise(() => {}); } }, { ...imageRequest, signal: countAbort.signal }, () => {}, imageHost);
  await countingStarted; countAbort.abort(); await assert.rejects(countingRun, /cancelled/);
  assert(prompts[1].messages.some(message => message.content.some(part => part instanceof ResultPart && part.callId === "call-1" && part.content[0].value === "file contents"))); assert.doesNotThrow(() => JSON.stringify(prompts)); assert(cancelled > 0);
  await assert.rejects(discoverVscodeModels({}), /version/);
  await assert.rejects(discoverVscodeModels({ lm: { selectChatModels: async () => [] } }), /No VS Code models/);
  await assert.rejects(discoverVscodeModels({ lm: { selectChatModels: async () => { throw new Error("secret-token"); } } }), error => !error.message.includes("secret-token") && /permission/.test(error.message));
  for (const capabilities of [undefined, {}]) {
    let requests = 0; const before = execution;
    const unknownModel = { ...model, capabilities, sendRequest: async (_messages, options) => {
      assert.strictEqual(options.tools[0].name, "read_file");
      const parts = ++requests === 1 ? [new CallPart("unknown-capability", "read_file", { path: "file.txt" })] : [new TextPart("done")];
      return { stream: (async function* () { yield* parts; })() };
    } };
    await streamVscodeChat(unknownModel, request, () => {}, host);
    assert.strictEqual(requests, 2); assert.strictEqual(execution, before + 1);
  }
  await assert.rejects(streamVscodeChat({ ...model, capabilities: { toolCalling: false } }, request, () => {}, host), /tool calling/);
  await assert.rejects(streamVscodeChat({ ...model, capabilities: undefined }, request, () => {}, { ...host, LanguageModelToolCallPart: undefined }), /tool calling/);
  let unavailableRequests = 0;
  await assert.rejects(streamVscodeChat({ ...model, capabilities: undefined, sendRequest: async () => { unavailableRequests++; throw new Error("secret-token"); } }, request, () => {}, host), error => !error.message.includes("secret-token") && /quota/.test(error.message));
  assert.strictEqual(unavailableRequests, 1, "Unknown capability is not permission to retry or fall back");
  await assert.rejects(streamVscodeChat({ ...model, capabilities: { toolCalling: -1 } }, request, () => {}, host), /tool calling/);
  await assert.rejects(streamVscodeChat({ ...model, capabilities: { toolCalling: 0.5 } }, request, () => {}, host), /tool calling/);
  await assert.rejects(streamVscodeChat({ ...model, capabilities: { toolCalling: 1 } }, { ...request, tools: [...request.tools, { ...request.tools[0], name: "second" }] }, () => {}, host), /tool calling/);
  await assert.rejects(streamVscodeChat(model, { ...request, beforeRound: () => { throw new Error("Context budget exceeded"); } }, () => {}, host), /Context budget/);
  await assert.rejects(streamVscodeChat({ ...model, sendRequest: async () => { throw new Error("secret-token"); } }, request, () => {}, host), error => !error.message.includes("secret-token") && /quota/.test(error.message));
  await assert.rejects(streamVscodeChat({ ...model, countTokens: async text => typeof text === "string" ? text.length : 1, sendRequest: async () => ({ text: (async function* () { yield "too long"; })() }) }, { ...request, tools: [], maxOutputTokens: 2 }, () => {}, host), /budget/);
  const controller = new AbortController(); let entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const run = streamVscodeChat({ ...model, sendRequest: async () => ({ text: { [Symbol.asyncIterator]: () => ({ next: () => { entered(); return new Promise(() => {}); } }) } }) }, { ...request, tools: [], signal: controller.signal }, () => {}, host);
  await waiting; controller.abort(); await assert.rejects(run, /cancelled/);
  const already = new AbortController(); already.abort();
  await assert.rejects(discoverVscodeModels(host, already.signal), /cancelled/);
  console.log("VS Code model adapter tests passed: discovery/access errors, native tool results, unavailable capabilities, budget and hung-stream cancellation.");
}

let toolEventSequence = 0;
function toolEvents(name = "sample_probe", arguments_ = '{"path":"sample.txt"}', text = "", suffix = String(++toolEventSequence)) {
  return events([
    ...(text ? [delta(text)] : []),
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_", type: "function", function: { name: name.slice(0, 3), arguments: arguments_.slice(0, 8) } }] }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: suffix, function: { name: name.slice(3), arguments: arguments_.slice(8) } }] }, finish_reason: "tool_calls" }] })}\n\n`,
    'data: {"choices":[],"usage":{"prompt_tokens":64,"completion_tokens":10,"total_tokens":74}}\n\ndata: [DONE]\n\n',
  ]);
}

async function testLoopCheckpoints() {
  const { ChatToolLoopGuard } = require("../dist/chat/api-chat-client");
  const signal = new AbortController().signal;
  const notices = [], restoredNotices = [], hardStops = [];
  const config = { maxToolRounds: 1, hardToolRoundLimit: 4, loopReviewAfterMs: 1000, loopReviewClock: () => 0 };
  const original = new ChatToolLoopGuard({ ...config, onToolLoopNotice: async n => { notices.push(n); return "continue"; } });
  await original.beforeRound(0, signal);
  original.record(undefined, "sample_probe", "{}", '{"ok":false}');
  original.record(undefined, "sample_probe", "{}", '{"ok":false}');
  original.remember("read_file", '{"path":"fixture"}', "read-one", "retained result", true, "v1");
  const checkpoint = JSON.parse(JSON.stringify(original.checkpoint()));
  const restored = new ChatToolLoopGuard({ ...config,
    onToolLoopNotice: async n => { restoredNotices.push(n); return "continue"; },
    onHardToolRoundLimit: event => hardStops.push(event) });
  restored.restoreCheckpoint(checkpoint);
  const messages = [{ role: "tool", tool_call_id: "read-one", content: "retained result" }];
  assert(restored.reuse("read_file", '{"path":"fixture"}', messages, "v1"));
  assert.strictEqual(restored.reuse("read_file", '{"path":"fixture"}', messages, "v2"), undefined);
  await original.beforeRound(1, signal); await restored.beforeRound(1, signal);
  assert.deepStrictEqual(restoredNotices, notices, "Failure/stall evidence survives JSON serialization and restore");
  await restored.beforeRound(4, signal); await restored.beforeRound(5, signal);
  assert.deepStrictEqual(hardStops, [{ limit: 4, rounds: 4 }], "Restore cannot reset or extend the hard round budget");
  await assert.rejects(restored.beforeRound(0, signal), /backwards/);
  const progress = new ChatToolLoopGuard({ maxToolRounds: 30 });
  await progress.beforeRound(0, signal);
  for (let round = 1; round <= 3; round++) {
    progress.record(undefined, "read_file", JSON.stringify({ path: `file-${round}` }), "same evidence");
    await progress.beforeRound(round, signal);
  }
  const continued = new ChatToolLoopGuard({ maxToolRounds: 30, onToolLoopNotice: async n => {
    assert.strictEqual(n.reason, "no-progress"); return "summarize";
  } });
  continued.restoreCheckpoint(JSON.parse(JSON.stringify(progress.checkpoint())));
  continued.record(undefined, "read_file", '{"path":"next-file"}', "same evidence");
  await continued.beforeRound(4, signal);
  assert.strictEqual(continued.summarizing, true, "Novelty and stale-round accounting must survive migration");
  for (const changed of [
    state => { state.boundary = 0; },
    state => { state.observed.push(state.observed[0]); },
    state => { state.currentRound = -2; },
    state => { state.config.hardToolRoundLimit = 100; },
    state => { state.extra = true; },
  ]) {
    const invalid = structuredClone(checkpoint); changed(invalid);
    const fresh = new ChatToolLoopGuard(config);
    const before = fresh.checkpoint();
    assert.throws(() => fresh.restoreCheckpoint(invalid), /checkpoint/);
    assert.deepStrictEqual(fresh.checkpoint(), before, "Invalid restoration cannot partially mutate the fresh guard");
  }
  assert.throws(() => new ChatToolLoopGuard({ ...config, maxToolRounds: 2 }).restoreCheckpoint(checkpoint), /configuration/);
  let decide;
  const reviewing = new ChatToolLoopGuard({ maxToolRounds: 1, onToolLoopNotice: () => new Promise(resolve => { decide = resolve; }) });
  const pending = reviewing.beforeRound(1, signal);
  try { assert.throws(() => reviewing.checkpoint(), /review/); }
  finally { decide("continue"); await pending; }
}

async function testToolLoop() {
  const { ChatToolLoopGuard, chatToolRoundLimit } = require("../dist/chat/api-chat-client");
  assert.strictEqual(chatToolRoundLimit(), 30);
  const signal = new AbortController().signal;
  const hardStops = [];
  const hardGuard = new ChatToolLoopGuard({ maxToolRounds: 1, loopReviewAfterMs: 1800000, hardToolRoundLimit: 2,
    onToolLoopNotice: async () => { throw new Error("A hard limit cannot be extended by review"); },
    onHardToolRoundLimit: receipt => hardStops.push(receipt) });
  await hardGuard.beforeRound(1, signal);
  assert.strictEqual(hardGuard.summarizing, false);
  await hardGuard.beforeRound(2, signal);
  assert.strictEqual(hardGuard.summarizing, true, "Explicit request limits override timed review and cannot be continued");
  await hardGuard.beforeRound(3, signal);
  assert.deepStrictEqual(hardStops, [{ limit: 2, rounds: 2 }], "The hard stop is recorded exactly once");
  for (const limit of [1, 1000]) {
    const edge = new ChatToolLoopGuard({ hardToolRoundLimit:limit, loopReviewAfterMs:1800000, loopExemptTools:["poll"] });
    for (let index = 0; index < 3; index++) edge.record(undefined, "poll", "{}", "waiting");
    await edge.beforeRound(limit - 1, signal); assert.strictEqual(edge.summarizing, false);
    await edge.beforeRound(limit, signal); assert.strictEqual(edge.summarizing, true, "Polling cannot bypass an exact hard boundary");
  }
  const renewed = new ChatToolLoopGuard({ hardToolRoundLimit:2, loopReviewAfterMs:1800000, onToolLoopNotice:async () => "continue" });
  for (let index = 0; index < 3; index++) renewed.record(undefined, "sample_probe", "{}", "same");
  await renewed.beforeRound(1, signal); assert.strictEqual(renewed.summarizing, false);
  await renewed.beforeRound(2, signal); assert.strictEqual(renewed.summarizing, true, "Stall-review continuation cannot renew the hard budget");
  for (const hardToolRoundLimit of [null, 0, -1, 1001, 1.5, "2", NaN]) {
    assert.throws(() => new ChatToolLoopGuard({ hardToolRoundLimit }), /tool round limit/);
  }
  const abortedHard = new AbortController(); abortedHard.abort();
  await assert.rejects(hardGuard.beforeRound(3, abortedHard.signal), /cancelled/, "Stop still aborts a final summary");
  let reviewTime = 0;
  const timedNotices = [];
  const timedGuard = new ChatToolLoopGuard({ maxToolRounds: 1, loopReviewAfterMs: 1800000, loopReviewClock: () => reviewTime,
    onToolLoopNotice: async notice => { timedNotices.push(notice); return "continue"; } });
  for (let index = 0; index < 3; index++) timedGuard.record(undefined, "sample_probe", "{}", "same");
  reviewTime = 1799999; await timedGuard.beforeRound(100, signal);
  assert.strictEqual(timedNotices.length, 1, "Proven repeated calls pause immediately, independently of the active-time review interval");
  reviewTime = 1800000; await timedGuard.beforeRound(101, signal);
  assert.strictEqual(timedNotices.length, 1); assert.strictEqual(timedNotices[0].reason, "stalled");
  for (let index = 0; index < 3; index++) timedGuard.record(undefined, "sample_probe", "{}", "same");
  await timedGuard.beforeRound(102, signal);
  assert.strictEqual(timedNotices.length, 2, "Continuation cannot suppress fresh repeated-call evidence");
  timedGuard.record(undefined, "sample_probe", "{}", "changed");
  reviewTime = 3600000; await timedGuard.beforeRound(103, signal);
  assert.strictEqual(timedNotices.length, 2, "Fresh results invalidate that tool's earlier loop evidence");
  for (let index = 0; index < 3; index++) timedGuard.record(undefined, "sample_probe", "{}", "same again");
  await timedGuard.beforeRound(104, signal); assert.strictEqual(timedNotices.length, 3);
  const timedCancellation = new ChatToolLoopGuard({ loopReviewAfterMs: 0, onToolLoopNotice: async () => "cancel" });
  for (let index = 0; index < 3; index++) timedCancellation.record(undefined, "sample_probe", "{}", "same");
  await assert.rejects(timedCancellation.beforeRound(0, signal), /cancelled by the user/);
  assert.throws(() => new ChatToolLoopGuard({ loopReviewAfterMs: NaN }), /non-negative/);
  const guardNotices = [];
  const guard = new ChatToolLoopGuard({ onToolLoopNotice: async notice => { guardNotices.push(notice); return "continue"; } });
  for (let index = 0; index < 30; index++) {
    guard.record(undefined, "sample_probe", JSON.stringify({ path: `file-${index}` }), "unchanged contents");
    await guard.beforeRound(index, signal);
  }
  assert.strictEqual(guardNotices.length, 0, "Different arguments represent progress, not a loop");
  await guard.beforeRound(30, signal);
  assert.deepStrictEqual(guardNotices, [{ reason: "round-limit", rounds: 30, limit: 30 }]);
  await guard.beforeRound(59, signal);
  assert.strictEqual(guardNotices.length, 1);
  await guard.beforeRound(60, signal);
  assert.strictEqual(guardNotices.length, 2, "Continuation grants a bounded new block, not unlimited execution");
  const progressNotices = [];
  const progressGuard = new ChatToolLoopGuard({ onToolLoopNotice: async notice => { progressNotices.push(notice); return "continue"; } });
  for (let index = 0; index < 6; index++) { progressGuard.record(undefined, "sample_probe", "{}", JSON.stringify({ progress: index })); await progressGuard.beforeRound(index, signal); }
  assert.strictEqual(progressNotices.length, 0, "Changing results must reset repetition detection");
  progressGuard.record(undefined, "sample_probe", '{"a":1,"b":2}', '{"content":"same","status":"ready"}');
  progressGuard.record(undefined, "sample_probe", '{"b":2,"a":1}', '{"status":"ready","content":"same"}');
  await progressGuard.beforeRound(7, signal);
  assert.strictEqual(progressNotices.length, 0);
  progressGuard.record(undefined, "sample_probe", '{"a":1,"b":2}', '{"content":"same","status":"ready"}');
  await progressGuard.beforeRound(8, signal);
  assert.strictEqual(progressNotices[0].reason, "stalled");
  assert.strictEqual(progressNotices[0].repeats, 3, "Canonical argument/result equality detects three unchanged attempts");
  const pollNotices = [];
  const pollGuard = new ChatToolLoopGuard({ maxToolRounds: 4, loopExemptTools: ["poll_status"], onToolLoopNotice: async notice => { pollNotices.push(notice); return "summarize"; } });
  for (let index = 0; index < 4; index++) { pollGuard.record(undefined, "poll_status", "{}", "waiting"); await pollGuard.beforeRound(index, signal); }
  assert.strictEqual(pollNotices.length, 0);
  await pollGuard.beforeRound(4, signal);
  assert.strictEqual(pollNotices[0].reason, "round-limit", "Polling exemptions must not bypass the round limit");
  assert.strictEqual(pollGuard.summarizing, true);
  const cancelledGuard = new ChatToolLoopGuard({ maxToolRounds: 1, onToolLoopNotice: async () => "cancel" });
  await assert.rejects(cancelledGuard.beforeRound(1, signal), /cancelled by the user/);
  let enteredDecision;
  const decisionEntered = new Promise(resolve => { enteredDecision = resolve; });
  const waitingController = new AbortController();
  const waitingGuard = new ChatToolLoopGuard({ maxToolRounds: 1, onToolLoopNotice: () => { enteredDecision(); return new Promise(() => {}); } });
  const pendingDecision = waitingGuard.beforeRound(1, waitingController.signal);
  await decisionEntered; waitingController.abort(); await assert.rejects(pendingDecision, /cancelled/);
  const calls = []; const stages = []; let round = 0; let output = "";
  const tools = [{ name: "sample_probe", description: "Read", parameters: { type: "object" }, execute: async args => { calls.push(args); return '{"content":"sample"}'; } }];
  await streamApiChat({ ...base, tools, maxOutputTokens: 100, onTool: event => stages.push(event), fetch: async (_, options) => {
    const payload = JSON.parse(options.body);
    if (round++ === 0) { assert.strictEqual(payload.tools[0].function.name, "sample_probe"); return toolEvents(); }
    assert.strictEqual(payload.messages[1].tool_calls[0].id, "call_1");
    assert.strictEqual(payload.messages[2].role, "tool");
    assert.strictEqual(payload.messages[2].content, '{"content":"sample"}');
    assert.strictEqual(payload.max_completion_tokens, 100, "Every inference gets the full configured output budget");
    return events([delta("verified"), done]);
  } }, text => { output += text; });
  assert.deepStrictEqual(calls, [{ path: "sample.txt" }]); assert.strictEqual(output, "verified");
  assert.deepStrictEqual(stages.map(event => event.status), ["running", "complete"]);
  const budgetTools = tools.map(tool => ({ ...tool, execute: async () => "Independent budget test result" }));
  {
    let inferences = 0, executions = 0, summary = "";
    const stops = [], httpBudgetPlans = [], httpBudgetReceipts = [], httpPrefixes = [];
    await streamApiChat({ ...base, tools:[{ ...tools[0], execute:async () => { executions++; return "Completed evidence"; } }],
      hardToolRoundLimit:2, maxToolRounds:1, loopReviewAfterMs:1800000,
      onHardToolRoundLimit: receipt => stops.push(receipt),
      beforeRound:messages => {
        httpBudgetPlans.push(messages.filter(message => message.content.startsWith("Inference rounds:")).map(message => message.content));
      },
      onTransportPrepared:receipt => httpBudgetReceipts.push(receipt),
      beforeFinish:() => { throw new Error("Summary cannot reopen an unresolved goal"); },
      fetch:async (_url, options) => {
        const payload = JSON.parse(options.body); inferences++;
        if (httpPrefixes.length) {
          const previous = httpPrefixes.at(-1);
          assert.deepStrictEqual(payload.messages.slice(0, previous.length), previous, "HTTP inference preserves the exact previously sent prefix");
        }
        httpPrefixes.push(payload.messages);
        const notices = payload.messages.filter(message => message.content.startsWith("Inference rounds:")).map(message => message.content);
        assert.deepStrictEqual(notices, httpBudgetPlans[inferences - 1], "HTTP planning and actual wire payload include the same budget");
        assert.strictEqual(httpBudgetReceipts.at(-1).inputTokens, 32 + Buffer.byteLength(JSON.stringify([payload.messages, payload.tools || []]), "utf8"),
          "HTTP receipts count the complete actual payload, including the advisory");
        if (inferences <= 2) {
          assert.deepStrictEqual(notices, Array.from({ length: inferences }, (_, round) => chatToolRoundBudgetNotice(round, 2)));
          return toolEvents("sample_probe", JSON.stringify({ path:`hard-${inferences}` }));
        }
        assert.strictEqual(inferences, 3); assert.strictEqual(payload.tools, undefined);
        assert.deepStrictEqual(notices, [chatToolRoundBudgetNotice(0, 2), chatToolRoundBudgetNotice(1, 2)], "Tool-free summary keeps the original prefix and appends the stop instruction");
        assert.match(payload.messages.at(-1).content, /unresolved work/);
        return events([delta("Evidence retained; unfinished work."), done]);
      },
    }, text => { summary += text; });
    assert.strictEqual(executions, 2); assert.strictEqual(summary, "Evidence retained; unfinished work.");
    assert.deepStrictEqual(stops, [{ limit:2, rounds:2 }]);
    let rogueExecutions = 0, rogueInferences = 0;
    await assert.rejects(streamApiChat({ ...base, hardToolRoundLimit:1, loopReviewAfterMs:1800000,
      tools:[{ ...tools[0], execute:async () => { rogueExecutions++; return "done"; } }],
      fetch:async () => { rogueInferences++; return toolEvents("sample_probe"); },
    }, () => {}), /final summary/);
    assert.strictEqual(rogueExecutions, 1); assert.strictEqual(rogueInferences, 2);
    const controller = new AbortController();
    let cancelExecutions = 0;
    await assert.rejects(streamApiChat({ ...base, signal:controller.signal, hardToolRoundLimit:1,
      tools:[{ ...tools[0], execute:async () => { cancelExecutions++; return "done"; } }],
      fetch:async (_url, options) => {
        if (JSON.parse(options.body).tools) return toolEvents();
        controller.abort();
        return events([delta("Must not finish after Stop"), done]);
      },
    }, () => {}), /cancelled/i);
    assert.strictEqual(cancelExecutions, 1);
  }
  let perInferenceRounds = 0; const inferenceBudgets = [];
  await streamApiChat({ ...base, tools: budgetTools, maxOutputTokens: 32, beforeRound: (_messages, budget) => inferenceBudgets.push(budget), fetch: async (_url, options) => {
    assert.strictEqual(JSON.parse(options.body).max_completion_tokens, 32);
    return ++perInferenceRounds <= 6 ? toolEvents("sample_probe", JSON.stringify({ path: `piece-${perInferenceRounds}` })) : events([delta("finished"), done]);
  } }, () => {});
  assert.deepStrictEqual(inferenceBudgets, Array(7).fill(32), "Measured tool-round usage must not accumulate against the task's next inference budget");
  let exceededTools = 0;
  await assert.rejects(streamApiChat({ ...base, tools: [{ ...tools[0], execute: async () => { exceededTools++; return "must not run"; } }], maxOutputTokens: 5,
    fetch: async () => toolEvents() }, () => {}), /per-inference token budget/);
  assert.strictEqual(exceededTools, 0, "Provider-reported over-budget output must not execute pending tools");
  await assert.rejects(streamApiChat({ ...base, fetch: async () => events([
    `data: ${JSON.stringify({ choices: [{ delta: { content: "Invalid usage" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: -1 } })}\n\n`, done,
  ]) }, () => {}), /invalid token usage/);
  let byteRounds = 0; let byteAnswer = "";
  await streamApiChat({ ...base, tools: budgetTools, maxOutputTokens: 65536, fetch: async () => {
    if (++byteRounds < 3) return toolEvents("sample_probe", JSON.stringify({ path: `long-${byteRounds}` }), "x".repeat(60_000));
    return events([delta("done"), done]);
  } }, text => { byteAnswer += text; });
  assert(byteAnswer.length > 100_000, "Inference storage limits must not become cumulative task limits");
  const exactByteLimit = "\u00e9".repeat(50_000);
  let exactByteOutput = "";
  await streamApiChat({ ...base, maxOutputTokens: 65536, fetch: async () => events([delta(exactByteLimit), done]) }, text => { exactByteOutput += text; });
  assert.strictEqual(Buffer.byteLength(exactByteOutput, "utf8"), 100_000, "A text-only inference may use the exact byte ceiling");
  await assert.rejects(streamApiChat({ ...base, maxOutputTokens: 65536, fetch: async () => events([delta(exactByteLimit + "x"), done]) }, () => {}), /100,000-byte/);
  let thirtyFetches = 0; let thirtyExecutions = 0; const thirtyNotices = [];
  await streamApiChat({ ...base, maxOutputTokens: 1024, tools: [{ ...tools[0], execute: async () => { thirtyExecutions++; return "completed"; } }], onToolLoopNotice: async notice => {
    thirtyNotices.push(notice); assert.strictEqual(thirtyExecutions, 30, "The 31st tool must not execute before confirmation"); return "continue";
  }, fetch: async () => ++thirtyFetches <= 31 ? toolEvents("sample_probe", JSON.stringify({ path: `sample-${thirtyFetches}` })) : events([delta("done"), done]) }, () => {});
  assert.strictEqual(thirtyExecutions, 31);
  assert.deepStrictEqual(thirtyNotices, [{ reason: "round-limit", rounds: 30, limit: 30 }]);
  let batchFetches = 0; let batchExecutions = 0; const batchNotices = [];
  await streamApiChat({ ...base, maxOutputTokens: 4096, tools: [{ ...tools[0], execute: async () => { batchExecutions++; return "same result"; } }], onToolLoopNotice: async notice => {
    batchNotices.push(notice); assert.strictEqual(batchExecutions, 3); return "summarize";
  }, fetch: async (_url, options) => {
    if (++batchFetches === 1) return events([`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: Array.from({ length: 5 }, (_, index) => ({ index, id: `batch-${index}`, type: "function", function: { name: "sample_probe", arguments: "{}" } })) }, finish_reason: "tool_calls" }] })}\n\n`, "data: [DONE]\n\n"]);
    const payload = JSON.parse(options.body); assert.strictEqual(payload.tools, undefined);
    assert.strictEqual(payload.messages.filter(message => message.role === "tool" && message.content.includes("Not executed")).length, 2);
    return events([delta("Three results retained"), done]);
  } }, () => {});
  assert.strictEqual(batchExecutions, 3, "The fourth HTTP call in the same batch must await approval");
  assert.strictEqual(batchNotices.length, 1);
  assert.strictEqual(batchNotices[0].reason, "stalled");
  round = 0;
  await streamApiChat({ ...base, tools, fetch: async (_, options) => {
    if (round++ === 0) return toolEvents("disabled_tool");
    assert.match(JSON.parse(options.body).messages[2].content, /not enabled/);
    return events([delta("blocked"), done]);
  } }, () => {});
  assert.strictEqual(calls.length, 1);
  await assert.rejects(streamApiChat({ ...base, fetch: async () => toolEvents() }, () => {}), /not enabled/);
  const beforeRoundLimit = calls.length;
  await assert.rejects(streamApiChat({ ...base, tools, maxToolRounds: 2, fetch: async () => toolEvents(), maxOutputTokens: 100 }, () => {}), /final summary/);
  assert.strictEqual(calls.length - beforeRoundLimit, 2, "A noncompliant final summary must never execute an extra tool");
  let summaryRounds = 0;
  let summaryAnswer = "";
  const beforeSummary = calls.length;
  const repeatedNotices = [];
  await streamApiChat({ ...base, tools, maxToolRounds: 9, maxOutputTokens: 1024, onToolLoopNotice: async notice => { repeatedNotices.push(notice); return notice.reason === "stalled" ? "continue" : "summarize"; }, fetch: async (_, options) => {
    const payload = JSON.parse(options.body);
    summaryRounds++;
    if (payload.tools) return toolEvents();
    assert.strictEqual(summaryRounds, 10);
    assert.match(payload.messages.at(-1).content, /tool-call round budget/);
    return events([delta("Notes found in completed retrieval results"), done]);
  } }, text => { summaryAnswer += text; });
  assert.strictEqual(calls.length - beforeSummary, 9);
  assert.strictEqual(summaryAnswer, "Notes found in completed retrieval results");
  assert.deepStrictEqual(repeatedNotices.map(notice => notice.reason), ["stalled", "stalled", "round-limit"]);
  for (const maxToolRounds of [0, -1, 1001, 1.5]) await assert.rejects(streamApiChat({ ...base, maxToolRounds }, () => {}), /tool round limit/);
  const beforeBudgetLimit = calls.length;
  let smallBudgetRounds = 0;
  await streamApiChat({ ...base, tools, fetch: async (_, options) => {
    assert.strictEqual(JSON.parse(options.body).max_completion_tokens, 10);
    return ++smallBudgetRounds <= 2 ? toolEvents() : events([delta("done"), done]);
  }, maxOutputTokens: 10 }, () => {});
  assert.strictEqual(calls.length - beforeBudgetLimit, 2, "Two valid inferences may together exceed one inference's configured output budget.");
  const boundaryOrder = [];
  let boundaryRounds = 0;
  await streamApiChat({ ...base, tools: [{ ...tools[0], execute: async () => { boundaryOrder.push("tool"); return "ok"; } }],
    afterRound: async () => { await new Promise(resolve => setTimeout(resolve, 5)); boundaryOrder.push("review"); },
    fetch: async () => ++boundaryRounds === 1 ? toolEvents() : events([delta("done"), done]) }, () => {});
  assert.deepStrictEqual(boundaryOrder, ["review", "tool", "review"], "Activity review must finish after each inference and before pending tool effects or response completion.");
  let finalRoundReviewed = false;
  await streamApiChat({ ...base, afterRound: async () => { await new Promise(resolve => setTimeout(resolve, 5)); finalRoundReviewed = true; },
    fetch: async () => events([delta("done"), done]) }, () => {});
  assert.equal(finalRoundReviewed, true, "Final inference rounds must also pass through activity review before the response completes.");
  let partialWritingOutput = "";
  await assert.rejects(streamApiChat({ ...base, maxOutputTokens: 1024, fetch: async (_, options) => {
    assert.strictEqual(JSON.parse(options.body).max_completion_tokens, 1024);
    return events([delta("partial writing"), 'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n']);
  } }, text => { partialWritingOutput += text; }), /stopped with length/);
  assert.strictEqual(partialWritingOutput, "partial writing");
  let checks = 0;
  await assert.rejects(streamApiChat({ ...base, tools, beforeRound: () => { if (++checks > 1) throw new Error("context exhausted"); }, fetch: async () => toolEvents() }, () => {}), /context exhausted/);
  let executing;
  const entered = new Promise(resolve => { executing = resolve; });
  const controller = new AbortController();
  const pending = streamApiChat({ ...base, signal: controller.signal, tools: [{ ...tools[0], execute: () => { executing(); return new Promise(() => {}); } }], fetch: async () => toolEvents() }, () => {});
  await entered; controller.abort(); await assert.rejects(pending, /cancelled/);
  console.log("API chat tool loop tests passed: fragmented calls, disabled tools, budgets, round limits and cancellation.");
}

async function testNativeTools() {
  const Module = require("module"), originalLoad = Module._load;
  let builtins;
  try {
    Module._load = function(name, ...rest) { return name === "vscode" ? {} : originalLoad.call(this, name, ...rest); };
    builtins = require("../dist/chat/api-chat-tools");
  } finally { Module._load = originalLoad; }
  const { createBuiltinTools, relativeToolPath } = builtins;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm builtin tools "));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-outside-"));
  fs.mkdirSync(path.join(directory, "nested"));
  fs.writeFileSync(path.join(directory, "nested", "sample.txt"), "first\nneedle\nlast");
  fs.writeFileSync(path.join(outside, "secret.txt"), "outside");
  const documents = new Map(); let approval = "Apply edit"; let applied = 0; let pendingApproval;
  const uri = fsPath => ({ fsPath, scheme: "file" });
  const host = {
    Uri: { file: uri, joinPath: (root, ...parts) => uri(path.join(root.fsPath, ...parts)) },
    CancellationTokenSource: class { token = {}; cancel() {} dispose() {} },
    RelativePattern: class { constructor(root, glob) { this.root = root; this.glob = glob; } },
    Range: class { constructor(start, end) { this.start = start; this.end = end; } },
    WorkspaceEdit: class { replace(target, range, replacement) { this.change = { target, range, replacement }; } },
    window: { showWarningMessage: async () => {
      if (approval === "stale") { documents.get(path.join(directory, "nested", "sample.txt")).version++; return "Apply edit"; }
      if (approval === "save-stale") { documents.get(path.join(directory, "nested", "sample.txt")).version++; return "Save file"; }
      if (approval === "pending") { pendingApproval(); return new Promise(() => {}); }
      return approval;
    } },
    workspace: {
      isTrusted: true, workspaceFolders: [{ uri: uri(directory) }], fs: { stat: async target => fs.promises.stat(target.fsPath) },
      getConfiguration: () => ({ get: (_key, fallback) => fallback }),
      get textDocuments() { return [...documents.values()]; },
      findFiles: async () => [uri(path.join(directory, "nested", "sample.txt"))],
      openTextDocument: async target => {
        if (!documents.has(target.fsPath)) { const document = { uri: target, text: fs.readFileSync(target.fsPath, "utf8"), version: 1, getText() { return this.text; }, positionAt: value => value, async save() { fs.writeFileSync(this.uri.fsPath, this.text); return true; } }; documents.set(target.fsPath, document); }
        return documents.get(target.fsPath);
      },
      applyEdit: async edit => { applied++; const { target, range, replacement } = edit.change; const document = documents.get(target.fsPath); document.text = document.text.slice(0, range.start) + replacement + document.text.slice(range.end); document.version++; return true; },
    },
  };
  try {
    assert.deepStrictEqual(createBuiltinTools([], host), []);
    const questionStates = []; let selectQuestion = items => items[0]; let answerQuestion = () => "custom answer";
    const questionHost = { ...host, window: { ...host.window, showQuickPick: async (items, options) => selectQuestion(items, options), showInputBox: async options => answerQuestion(options) } };
    const ask = createBuiltinTools(["ask_user"], questionHost, (name, waiting) => questionStates.push({ name, waiting }))[0];
    const question = { question: "Choose validation", options: ["Unit test", "Browser check"] };
    const askResult = await ask.execute(question, new AbortController().signal);
    assert.deepStrictEqual(JSON.parse(askResult), { selected: ["Unit test"], freeText: null, cancelled: false });
    selectQuestion = items => items.slice(0, 2);
    assert.deepStrictEqual(JSON.parse(await ask.execute({ ...question, multiSelect: true }, new AbortController().signal)).selected, question.options);
    selectQuestion = items => items[2];
    assert.strictEqual(JSON.parse(await ask.execute(question, new AbortController().signal)).freeText, "custom answer");
    answerQuestion = () => undefined;
    assert.strictEqual(JSON.parse(await ask.execute(question, new AbortController().signal)).cancelled, true);
    selectQuestion = () => undefined;
    assert.strictEqual(JSON.parse(await ask.execute(question, new AbortController().signal)).cancelled, true);
    await assert.rejects(ask.execute({ ...question, options: ["same", "same"] }, new AbortController().signal), /distinct/);
    let questionOpened; const questionReady = new Promise(resolve => { questionOpened = resolve; });
    selectQuestion = () => { questionOpened(); return new Promise(() => {}); };
    const questionController = new AbortController(); const pendingQuestion = ask.execute(question, questionController.signal);
    await questionReady; questionController.abort(); await assert.rejects(pendingQuestion, /cancelled/);
    assert.deepStrictEqual(questionStates.slice(-2), [{ name: "ask_user", waiting: true }, { name: "ask_user", waiting: false }]);
    assert.strictEqual(relativeToolPath("nested\\sample.txt"), "nested/sample.txt");
    for (const value of ["../outside", "/etc/passwd", "C:\\secret", ".env", "nested/.secret", "key.pem", "node_modules/a"]) assert.throws(() => relativeToolPath(value));
    const approvals = [];
    const changes = [];
    const tools = createBuiltinTools(["read_file", "find_files", "search_text", "replace_text", "save_file", "run_process"], host, (name, waiting) => approvals.push({ name, waiting }), change => changes.push(change));
    const run = (name, args, signal = new AbortController().signal) => tools.find(tool => tool.name === name).execute(args, signal);
    fs.mkdirSync(path.join(directory,"Board.assets"));
    fs.writeFileSync(path.join(directory,"Board.assets/pkm-todo-board.json"),"{}");
    fs.writeFileSync(path.join(directory,"Board.md"),"# Board");
    for (const [file,original] of [["Board.assets/pkm-todo-board.json","{}"],["Board.md","# Board"]]) {
      assert(JSON.parse(await run("read_file",{path:file})).content.includes(original),"Todo files remain viewable");
      await assert.rejects(run("replace_text",{path:file,oldText:original,newText:"tampered"}),/structured Todo APIs/);
      await assert.rejects(run("save_file",{path:file,expectedHash:require("node:crypto").createHash("sha256").update(original).digest("hex")}),/structured Todo APIs/);
      assert.equal(fs.readFileSync(path.join(directory,file),"utf8"),original);
    }
    assert.strictEqual(JSON.parse(await run("read_file", { path: "nested\\sample.txt", startLine: 2, endLine: 2 })).content, "needle");
    const largeText = Array.from({ length: 4000 }, (_, index) => `line-${index + 1} ${"x".repeat(70)}`).join("\n");
    fs.writeFileSync(path.join(directory, "nested", "large.ts"), largeText);
    const large = JSON.parse(await run("read_file", { path: "nested/large.ts", startLine: 3270, endLine: 3280 }));
    assert.strictEqual(large.totalLines, 4000);
    assert.strictEqual(large.content, largeText.split("\n").slice(3269, 3280).join("\n"));
    assert.strictEqual(large.endLine, 3280);
    assert.strictEqual(large.nextStartLine, 3281);
    assert.strictEqual(large.contentTruncated, false);
    const next = JSON.parse(await run("read_file", { path: "nested/large.ts", startLine: large.nextStartLine, endLine: 3281 }));
    assert(next.content.startsWith("line-3281 "));
    const findFiles = host.workspace.findFiles;
    try {
      host.workspace.findFiles = async () => [uri(path.join(directory, "nested", "large.ts"))];
      const located = JSON.parse(await run("search_text", { query: "line-3270 ", glob: "nested/large.ts" }));
      assert.strictEqual(located.matches[0].line, 3270, "Targeted search must locate evidence inside files larger than the edit limit");
    } finally { host.workspace.findFiles = findFiles; }
    fs.writeFileSync(path.join(directory, "nested", "escaped.txt"), '"'.repeat(15000) + "\nlast");
    const clippedRaw = await run("read_file", { path: "nested/escaped.txt", startLine: 1, endLine: 2 });
    const clipped = JSON.parse(clippedRaw);
    assert(clippedRaw.length <= 16000, "JSON escaping must not exceed the tool result envelope");
    assert(clipped.content.length <= 12000);
    assert.strictEqual(clipped.contentTruncated, true);
    assert.strictEqual(clipped.endLine, 1, "The range end describes the displayed content, not the requested unseen lines");
    assert.strictEqual(clipped.nextStartLine, undefined, "A partial line never authorizes skipping undisplayed text");
    await assert.rejects(run("read_file", { path: "nested/large.ts", startLine: 4001 }), /4000 lines/);
    const largeTools = createBuiltinTools(["replace_text", "save_file"], host, undefined, undefined, async () => true);
    const largeRun = (name, args) => largeTools.find(tool => tool.name === name).execute(args, new AbortController().signal);
    const largeEdit = JSON.parse(await largeRun("replace_text", { path:"nested/large.ts", oldText:"line-3270 ", newText:"edited-3270 " }));
    assert.equal(largeEdit.applied, true);
    assert.equal(largeEdit.saved, false);
    assert.equal(fs.readFileSync(path.join(directory, "nested/large.ts"), "utf8"), largeText, "large edits remain unsaved until separately approved");
    assert.equal(JSON.parse(await largeRun("save_file", { path:"nested/large.ts", expectedHash:largeEdit.afterHash })).saved, true);
    assert.equal(fs.readFileSync(path.join(directory, "nested/large.ts"), "utf8"), largeText.replace("line-3270 ", "edited-3270 "));
    await assert.rejects(largeRun("replace_text", { path:"nested/large.ts", oldText:"edited-3270 ", newText:"x".repeat(16000) }), /bounded replacement/);
    const largeDocument = documents.get(path.join(directory, "nested/large.ts"));
    const previousText = largeDocument.text;
    const cap = 16 * 1024 * 1024;
    largeDocument.text = "x".repeat(cap - 4) + "edge";
    await assert.rejects(largeRun("replace_text", { path:"nested/large.ts", oldText:"edge", newText:"edge!" }), /Edited file would exceed 16 MiB/);
    await assert.rejects(largeRun("replace_text", { path:"nested/large.ts", oldText:"edge", newText:"edge\u754c" }), /Edited file would exceed 16 MiB/);
    assert.equal(JSON.parse(await largeRun("replace_text", { path:"nested/large.ts", oldText:"edge", newText:"EDGE" })).applied, true,
      "an edit whose entire resulting document is exactly 16 MiB remains admissible");
    largeDocument.text += "!";
    await assert.rejects(largeRun("replace_text", { path:"nested/large.ts", oldText:"edge", newText:"same" }), /document exceeds the 16 MiB/);
    await assert.rejects(largeRun("save_file", { path:"nested/large.ts", expectedHash:largeEdit.afterHash }), /document exceeds the 16 MiB/);
    largeDocument.text = previousText;
    fs.writeFileSync(path.join(directory, "nested", "binary.txt"), "text\0binary");
    await assert.rejects(run("read_file", { path: "nested/binary.txt" }), /binary/);
    const oversized = path.join(directory, "nested", "oversized.txt");
    fs.closeSync(fs.openSync(oversized, "w"));
    fs.truncateSync(oversized, 16 * 1024 * 1024 + 1);
    await assert.rejects(run("read_file", { path: "nested/oversized.txt" }), /16 MiB/);
    await assert.rejects(largeRun("replace_text", { path:"nested/oversized.txt", oldText:"text", newText:"edit" }), /16 MiB/);
    await assert.rejects(largeRun("save_file", { path:"nested/oversized.txt", expectedHash:largeEdit.afterHash }), /16 MiB/);
    assert.strictEqual(documents.has(oversized), false, "Oversized files must not be opened");
    assert.deepStrictEqual(JSON.parse(await run("find_files", {})).files, ["nested/sample.txt"]);
    assert.strictEqual(JSON.parse(await run("search_text", { query: "needle" })).matches[0].line, 2);
    {
      let cancelled = 0, opened = 0;
      const stalledHost = { ...host,
        CancellationTokenSource: class { token = {}; cancel() { cancelled++; } dispose() {} },
        workspace: { ...host.workspace, findFiles: () => new Promise(() => {}),
          openTextDocument: async () => { opened++; throw new Error("Discovery did not admit a read."); } },
      };
      const stalled = createBuiltinTools(["find_files", "search_text"], stalledHost);
      const schedule = global.setTimeout;
      try {
        global.setTimeout = (callback, milliseconds, ...args) => {
          if (milliseconds === 30000) return schedule(callback, 0, ...args);
          return schedule(callback, milliseconds, ...args);
        };
        for (const tool of stalled) await assert.rejects(tool.execute(
          tool.name === "search_text" ? { query:"needle" } : {}, new AbortController().signal), /discovery timed out after 30 seconds/);
      } finally { global.setTimeout = schedule; }
      assert.equal(cancelled, 2, "Timed-out discovery cancels each native search.");
      assert.equal(opened, 0, "A timeout never reads a result or reports empty success.");
      const stopped = new AbortController();
      const cancelledSearch = stalled[0].execute({}, stopped.signal);
      stopped.abort();
      await assert.rejects(cancelledSearch, /cancelled/);
      assert.equal(cancelled, 4, "Caller cancellation and final cleanup both cancel the native search token.");
    }
    await assert.rejects(run("read_file", { path: path.join(outside, "secret.txt") }), /declined/);
    assert.strictEqual(documents.has(path.join(outside, "secret.txt")), false, "Unapproved outside files must not be opened");
    await assert.rejects(run("read_file", { path: "nested/sample.txt", endLine: 201 }), /200/);
    if (process.platform !== "win32") {
      fs.symlinkSync(path.join(outside, "secret.txt"), path.join(directory, "linked.txt"));
      await assert.rejects(run("read_file", { path: "linked.txt" }), /outside/i);
    }
    const boundaryCalls = [];
    let grantOutside = false;
    const boundaryTools = createBuiltinTools(["read_file", "list_directory", "replace_text", "save_file"], host, undefined, undefined, async (name, prompt, detail, signal, boundary) => {
      boundaryCalls.push({ name, boundary });
      return boundary === "workspace" || grantOutside;
    });
    const boundaryRun = (name, args) => boundaryTools.find(tool => tool.name === name).execute(args, new AbortController().signal);
    for (const args of [{}, { path: "" }, { path: "." }]) {
      const rootListing = JSON.parse(await boundaryRun("list_directory", args));
      assert.strictEqual(rootListing.path, fs.realpathSync(directory));
      assert(rootListing.entries.some(entry => entry.name === "nested" && entry.type === "directory"));
    }
    assert.deepStrictEqual(boundaryCalls, [], "Default directory listings never ask for outside-workspace access");
    await assert.rejects(boundaryRun("list_directory", { path: null }), /bounded filesystem path/);
    await boundaryRun("read_file", { path: "nested/sample.txt" });
    assert.strictEqual(boundaryCalls.length, 0, "Local reads need no outside grant");
    await assert.rejects(boundaryRun("read_file", { path: path.join(outside, "secret.txt") }), /declined/);
    await assert.rejects(boundaryRun("list_directory", { path: outside }), /declined/);
    grantOutside = true;
    const listing = JSON.parse(await boundaryRun("list_directory", { path: outside }));
    assert(listing.entries.some(entry => entry.name === "secret.txt" && entry.type === "file"));
    assert(!JSON.stringify(listing).includes('"content"'), "Directory listing must not read file bodies");
    assert.strictEqual(JSON.parse(await boundaryRun("read_file", { path: path.join(outside, "secret.txt") })).content, "outside");
    assert.strictEqual(JSON.parse(await boundaryRun("read_file", { path: path.relative(directory, path.join(outside, "secret.txt")) })).content, "outside");
    if (process.platform !== "win32") assert.strictEqual(JSON.parse(await boundaryRun("read_file", { path: "linked.txt" })).content, "outside");
    const outsideEdit = JSON.parse(await boundaryRun("replace_text", { path: path.join(outside, "secret.txt"), oldText: "outside", newText: "authorized edit" }));
    await boundaryRun("save_file", { path: path.join(outside, "secret.txt"), expectedHash: outsideEdit.afterHash });
    assert.strictEqual(fs.readFileSync(path.join(outside, "secret.txt"), "utf8"), "authorized edit");
    assert.ok(boundaryCalls.every(call => call.boundary === "outside-workspace"));
    fs.writeFileSync(path.join(outside, ".env"), "fixture-only");
    assert(!JSON.parse(await boundaryRun("list_directory", { path: outside })).entries.some(entry => entry.name === ".env"));
    await assert.rejects(boundaryRun("list_directory", { path: path.join(outside, ".env") }), /excluded/);
    const bulk = path.join(outside, "bulk");
    fs.mkdirSync(bulk);
    for (let index = 0; index < 205; index++) fs.writeFileSync(path.join(bulk, `entry-${index}.txt`), "");
    const boundedListing = JSON.parse(await boundaryRun("list_directory", { path: bulk }));
    assert.equal(boundedListing.entries.length, 200);
    assert.equal(boundedListing.truncated, true);
    const cancelledDirectory = new AbortController(); cancelledDirectory.abort();
    await assert.rejects(boundaryTools.find(tool => tool.name === "list_directory").execute({ path: outside }, cancelledDirectory.signal), /cancelled/);
    await assert.rejects(boundaryRun("read_file", { path: path.join(outside, ".env") }), /excluded/);
    if (process.platform !== "win32") {
      fs.symlinkSync(path.join(outside, ".env"), path.join(directory, "sensitive-link.txt"));
      await assert.rejects(boundaryRun("read_file", { path: "sensitive-link.txt" }), /excluded/);
      const swapping = createBuiltinTools(["read_file"], host, undefined, undefined, async () => {
        fs.unlinkSync(path.join(directory, "linked.txt"));
        fs.symlinkSync(path.join(outside, ".env"), path.join(directory, "linked.txt"));
        return true;
      })[0];
      await assert.rejects(swapping.execute({ path: "linked.txt" }, new AbortController().signal), /changed after approval/);
    }
    applied = 0;
    const edit = { path: "nested/sample.txt", oldText: "needle", newText: "changed" };
    approval = undefined; await assert.rejects(run("replace_text", edit), /declined/); assert.strictEqual(applied, 0);
    approval = "stale"; await assert.rejects(run("replace_text", edit), /changed after/); assert.strictEqual(applied, 0);
    approval = "pending"; const entered = new Promise(resolve => { pendingApproval = resolve; }); const controller = new AbortController();
    const pending = run("replace_text", edit, controller.signal); await entered; controller.abort(); await assert.rejects(pending, /cancelled/); assert.strictEqual(applied, 0);
    assert.deepStrictEqual(approvals.slice(-2), [{ name: "replace_text", waiting: true }, { name: "replace_text", waiting: false }]);
    assert.deepStrictEqual(changes, [], "Declined, stale or cancelled edits must not be attributed");
    approval = "Apply edit"; const result = JSON.parse(await run("replace_text", edit));
    assert.strictEqual(result.saved, false); assert.strictEqual(applied, 1);
    assert.strictEqual(changes.length, 1); assert.strictEqual(result.added, 1); assert.strictEqual(result.removed, 1);
    assert.strictEqual(result.attribution, "exact"); assert.notStrictEqual(result.beforeHash, result.afterHash);
    assert.strictEqual(result.beforeHash.length, 64);
    const noChange = JSON.parse(await run("replace_text", { ...edit, oldText: "changed", newText: "changed" }));
    assert.strictEqual(noChange.added, 0); assert.strictEqual(noChange.removed, 0);
    const literal = JSON.parse(await run("replace_text", { ...edit, oldText: "changed", newText: "$&\nsecond" }));
    assert.strictEqual(literal.added, 2); assert.strictEqual(literal.removed, 1);
    assert.match(fs.readFileSync(path.join(directory, "nested", "sample.txt"), "utf8"), /needle/);
    await assert.rejects(run("save_file", { path: "nested/sample.txt", expectedHash: result.afterHash }), /content changed/);
    approval = undefined; await assert.rejects(run("save_file", { path: "nested/sample.txt", expectedHash: literal.afterHash }), /declined/);
    assert.match(fs.readFileSync(path.join(directory, "nested", "sample.txt"), "utf8"), /needle/);
    approval = "save-stale"; await assert.rejects(run("save_file", { path: "nested/sample.txt", expectedHash: literal.afterHash }), /changed after/);
    approval = "Save file"; const saved = JSON.parse(await run("save_file", { path: "nested/sample.txt", expectedHash: literal.afterHash }));
    assert.strictEqual(saved.saved, true); assert.strictEqual(saved.afterHash, literal.afterHash);
    assert.match(fs.readFileSync(path.join(directory, "nested", "sample.txt"), "utf8"), /\$&\nsecond/);
    const program = { program: process.execPath, arguments: ["-e", "console.log(JSON.stringify({cwd:process.cwd(),args:process.argv.slice(1),secret:!!process.env.PKM_TOOL_FIXTURE_SECRET}))", "argument with spaces", "literal;not-a-shell"] };
    approval = undefined; await assert.rejects(run("run_process", program), /declined/);
    const oldSecret = process.env.PKM_TOOL_FIXTURE_SECRET; process.env.PKM_TOOL_FIXTURE_SECRET = "test-only";
    try {
      approval = "Run program"; const processResult = JSON.parse(await run("run_process", program));
      assert.deepStrictEqual(approvals.slice(-2), [{ name: "run_process", waiting: true }, { name: "run_process", waiting: false }]);
      assert.strictEqual(processResult.exitCode, 0); const printed = JSON.parse(processResult.stdout);
      assert.deepStrictEqual(printed.args, ["argument with spaces", "literal;not-a-shell"]); assert.strictEqual(printed.secret, false);
      assert.strictEqual(printed.cwd, fs.realpathSync(directory));
      approval = undefined;
      await assert.rejects(run("run_process", { ...program, cwd: outside }), /declined/);
      approval = "Run program";
      const outsideProcess = JSON.parse(await run("run_process", { ...program, cwd: outside }));
      assert.strictEqual(JSON.parse(outsideProcess.stdout).cwd, fs.realpathSync(outside));
      const verboseTools = createBuiltinTools(["run_process"], host, undefined, undefined, async () => true, undefined, path.join(directory, "process-evidence"));
      const verbose = JSON.parse(await verboseTools[0].execute({
        ...program, arguments: ["-e", "process.stdout.write('A'.repeat(7000));process.stderr.write('B'.repeat(7000));console.log('STDOUT_END');console.error('STDERR_END')"],
      }, new AbortController().signal));
      assert.strictEqual(verbose.exitCode, 0);
      assert.strictEqual(verbose.truncated, true);
      assert.match(verbose.stdout, /STDOUT_END/);
      assert.match(verbose.stderr, /STDERR_END/);
      assert(fs.statSync(verbose.stdoutLog).size > 7000);
      assert(fs.statSync(verbose.stderrLog).size > 7000);
      await assert.rejects(run("run_process", { ...program, arguments: ["-e", "setInterval(()=>{},1000)"], timeoutSeconds: 1 }), /timed out/);
      const controller = new AbortController(); const marker = path.join(directory, "started");
      const started = new Promise(resolve => { fs.watchFile(marker, { interval: 50, persistent: false }, current => { if (current.size) resolve(); }); });
      const pending = run("run_process", { ...program, arguments: ["-e", "require('fs').writeFileSync('started',String(process.pid));setInterval(()=>{},1000)"] }, controller.signal);
      try { await started; controller.abort(); await assert.rejects(pending, /cancelled/); } finally { fs.unwatchFile(marker); controller.abort(); }
    } finally { if (oldSecret === undefined) delete process.env.PKM_TOOL_FIXTURE_SECRET; else process.env.PKM_TOOL_FIXTURE_SECRET = oldSecret; }
    host.workspace.isTrusted = false; await assert.rejects(run("read_file", { path: "nested/sample.txt" }), /trusted/);
    host.workspace.isTrusted = true; host.workspace.workspaceFolders[0].uri.scheme = "virtual";
    await assert.rejects(run("read_file", { path: "nested/sample.txt" }), /filesystem-backed/);
    console.log("API chat builtin tests passed: workspace boundaries, Windows path syntax, symlinks, approved edits/processes, argv/environment isolation, timeout and cancellation.");
  } finally { fs.rmSync(directory, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
}

async function testMcp() {
  const { connectApiChatMcp, mcpUrl } = require("../dist/chat/api-chat-mcp");
  const http = require("http"); let executed = 0; let deny = false; let hanging; let discoveryMode = "normal";
  const token = "fixture-bearer-not-a-real-secret";
  const server = http.createServer((request, response) => {
    assert.strictEqual(request.headers.authorization, `Bearer ${token}`);
    if (request.method !== "POST") { response.writeHead(405); response.end(); return; }
    let body = ""; request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      const message = JSON.parse(body); let result;
      if (message.id === undefined) { response.writeHead(202); response.end(); return; }
      if (message.method === "initialize") result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } };
      if (message.method === "tools/list") {
        if (discoveryMode === "endless") {
          const result = { tools: [], nextCursor: String(Number(message.params?.cursor || 0) + 1) };
          setTimeout(() => {
            if (!response.destroyed) {
              response.writeHead(200, { "Content-Type": "application/json" });
              response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
            }
          }, 20);
          return;
        }
        const tool = { name: message.params?.cursor ? "inspect" : "echo", description: "Fixture tool", inputSchema: { type: "object", properties: { value: { type: "string" } } }, annotations: { readOnlyHint: true } };
        result = discoveryMode === "overflow" ? { tools: Array.from({ length: 513 }, (_, index) => ({ ...tool, name: `tool_${index}` })) }
          : { tools: [tool], ...(!message.params?.cursor || discoveryMode === "repeat" ? { nextCursor: "second-page" } : {}) };
      }
      if (message.method === "tools/call") {
        executed++;
        if (message.params.arguments.value === "hang") { hanging(); return; }
        result = { content: [{ type: "text", text: token + ":" + message.params.arguments.value }] };
      }
      response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let connection;
  try {
    assert.throws(() => mcpUrl("http://example.test/mcp"), /HTTPS/);
    assert.throws(() => mcpUrl("https://example.test/mcp?token=secret"), /credentials/);
    const controller = new AbortController();
    connection = await connectApiChatMcp({ id: "fixture", label: "Local fixture", url: `http://127.0.0.1:${server.address().port}/mcp`, enabled: true, tools: ["echo"] }, 0, token, controller.signal, async () => { if (deny) throw new Error("declined"); });
    assert.strictEqual(connection.tools[0].remoteName, "echo");
    assert.deepStrictEqual(connection.tools.map(tool => tool.remoteName), ["echo", "inspect"]);
    assert.strictEqual(connection.truncated, false);
    discoveryMode = "repeat";
    await assert.rejects(connectApiChatMcp({ id: "repeated", label: "Repeated cursor", url: `http://127.0.0.1:${server.address().port}/mcp`, enabled: true, tools: [] }, 1, token, controller.signal, async () => {}), /connection.*failed/i);
    discoveryMode = "overflow";
    await assert.rejects(connectApiChatMcp({ id: "overflow", label: "Overflow", url: `http://127.0.0.1:${server.address().port}/mcp`, enabled: true, tools: [] }, 1, token, controller.signal, async () => {}), /connection.*failed/i);
    discoveryMode = "endless";
    const discoveryStartedAt = Date.now();
    await assert.rejects(connectApiChatMcp({
      id: "endless", label: "Endless pages", url: `http://127.0.0.1:${server.address().port}/mcp`, enabled: true, tools: [],
    }, 1, token, controller.signal, async () => {}, undefined, { discoveryTimeoutMs: 150 }),
    /discovery deadline exceeded.*no content tool/);
    assert(Date.now() - discoveryStartedAt < 1000);
    assert.equal(executed, 0, "discovery timeout cannot invoke a tool or replay a write");
    discoveryMode = "normal";
    const result = await connection.tools[0].execute({ value: "hello" }, controller.signal);
    assert.match(result, /hello/); assert(!result.includes(token)); assert.strictEqual(executed, 1);
    await assert.rejects(connection.tools[0].execute({ value: "hello" }, controller.signal), /Duplicate/); assert.strictEqual(executed, 1);
    deny = true; await assert.rejects(connection.tools[0].execute({ value: "denied" }, controller.signal), /declined/); assert.strictEqual(executed, 1); deny = false;
    const entered = new Promise(resolve => { hanging = resolve; });
    const pending = connection.tools[0].execute({ value: "hang" }, controller.signal); await entered; controller.abort();
    await assert.rejects(pending, /may already have occurred/);
    console.log("API chat MCP tests passed: HTTP discovery/execution, native approval boundary, duplicate protection, credential redaction and cancellation.");
  } finally { await connection?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

async function testVscodeTools() {
  const { createVscodeTools, pkmToolGroup, groupVscodeTools, pkmToolSets, ensurePkmMcpTools } = require("../dist/chat/api-chat-mcp");
  const groupedNames = [
    ["mcp_pkm_list_skills", "skills"], ["mcp_pkm_skill_context", "skills"],
    ["mcp_pkm_list_notes", "notes"], ["mcp_pkm_paper_graph", "papers"],
    ["mcp_pkm_chat_post", "chatroom"], ["mcp_pkm_check_chat_version", "chatroom"],
    ["mcp_pkm_recipe_create_from_skill", "recipe"], ["mcp_pkm_agent_session_snapshot_read", "sessions"],
    ["mcp_pkm_search_subscribed_content", "subscriptions"], ["mcp_pkm_retrieval_status", "retrieval"],
    ["mcp_pkm_check_version", "runtime"], ["other_list_skills", "other"],
  ];
  for (const [name, group] of groupedNames) assert.strictEqual(pkmToolGroup(name), group, name);
  const groupedCatalog = groupedNames.map(([name]) => ({ name }));
  const snapshot = JSON.stringify(groupedCatalog);
  const groups = groupVscodeTools(groupedCatalog);
  assert.strictEqual(groups.flatMap(group => group.tools).length, groupedCatalog.length);
  assert.strictEqual(JSON.stringify(groupedCatalog), snapshot, "Grouping cannot mutate the registered catalog");
  const sets = pkmToolSets([...groupedCatalog, groupedCatalog[0]]);
  assert.strictEqual(Object.keys(sets).length, 9);
  assert.deepStrictEqual(sets["pkm-skills"].tools, ["pkm/list_skills", "pkm/skill_context"]);
  assert.deepStrictEqual(sets["pkm-recipe"].tools, ["pkm/recipe_create_from_skill"]);
  assert(!Object.values(sets).some(set => set.tools.includes("other_list_skills")));
  assert.deepStrictEqual(pkmToolSets([{ name: "unrelated_tool" }]), {});
  class TextPart { constructor(value) { this.value = value; } }
  let approved = true; const invoked = [];
  const host = { workspace: { isTrusted: true }, LanguageModelTextPart: TextPart,
    CancellationTokenSource: class { constructor() { this.token = {}; } cancel() { this.token.cancelled = true; } dispose() {} },
    lm: { tools: [{ name: "mcp_pkm_search_notes", description: "Search PKM notes", inputSchema: { type: "object", properties: { query: { type: "string" } } } }, { name: "disabled_tool", description: "Not selected" }], invokeTool: async (name, options, token) => { invoked.push({ name, options, token }); return { content: [new TextPart("PKM result")] }; } } };
  const startupCalls = [];
  const discoveryHost = { ...host, lm: { ...host.lm, tools: [] }, commands: { executeCommand: async command => {
    startupCalls.push(command); discoveryHost.lm.tools = [...host.lm.tools];
  } } };
  await ensurePkmMcpTools(discoveryHost);
  assert.deepStrictEqual(startupCalls, ["personalKnowledge.startPkmMcp"], "cold Chat discovery must start only the managed PKM server");
  assert.strictEqual(invoked.length, 0, "discovery must not execute any tool");
  await ensurePkmMcpTools(discoveryHost);
  assert.strictEqual(startupCalls.length, 1, "registered PKM tools must not trigger redundant startup");
  const delayedDiscoveryHost = { ...host, lm: { ...host.lm, tools: [] }, commands: { executeCommand: async command => {
    startupCalls.push(command);
    setTimeout(() => { delayedDiscoveryHost.lm.tools = [...host.lm.tools]; }, 20);
  } } };
  await ensurePkmMcpTools(delayedDiscoveryHost);
  assert.strictEqual(startupCalls.length, 2, "a late catalog must use one startup, not restart the server");
  assert.strictEqual(invoked.length, 0, "waiting for publication must not invoke a tool");
  discoveryHost.lm.tools = [];
  discoveryHost.workspace = { isTrusted: false };
  await ensurePkmMcpTools(discoveryHost);
  assert.strictEqual(startupCalls.length, 2, "untrusted workspaces must not launch MCP");
  discoveryHost.workspace = { isTrusted: true };
  const offers = [];
  discoveryHost.commands.executeCommand = async (command, reason) => {
    if (command === "personalKnowledge.offerPkmMcpConfiguration") { offers.push(reason); return; }
    startupCalls.push("failed-start"); throw new Error("fixture startup failed");
  };
  await ensurePkmMcpTools(discoveryHost);
  assert.match(offers[0], /fixture startup failed/);
  assert.strictEqual(startupCalls.length, 3, "a failed startup must not retry automatically");
  discoveryHost.commands.executeCommand = async (command, reason) => { if (command === "personalKnowledge.offerPkmMcpConfiguration") offers.push(reason); };
  await ensurePkmMcpTools(discoveryHost);
  assert.match(offers[1], /VS Code did not publish pkm tools/);
  assert.strictEqual(invoked.length, 0, "missing MCP must offer configuration, never invoke tools or launch an independent stdio server");
  await ensurePkmMcpTools({ workspace: { isTrusted: true } });
  const ts = require("typescript");
  const extensionSource = fs.readFileSync(path.join(__dirname, "../src/extension.ts"), "utf8");
  const extensionAst = ts.createSourceFile("extension.ts", extensionSource, ts.ScriptTarget.Latest, true);
  const registration = extensionAst.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === "registerNativeMcpProvider");
  assert(registration);
  const nativeStarts = [], nativeCommands = new Map(), startupOrder = [];
  let healthy = true;
  const nativeHost = { workspace: { isTrusted: true }, Uri: { file: value => value },
    lm: { registerMcpServerDefinitionProvider: () => ({ dispose() {} }) },
    McpStdioServerDefinition: class {}, EventEmitter: class { event() {} dispose() {} },
    commands: { registerCommand: (name, handler) => { nativeCommands.set(name, handler); return { dispose() {} }; },
      executeCommand: async (...args) => { startupOrder.push("start"); nativeStarts.push(args); } } };
  const nativeContext = vm.createContext({ vscode: nativeHost, _nativeMcpProvider: false, _mcpDefinitionsChanged: undefined,
    nativeMcpStarting: false, nativeMcpStartupError: "",
    registerHostWriterCommand: (name, handler) => nativeHost.commands.registerCommand(name, handler),
    getStorePath: () => "/fixture-knowledge", mcpRuntimeStatus: () => ({ healthy }), mcpStatus: () => ({ installed: true }),
    refreshMcpDefinitions: () => startupOrder.push("definitions"), setImmediate,
    mcpServerDefinitionData: () => ({ label: "pkm", command: "python", args: ["server.py"], cwd: "/fixture-mcp", version: "fixture" }),
    nativeMcpCwdUri: (_extension, cwd, file) => file(cwd) });
  vm.runInContext(ts.transpileModule(registration.getText(extensionAst), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, nativeContext);
  nativeContext.registerNativeMcpProvider({ subscriptions: [], extensionUri: {} });
  assert.strictEqual(nativeStarts.length, 0, "core registration must not wait for or start MCP");
  await nativeCommands.get("personalKnowledge.startPkmMcp")();
  assert.deepStrictEqual(startupOrder, ["definitions", "start"], "the initialized root's definition must be published before native startup");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(nativeStarts)), [["workbench.mcp.startServer", "uone.personal-knowledge/pkm", { waitForLiveTools: true }]], "native startup must preserve VS Code's default trust handling and wait for discovery");
  nativeHost.workspace.isTrusted = false;
  await assert.rejects(nativeCommands.get("personalKnowledge.startPkmMcp")(), /trusted/);
  nativeHost.workspace.isTrusted = true; healthy = false;
  await assert.rejects(nativeCommands.get("personalKnowledge.startPkmMcp")(), /repair/);
  assert.strictEqual(nativeStarts.length, 1, "trust and runtime failures must not launch a server");
  const tools = createVscodeTools(["mcp_pkm_search_notes"], host, async () => { if (!approved) throw new Error("declined"); });
  const controller = new AbortController();
  const invoke = tools.find(tool => tool.name === "invoke_vscode_tool");
  const find = tools.find(tool => tool.name === "find_vscode_tools");
  await assert.rejects(invoke.execute({ name: "mcp_pkm_search_notes", input: { query: "test" } }, controller.signal), /Find an enabled/);
  const catalog = JSON.parse(await find.execute({ query: "pkm notes" }, controller.signal));
  assert.strictEqual(catalog.tools[0].name, "mcp_pkm_search_notes"); assert(catalog.tools[0].inputSchema.properties.query);
  const loose = JSON.parse(await find.execute({ query: "+mcp_pkm unrelated words, search" }, controller.signal));
  assert.strictEqual(loose.tools[0].name, "mcp_pkm_search_notes", "any keyword matches, punctuation and underscores split words");
  const none = JSON.parse(await find.execute({ query: "zzzz qqqq" }, controller.signal));
  assert.deepStrictEqual(none.tools, []); assert.strictEqual(none.available[0].name, "mcp_pkm_search_notes", "an empty search lists enabled tool names");
  await assert.rejects(invoke.execute({ name: "disabled_tool", input: {} }, controller.signal), /Find an enabled/);
  approved = false; await assert.rejects(invoke.execute({ name: "mcp_pkm_search_notes", input: { query: "test" } }, controller.signal), /declined/); assert.strictEqual(invoked.length, 0);
  approved = true; assert.strictEqual(JSON.parse(await invoke.execute({ name: "mcp_pkm_search_notes", input: { query: "test" } }, controller.signal)).content, "PKM result");
  assert.strictEqual(invoked[0].options.toolInvocationToken, undefined); assert.strictEqual(invoked[0].name, "mcp_pkm_search_notes");
  await assert.rejects(invoke.execute({ name: "mcp_pkm_search_notes", input: { query: "test" } }, controller.signal), /Duplicate/);
  assert.throws(() => createVscodeTools(["missing"], host, async () => {}), /unavailable/);
  host.workspace.isTrusted = false; await assert.rejects(invoke.execute({ name: "mcp_pkm_search_notes", input: {} }, controller.signal), /trusted/);
  host.workspace.isTrusted = true; controller.abort(); await assert.rejects(find.execute({ query: "pkm" }, controller.signal), /cancelled/);
  let entered; let invocationToken;
  const ready = new Promise(resolve => { entered = resolve; });
  host.lm.invokeTool = async (_name, _options, token) => { invocationToken = token; entered(); return new Promise(() => {}); };
  const cancelling = new AbortController();
  const hanging = invoke.execute({ name: "mcp_pkm_search_notes", input: { query: "hang" } }, cancelling.signal);
  await ready; cancelling.abort(); await assert.rejects(hanging, /may already have occurred/); assert.strictEqual(invocationToken.cancelled, true);
  host.lm.invokeTool = async () => ({ content: [new TextPart('"'.repeat(20_000))] });
  const escaped = await invoke.execute({ name: "mcp_pkm_search_notes", input: { query: "escaped" } }, new AbortController().signal);
  assert(escaped.length <= 16_000); assert.strictEqual(JSON.parse(escaped).truncated, true);
  console.log("VS Code/MCP tool bridge tests passed: catalog/schema discovery, real registered names, selection, approvals, no synthetic chat token, duplicate and cancellation guards.");
}

function startPreview() {
  const http = require("http");
  const port = Number(process.env.PKM_CHAT_PREVIEW_PORT || 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid Chat preview port.");
  const webview = path.join(__dirname, "..", "dist", "webview");
  const deletion = createDeletionPreview();
  const localeRoot = path.join(__dirname, "..", "resources", "locales");
  const localeManifest = JSON.parse(fs.readFileSync(path.join(localeRoot, "manifest.json"), "utf8"));
  const locales = Object.fromEntries(localeManifest.locales.map(locale => [locale.id, { direction: locale.direction || "ltr", ...JSON.parse(fs.readFileSync(path.join(localeRoot, locale.id + ".json"), "utf8")) }]));
  const fixture = {
    type: "state", busy: false,
    chat: { id: "preview", title: "Review parser boundaries", includeHistory: true, permissionMode: "protective", permissionGrants: [],
      context: [{ id: "context", label: "src/parser.ts:24-58", characters: 1460 }],
      messages: [
        { id: "question", role: "user", status: "complete", content: "Review the selected parser. Which edge cases should we test?", contextLabels: ["src/parser.ts:24-58"] },
        { id: "answer", role: "assistant", model: "fixture-model", status: "complete", elapsedMs: 2300, usage: { inputTokens: 100, outputTokens: 20 }, estimatedCost: 0.00014, currency: "USD", toolCalls: [{ id: "fixture-read", name: "read_file", status: "complete", arguments: '{"path":"src/parser.ts"}', result: '<img src="invalid" onerror="globalThis.__unsafe=true">' }, { id: "fixture-edit", name: "replace_text", status: "failed", arguments: '{"path":"src/parser.ts"}', result: "Edit declined by the user." }], content: "### Parser boundaries\n\nTest an empty input, incomplete records, and delimiters split across chunks.\n\n```ts\nconst result = parse(buffer);\nexpect(result.consumed).toBeLessThanOrEqual(buffer.length);\n```\n\n| Case | Expected |\n| --- | --- |\n| Empty buffer | No records |\n| Partial record | Preserve suffix |\n\nI have not run the tests." },
      ] },
    settings: { model: "fixture-model", models: [], provider: "openai-compatible", endpoint: "https://example.test/v1", contextWindow: 16384, maxOutputTokens: 2048, inputBaseTokens: 1000, profiles: [{ id: "fixture-model", label: "Fixture model", status: "active", contextWindow: 16384, maxOutputTokens: 4096 }, { id: "fixture-retired", label: "Retired fixture", status: "deprecated", contextWindow: 8192, maxOutputTokens: 1024 }], selectedProfile: { id: "fixture-model", status: "active", contextWindow: 16384, maxOutputTokens: 4096, inputPricePerMillion: 1, outputPricePerMillion: 2, currency: "USD" } },
    chats: [{ id: "preview", title: "Review parser boundaries", status: "awaiting-input" }, { id: "running", title: "Parser checks", status: "running" }, { id: "unread", title: "New answer", status: "new-result" }, { id: "idle", title: "New chat", status: "idle" }],
  };
  fixture.settings.maxToolRounds = 30;
  fixture.settings.profiles.push({ id: "fixture-model-b", label: "Fixture model B", status: "active", contextWindow: 16384, maxOutputTokens: 4096 });
  function previewBridge() {
    globalThis.__posts = [];
    const emit = value => globalThis.postMessage(value, location.origin);
    globalThis.acquireVsCodeApi = () => ({
      getState: () => globalThis.__saved,
      setState: value => { globalThis.__saved = value; },
      postMessage: message => {
        globalThis.__posts.push(message);
        const state = globalThis.__fixture;
        if (message.type === "hostHealth") { emit({ type: "hostHealth", id: message.id }); return; }
        if (message.type === "chooseModel") {
          setTimeout(() => {
            const profiles = state.settings.profiles.filter(profile => profile.status === "active");
            const index = profiles.findIndex(profile => profile.id === state.settings.selectedProfile.id);
            const profile = profiles[(index + 1) % profiles.length];
            state.settings.selectedProfile = { ...state.settings.selectedProfile, ...profile };
            state.settings.model = profile.id;
            emit(state);
            emit({ type: "modelPickerClosed" });
          }, 300);
          return;
        }
        if (message.type === "permissionMode" && ["allow-all", "protective", "ask", "read-only"].includes(message.value)) state.chat.permissionMode = message.value;
        else if (message.type === "resetPermissions") state.chat.permissionGrants = [];
        else if (message.type === "toolRounds" && Number.isInteger(message.maxToolRounds) && message.maxToolRounds >= 1 && message.maxToolRounds <= 1000) state.settings.maxToolRounds = message.maxToolRounds;
        else if (message.type === "budget") {
          for (const key of ["contextWindow", "maxOutputTokens"]) if (Number.isInteger(message[key]) && message[key] > 0) state.settings[key] = message[key];
        } else if (message.type === "history") state.chat.includeHistory = message.value === true;
        else if (message.type === "send") {
          emit({ type: "error", message: "This isolated preview has no model connection. No model or tool request was executed.", chatId: message.chatId, submissionId: message.submissionId });
          return;
        } else if (!["ready", "read", "libraryRefresh"].includes(message.type)) {
          emit({ type: "error", message: "This operation requires the installed extension; it is unavailable in the fixture preview." });
          return;
        }
        emit(state);
      },
    });
  }
  const bootstrap = `globalThis.__fixture=${JSON.stringify(fixture)};(${previewBridge.toString()})();`;
  const deletionBootstrap = `globalThis.acquireVsCodeApi=()=>({getState:()=>JSON.parse(sessionStorage.getItem('chatState')||'null'),setState:s=>sessionStorage.setItem('chatState',JSON.stringify(s)),postMessage:async message=>{if(message.type==='hostHealth'){window.dispatchEvent(new MessageEvent('message',{data:{type:'hostHealth',id:message.id}}));return;}const confirm=!['trashChat','trashChats','deleteChat','deleteChats','emptyTrash'].includes(message.type)||window.confirm('Confirm '+message.type+'?');const response=await fetch('/delete-action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message,confirm})});const result=await response.json();if(!response.ok)throw new Error(result.error);globalThis.__deletionSnapshot=result;if(result.state!==undefined)window.dispatchEvent(new MessageEvent('message',{data:result.state}));}});`;
  const assets = new Set(["agent-harness.js", "agent-harness.css", "chat-visualization.js", "api-chat.css", "api-chat.js", "api-chat-library.js", "chat-retrieval-flow.js", "host-health.js", "host-health.css", "codicon.css", "codicon.ttf", "marked.umd.js", "purify.min.js", "katex.js", "katex.css", "mermaid.js", ...fs.readdirSync(path.join(webview, "fonts")).filter(name => name.endsWith(".woff2")).map(name => `fonts/${name}`)]);
  const server = http.createServer((request, response) => {
    const name = new URL(request.url, "http://localhost").pathname.slice(1);
    if (name === "delete-state") { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(deletion.snapshot())); return; }
    if (name === "delete-action" && request.method === "POST") {
      let body = "";
      request.on("data", chunk => { body += chunk; if (body.length > 16000) request.destroy(); });
      request.on("end", async () => {
        try {
          const input = JSON.parse(body);
          const result = await deletion.action(input.message, input.confirm);
          response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(result));
        } catch (error) {
          console.error("Chat deletion preview request failed:", error);
          response.writeHead(400, { "Content-Type": "application/json" }); response.end(JSON.stringify({ error: error.message }));
        }
      }); return;
    }
    if (name === "delete-fixture.js") { response.setHeader("Content-Type", "text/javascript"); response.end(deletionBootstrap); return; }
    if (name === "fixture.js") { response.setHeader("Content-Type", "text/javascript"); response.end(bootstrap + "globalThis.__locales=" + JSON.stringify(locales) + ";"); return; }
    if (name === "" || name === "deletion") {
      const values = { nonce: "preview-nonce", cspSource: "'self'", styles: "/api-chat.css", script: "/api-chat.js", libraryScript: "/api-chat-library.js", retrievalScript: "/chat-retrieval-flow.js", hostHealthScript: "/host-health.js", hostHealthStyles: "/host-health.css", icons: "/codicon.css", marked: "/marked.umd.js", purify: "/purify.min.js", katex: "/katex.js", katexStyles: "/katex.css", mermaid: "/mermaid.js",
        harnessScript:"/agent-harness.js", harnessStyles:"/agent-harness.css", visualizationScript:"/chat-visualization.js" };
      const html = fs.readFileSync(path.join(webview, "api-chat.html"), "utf8")
        .replace(/\{\{(\w+)\}\}/g, (_, key) => values[key])
        .replace('<script id="pkm-host-health-script" nonce="preview-nonce" src="/host-health.js">', `<script nonce="preview-nonce" src="/${name === "deletion" ? "delete-fixture.js" : "fixture.js"}"></script><script id="pkm-host-health-script" nonce="preview-nonce" src="/host-health.js">`);
      response.setHeader("Content-Type", "text/html"); response.end(name === "deletion" ? html.replace("default-src 'none';", "default-src 'none'; connect-src 'self';") : html); return;
    }
    if (!assets.has(name)) { response.writeHead(404); response.end(); return; }
    response.setHeader("Content-Type", name.endsWith(".css") ? "text/css" : name.endsWith(".js") ? "text/javascript" : "font/ttf");
    fs.createReadStream(path.join(webview, name)).pipe(response);
  });
  server.once("close", () => deletion.dispose());
  server.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${server.address().port}`;
    console.log(`API chat preview: ${url}`);
    if (!process.argv.includes("--browser-check")) return;
    const code = String.raw`
import sys
from playwright.sync_api import sync_playwright
with sync_playwright() as runtime:
    browser = runtime.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(sys.argv[1], wait_until="networkidle")
    assert not errors, errors
    page.evaluate("() => window.postMessage({type: 'showChat'}, location.origin)")
    page.evaluate("""() => {
      const fixture = globalThis.__fixture;
      fixture.busy = true;
      const progress = { attemptId: "long-activity", startedAt: Date.now(), status: "running",
        steps: Array.from({length:1000}, (_, index) => ({label:"Recorded event " + index, at:Date.now(),
          status:index === 10 ? "failed" : index === 999 ? "running" : "complete"})) };
      fixture.chat.progress = progress; fixture.chat.messages[1].progress = progress;
      window.dispatchEvent(new MessageEvent("message", {data:fixture}));
    }""")
    timeline = page.locator('.activity[data-attempt="long-activity"]')
    assert timeline.locator('select').input_value() == "focused"
    assert timeline.locator('.workflow-events li').count() <= 12
    assert timeline.get_by_text("Recorded event 10", exact=False).is_visible()
    assert timeline.locator(".workflow-events").get_by_text("Recorded event 999", exact=False).is_visible()
    timeline.locator('.activity-full-history').click()
    assert timeline.locator('.workflow-events li').count() >= 1000
    page.evaluate("""() => {
      const fixture = globalThis.__fixture;
      fixture.chat.progress.steps.push({label:"New recorded event", at:Date.now(), status:"running"});
      window.dispatchEvent(new MessageEvent("message", {data:fixture}));
    }""")
    assert timeline.locator('select').input_value() == "all"
    timeline.locator('select').select_option("focused")
    assert timeline.locator('.workflow-events li').count() <= 13
    page.evaluate("""() => {
      const fixture = globalThis.__fixture;
      fixture.busy = false; delete fixture.chat.progress; delete fixture.chat.messages[1].progress;
      window.dispatchEvent(new MessageEvent("message", {data:fixture}));
    }""")
    page.locator("#permissions").click()
    page.locator("#permission-mode").select_option("allow-all")
    page.keyboard.press("Escape")
    page.wait_for_function("() => globalThis.__fixture.chat.permissionMode === 'allow-all'")
    page.locator("#permissions").click()
    assert page.locator("#permission-mode").input_value() == "allow-all"
    page.keyboard.press("Escape")
    composer = page.locator("#composer").bounding_box()
    for mode, label in [("protective", "Protective"), ("ask", "Ask before changes"), ("read-only", "Read only"), ("allow-all", "Allow All (PKM)")]:
      page.locator("#permissions").click()
      page.locator("#permission-mode").select_option(mode)
      page.wait_for_function("mode => document.getElementById('permissions').dataset.permissionMode === mode", arg=mode)
      assert page.locator("#permission-label").count() == 0
      assert page.locator("#permissions .codicon").get_attribute("class") == "codicon codicon-shield"
      assert page.locator("#permissions").get_attribute("title") == "Permissions: " + label + " \u00b7 next request"
      assert page.locator("#allow-all").count() == 0
      assert page.locator("#composer").bounding_box() == composer
      page.keyboard.press("Escape")
      page.locator("#permissions").hover()
      assert page.locator("#permissions").bounding_box()["width"] <= 32
    page.locator("#options").click()
    assert page.locator("#tool-rounds").input_value() == "30"
    page.locator("#tool-rounds").fill("47")
    page.locator("#tool-rounds").press("Tab")
    page.wait_for_function("() => globalThis.__fixture.settings.maxToolRounds === 47")
    page.keyboard.press("Escape")
    page.locator("#model").click()
    assert page.locator("#model").get_attribute("aria-busy") == "true"
    page.wait_for_function("() => !document.getElementById('model').hasAttribute('aria-busy')")
    assert page.evaluate("globalThis.__fixture.settings.selectedProfile.id") == "fixture-model-b"
    page.locator("#prompt").fill("Do not call a model in preview.")
    page.locator("#send").click()
    page.wait_for_function("() => globalThis.__posts.some(message => message.type === 'send') && !document.getElementById('send').disabled")
    assert page.locator("#prompt").input_value() == "Do not call a model in preview."
    assert page.evaluate("globalThis.__fixture.chat.messages.length") == 2
    for width, height in [(1280, 900), (390, 844), (320, 568), (213, 378)]:
        page.set_viewport_size({"width": width, "height": height})
        for text in ["First line\nSecond line", "Long message " * 80 + "x" * 200]:
            page.evaluate("""text => {
              const fixture = globalThis.__fixture;
              fixture.chat.messages.find(message => message.role === "user").content = text;
              window.dispatchEvent(new MessageEvent("message", {data: fixture}));
            }""", text)
            bubble = page.evaluate("""() => {
              const messages = document.querySelector('#messages');
              const user = messages.querySelector('.message.user');
              const content = user.querySelector('.content');
              const parent = messages.getBoundingClientRect();
              const bounds = user.getBoundingClientRect();
              const style = getComputedStyle(user);
              return {right: bounds.right, left: bounds.left,
                edge: parent.left + messages.clientLeft + messages.clientWidth - parseFloat(getComputedStyle(messages).paddingRight),
                textAlign: getComputedStyle(content).textAlign, background: style.backgroundColor,
                border: parseFloat(style.borderLeftWidth), borderStyle: style.borderLeftStyle,
                contentWidth: content.clientWidth, contentScroll: content.scrollWidth,
                pageWidth: innerWidth, pageScroll: document.documentElement.scrollWidth};
            }""")
            assert abs(bubble["right"] - bubble["edge"]) <= 1, bubble
            assert bubble["textAlign"] == "left", bubble
            assert bubble["border"] >= 1 and bubble["borderStyle"] == "solid", bubble
            assert bubble["background"] not in ["transparent", "rgba(0, 0, 0, 0)"], bubble
            assert bubble["contentScroll"] <= bubble["contentWidth"] + 1, bubble
            assert bubble["pageScroll"] <= bubble["pageWidth"], bubble
            if text.startswith("First line"):
                page.locator(".message.user").first.scroll_into_view_if_needed()
                if width in [1280, 390]:
                    page.screenshot(path="/tmp/pkm-user-bubble-" + ("desktop" if width == 1280 else "mobile") + ".png")
    page.set_viewport_size({"width": 1280, "height": 900})
    page.evaluate("""() => {
      const fixture = globalThis.__fixture;
      fixture.chat.messages[1].retrieval = {schema: "pkm.chat.retrieval/v1", chatId: fixture.chat.id, sessionId: "task-cache", model: "Actual fixture model", selectedCount: 7,
        candidates: Array.from({length: 20}, (_, index) => ({id: "source-" + index, kind: ["memory", "skill", "note", "script", "recipe", "research", "api", "function"][index % 8],
          label: "Cache candidate " + index, sourceUri: "pkm://fixture/" + index, score: 20 - index, method: index % 2 ? "lexical:unified-retrieval" : "rule:lexical-overlap",
          selected: index < 7, reason: index < 7 ? "Included in request context" : "Outside selected budget"}))};
      const receipt = fixture.chat.messages[1].retrieval;
      fixture.chat.messages[1].retrievalActivity = {schema: "pkm.chat.retrieval-activity/v1", id: "fixture-activity", droppedRounds: 0,
        attempts: [{id: "memory", kind: "memory", at: 1, durationMs: 2, receipt}, {id: "knowledge", kind: "knowledge", at: 2, durationMs: 3, receipt}],
        rounds: [{index: 0, at: 3, inputTokens: 4000, inputBudget: 8192, countingMethod: "utf8-byte-estimate", receipt},
          {index: 1, at: 4, inputTokens: 7000, inputBudget: 8192, countingMethod: "utf8-byte-estimate", receipt: {...receipt, selectedCount: 2, candidates: receipt.candidates.map((candidate,index) => ({...candidate,selected:index < 2}))}}]};
      window.dispatchEvent(new MessageEvent("message", {data: fixture}));
    }""")
    page.locator("#memory").click()
    page.locator("#memory-panel").get_by_text("Retrieval flow", exact=True).click()
    page.wait_for_selector("#retrieval-flow svg")
    assert page.locator("[data-retrieval-node]").count() == 11
    assert page.locator("[data-retrieval-link]").count() == 7
    assert page.locator("#retrieval-step option").count() == 5
    page.select_option("#retrieval-step", "attempt-0")
    assert "shortlist" in page.locator("#retrieval-status").inner_text()
    page.select_option("#retrieval-step", "round-1")
    assert page.locator("[data-retrieval-link]").count() == 2
    assert "Prepared context; not confirmed sent" in page.locator("#retrieval-status").inner_text()
    assert "7000/8192" in page.locator("#retrieval-step option:checked").inner_text()
    page.select_option("#retrieval-step", "latest")
    page.evaluate("() => {globalThis.__stableArticle=document.querySelector('.message.assistant'); window.dispatchEvent(new MessageEvent('message',{data:globalThis.__fixture}));}")
    assert page.evaluate("globalThis.__stableArticle === document.querySelector('.message.assistant')"), "Refresh must retain unchanged message DOM"
    page.select_option("#retrieval-top", "20")
    assert page.locator("[data-retrieval-node]").count() == 21
    page.select_option("#retrieval-kind", "note")
    assert page.locator("[data-retrieval-node]").count() == 4
    assert page.locator("[data-retrieval-link]").count() == 1
    page.locator("[data-retrieval-node=source-2]").click()
    assert "lexical-overlap" in page.locator("#memory-preview").inner_text()
    page.select_option("#retrieval-kind", "all")
    page.select_option("#retrieval-top", "10")
    for width, height in [(1280, 900), (390, 844), (320, 568), (213, 378)]:
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_function("() => Math.abs(document.querySelector('#retrieval-flow svg').width.baseVal.value - Math.max(180, document.querySelector('#retrieval-flow').clientWidth)) < 1")
        geometry = page.evaluate("""() => ({width: innerWidth, scroll: document.documentElement.scrollWidth,
          composer: document.querySelector("#composer").getBoundingClientRect().toJSON(), model: document.querySelector('[data-retrieval-node="model"]').getBoundingClientRect().toJSON(),
          flow: document.querySelector('#retrieval-flow').getBoundingClientRect().toJSON(), height: innerHeight})""")
        assert geometry["scroll"] <= width, geometry
        assert geometry["composer"]["bottom"] <= height + 1, geometry
        assert geometry["model"]["right"] <= geometry["flow"]["right"] + 1, geometry
    assert not errors, errors
    assert page.evaluate("globalThis.__unsafe !== true")
    page.emulate_media(reduced_motion="reduce")
    assert page.locator("#memory-panel").evaluate("node => getComputedStyle(node).animationName") == "none"
    page.emulate_media(reduced_motion="no-preference")
    for width, height in [(1280, 900), (390, 844)]:
      page.set_viewport_size({"width": width, "height": height})
      for locale in ["zh-hans", "es", "ja", "ko", "fr", "de", "pt-br", "it", "ru", "ar", "en"]:
        evidence = page.evaluate("""locale => {
          const fixture = globalThis.__fixture;
          const catalog = globalThis.__locales[locale];
          const before = JSON.stringify(fixture.chat.messages.map(message => message.content));
          fixture.localization = {locale, direction: catalog.direction, strings: catalog.strings, english: globalThis.__locales.en.strings};
          window.dispatchEvent(new MessageEvent('message', {data: fixture}));
          return {
            lang: document.documentElement.lang, dir: document.documentElement.dir, expectedDir: catalog.direction,
            task: document.querySelector('#task').title, expectedTask: catalog.strings['apiChat.startTask'],
            protective: document.querySelector('#permission-mode option[value=protective]').textContent, expectedProtective: catalog.strings['apiChat.protective'],
            prompt: document.querySelector('#prompt').placeholder, expectedPrompt: catalog.strings['apiChat.prompt'],
            messagesUnchanged: before === JSON.stringify(fixture.chat.messages.map(message => message.content)),
            renderedMessage: document.querySelector('.message.user .content').textContent, originalMessage: fixture.chat.messages[0].content,
            cost: document.querySelector('#cost').textContent, tokenDirection: getComputedStyle(document.querySelector('#tokens')).direction,
            overflow: document.documentElement.scrollWidth > innerWidth
          };
        }""", locale)
        assert evidence["lang"] == locale and evidence["dir"] == evidence["expectedDir"], evidence
        for actual, expected in [("task", "expectedTask"), ("protective", "expectedProtective"), ("prompt", "expectedPrompt")]:
          assert evidence[actual] == evidence[expected], evidence
        assert evidence["messagesUnchanged"] and evidence["renderedMessage"] == evidence["originalMessage"], evidence
        assert evidence["cost"].startswith("First-call estimate: USD"), evidence
        assert not evidence["overflow"], evidence
        if locale == "ar":
          assert evidence["tokenDirection"] == "ltr", evidence
          page.screenshot(path="/tmp/pkm-chat-arabic-" + ("desktop" if width == 1280 else "mobile") + ".png")
    print("Chat localization browser gate passed: eleven languages, desktop/mobile, RTL and user-content/billing isolation.")
    for width, height in [(1280, 900), (390, 844)]:
      deletion = browser.new_page(viewport={"width": width, "height": height})
      deletion.on("pageerror", lambda error: (errors.append(str(error)), print(error.stack, flush=True)))
      decision = {"accept": True}
      deletion.on("dialog", lambda dialog: dialog.accept() if decision["accept"] else dialog.dismiss())
      deletion.goto(sys.argv[1] + "/deletion", wait_until="networkidle")
      assert not errors, errors
      def expect_counts(active, stored):
        deletion.wait_for_function("counts => globalThis.__deletionSnapshot?.active === counts[0] && globalThis.__deletionSnapshot?.stored === counts[1]", arg=[active, stored])
        receipt = deletion.request.get(sys.argv[1] + "/delete-state").json()
        assert receipt["active"] == active and receipt["stored"] == stored, receipt
        try:
          deletion.wait_for_function("active => document.querySelectorAll('.chat-list-group[data-group-id=\"ungroup\"] .chat-list-row').length === active", arg=active, timeout=5000)
        except Exception:
          print(deletion.evaluate("() => ({library:globalThis.__deletionSnapshot?.state?.library, dom:document.getElementById('chat-list').innerHTML, screen:document.body.className})"), flush=True)
          raise
        assert deletion.locator('.chat-list-group[data-group-id="ungroup"] .chat-list-row').count() == active
        return receipt
      def menu(chat_id, label):
        row = deletion.locator('.chat-list-open[data-chat-id="' + chat_id + '"]').locator("..")
        row.get_by_role("button", name="Chat actions", exact=True).click()
        deletion.get_by_role("menuitem", name=label, exact=True).click()
      expect_counts(0, 0)
      deletion.locator("#list-new").click()
      initial = expect_counts(1, 1)["state"]["chat"]["id"]
      deletion.locator("#chat-actions-toggle").hover()
      deletion.locator("#back").click()
      decision["accept"] = False
      menu(initial, "Move to Trash")
      expect_counts(1, 1)
      decision["accept"] = True
      menu(initial, "Move to Trash")
      expect_counts(0, 1)
      deletion.reload(wait_until="networkidle")
      expect_counts(0, 1)
      menu(initial, "Restore Chat")
      assert expect_counts(1, 1)["state"]["chat"]["id"] == initial
      deletion.locator("#list-new").click()
      current = expect_counts(2, 2)["state"]["chat"]["id"]
      deletion.locator("#chat-actions-toggle").hover()
      deletion.locator("#back").click()
      menu(initial, "Move to Trash")
      assert expect_counts(1, 2)["state"]["chat"]["id"] == current
      menu(current, "Move to Trash")
      expect_counts(0, 2)
      decision["accept"] = False
      menu(initial, "Delete permanently")
      expect_counts(0, 2)
      deletion.locator(".chat-trash-delete-all").click()
      expect_counts(0, 2)
      decision["accept"] = True
      menu(initial, "Delete permanently")
      expect_counts(0, 1)
      deletion.locator(".chat-trash-delete-all").click()
      expect_counts(0, 0)
      deletion.locator("#list-new").click()
      first_batch = expect_counts(1, 1)["state"]["chat"]["id"]
      deletion.locator("#back").click()
      deletion.locator("#list-new").click()
      second_batch = expect_counts(2, 2)["state"]["chat"]["id"]
      deletion.locator("#back").click()
      for chat_id in [first_batch, second_batch]:
        deletion.locator('.chat-list-open[data-chat-id="' + chat_id + '"]').locator("..").locator('input[type="checkbox"]').check()
      decision["accept"] = False
      deletion.get_by_role("button", name="Move selected to Trash", exact=True).click()
      expect_counts(2, 2)
      decision["accept"] = True
      deletion.get_by_role("button", name="Move selected to Trash", exact=True).click()
      expect_counts(0, 2)
      deletion.get_by_role("button", name="Delete selected permanently", exact=True).click()
      expect_counts(0, 0)
      deletion.reload(wait_until="networkidle")
      expect_counts(0, 0)
      assert deletion.locator(".chat-trash-delete-all").is_disabled()
      assert deletion.evaluate("document.documentElement.scrollWidth <= innerWidth")
      deletion.screenshot(path="/tmp/pkm-chat-deletion-empty-" + ("desktop" if width == 1280 else "mobile") + ".png")
      deletion.close()
    assert not errors, errors
    browser.close()
    print("Chat browser gate passed: user bubbles, retrieval, four viewports; real controller/store deletion E2E passed for cancel, active/inactive/last Chat, restore, permanent delete, Empty Trash and reopen on desktop/mobile.")
`;
    const python = process.env.PKM_BROWSER_PYTHON || "python";
    try {
      require("child_process").execFileSync(python, ["-c", "import sys; compile(sys.stdin.read(), '<chat-browser-gate>', 'exec')"], { input: code, stdio: ["pipe", "inherit", "inherit"] });
    } catch { process.exitCode = 1; server.close(); return; }
    const child = require("child_process").spawn(python, ["-c", code, url], { stdio: "inherit" });
    child.once("error", error => { console.error(error.message); process.exitCode = 1; server.close(); });
    child.once("exit", exitCode => { process.exitCode = exitCode || 0; server.close(); });
  });
}

function createDeletionPreview() {
  const Module = require("module");
  const originalLoad = Module._load;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-chat-deletion-e2e-"));
  const context = { extensionPath: path.join(__dirname, ".."),
    globalStorageUri: { fsPath: path.join(directory, "global-storage") },
    workspaceState: { get: () => undefined, update: async () => {} }, globalState: { get: () => undefined } };
  fs.mkdirSync(context.globalStorageUri.fsPath, { recursive: true });
  let confirmed = false;
  let latest;
  let publishedStates = 0;
  let controllers;
  try {
    Module._load = function(name, parent, ...rest) {
      if (parent?.filename.endsWith("api-chat-view.js") && name.endsWith("/filestore")) return { getStorePath: () => directory };
      if (name === "vscode") return {
        workspace: { workspaceFolders: [], getConfiguration: () => ({ get: (key, fallback) => key === "aiModel" ? "fixture-model" : fallback }) },
        window: { showWarningMessage: async (_message, _options, choice) => confirmed ? choice : undefined,
          showInformationMessage: async () => undefined,
          showErrorMessage: async message => { console.error("Deletion-only fixture:", message); } },
        env: { language: "en" }, extensions: { getExtension: () => undefined },
      };
      return originalLoad.call(this, name, parent, ...rest);
    };
    const { ApiChatView } = require("../dist/chat/api-chat-view");
    const runtime = chatControllerRuntime(require("vscode"), { knowledgeRoot: () => directory });
    controllers = [new ApiChatView(context, undefined, undefined, undefined, runtime),
      new ApiChatView(context, undefined, undefined, undefined, runtime)];
    controllers[0].view = { webview: { postMessage: message => {
      if (message.type === "state") { latest = message; publishedStates++; }
      return Promise.resolve(true);
    } } };
    controllers[1].view = { webview: { postMessage: async () => true } };
  } catch (error) { fs.rmSync(directory, { recursive: true, force: true }); throw error; }
  finally { Module._load = originalLoad; }
  const snapshot = () => {
    const records = controllers[0].openStore().list(true);
    return { state: latest, active: records.filter(chat => !chat.trashedAt).length, stored: records.length };
  };
  return {
    snapshot,
    async action(message, choice) {
      if (message?.type === "interfaceError") throw new Error(`Deletion interface failure: ${message.message}`);
      if (!["ready", "new", "select", "read", "chatVisibility", "chatListRender", "libraryRefresh", "trashChat", "trashChats", "restoreChat", "deleteChat", "deleteChats", "emptyTrash"].includes(message?.type)) throw new Error(`This fixture does not run model or tool requests: ${message?.type}`);
      confirmed = choice === true;
      const previous = publishedStates;
      await controllers[0].handle(message);
      if (["read", "chatVisibility", "chatListRender"].includes(message.type))
        return { ...snapshot(), state: publishedStates === previous ? undefined : latest };
      await controllers[1].handle({ type: "ready" });
      if (!["new", "select"].includes(message.type)) controllers[0].refresh();
      return snapshot();
    },
    dispose() { for (const controller of controllers) controller.dispose(); fs.rmSync(directory, { recursive: true, force: true }); },
  };
}

async function testChatProcessControls() {
  const Module = require("module");
  const originalLoad = Module._load;
  const viewPath = require.resolve("../dist/chat/api-chat-view");
  const originalViewModule = require.cache[viewPath];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-chat-process-control-"));
  const posts = [];
  let confirmStop = false;
  let provider;
  let processRecord;
  let processDirectory;
  const context = {
    extensionPath: path.join(__dirname, ".."),
    globalStorageUri: { fsPath: path.join(directory, "global-storage") },
    workspaceState: { get: () => undefined, update: async () => {} },
    subscriptions: [],
  };
  fs.mkdirSync(context.globalStorageUri.fsPath, { recursive: true });
  try {
    delete require.cache[viewPath];
    Module._load = function(name, parent, ...rest) {
      if (parent?.filename.endsWith("api-chat-view.js") && name.endsWith("/filestore")) return { getStorePath: () => directory };
      if (name === "vscode") return {
        workspace: { workspaceFolders: [], getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
        window: { showWarningMessage: async (_message, _options, choice) => confirmStop ? choice : undefined },
        env: { language: "en" }, extensions: { getExtension: () => undefined },
      };
      return originalLoad.call(this, name, parent, ...rest);
    };
    const { ApiChatView } = require(viewPath);
    provider = new ApiChatView(context, undefined, undefined, undefined,
      chatControllerRuntime(require("vscode"), { knowledgeRoot: () => directory }));
    provider.view = { webview: { postMessage: message => { posts.push(message); return Promise.resolve(true); } } };
    await provider.handle({ type:"new" });
    const chatId = provider.chat.id;
    processDirectory = path.join(directory, ".pkm", "state", "api-chat-tool-results", chatId);
    const runtime = require("../dist/chat/chat-process-runtime");
    processRecord = await runtime.launchChatProcess(processDirectory, "host-process-control", {
      program:process.execPath, arguments:["-e", "setInterval(() => {}, 1000)"], cwd:directory, timeoutSeconds:60,
    });

    await assert.rejects(provider.handle({ type:"processControl", chatId:"another-chat", handle:processRecord.handle, operation:"status" }),
      /selected Chat/);
    provider.remoteControlledRequests.add(chatId);
    await assert.rejects(provider.handle({ type:"processControl", chatId, handle:processRecord.handle, operation:"status" }),
      /owning local Chat/);
    provider.remoteControlledRequests.delete(chatId);
    provider.agentControlledRequests.add(chatId);
    await assert.rejects(provider.handle({ type:"processControl", chatId, handle:processRecord.handle, operation:"status" }),
      /owning local Chat/);
    provider.agentControlledRequests.delete(chatId);

    await provider.handle({ type:"processControl", chatId, handle:processRecord.handle, operation:"stop" });
    assert(["launching", "running", "paused"].includes(runtime.getChatProcess(processDirectory, processRecord.handle).state),
      "closing the stop confirmation leaves the process running");
    assert.equal(posts.at(-1).type, "processControlResult");
    assert.equal(posts.at(-1).operation, "status");

    confirmStop = true;
    await provider.handle({ type:"processControl", chatId, handle:processRecord.handle, operation:"stop" });
    assert.equal(posts.at(-1).operation, "stop");
    assert.match(posts.at(-1).record.detail, /completion is not yet confirmed/);
    const deadline = Date.now() + 5000;
    let stopped;
    do {
      stopped = runtime.getChatProcess(processDirectory, processRecord.handle);
      if (stopped.state === "cancelled") break;
      await new Promise(resolve => setTimeout(resolve, 30));
    } while (Date.now() < deadline);
    assert.equal(stopped.state, "cancelled", "the host can verify termination by refreshing the same handle");
  } finally {
    Module._load = originalLoad;
    if (provider) provider.dispose();
    if (processRecord && processDirectory) {
      const runtime = require("../dist/chat/chat-process-runtime");
      const current = runtime.getChatProcess(processDirectory, processRecord.handle);
      if (["launching", "running", "paused"].includes(current.state)) runtime.cancelChatProcess(processDirectory, processRecord.handle);
    }
    if (originalViewModule) require.cache[viewPath] = originalViewModule;
    else delete require.cache[viewPath];
    fs.rmSync(directory, { recursive:true, force:true });
  }
}