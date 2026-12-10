const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const esbuild = require("esbuild");
const filename = path.resolve(__dirname, "../src/runtime/.development-task-control-tests.cjs");
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(esbuild.buildSync({
  entryPoints: [path.resolve(__dirname, "../src/runtime/account-development-task-control.ts")],
  bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent",
}).outputFiles[0].text, filename);
const { controlAccountDevelopmentTask } = loaded.exports;

function owner() {
  const calls = [];
  return { calls, developmentTasks: {
    execute() { throw new Error("Public request JSON is not private execution authority."); },
    manager: {
      ...Object.fromEntries(["enqueue", "dispatch"].map(operation => [operation, async command => {
        calls.push({ operation, command }); return { selected: true };
      }])),
      ...Object.fromEntries(["prepareModel", "requestCheckpoint", "restore"].map(operation => [operation, async (...args) => {
        calls.push({ operation, args }); return { selected: true };
      }])),
    },
  } };
}

test("owner operations forward exact settled execution selectors without granting execution", async () => {
  const service = owner();
  for (const [operation, kind] of [["enqueue", "retry"], ["dispatch", "continue"]]) {
    const arguments_ = { projectId: "project", expectedRevision: 7, workItemId: "task", chatId: "chat",
      execution: { kind, previousAttemptId: "settled-attempt", replyId: "reply", inputId: "input" } };
    await controlAccountDevelopmentTask(service, { operation, arguments: arguments_ });
    assert.deepEqual(service.calls.at(-1), { operation, command: arguments_ });
  }
  await controlAccountDevelopmentTask(service, { operation: "enqueue", arguments: { projectId: "project", expectedRevision: 8 } });
  assert.deepEqual(service.calls.at(-1).command, { projectId: "project", expectedRevision: 8 });
});

test("malformed or authority-shaped selectors are refused before Manager admission", async () => {
  const service = owner();
  const selector = { kind: "retry", previousAttemptId: "attempt", replyId: "reply", inputId: "input" };
  for (const execution of [
    "retry", [], { ...selector, kind: "resume" }, { ...selector, previousAttemptId: "" },
    { ...selector, inputId: undefined }, { ...selector, binding: { attemptId: "forged" } }, { ...selector, safe: true },
  ]) {
    await assert.rejects(controlAccountDevelopmentTask(service, { operation: "dispatch",
      arguments: { projectId: "project", expectedRevision: 1, execution } }));
  }
  assert.equal(service.calls.length, 0);
});

test("public model/checkpoint/restore forward only exact selectors to their private Manager", async () => {
  const service = owner(), selected = { projectId: "project", expectedRevision: 7 };
  await controlAccountDevelopmentTask(service, { operation: "prepareModel",
    arguments: { ...selected, chatId: "chat", modelId: "vscode:copilot:reviewed-model" } });
  assert.deepEqual(service.calls.at(-1), { operation: "prepareModel",
    args: ["chat", "vscode:copilot:reviewed-model", selected] });
  for (const operation of ["requestCheckpoint", "restore"]) {
    const selection = { ...selected, workItemId: "task", attemptId: "original-attempt" };
    await controlAccountDevelopmentTask(service, { operation, arguments: { ...selection, chatId: "chat" } });
    assert.deepEqual(service.calls.at(-1), { operation, args: ["chat", selection] });
  }
});

test("public stopped controls reject omitted identities, JSON seals and discovery requests before private admission", async () => {
  const service = owner(), selection = { projectId: "project", expectedRevision: 7,
    chatId: "chat", workItemId: "task", attemptId: "attempt" };
  for (const operation of ["requestCheckpoint", "restore"]) {
    for (const key of Object.keys(selection)) {
      const args = { ...selection }; delete args[key];
      await assert.rejects(controlAccountDevelopmentTask(service, { operation, arguments: args }));
    }
    for (const extra of [{ seal: {} }, { checkpoint: { safe: true } }, { binding: {} }, { grant: true }])
      await assert.rejects(controlAccountDevelopmentTask(service, { operation, arguments: { ...selection, ...extra } }));
  }
  for (const modelId of ["", "__vscode__", "vscode:copilot:bad id", "http:anything", "vscode:copilot:bad\u007f"]) {
    await assert.rejects(controlAccountDevelopmentTask(service, { operation: "prepareModel",
      arguments: { projectId: "project", expectedRevision: 7, chatId: "chat", modelId } }));
  }
  assert.equal(service.calls.length, 0);
});
