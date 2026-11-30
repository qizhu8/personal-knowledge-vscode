const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../src/chat/chat-task-overview.ts"), "utf8");
const exportsObject = {};
vm.runInNewContext(ts.transpileModule(source, { compilerOptions:{ module:ts.ModuleKind.CommonJS } }).outputText, { exports:exportsObject });
const project = (...args) => JSON.parse(JSON.stringify(exportsObject.chatTaskOverview(...args)));

test("Task overview projects only owning workspace IDs and counts without exposing private execution content or mutating inputs", () => {
  const chats = [
    { id:"failed", workspaceNamespace:"own", title:"Same title", status:"failed", messages:[{ content:"PRIVATE" }] },
    { id:"running", workspaceNamespace:"own", title:"Same title", status:"running", progress:{ detail:"PRIVATE" } },
    { id:"trashed", workspaceNamespace:"own", title:"Trashed", status:"running", trashedAt:"2026-11-20" },
    { id:"foreign", workspaceNamespace:"other", title:"PRIVATE TITLE", status:"running" },
    { id:"unknown", workspaceNamespace:"own", title:"Unmapped", status:"future-state" },
  ];
  const approvals = [{ chat:{ id:"running" }, title:"PRIVATE", detail:"PRIVATE" }, { chat:{ id:"running" } }, { chat:{ id:"foreign" } }];
  const decisions = [{ chat:{ id:"failed" }, form:{ private:"PRIVATE" } }];
  const portal = [{ chatId:"failed", interaction:{ secret:"PRIVATE" } }];
  const before = JSON.stringify([chats, approvals, decisions, portal]);
  const snapshot = project(chats, "own", approvals.values(), decisions.values(), portal.values());
  assert.deepEqual(snapshot, { namespace:"own", entries:[
    { id:"failed", title:"Same title", status:"failed", approvalCount:0, decisionCount:2 },
    { id:"running", title:"Same title", status:"running", approvalCount:2, decisionCount:0 },
    { id:"unknown", title:"Unmapped", status:"future-state", approvalCount:0, decisionCount:0 },
  ] });
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE/);
  assert.equal(JSON.stringify([chats, approvals, decisions, portal]), before);
  assert.deepEqual(project(chats, "other", [], [], []).entries.map(entry => entry.id), ["foreign"]);
});

test("Task overview snapshots discard stale approvals and removed Chats instead of persisting an invented outcome", () => {
  const chats = [{ id:"chat", workspaceNamespace:"own", title:"Work", status:"awaiting-input" }];
  assert.equal(project(chats, "own", [{ chat:{ id:"chat" } }], [], []).entries[0].approvalCount, 1);
  const recovered = project(JSON.parse(JSON.stringify(chats)), "own", [], [], []);
  assert.deepEqual(recovered.entries[0], { id:"chat", title:"Work", status:"awaiting-input", approvalCount:0, decisionCount:0 });
  assert.deepEqual(project([], "own", [{ chat:{ id:"chat" } }], [], []), { namespace:"own", entries:[] });
});
