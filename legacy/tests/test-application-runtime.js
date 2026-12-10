const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

function source(relative, dependencies = {}) {
  const filename = path.join(__dirname, "../src", relative);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = name => {
    if (Object.hasOwn(dependencies, name)) return dependencies[name];
    throw new Error(`Unexpected dependency load: ${name}`);
  };
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, filename);
  return loaded.exports;
}

const policy = source("runtime/application-policy.ts");
const { createApplicationRuntime, createKnowledgeApplicationRuntimes } = source("runtime/application-runtime.ts", {
  "./application-policy": policy,
});

test("account application host management remains protected core regardless of optional tab", () => {
  for (const command of ["accountApplicationHost", "personalKnowledge.accountApplicationHost"])
    assert.equal(policy.applicationForMessage(command, "papers"), undefined);
});

test("disabled runtime does not evaluate factory; admission is checked even after a successful load", () => {
  let allowed = false, calls = 0;
  const instance = {};
  const runtime = createApplicationRuntime("research", () => { calls++; return instance; }, () => allowed);
  assert.equal(runtime.peek(), undefined);
  assert.equal(runtime.available(), false);
  assert.throws(() => runtime.get(), /disabled.*No application was started/);
  assert.equal(calls, 0);
  allowed = true;
  assert.equal(runtime.get(), instance);
  assert.equal(runtime.get(), instance);
  assert.equal(calls, 1);
  allowed = false;
  assert.throws(() => runtime.get(), /disabled/);
  assert.equal(runtime.peek(), instance, "Host can drain existing resources without starting or deleting anything.");
});

test("failed and circular factories do not poison a later admitted retry", () => {
  let attempts = 0;
  const runtime = createApplicationRuntime("research", () => {
    if (++attempts === 1) throw new Error("load failed");
    return { ready: true };
  }, () => true);
  assert.throws(() => runtime.get(), /load failed/);
  assert.equal(runtime.peek(), undefined);
  assert.deepEqual(runtime.get(), { ready: true });
  let recurse = true;
  const circular = createApplicationRuntime("research", () => recurse ? circular.get() : "ready", () => true);
  assert.throws(() => circular.get(), /circular runtime factory/);
  recurse = false;
  assert.equal(circular.get(), "ready");
});

test("full Retrieval, Skills-only routing and Research compose independently without eager dependencies", () => {
  const enabled = new Set();
  const loads = [];
  const research = { paperList: () => [{ slug: "preserved" }] };
  const retrieval = { RetrievalWorkerManager: class {} };
  const apps = createKnowledgeApplicationRuntimes({
    research: () => { loads.push("research"); return research; },
    retrieval: () => { loads.push("retrieval"); return retrieval; },
  }, id => enabled.has(id));
  assert.equal(apps.retrievalScope(), "off");
  assert.deepEqual(loads, []);
  for (const runtime of [apps.research, apps.retrieval, apps.skillRouter]) assert.throws(() => runtime.get(), /disabled/);
  assert.deepEqual(loads, []);
  enabled.add("skill-router");
  assert.equal(apps.retrievalScope(), "skills");
  assert.equal(apps.skillRouter.get(), retrieval);
  assert.throws(() => apps.retrieval.get(), /disabled/);
  assert.throws(() => apps.research.get(), /disabled/);
  assert.deepEqual(loads, ["retrieval"]);
  enabled.add("retrieval");
  assert.equal(apps.retrievalScope(), "full");
  assert.equal(apps.retrieval.get(), retrieval, "Scopes share one module composition, not duplicate worker ownership.");
  assert.deepEqual(loads, ["retrieval"]);
  enabled.add("research");
  assert.equal(apps.research.get(), research);
  assert.deepEqual(loads, ["retrieval", "research"]);
});

test("default composition enforces configured policy before touching optional modules", t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  policy.configureApplicationPolicy([]);
  const apps = createKnowledgeApplicationRuntimes();
  assert.equal(apps.retrievalScope(), "off");
  for (const runtime of [apps.research, apps.retrieval, apps.skillRouter])
    assert.throws(() => runtime.get(), /disabled/, "An unexpected require would fail the isolated source loader.");
});

test("production factories defer their actual module imports and share the retrieval dependency composition", t => {
  t.after(() => policy.configureApplicationPolicy(policy.APPLICATION_IDS));
  const loads = [];
  const dependencies = { "./application-policy": policy };
  const store = { paperList: () => [{ slug: "existing" }] };
  const worker = { RetrievalWorkerManager: class {} };
  for (const [name, value] of [
    ["../knowledge/filestore", store], ["../retrieval/retrieval-worker", worker],
  ]) Object.defineProperty(dependencies, name, { get() { loads.push(name); return value; } });
  const { createKnowledgeApplicationRuntimes: compose } = source("runtime/application-runtime.ts", dependencies);
  policy.configureApplicationPolicy(["retrieval", "skill-router"]);
  const apps = compose();
  assert.deepEqual(loads, []);
  assert.equal(apps.retrieval.get().RetrievalWorkerManager, worker.RetrievalWorkerManager);
  assert.equal(apps.skillRouter.get().RetrievalWorkerManager, worker.RetrievalWorkerManager);
  assert.deepEqual(loads, ["../retrieval/retrieval-worker"]);
  assert.throws(() => apps.research.get(), /disabled/);
  policy.configureApplicationPolicy(["research"]);
  assert.deepEqual(apps.research.get().paperList(), [{ slug: "existing" }]);
  assert.deepEqual(loads, ["../retrieval/retrieval-worker", "../knowledge/filestore"]);
  assert.throws(() => apps.retrieval.get(), /disabled/, "A previously loaded module cannot bypass admission.");
});
