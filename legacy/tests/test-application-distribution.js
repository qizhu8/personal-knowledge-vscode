const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const ts = require("typescript");
const { split, install, audit } = require("../scripts/application-distribution");

const root = path.resolve(__dirname, "..");
function compile(relative, target) {
  const source = fs.readFileSync(path.join(root, "src", relative + ".ts"), "utf8");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText);
}
function fixture(t) {
  const workspace = path.join(root, `.application-distribution-${randomUUID()}`);
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const source = path.join(workspace, "source");
  fs.mkdirSync(source, { recursive: true });
  fs.cpSync(path.join(root, "dist"), path.join(source, "dist"), { recursive: true });
  fs.cpSync(path.join(root, "resources"), path.join(source, "resources"), { recursive: true });
  fs.copyFileSync(path.join(root, "package.json"), path.join(source, "package.json"));
  require("../scripts/build-application-distribution-inputs").buildApplicationDistributionInputs(path.join(source, "dist/distribution-inputs"));
  for (const name of ["runtime/application-policy", "runtime/application-distribution", "runtime/application-runtime", "mcp/mcp"])
    compile(name, path.join(source, "dist", name + ".js"));
  const server = path.join(source, "next-runtime", "server");
  fs.mkdirSync(path.join(server, "compat"), { recursive: true });
  fs.writeFileSync(path.join(server, "package.json"), JSON.stringify({ type: "module", version: "3.0.3" }));
  fs.mkdirSync(path.join(server, "dist/domain"), { recursive: true });
  for (const name of ["research.js", "knowledge-contracts.js"])
    fs.copyFileSync(path.join(root, "../dist/domain", name), path.join(server, "dist/domain", name));
  fs.copyFileSync(path.join(root, "../compat/legacy-knowledge-captured.py"), path.join(server, "compat/legacy-knowledge-captured.py"));
  fs.cpSync(path.join(root, "modules/pkm-memory-engine/src"), path.join(source, "modules/pkm-memory-engine/src"), { recursive: true });
  require("../scripts/write-build-info").writeBuildInfo(source);
  const result = split(source, path.join(workspace, "result"));
  const policy = require(path.join(result.base, "dist/runtime/application-policy"));
  policy.configureApplicationDistribution(policy.loadApplicationDistribution(result.base));
  return { ...result, workspace, source, policy };
}

test("physical base excludes model runtime and optional Python tools, preserving worker-free core", async t => {
  const { base, policy, source, workspace } = fixture(t);
  assert.equal(audit(base).optionalModelFiles, 0);
  assert.equal(fs.existsSync(path.join(base, "dist/retrieval/retrieval-worker.js")), false);
  assert.equal(fs.existsSync(path.join(base, "resources/retrieval_worker.py")), false);
  assert.equal(fs.existsSync(path.join(base, "resources/retrieval-model-requirements.txt")), false);
  const mcp = fs.readFileSync(path.join(base, "dist/mcp/mcp.js"), "utf8");
  assert.doesNotMatch(mcp, /def (paper_graph|search_knowledge|retrieval_status)\(/);
  assert.doesNotMatch(fs.readFileSync(path.join(base, "next-runtime/server/compat/legacy-knowledge-captured.py"), "utf8"),
    /def (paper_graph|search_knowledge|retrieval_status)\(/);
  assert.equal(fs.existsSync(path.join(source, "resources/retrieval_worker.py")), true, "legacy package is untouched");
  const selected = policy.migrateApplicationRuntimeSelection(["projects"]);
  policy.configureApplicationPolicy(selected);
  assert.deepEqual(selected, ["research", "retrieval", "projects"], "migration retains legacy selections even when an app is not installed");
  assert.equal(policy.applicationEnabled("research"), false);
  assert.equal(policy.applicationEnabled("retrieval"), false);
  assert.throws(() => policy.assertApplicationEnabled("research"), /not installed.*profile selection and data are preserved/);
  for (const id of ["automation", "collaboration", "developer-tools"]) assert.equal(policy.applicationEnabled(id), true);
  const { createKnowledgeApplicationRuntimes } = require(path.join(base, "dist/runtime/application-runtime"));
  const apps = createKnowledgeApplicationRuntimes();
  assert.equal(apps.retrievalScope(), "off");
  assert.throws(() => apps.retrieval.get(), /not installed/);
  const store = require(path.join(base, "dist/knowledge/filestore"));
  const data = path.join(workspace, "data"); fs.mkdirSync(data);
  store.setStorePath(data);
  store.noteUpsert({ slug: "plot", title: "Plot", content: "Use Plotly for graphs" });
  assert.equal(store.noteSearch("Plotly").length, 1);
  const { createRetrievalSnapshot } = require(path.join(base, "dist/retrieval/retrieval-snapshot"));
  const snapshot = createRetrievalSnapshot({ skills: [{ name: "tables", content: "Use tables" }],
    notes: [store.noteGet("plot")], scripts: [], subscriptionGroups: [], readSubscription() { assert.fail("no subscriptions"); } });
  assert.ok(snapshot.documents.some(row => row.content_type === "skill"));
  assert.ok(snapshot.documents.some(row => row.content_type === "note"));
  const { lexicalPanelSearch } = require(path.join(base, "dist/retrieval/panel-search"));
  const result = lexicalPanelSearch(snapshot, "Plotly", "note", "base-search");
  assert.equal(result.model_invoked, false);
  assert.equal(result.hits.length, 1);
  assert.ok(!Object.keys(require.cache).some(file => file.startsWith(base) && /retrieval-worker/.test(file)));
  const zip = path.join(workspace, "base.zip");
  const zipped = spawnSync("zip", ["-qr", zip, "."], { cwd: base, encoding: "utf8" });
  assert.equal(zipped.status, 0, zipped.stderr);
  const entries = spawnSync("unzip", ["-Z1", zip], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  assert.equal(entries.status, 0);
  assert.doesNotMatch(entries.stdout, /(?:adaptive_skill_retrieval-[^\n]+\.whl|resources\/retrieval_worker\.py|retrieval-model-requirements\.txt)/);
  const archiveRoot = path.join(workspace, "vsix-source"); fs.mkdirSync(archiveRoot);
  const manifest = JSON.parse(fs.readFileSync(path.join(source, "package.json")));
  fs.renameSync(source, path.join(archiveRoot, "extension"));
  fs.writeFileSync(path.join(archiveRoot, "extension.vsixmanifest"),
    `<PackageManifest><Metadata><Identity Id="personal-knowledge" Publisher="Uone" Version="${manifest.version}"/></Metadata></PackageManifest>`);
  fs.writeFileSync(path.join(archiveRoot, "[Content_Types].xml"), "<Types/>");
  const fullVsix = path.join(workspace, "full.vsix");
  assert.equal(spawnSync("zip", ["-qr", fullVsix, "."], { cwd: archiveRoot }).status, 0);
  const packaged = require("../scripts/package-application-distribution").packageDistribution(fullVsix, path.join(workspace, "release"));
  const artifactEntries = spawnSync("unzip", ["-Z1", packaged.baseVsix], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  assert.equal(artifactEntries.status, 0);
  assert.match(artifactEntries.stdout, /extension\/application-distribution.json/);
  assert.doesNotMatch(artifactEntries.stdout, /retrieval_worker\.py|adaptive_skill_retrieval-[^\n]+\.whl/);
});

test("matching Research package installs independently and retains the live core store binding", t => {
  const { base, applications, workspace, policy } = fixture(t);
  const research = applications.find(file => file.endsWith("research"));
  const coreBefore = fs.readFileSync(path.join(base, "dist/knowledge/filestore.js"));
  assert.deepEqual(install(base, research), { installed: "research", reloadRequired: true, permissionsGranted: false });
  assert.ok(fs.readFileSync(path.join(base, "dist/knowledge/filestore.js")).equals(coreBefore), "installation cannot replace core code");
  policy.configureApplicationDistribution(policy.loadApplicationDistribution(base));
  policy.configureApplicationPolicy(["research"]);
  assert.equal(policy.applicationEnabled("research"), true);
  assert.equal(policy.applicationEnabled("retrieval"), false);
  const store = require(path.join(base, "dist/knowledge/filestore"));
  for (const name of ["one", "two"]) {
    const data = path.join(workspace, name); fs.mkdirSync(data);
    store.setStorePath(data);
    store.paperUpsert({ slug: name, title: name, content: "Research body", year: 2026 });
    assert.deepEqual(store.paperList().map(row => row.slug), [name]);
    assert.equal(store.paperGet(name).content, "Research body");
  }
  assert.throws(() => install(base, research), /already exists/);
  const runtime = path.join(base, "applications/research/runtime.cjs");
  fs.appendFileSync(runtime, "\n// changed");
  assert.throws(() => policy.loadApplicationDistribution(base), /integrity check failed/);
});

test("installer rejects mismatched, corrupt and platform-replacing packages before changing base", t => {
  const { base, applications } = fixture(t);
  const app = applications.find(file => file.endsWith("retrieval"));
  const manifestFile = path.join(app, "package.json"), original = JSON.parse(fs.readFileSync(manifestFile));
  fs.writeFileSync(manifestFile, JSON.stringify({ ...original, hostVersion: "0.0.0" }));
  assert.throws(() => install(base, app), /does not match/);
  fs.writeFileSync(manifestFile, JSON.stringify(original));
  const name = Object.keys(original.files)[0], file = path.join(app, "payload", name), bytes = fs.readFileSync(file);
  fs.appendFileSync(file, "\n");
  assert.throws(() => install(base, app), /integrity failed/);
  fs.writeFileSync(file, bytes);
  const replacement = "dist/runtime/account-backend.js";
  fs.mkdirSync(path.join(app, "payload/dist/runtime"), { recursive: true });
  fs.writeFileSync(path.join(app, "payload", replacement), "unauthorized replacement");
  const digest = require("node:crypto").createHash("sha256").update("unauthorized replacement").digest("hex");
  fs.writeFileSync(manifestFile, JSON.stringify({ ...original, files: { ...original.files, [replacement]: digest } }));
  assert.throws(() => install(base, app), /cannot replace platform files/);
  assert.equal(fs.existsSync(path.join(base, "applications/retrieval/manifest.json")), false);
});

test("optional backend discovery and worker admission follow the actual installed packages", async t => {
  const { base, applications, policy } = fixture(t);
  const source = fs.readFileSync(path.join(root, "../src/optional-application-tools.ts"), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const { installedApplicationToolFilter } = await import("data:text/javascript;base64," + Buffer.from(compiled).toString("base64"));
  const server = path.join(base, "next-runtime/server");
  const nativeResearch = await import(require("node:url").pathToFileURL(path.join(server, "dist/domain/research.js")).href);
  assert.throws(() => nativeResearch.createPaperQueries([]), /not installed/);
  let allowed = installedApplicationToolFilter(server);
  for (const name of ["list_papers", "search_research", "retrieval_status", "get_knowledge"]) assert.equal(allowed(name), false);
  for (const name of ["search_notes", "search_skills", "action_execute"]) assert.equal(allowed(name), true);
  install(base, applications.find(file => file.endsWith("research")));
  allowed = installedApplicationToolFilter(server);
  assert.equal(allowed("list_papers"), true);
  assert.equal(allowed("retrieval_status"), false);
  assert.equal(typeof nativeResearch.createPaperQueries([]).paperGraph, "function");
  const captured = path.join(server, "compat/legacy-knowledge-captured.py");
  const inspect = spawnSync(process.env.PYTHON || "python3", ["-B", "-c",
    'import runpy,sys,json; m=runpy.run_path(sys.argv[1]); print(json.dumps({"research": "paper_graph" in m["TOOLS"], "retrieval": "retrieval_status" in m["TOOLS"]}))', captured], { encoding: "utf8" });
  assert.equal(inspect.status, 0, inspect.stderr);
  assert.deepEqual(JSON.parse(inspect.stdout), { research: true, retrieval: false });
  install(base, applications.find(file => file.endsWith("retrieval")));
  policy.configureApplicationDistribution(policy.loadApplicationDistribution(base));
  policy.configureApplicationPolicy(["retrieval", "skill-router"]);
  const { createKnowledgeApplicationRuntimes } = require(path.join(base, "dist/runtime/application-runtime"));
  const apps = createKnowledgeApplicationRuntimes();
  assert.equal(apps.retrievalScope(), "full");
  assert.equal(apps.retrieval.peek(), undefined);
  assert.equal(typeof apps.retrieval.get().RetrievalWorkerManager, "function", "the real optional worker module loads only after installation and profile admission");
  policy.configureApplicationPolicy(["skill-router"]);
  assert.equal(apps.retrievalScope(), "skills", "Installing Retrieval must preserve independently selected legacy Skills-only routing.");
  assert.equal(typeof apps.skillRouter.get().RetrievalWorkerManager, "function");
  allowed = installedApplicationToolFilter(server);
  assert.equal(allowed("retrieval_status"), true);
});
