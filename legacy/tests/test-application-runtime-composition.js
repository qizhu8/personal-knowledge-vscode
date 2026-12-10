const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const ts = require("typescript");
const { createRetrievalSnapshot } = require("../dist/retrieval/retrieval-snapshot");

const source = ts.createSourceFile("extension.ts",
  fs.readFileSync(path.join(__dirname, "../src/extension.ts"), "utf8"), ts.ScriptTarget.Latest, true);

function composition(names, bindings) {
  const declarations = source.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text));
  assert.equal(declarations.length, names.length, "exercise the actual extension composition functions");
  const code = declarations.map(node => node.getText(source)).join("\n");
  const context = vm.createContext({ ...bindings, console });
  vm.runInContext(ts.transpileModule(`${code}\nglobalThis.api = {${names.join(",")}};`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context);
  return context.api;
}

test("core snapshot retains current Skill and Note solutions with all optional apps off", () => {
  const api = composition(["currentRetrievalSnapshot"], {
    applicationRuntimes: { research: { available: () => false } },
    retrievalSkillRows: () => [{ name: "tables", content: "Use the saved table design." }],
    noteList: () => [{ slug: "plots", title: "Plotly guide", content: "Use Plotly." }],
    paperList: () => assert.fail("disabled Research must not be read"),
    scriptList: () => [],
    sharedMarket: undefined,
    currentProjectStore: () => ({ list: () => ({ recipes: [] }) }),
    createRetrievalSnapshot,
  });
  const snapshot = api.currentRetrievalSnapshot();
  assert.deepEqual(Object.fromEntries(snapshot.documents.map(document => [document.content_type, document.body])),
    { skill: "Use the saved table design.", note: "Use Plotly." });
});

test("automatic indexing dispatches only to the enabled full or Skills scope", async () => {
  for (const scope of ["off", "skills", "full"]) {
    const calls = [];
    const api = composition(["runAutomaticRetrievalRefresh"], {
      applicationRuntimes: { retrievalScope: () => scope },
      retrievalRefreshRunning: undefined,
      scopedSyncRefreshGeneration: 7,
      refreshRetrievalIndex: async (_context, automatic, generation) => calls.push(["full", automatic, generation]),
      refreshRetrievalSkillsIndex: async () => calls.push(["skills"]),
    });
    await api.runAutomaticRetrievalRefresh({});
    assert.deepEqual(calls, scope === "off" ? [] : scope === "skills" ? [["skills"]] : [["full", true, 7]]);
  }
});

test("disabled indexing is rejected before optional health checks or runtime loading", async () => {
  const api = composition(["refreshRetrievalSkillsIndex", "scheduleRetrievalRefresh", "scheduleRetrievalSolutionStatus"], {
    applicationRuntimes: { retrievalScope: () => "off" },
    retrievalSolutionDisposed: false,
    mcpRuntimeStatusAsync: () => assert.fail("disabled indexing must not inspect or start optional runtimes"),
    retrievalApplication: () => assert.fail("disabled indexing must not load optional dependencies"),
    setTimeout: () => assert.fail("disabled indexing must not create refresh/status polling"),
  });
  await assert.rejects(api.refreshRetrievalSkillsIndex({}), /indexing is disabled/);
  api.scheduleRetrievalRefresh({});
  api.scheduleRetrievalSolutionStatus({});
});

test("Skills-only worker currentness uses the same restricted corpus rather than reading Notes", () => {
  const api = composition(["currentRetrievalCorpusRevision"], {
    applicationRuntimes: { retrievalScope: () => "skills" },
    assertRetrievalRoot: () => {},
    currentSkillsRetrievalSnapshot: () => ({ corpus_revision: "skills-current" }),
    currentRetrievalSnapshot: () => assert.fail("Skills-only indexing must not read other Knowledge areas"),
  });
  assert.equal(api.currentRetrievalCorpusRevision("/root"), "skills-current");
});
