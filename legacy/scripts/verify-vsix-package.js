#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createHash } = require("crypto");
const { spawnSync } = require("child_process");
const { REQUIRED_UI_ARTIFACTS } = require("./verify-ui-artifacts");

const [vsixPath, expectedVersion, expectedChannel] = process.argv.slice(2);
assert(vsixPath && expectedVersion && ["stable", "pre-release"].includes(expectedChannel),
  "usage: verify-vsix-package.js <vsix> <version> <stable|pre-release>");

function unzip(args) {
  const result = spawnSync("unzip", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  assert.strictEqual(result.status, 0, result.error?.message || result.stderr || `unzip ${args.join(" ")} failed`);
  return result.stdout;
}

const manifest = unzip(["-p", vsixPath, "extension.vsixmanifest"]);
const packageJson = JSON.parse(unzip(["-p", vsixPath, "extension/package.json"]));
const entries = unzip(["-Z1", vsixPath]).split(/\r?\n/).filter(Boolean);
assert(!entries.some(entry => entry.startsWith("extension/next-server/")),
  "VSIX must not accidentally include the next-server source tree");
assert(!entries.some(entry => entry.startsWith("extension/.migration-test-work/")
  || /^extension\/(?:\.[^/]*-fixture-[^/]+(?:\/|$)|\.account-installed-[^/]+(?:\/|$)|\.account-panel-source-proof\.json$)/.test(entry)
  || /^extension\/scripts\/(?:run-next-trial-electron-test|run-next-trial-private-display|stop-fixture-services)\.js$/.test(entry)),
  "VSIX must not include private upgrade fixtures or test-only lifecycle entrypoints");
const nextPayloadCheck = spawnSync(process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"),
  ["-B", path.join(__dirname, "verify-next-payload.py"), vsixPath], { encoding: "utf8", timeout: 120000 });
assert.strictEqual(nextPayloadCheck.status, 0,
  `VSIX next-server payload validation failed: ${nextPayloadCheck.stderr || nextPayloadCheck.error || nextPayloadCheck.stdout}`);
console.log(nextPayloadCheck.stdout.trim());
const identityTag = manifest.match(/<Identity\b[^>]*\/>/)?.[0] || "";
const attributes = Object.fromEntries([...identityTag.matchAll(/([A-Za-z]+)="([^"]*)"/g)].map(match => [match[1], match[2]]));
const preRelease = /<Property\b(?=[^>]*\bId="Microsoft\.VisualStudio\.Code\.PreRelease")(?=[^>]*\bValue="true")[^>]*\/>/.test(manifest);

assert.strictEqual(attributes.Id, "personal-knowledge", "VSIX identity must target personal-knowledge");
assert.strictEqual(attributes.Publisher, "Uone", "VSIX identity must target publisher Uone");
assert.strictEqual(attributes.Version, expectedVersion, "VSIX manifest version must match the requested release");
assert.strictEqual(packageJson.version, expectedVersion, "embedded package.json version must match the requested release");
assert.strictEqual(packageJson.main, "./dist/extension.js", "VSIX must retain the Personal Knowledge host entry");
assert.strictEqual(preRelease, expectedChannel === "pre-release", "VSIX channel marker must match the requested release channel");

if (packageJson.contributes.commands.some(command => command.command === "personalKnowledge.caffeinate")) {
  const artifact = "extension/dist/pkm-caffeinate.vsix";
  assert(entries.includes(artifact), "Caffeinate must include its local UI companion installer");
  const nested = spawnSync("unzip", ["-p", vsixPath, artifact], { maxBuffer: 1024 * 1024 });
  assert.strictEqual(nested.status, 0, "Cannot read the bundled Caffeinate companion");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-caffeinate-package-"));
  const filename = path.join(temporary, "companion.vsix");
  try {
    fs.writeFileSync(filename, nested.stdout);
    const companion = JSON.parse(unzip(["-p", filename, "extension/package.json"]));
    assert.strictEqual(companion.name, "pkm-caffeinate");
    assert.strictEqual(companion.publisher, "Uone");
    assert.deepStrictEqual(companion.extensionKind, ["ui"], "Caffeinate must run locally in Remote SSH");
    assert.strictEqual(companion.main, "./extension.cjs");
    const allowed = new Set(["[Content_Types].xml", "extension.vsixmanifest", "extension/package.json",
      "extension/extension.cjs", "extension/policy.cjs", "extension/power.cjs", "extension/readme.md", "extension/LICENSE.txt"]);
    const members = unzip(["-Z1", filename]).split(/\r?\n/).filter(Boolean);
    assert(members.every(member => allowed.has(member)), "Caffeinate must not bundle unrelated source or dependencies");
    for (const required of allowed) assert(members.includes(required), `Missing companion artifact: ${required}`);
  } finally { fs.rmSync(filename, { force: true }); fs.rmdirSync(temporary); }
}

if (expectedChannel === "stable" && Number(expectedVersion.split(".")[0]) >= 5) {
  const receipt = JSON.parse(unzip(["-p", vsixPath, "extension/next-runtime/manifest.json"]));
  const browserPrefix = "server/browser/webview/";
  assert(receipt.files[`${browserPrefix}release.json`], "Stable PKM v5 must include its pinned browser Webview");
  for (const name of ["panel.html", "panel.css", "panel.js"]) {
    const bytes = spawnSync("unzip", ["-p", vsixPath, `extension/dist/webview/${name}`], { maxBuffer: 32 * 1024 * 1024 });
    assert.strictEqual(bytes.status, 0, `Cannot read the desktop Webview's ${name}`);
    assert.strictEqual(receipt.files[`${browserPrefix}bundle/${name}`], createHash("sha256").update(bytes.stdout).digest("hex"),
      `The browser and desktop Webview must ship the same ${name}`);
  }
}

const buildInfo = JSON.parse(unzip(["-p", vsixPath, "extension/dist/build-info.json"]));
assert.strictEqual(buildInfo.schema, "pkm.extension-build/v1");
assert.strictEqual(buildInfo.version, expectedVersion);
assert(buildInfo.files && Object.keys(buildInfo.files).length > 0, "Runtime fingerprint must list its artifacts");
assert.strictEqual(buildInfo.buildId, createHash("sha256").update(JSON.stringify(buildInfo.files)).digest("hex"));
for (const [filename, digest] of Object.entries(buildInfo.files)) {
  assert(!path.isAbsolute(filename) && !filename.split("/").includes(".."), "Build artifact path must be relative");
  assert(entries.includes(`extension/${filename}`), `Fingerprinted artifact must be packaged: ${filename}`);
  const bytes = spawnSync("unzip", ["-p", vsixPath, `extension/${filename}`], { maxBuffer: 32 * 1024 * 1024 });
  assert.strictEqual(bytes.status, 0, `Cannot read fingerprinted artifact: ${filename}`);
  assert.strictEqual(createHash("sha256").update(bytes.stdout).digest("hex"), digest, `Packaged artifact fingerprint mismatch: ${filename}`);
}

for (const artifact of REQUIRED_UI_ARTIFACTS) {
  assert(entries.includes(`extension/${artifact}`), `VSIX must include required UI artifact: ${artifact}`);
}
assert(entries.includes("extension/dist/chat/chat-plan.js"), "VSIX must include the Plan approval and tool-gating runtime");
for (const artifact of ["dist/knowledge/todo-board.js", "dist/knowledge/todo-api.js", "dist/knowledge/todo-api-contract.js", "dist/ui/note-todo-browser.js", "dist/ui/note-todo-management.js", "dist/ui/browser-navigation.js", "dist/webview/note-todo.js"]) {
  assert(entries.includes(`extension/${artifact}`), `VSIX must include Board and browser Library runtime: ${artifact}`);
}
for (const artifact of ["dist/retrieval/retrieval-model-environment.js", "resources/retrieval-model-requirements.txt"]) {
  assert(entries.includes(`extension/${artifact}`), `VSIX must include automatic embedding environment setup: ${artifact}`);
}
for (const artifact of [
  "dist/memory/memory-engine-client.js",
  "dist/memory/chat-memory-service.js",
  "modules/pkm-memory-engine/pyproject.toml",
  "modules/pkm-memory-engine/src/pkm_memory_engine/__init__.py",
  "modules/pkm-memory-engine/src/pkm_memory_engine/__main__.py",
  "modules/pkm-memory-engine/src/pkm_memory_engine/engine.py",
  "modules/pkm-memory-engine/src/pkm_memory_engine/memory.py",
]) {
  assert(entries.includes(`extension/${artifact}`), `VSIX must include Memory Engine runtime: ${artifact}`);
}
assert.deepStrictEqual(entries.filter(entry =>
  /^extension\/modules\/pkm-memory-engine\/(?:(?:tests|tools|build|dist)\/|.*\/__pycache__\/)/.test(entry)), [],
  "VSIX must exclude Memory Engine development fixtures");
assert(entries.some(entry => /^extension\/dist\/webview\/fonts\/[^/]+\.woff2$/.test(entry)),
  "VSIX must include the KaTeX fonts used by the UI");

const forbidden = entries.filter(entry => /^(extension\/(tests|docs|\.vscode|coverage|artifacts)\/|extension\/(?:bug|planning)\.md$|extension\/(?:[^/]+\/)*\.pytest_cache\/|extension\/scripts\/(?:verify-vsix-package|package-extension|run-package-gate|vscode-prepublish)\.js$)/.test(entry));
assert.deepStrictEqual(forbidden, [], `VSIX contains forbidden development files: ${forbidden.join(", ")}`);
assert.deepStrictEqual(entries.filter(entry => /^extension\/chat-e2e-[^/]+\//.test(entry)), [],
  "VSIX must exclude local Chat E2E reports and fixtures");
const forbiddenRecipePayloads = entries.filter(entry =>
  /^extension\/(?:resources\/)?recipes\//i.test(entry)
  || /\/Recipe Trash\//i.test(entry)
  || /\.recipe_[^/]*\.json$/i.test(entry));
assert.deepStrictEqual(forbiddenRecipePayloads, [],
  `VSIX contains Knowledge Root or personal Recipe payloads: ${forbiddenRecipePayloads.join(", ")}`);
assert.deepStrictEqual(entries.filter(entry => /^extension\/(?:next-step|retrieval-solutions)\//.test(entry)), [],
  "VSIX must exclude private planning and local model packages");
const systemRecipeInventoryPath = "extension/dist/system-recipes.inventory.json";
assert(entries.includes(systemRecipeInventoryPath), "VSIX must include the generated System Recipe inventory");
const systemRecipeInventory = JSON.parse(unzip(["-p", vsixPath, systemRecipeInventoryPath]));
assert.strictEqual(systemRecipeInventory.schema, "pkm.system-recipes.inventory/v1",
  "System Recipe inventory schema must be recognized");
assert(Array.isArray(systemRecipeInventory.recipes) && systemRecipeInventory.recipes.length > 0,
  "System Recipe inventory must declare packaged built-ins");
assert.strictEqual(new Set(systemRecipeInventory.recipes.map(recipe => recipe.key)).size,
  systemRecipeInventory.recipes.length, "System Recipe inventory keys must be unique");
assert.strictEqual(new Set(systemRecipeInventory.recipes.map(recipe => recipe.recipeId)).size,
  systemRecipeInventory.recipes.length, "System Recipe inventory IDs must be unique");
for (const recipe of systemRecipeInventory.recipes) {
  assert.strictEqual(recipe.systemKind, "built-in", `packaged Recipe must be built-in: ${recipe.key || "(missing key)"}`);
  assert.deepStrictEqual(recipe.tags, ["System"], `packaged Recipe must carry the System tag: ${recipe.key || "(missing key)"}`);
  assert(/^recipe_[0-9a-f]{32}$/.test(recipe.recipeId || ""), `packaged Recipe ID must be deterministic: ${recipe.key || "(missing key)"}`);
  assert(Number.isInteger(recipe.revision) && recipe.revision > 0, `packaged Recipe revision must be positive: ${recipe.key || "(missing key)"}`);
  assert(/^[0-9a-f]{64}$/.test(recipe.executableDigest || ""), `packaged Recipe digest must be pinned: ${recipe.key || "(missing key)"}`);
}
assert(!systemRecipeInventory.recipes.some(recipe => recipe.key === "create-agent-snapshot"),
  "System Recipe inventory must not include the retired Create Agent Snapshot Recipe");
assert(entries.includes("extension/node_modules/ws/index.js"), "VSIX must include the ws runtime dependency used by Chatroom");
for (const file of ["package.json", "lib/umd/main.js", "lib/umd/impl/parser.js", "lib/umd/impl/scanner.js", "lib/umd/impl/format.js", "lib/umd/impl/edit.js", "lib/umd/impl/string-intern.js"]) {
  assert(entries.includes(`extension/node_modules/jsonc-parser/${file}`), `VSIX must include the JSONC runtime dependency for MCP discovery: ${file}`);
}
assert(entries.includes("extension/resources/windows/pkm-stdio-proxy.js"),
  "VSIX must include the Windows JavaScript stdio proxy");
assert(entries.includes("extension/resources/api_chat_control.py"),
  "VSIX must include the Agent-driven Chat MCP transport resource");
assert(entries.includes("extension/resources/knowledge_recovery.py"),
  "VSIX must include byte-preserving MCP knowledge recovery");
for (const artifact of ["knowledge_mutations.py", "knowledge_mutations.js", "todo_api.py", "capability_api.py", "knowledge_snapshots.py"]) {
  assert(entries.includes(`extension/resources/${artifact}`), `VSIX must include safe knowledge maintenance: ${artifact}`);
}
assert(entries.includes("extension/scripts/protected-agent.py"),
  "VSIX must include the opt-in protected Agent launcher");
for (const artifact of ["resources/action_runtime.py", "resources/action_modules.py", "resources/action_authoring.py", "resources/action_monitoring.py", "resources/action_azuredevops.py", "resources/action_resource_migration.py", "resources/action_run_store.py", "resources/action_recovery.py", "resources/action_components.py", "resources/action_components.js", "dist/components/action-components.js", "resources/action-workbench.html", "resources/action-library.html", "dist/ui/action-browser.js", "dist/runtime/action-background-tasks.js", "dist/runtime/action-workbench-server.js"]) {
  assert(entries.includes(`extension/${artifact}`), `VSIX must include Action runtime and native UI: ${artifact}`);
}
assert.strictEqual(packageJson.contributes.chatParticipants, undefined,
  "VSIX must not register deprecated Chat Participants");
assert(packageJson.contributes.mcpServerDefinitionProviders.some(provider => provider.id === "personalKnowledge.pkm"),
  "VSIX must register the PKM MCP provider");
assert(packageJson.contributes.commands.some(command => command.command === "personalKnowledge.openActionsInBrowser"),
  "VSIX must register the browser Action Workbench command");
assert(entries.includes("extension/dist/chat/agent-control.js"),
  "VSIX must include the owning Extension Host Chat controller transport");
assert(entries.includes("extension/dist/chat/chat-library-worker.js"),
  "VSIX must include the off-thread Chat library worker");
for (const artifact of ["dist/runtime/pkm-service.js", "dist/runtime/pkm-service-entry.js"]) {
  assert(entries.includes(`extension/${artifact}`), `VSIX must include the independent PKM service runtime: ${artifact}`);
}
assert.deepStrictEqual(
  entries.filter(entry => /^extension\/resources\/windows\/.*\.exe$/i.test(entry)),
  [],
  "VSIX must not ship unsigned custom Windows launcher executables",
);

const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-vsix-load-"));
try {
  unzip(["-q", vsixPath, "-d", isolatedRoot]);
  const isolatedExtension = path.join(isolatedRoot, "extension");
  const result = spawnSync(process.execPath, ["-e", `
    const assert = require("assert");
    const path = require("path");
    const Module = require("module");
    const originalLoad = Module._load;
    let navigatorReads = 0;
    Object.defineProperty(globalThis, "navigator", { configurable: true, get() {
      navigatorReads++;
      throw new Error("PendingMigrationError: navigator is now a global in nodejs");
    }});
    Module._load = function(name, ...args) {
      if (name === "vscode") return {};
      return originalLoad.call(this, name, ...args);
    };
    for (const name of ["api-chat-client", "api-chat-mcp", "api-chat-tools", "api-chat-view", "api-chat-acceptance"]) {
      assert(Object.keys(require(path.join(process.argv[1], "dist", name + ".js"))).length > 0, name + " must load its exports");
    }
    const processRuntime = require(path.join(process.argv[1], "dist/chat/chat-process-runtime.js"));
    assert.strictEqual(typeof processRuntime.launchChatProcess, "function");
    assert.strictEqual(processRuntime.processOutputLimit, 64 * 1024 * 1024);
    assert.strictEqual(typeof require(path.join(process.argv[1], "dist/chat/chat-inference-timing.js")).ChatInferenceClock, "function");
    const workbench = require(path.join(process.argv[1], "dist", "sync", "github-sync-workbench.js"));
    assert.strictEqual(typeof workbench.openGitHubSyncConflictWorkbench, "function");
    const comparison = workbench.githubSyncWorkbenchComparison("a\\nleft\\n", "a\\nright\\n", "a\\nleft\\n");
    assert.strictEqual(comparison.blocks.length, 1);
    assert.strictEqual(comparison.blocks[0].remote, "right\\n");
    const service = require(path.join(process.argv[1], "dist", "runtime", "pkm-service.js"));
    assert.strictEqual(typeof service.PkmServiceClient, "function");
    const ws = require(path.join(process.argv[1], "node_modules", "ws"));
    assert.strictEqual(typeof ws.WebSocketServer, "function");
    const jsonc = require(path.join(process.argv[1], "node_modules", "jsonc-parser"));
    assert.deepStrictEqual(jsonc.parse('{/* comment */"enabled":true}'), { enabled: true });
    assert.strictEqual(typeof require(path.join(process.argv[1], "dist", "subscriptions", "subscription-mqtt-client.js")).connect, "function");
    assert.strictEqual(navigatorReads, 0, "Packaged Node modules must not read the host navigator global");
  `, isolatedExtension], {
    cwd: isolatedRoot,
    env: { ...process.env, NODE_PATH: "", NODE_OPTIONS: "" },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.strictEqual(result.status, 0,
    `Packaged Chat and Sync workbench modules must load without repository node_modules: ${result.stderr || result.error || result.stdout}`);
  console.log("VSIX package test: isolated Chat, Sync, ws, JSONC and MQTT dependency loading OK");
  const gateway = spawnSync(process.execPath, [path.join(isolatedExtension, "dist", "subscription-gateway.js")], {
    cwd: isolatedRoot, env: { ...process.env, NODE_PATH: "", NODE_OPTIONS: "" }, encoding: "utf8", timeout: 30_000,
  });
  assert.notStrictEqual(gateway.status, 0, "Gateway without state must fail");
  assert.match(gateway.stderr, /Subscription gateway state path is required/,
    "Bundled gateway must load its dependencies without repository node_modules");
  const libraryWorkerTest = spawnSync(process.execPath, ["-e", `
    const assert = require("assert"), fs = require("fs"), path = require("path"), os = require("os");
    const { ApiChatStore } = require(path.join(process.argv[1], "dist/chat/api-chat-store.js"));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-packaged-library-"));
    (async () => {
      try {
        const store = new ApiChatStore(root, "0123456789abcdef"), chat = store.create();
        await store.libraryMutation("trash", chat.id);
        assert.strictEqual((await store.trashList())[0].id, chat.id);
        assert.strictEqual(await store.memoryNamespace(chat.id), store.namespace);
        await store.libraryMutation("restore", chat.id);
        assert.strictEqual(store.list().length, 1);
        await store.libraryMutation("trash", chat.id);
        await store.libraryMutation("delete", chat.id);
        assert.strictEqual(store.list(true).length, 0);
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `, isolatedExtension], {
    cwd: isolatedRoot,
    env: { ...process.env, NODE_PATH: "", NODE_OPTIONS: "" },
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.strictEqual(libraryWorkerTest.status, 0,
    `Packaged Chat library worker must run without repository dependencies: ${libraryWorkerTest.stderr || libraryWorkerTest.error || libraryWorkerTest.stdout}`);
  console.log("VSIX package test: isolated Chat library worker trash/restore/delete OK");
  const serviceTest = spawnSync(process.execPath, [path.join(__dirname, "..", "tests", "test-pkm-service.js")], {
    cwd: isolatedRoot,
    env: { ...process.env, NODE_PATH: "", NODE_OPTIONS: "", PKM_SERVICE_TEST_EXTENSION_ROOT: isolatedExtension },
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  assert.strictEqual(serviceTest.status, 0,
    `Packaged singleton service must run independently without repository node_modules: ${serviceTest.stderr || serviceTest.error || serviceTest.stdout}`);
  console.log(`VSIX package test: independent PKM service lifecycle OK\n${serviceTest.stdout.trim()}`);
} finally {
  fs.rmSync(isolatedRoot, { recursive: true, force: true });
}

console.log(`VSIX package test: Uone.personal-knowledge ${expectedVersion} (${expectedChannel}) metadata and boundaries OK`);