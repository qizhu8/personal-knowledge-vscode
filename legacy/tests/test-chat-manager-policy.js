const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const Module = require("node:module");
const esbuild = require("esbuild");
const filename = path.resolve(__dirname, "../src/chat/chat-manager-policy.ts");
const compiled = esbuild.buildSync({ entryPoints: [filename], bundle: true, write: false,
  platform: "node", format: "cjs", logLevel: "silent" }).outputFiles[0].text;
const loaded = new Module(filename, module);
loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(compiled, filename);
const policy = loaded.exports;

test("role commands require standalone intent and preserve literal paths and quoted examples", () => {
  assert.equal(policy.parseChatRoleCommand(" /manager\n"), "/manager");
  assert.equal(policy.parseChatRoleCommand("/normal"), "/normal");
  for (const text of ["/home/user/notes", "`/manager`", "Explain /manager", "```\n/manager\n```"])
    assert.equal(policy.parseChatRoleCommand(text), undefined);
  for (const text of ["/manager fix this", "/normal please", "/unknown", "/"])
    assert.throws(() => policy.parseChatRoleCommand(text), /command|on its own/i);
});

test("role changes persist one session and deduplicate exact submissions without clearing scoped memory", () => {
  const submissionId = randomUUID(), first = policy.selectChatRole("/manager", undefined, submissionId);
  assert.deepEqual(policy.selectChatRole("/manager", first, submissionId), first);
  assert.throws(() => policy.selectChatRole("/normal", first, submissionId), /reused/);
  const next = policy.selectChatRole("/normal", first, randomUUID());
  assert.equal(next.id, first.id); assert.equal(next.revision, first.revision + 1);
  assert.equal(next.mode, "normal");
});

test("persisted policy rejects malformed nested values and cross-chat memory, never ordinary-mode fallbacks", () => {
  const chatId = randomUUID(), session = policy.selectChatRole("/manager");
  session.binding = { projectId: "project-one", projectName: "Project one", workItemId: "a".repeat(64),
    specificationDigest: "b".repeat(64), objective: "Coordinate real work" };
  session.memory = { schema: "pkm.chat-manager-memory/v1", sessionId: session.id, chatId,
    projectId: session.binding.projectId, workItemId: session.binding.workItemId, objective: session.binding.objective,
    revision: 1, treeRevision: 0, recordedAt: new Date().toISOString(), summary: "Awaiting the first actual user request.",
    pendingWorkItemIds: [], reviewWorkItemIds: [], receiptIds: [] };
  policy.assertChatManagerSession(session, chatId);
  for (const change of [
    value => value.binding = null, value => value.memory = false, value => value.lastCommand = [],
    value => value.memory.chatId = randomUUID(), value => value.memory.summary = " ",
    value => value.memory.sessionId = randomUUID(), value => value.memory.receiptIds = [null],
    value => value.memory.pendingWorkItemIds = ["same", "same"],
  ]) {
    const invalid = structuredClone(session); change(invalid);
    assert.throws(() => policy.assertChatManagerSession(invalid, chatId), /Manager/);
  }
});

test("Manager actual tool gate denies effects and alternate aliases even if the caller advertises them", () => {
  const session = policy.selectChatRole("/manager");
  for (const name of ["read_file", "spawn_workers", "manager_checkpoint"])
    policy.assertChatManagerTool(session, name);
  for (const name of ["save_file", "replace_text", "run_process", "mcp_terminal", "invoke_vscode_tool", "unknown"])
    assert.throws(() => policy.assertChatManagerTool(session, name), /Delegate/);
  policy.assertChatManagerTool(policy.selectChatRole("/normal", session), "save_file");
  assert.throws(() => policy.assertChatManagerReady(randomUUID(), session), /canonical account backend/);
});
