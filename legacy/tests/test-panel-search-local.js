const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { lexicalPanelSearch, panelSearchTarget } = require("../dist/retrieval/panel-search");
const { createRetrievalSnapshot } = require("../dist/retrieval/retrieval-snapshot");

async function dispatchSearch(mode, snapshot) {
  const file = ts.createSourceFile("extension.ts",
    fs.readFileSync(path.join(__dirname, "../src/extension.ts"), "utf8"), ts.ScriptTarget.Latest, true);
  let branch;
  const visit = node => {
    if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression) && node.expression.text === "knowledgeSearch") branch = node;
    ts.forEachChild(node, visit);
  };
  visit(file);
  assert(branch, "exercise the actual knowledgeSearch dispatch");
  const body = branch.statements.length === 1 && ts.isBlock(branch.statements[0])
    ? branch.statements[0].statements : branch.statements;
  const statements = body.filter(node => !ts.isBreakStatement(node)).map(node => node.getText(file)).join("\n");
  let response;
  const context = vm.createContext({
    applicationRuntimes: { retrievalScope: () => "off" },
    currentRetrievalSnapshot: () => {
      assert.equal(mode, "lexical", "semantic and dual requests must not silently run lexical search");
      return snapshot;
    },
    lexicalPanelSearch, panelSearchTarget,
    requireRetrievalWorker: () => assert.fail("disabled full Retrieval must not load a worker"),
    sharedMarket: undefined,
    knowledgeInventory: { entries: () => [{ area: "notes", relativePath: "plots.md", slug: "plots", title: "Plotly guide" }] },
    log: { warn: message => assert.fail(message) },
    respond: message => { response = message; },
  });
  vm.runInContext(ts.transpileModule(`globalThis.dispatch = async function(msg) {${statements}};`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, context);
  await context.dispatch({ mode, tab: "notes", q: "Plotly", requestId: "panel-dispatch-a" });
  return response;
}

test("worker-free panel lexical results keep original current-source identities and guarded open targets", () => {
  const snapshot = createRetrievalSnapshot({
    skills: [{ name: "tables", content: "Use the saved table design." }],
    notes: [{ slug: "plots", title: "Plotly guide", content: "Use Plotly." }],
    papers: [], scripts: [], recipes: [], subscriptionGroups: [], readSubscription: () => undefined,
  });
  const result = lexicalPanelSearch(snapshot, "Plotly", "note", "panel-local-a");
  assert.equal(result.ok, true);
  assert.equal(result.hits.length, 1);
  assert.equal(result.hits[0].sourceUri, "pkm://notes/plots");
  assert.deepEqual(panelSearchTarget(result.hits[0].sourceUri, [{
    area: "notes", relativePath: "plots.md", slug: "plots", title: "Plotly guide",
  }]).openTarget, { type: "note", key: "plots" });
  assert.equal(result.hits[0].sourceRevision, snapshot.documents.find(document => document.content_type === "note").source_revision);
  assert.equal(result.semantic_status, "off");
  assert.equal(result.model_invoked, false);
  assert(!("readyGeneration" in result), "live source ranking must not invent an indexed generation");
  assert(!("schema" in result), "core panel data must not impersonate a worker generation result");
});

test("worker-free lexical search respects source kind, privacy and the 100-result boundary", () => {
  const snapshot = createRetrievalSnapshot({
    skills: [{ name: "table-skill", content: "table" }],
    notes: Array.from({ length: 102 }, (_, index) => ({
      slug: `table-${index}`, title: `table ${index}`, content: "table", visibility: index === 0 ? "private" : "available",
    })),
    papers: [], scripts: [], recipes: [], subscriptionGroups: [], readSubscription: () => undefined,
  });
  const result = lexicalPanelSearch(snapshot, "table", "note", "panel-local-b");
  assert.equal(result.hits.length, 100);
  assert.equal(result.incomplete, true);
  assert(result.hits.every(hit => hit.contentType === "note" && hit.sourceUri !== "pkm://notes/table-0"));
  assert.equal(lexicalPanelSearch(snapshot, "unrelated", "note", "panel-local-empty").hits.length, 0);
  assert.throws(() => lexicalPanelSearch(snapshot, "", "note", "panel-local-invalid"), /bounded keyword query/);
});

test("actual panel dispatch preserves lexical open targets and never downgrades semantic or dual requests", async () => {
  const snapshot = createRetrievalSnapshot({
    skills: [], notes: [{ slug: "plots", title: "Plotly guide", content: "Use Plotly." }],
    papers: [], scripts: [], recipes: [], subscriptionGroups: [], readSubscription: () => undefined,
  });
  const response = await dispatchSearch("lexical", snapshot);
  assert.equal(response.data.hits[0].openTarget.type, "note");
  assert.equal(response.data.hits[0].openTarget.key, "plots");
  assert.equal(response.data.provider, "pkm.core.lexical/v1");
  for (const mode of ["semantic", "dual"]) {
    const unavailable = await dispatchSearch(mode, snapshot);
    assert.equal(unavailable.data.ok, false);
    assert.equal(unavailable.data.semantic_status, "unavailable");
    assert.equal(unavailable.data.hits.length, 0);
    assert.match(unavailable.data.semantic_reason, /No lexical results were substituted/);
  }
});
