const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const { execFileSync } = require("node:child_process");

// Compile only the modules under test in memory; never overwrite shared dist.
function sourceModule(filename, replacements = {}) {
  const target = path.resolve(__dirname, "..", filename);
  const loaded = new Module(target, module);
  loaded.filename = target;
  loaded.paths = Module._nodeModulePaths(path.dirname(target));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = name => {
    if (Object.hasOwn(replacements, name)) return replacements[name];
    if (name.startsWith(".")) {
      const source = path.resolve(path.dirname(target), `${name}.ts`);
      if (fs.existsSync(source)) return sourceModule(path.relative(path.resolve(__dirname, ".."), source), replacements);
    }
    return originalRequire(name);
  };
  loaded._compile(ts.transpileModule(fs.readFileSync(target, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText, target);
  return loaded.exports;
}
const lifecycle = sourceModule("src/mcp/mcp-lifecycle.ts");
const attribution = sourceModule("src/mcp/mcp-attribution.ts");

test("launch attribution reuses host identity, distinguishes shared clients and explicit Chat, and clears inherited identity", () => {
  const host = { hostId: "existing-host", editorSessionId: "editor-session", hostSlotId: "existing-slot",
    extensionHostPid: 4321, workspace: "file:///workspace", machine: "machine", remoteName: "ssh-remote",
    extensionHostLogUri: "file:///home/user/.vscode-server/data/logs/session/exthost1/uone.pkm" };
  attribution.configureManagedMcpAttribution(host);
  const decode = (source, chatId) => JSON.parse(attribution.managedMcpAttributionEnv(
    { OTHER: "preserved", [attribution.MCP_ATTRIBUTION_ENV]: '{"chatId":"inherited"}' }, source, chatId)[attribution.MCP_ATTRIBUTION_ENV]);
  const provider = decode("vscode-provider");
  assert.equal(provider.hostId, host.hostId);
  assert.equal(provider.editorSessionId, host.editorSessionId);
  assert.equal(provider.extensionHostLogUri, host.extensionHostLogUri);
  assert.equal(provider.scope, "shared-host");
  assert.equal(provider.chatId, undefined);
  const sharedChat = decode("pkm-chat");
  assert.equal(sharedChat.scope, "shared-host", "PKM Chat connection may be reused across conversations");
  assert.equal(sharedChat.chatId, undefined);
  const chat = decode("pkm-chat", "actual-caller-chat");
  assert.equal(chat.chatId, "actual-caller-chat");
  assert.equal(chat.scope, "chat");
  attribution.configureManagedMcpAttribution({ ...host, hostId: "another-activation", extensionHostPid: 4322 });
  const siblingHost = decode("vscode-provider");
  assert.notEqual(siblingHost.hostId, provider.hostId);
  assert.equal(siblingHost.editorSessionId, provider.editorSessionId);
  assert.equal(siblingHost.hostSlotId, provider.hostSlotId);
  assert.equal(siblingHost.windowId, undefined, "editor session and storage slot do not establish an exact window ID");
  assert.equal(attribution.managedMcpAttributionEnv({ OTHER: "preserved" }).OTHER, "preserved");
  attribution.configureManagedMcpAttribution(undefined);
  const unknown = decode("vscode-provider");
  assert.equal(unknown.scope, "unknown");
  assert.equal(unknown.hostId, undefined);
  for (const bad of [null, [], { ...provider, schema: "future" }, { ...provider, chatId: "fabricated" },
    { ...chat, chatId: "" }, { ...provider, editorSessionId: "\nspoof" },
    { ...provider, extensionHostPid: "123" }, { ...provider, workspace: "x".repeat(2049) },
    ...[{}, "", "x".repeat(2049), "file:///logs\nforged", "/logs/window2", "file:///logs with spaces"]
      .map(extensionHostLogUri => ({ ...provider, extensionHostLogUri }))]) {
    assert.equal(attribution.normalizeManagedMcpAttribution(bad), undefined);
  }
});

test("registry preserves additive attribution but legacy/malformed metadata never acquires an identity", t => {
  const { managed } = fixture(t);
  const directory = path.join(managed, "instances");
  fs.mkdirSync(directory, { recursive: true });
  const report = { schema: lifecycle.MCP_LIFECYCLE_SCHEMA, instanceId: "a".repeat(32), pid: 123,
    phase: "accepting", inFlight: 2, uncertainCalls: 1, heartbeatAt: 10 };
  const filename = path.join(directory, `${report.instanceId}.json`);
  const read = value => {
    fs.writeFileSync(filename, JSON.stringify(value));
    return lifecycle.managedMcpLifecycleStatus(managed, 10000).instances[0];
  };
  assert.equal(read(report).attribution, undefined);
  const owner = { schema: attribution.MCP_ATTRIBUTION_SCHEMA, source: "pkm-chat", scope: "chat", chatId: "explicit",
    extensionHostLogUri: "file:///c:/logs/session/window2/exthost/uone.pkm" };
  const current = read({ ...report, attribution: owner });
  assert.deepEqual(current.attribution, owner);
  assert.equal(current.inFlight, 2);
  assert.equal(current.heartbeatFresh, true);
  assert.equal(current.completionVerified, false);
  assert.equal(read({ ...report, attribution: { ...owner, chatId: { injected: true } } }).attribution, undefined);
  assert.equal(read({ ...report, attribution: { ...owner, scope: "shared-host" } }).attribution, undefined);
  const stale = read({ ...report, heartbeatAt: 1, attribution: owner });
  assert.equal(stale.heartbeatFresh, false);
  assert.deepEqual(stale.attribution, owner, "stale attribution is historical, not reconstructed");
});

test("source UI renders escaped reported attribution and honest legacy/shared boundaries", () => {
  const vm = require("node:vm");
  const source = fs.readFileSync(path.resolve(__dirname, "../src/webview/panel/50-mcp.js"), "utf8");
  const context = vm.createContext({ window:{addEventListener() {}}, vscode:{getState:()=>({})}, esc: value => String(value).replace(/</g, "&lt;").replace(/>/g, "&gt;") });
  vm.runInContext(source, context);
  assert.match(context.mcpLaunchAttributionHtml(undefined, true), /unverified.*legacy/);
  assert.match(context.mcpLaunchAttributionHtml({ schema: attribution.MCP_ATTRIBUTION_SCHEMA,
    source: "vscode-provider", scope: "shared-host", editorSessionId: "session" }, true), /not a single Chat/);
  const html = context.mcpLaunchAttributionHtml({ schema: attribution.MCP_ATTRIBUTION_SCHEMA,
    source: "pkm-chat", scope: "chat", chatId: "<script>", workspace: "<workspace>" }, false);
  assert.match(html, /historical launch context; not current ownership/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  const localLog = context.mcpLaunchAttributionHtml({ schema: attribution.MCP_ATTRIBUTION_SCHEMA,
    source: "vscode-provider", scope: "shared-host",
    extensionHostLogUri: "file:///c:/logs/window2/exthost/<img>" }, true);
  assert.match(localLog, /Extension Host log location: file:\/\/\/c:\/logs\/window2\/exthost\/&lt;img&gt;/);
  assert.doesNotMatch(localLog, /<img>/);
  const remoteLog = context.mcpLaunchAttributionHtml({ schema: attribution.MCP_ATTRIBUTION_SCHEMA,
    source: "vscode-provider", scope: "shared-host", remoteName: "ssh-remote",
    extensionHostLogUri: "file:///remote/logs/exthost1" }, true);
  assert.match(remoteLog, /Remote Extension Host log location \(not the Windows renderer\)/);
});

test("background inventory exposes only normalized attribution and never splits siblings into windows", () => {
  const { describeBackgroundProcesses } = sourceModule("src/runtime/background-processes.ts");
  const owner = { schema: attribution.MCP_ATTRIBUTION_SCHEMA, source: "vscode-provider", scope: "shared-host",
    hostId: "host", editorSessionId: "same-session", extensionHostPid: 12, secret: "not-forwarded" };
  const rows = [123, 124, 125].map(pid => ({ pid, parentPid: 12, elapsedSeconds: 2, rssBytes: 100,
    command: "/usr/bin/python /knowledge/mcp-server/server.py" }));
  const processes = describeBackgroundProcesses(rows, () => ({}), { now: 10000,
    mcpStatus: () => ({ configuredGeneration: "generation", instances: [
      { pid: 123, attribution: owner, heartbeatFresh: true },
      { pid: 124, attribution: owner, heartbeatFresh: true },
      { pid: 125, attribution: { ...owner, chatId: "guessed" }, heartbeatFresh: true },
    ] }),
  });
  assert.equal(processes[0].runtime.attribution.editorSessionId, "same-session");
  assert.deepEqual(processes[0].runtime.attribution, processes[1].runtime.attribution);
  assert.equal(processes[0].runtime.attribution.chatId, undefined);
  assert.equal(processes[2].runtime.attribution, undefined);
  assert.doesNotMatch(JSON.stringify(processes), /not-forwarded|secret/);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(__dirname, ".mcp-generation-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const extension = path.join(root, "extension");
  fs.mkdirSync(path.join(extension, "dist", "knowledge"), { recursive: true });
  fs.mkdirSync(path.join(extension, "resources"), { recursive: true });
  fs.mkdirSync(path.join(extension, "modules/pkm-memory-engine/src/pkm_memory_engine"), { recursive: true });
  fs.writeFileSync(path.join(extension, "modules/pkm-memory-engine/src/pkm_memory_engine/__init__.py"), 'IDENTITY = "immutable-memory"\n');
  fs.writeFileSync(path.join(extension, "dist", "knowledge", "filestore.js"), 'module.exports = { build: "fixture-build" };');
  fs.writeFileSync(path.join(extension, "resources", "helper.js"), "module.exports = true;");
  fs.writeFileSync(path.join(extension, "package.json"), '{"version":"5.0.0"}');
  return { root, extension, managed: path.join(root, "managed") };
}
const versions = { version: "2.18.0", components: { knowledge: "1.6.0", chat: "2.3.6", recipes: "1.8.2", agent_sessions: "2.0.0" } };
function stage(managed, extension, fail = false) {
  return lifecycle.withManagedMcpGenerationLock(managed, () => lifecycle.stageManagedMcpGeneration(
    managed, extension, versions, directory => {
      fs.writeFileSync(path.join(directory, "feature-domains.json"), JSON.stringify({ enabled: ["knowledge", "automation"] }));
      fs.writeFileSync(path.join(directory, "server.py"), `
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).parent / "runtime/modules/pkm-memory-engine/src"))
import pkm_memory_engine
print(json.dumps({"generation": Path(__file__).parent.name, "runtime": (Path(__file__).parent / "runtime/dist/knowledge/filestore.js").read_text(), "memory": pkm_memory_engine.IDENTITY}))
`);
      if (fail) throw new Error("generation failed");
    }));
}

test("generation uses async bulk I/O, yields to heartbeats and holds ownership through awaited work", async t => {
  const { managed, extension } = fixture(t);
  const copy = fs.copyFileSync, read = fs.readFileSync;
  fs.copyFileSync = () => { throw new Error("Bulk copies must not block the Host"); };
  fs.readFileSync = (filename, ...args) => {
    if (/[\\/](filestore|helper)\.js$/.test(String(filename))) throw new Error("Bulk hashing must not block the Host");
    return read(filename, ...args);
  };
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const first = lifecycle.withManagedMcpGenerationLock(managed, () =>
    lifecycle.stageManagedMcpGeneration(managed, extension, versions, async directory => {
      entered();
      await gate;
      fs.writeFileSync(path.join(directory, "server.py"), "pass\n");
    }));
  let second;
  try {
    await started;
    let heartbeat = false, acquired = false;
    second = lifecycle.withManagedMcpGenerationLock(managed, async () => { acquired = true; });
    await new Promise(resolve => setImmediate(() => { heartbeat = true; resolve(); }));
    assert.equal(heartbeat, true);
    assert.equal(acquired, false, "another operation cannot enter while the generator is suspended");
    assert.equal(lifecycle.readManagedMcpManifest(managed), undefined, "staging cannot publish a partial runtime");
    release();
    const manifest = await first;
    await second;
    assert.equal(acquired, true);
    assert.equal(Object.keys(manifest.files).length, 5);
    assert(manifest.files["runtime/modules/pkm-memory-engine/src/pkm_memory_engine/__init__.py"]);
    assert.equal(lifecycle.readManagedMcpManifest(managed), undefined);
  } finally {
    release();
    await Promise.allSettled([first, second]);
    fs.copyFileSync = copy;
    fs.readFileSync = read;
  }
});

test("async generation rejects symlinks and removes only its incomplete generation", async t => {
  const { managed, extension } = fixture(t);
  const first = await stage(managed, extension);
  lifecycle.publishManagedMcpGeneration(managed, first);
  fs.symlinkSync(path.join(extension, "resources"), path.join(extension, "dist", "linked"), "junction");
  await assert.rejects(stage(managed, extension), /cannot contain symlinks/);
  assert.deepEqual(fs.readdirSync(path.join(managed, "generations")), [first.generation]);
  assert.equal(lifecycle.readManagedMcpManifest(managed).generation, first.generation);
});

test("generation refuses configuration changes both before generation and after async hashing", async t => {
  const { managed, extension } = fixture(t);
  let changed = false, phase = "generate", published = false;
  const mcp = sourceModule("src/mcp/mcp.ts", {
    vscode: { workspace: { getConfiguration: () => ({ get: (name, fallback) =>
      name === "mcpServerPath" ? changed ? `${managed}-changed` : managed : fallback }) } },
    "../knowledge/filestore": { getStorePath: () => path.join(extension, changed ? "changed-store" : "store") },
    "../servers/pyenvs": { pyenvList: () => [] },
    "./mcp-lifecycle": { ...lifecycle,
      withManagedMcpGenerationLock: async (_directory, operation) => operation(),
      stageManagedMcpGeneration: async (_directory, _extension, _versions, generate) => {
        changed = true;
        if (phase === "generate") await generate("unused");
        return {};
      },
      publishManagedMcpGeneration: () => { published = true; },
    },
  });
  const context = { extensionPath: extension, globalStorageUri: { fsPath: path.join(extension, "storage") } };
  for (phase of ["generate", "hash"]) {
    changed = false;
    await assert.rejects(mcp.generateMcpServer(context), /configuration or workspace trust changed/);
    assert.equal(published, false);
    assert.equal(fs.existsSync(path.join(managed, "server.py")), false);
  }
});

test("managed generation cannot publish after Next owns the configured root", async t => {
  const { root, managed, extension } = fixture(t);
  const store = path.join(root, "store");
  fs.mkdirSync(store);
  require("../dist/runtime/linux-root-writer-fence").markLinuxRootNextOwned(store);
  const mcp = sourceModule("src/mcp/mcp.ts", {
    vscode: { workspace: { getConfiguration: () => ({ get: (name, fallback) =>
      name === "mcpServerPath" ? managed : fallback }) } },
    "../knowledge/filestore": { getStorePath: () => store },
    "../servers/pyenvs": { pyenvList: () => [] },
  });
  await assert.rejects(mcp.generateMcpServer({ extensionPath: extension, globalStorageUri: { fsPath: path.join(root, "storage") } }),
    /handed to next-server/);
  await assert.rejects(mcp.ensureMcpRuntime({ extensionPath: extension, globalStorageUri: { fsPath: path.join(root, "storage") } }),
    /handed to next-server/);
  assert.equal(fs.existsSync(path.join(managed, "active-generation.json")), false);
  assert.equal(fs.existsSync(path.join(managed, "server.py")), false);
  assert.equal(fs.existsSync(path.join(managed, "runtime-maintenance.json")), false);
});

test("immutable runtime survives extension removal and launcher follows only committed generation", async t => {
  const { root, managed, extension } = fixture(t);
  const first = await stage(managed, extension);
  assert.equal(first.runtimeBuild, lifecycle.bundledMcpBuildIdentity(extension));
  assert.equal(first.node, "current-vscode-extension-host");
  assert.equal(lifecycle.readManagedMcpManifest(managed), undefined);
  fs.writeFileSync(path.join(managed, "server.py"), lifecycle.managedMcpLauncher(first));
  lifecycle.publishManagedMcpGeneration(managed, first);
  const python = require("./dev-paths").testPython;
  const launch = () => JSON.parse(execFileSync(python, [path.join(managed, "server.py")], { encoding: "utf8" }));
  assert.equal(launch().generation, first.generation);
  fs.writeFileSync(path.join(managed, "runtime-maintenance.json"), "{}");
  assert.throws(launch, /maintenance/);
  fs.unlinkSync(path.join(managed, "runtime-maintenance.json"));
  await assert.rejects(stage(managed, extension, true), /generation failed/);
  assert.equal(launch().generation, first.generation, "failed generation must preserve predecessor");
  const second = await stage(managed, extension);
  assert.equal(launch().generation, first.generation, "staging is not publication");
  lifecycle.publishManagedMcpGeneration(managed, second);
  fs.renameSync(extension, path.join(root, "removed-extension"));
  assert.equal(launch().generation, second.generation);
  assert.equal(launch().memory, "immutable-memory", "Memory remains importable after the installed extension is removed");
  assert.match(launch().runtime, /fixture-build/);
  assert(fs.existsSync(path.join(managed, "generations", first.generation, "runtime", "dist", "knowledge", "filestore.js")));
  const file = path.join(managed, "generations", second.generation, "runtime", "dist", "knowledge", "filestore.js");
  fs.appendFileSync(file, "\n// unexpected mutation");
  assert.throws(launch, /integrity mismatch/);
});

test("generated MCP resolves current Node at runtime instead of embedding Extension Host execPath", () => {
  const generator = fs.readFileSync(path.resolve(__dirname, "../src/mcp/mcp-generation-files.ts"), "utf8");
  assert.match(generator, /"node_runtime\.py"/);
  assert.match(generator, /_KNOWLEDGE_NODE = None/);
  assert.doesNotMatch(generator, /_KNOWLEDGE_NODE = \$\{JSON\.stringify\(process\.execPath\)\}/);
  assert.match(generator, /PKM_NODE_EXECUTABLE: process\.execPath/);
  const compiler = fs.readFileSync(path.resolve(__dirname, "../src/mcp/recipe-compiler.ts"), "utf8");
  assert.match(compiler, /nodeResolution: "current-vscode-extension-host"/);
  assert.doesNotMatch(compiler, /JSON\.stringify\(\{ executable,/);
});

test("portable operator preparation creates a real full generation without VS Code, installation, Root settings or business startup", async t => {
  const { root, managed, extension } = fixture(t);
  const repository = path.resolve(__dirname, "..");
  for (const relative of ["dist", "resources", "modules/pkm-memory-engine/src"])
    fs.cpSync(path.join(repository, relative), path.join(extension, relative), { recursive: true });
  const knowledgeRoot = path.join(root, "knowledge"), storageDirectory = path.join(root, "storage");
  fs.mkdirSync(knowledgeRoot, { mode: 0o700 });
  fs.mkdirSync(storageDirectory, { mode: 0o700 });
  const forbiddenImports = {};
  Object.defineProperty(forbiddenImports, "vscode", {
    get() { throw new Error("Portable preparation must not import VS Code."); },
  });
  const { prepareManagedMcpGeneration } = sourceModule("src/mcp/mcp-generation-preparation.ts", forbiddenImports);
  let allowed = true, checks = 0;
  const options = {
    extensionPath: extension, knowledgeRoot, directory: managed, storageDirectory,
    python: require("./dev-paths").testPython,
    features: { enabledFeatureDomains: ["knowledge", "automation", "skillRouter"],
      enabledApplications: [], installedApplications: [] },
    assertCurrent() { checks++; if (!allowed) throw new Error("Operator review expired."); },
  };
  const prepared = await prepareManagedMcpGeneration(options);
  const manifest = lifecycle.readManagedMcpManifest(managed);
  assert.equal(prepared.manifest.generation, manifest.generation);
  assert.equal(prepared.serverPath, path.join(managed, "server.py"));
  assert.match(prepared.pythonVersion, /^3\./);
  assert(checks > 3, "Preparation must recheck the native review across async staging and publication.");
  assert.deepEqual(fs.readdirSync(knowledgeRoot), [], "Portable preparation must not alter Root action settings or business state.");
  assert.equal(fs.existsSync(path.join(managed, "instances")), false, "Preparation cannot start a server.");
  const generation = path.join(managed, "generations", manifest.generation);
  const server = fs.readFileSync(path.join(generation, "server.py"), "utf8");
  for (const name of ["add_skill", "get_note", "skill_context", "list_notes", "check_version"])
    assert(server.includes(`def ${name}(`), `Real generation is missing ${name}.`);
  assert(fs.readFileSync(path.join(generation, "chat_server.py"), "utf8").includes("def chat_join("));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(generation, "feature-domains.json"), "utf8")).enabled,
    options.features.enabledFeatureDomains);
  assert.equal(JSON.parse(prepared.configSnippet).servers.pkm.command, options.python);
  execFileSync(options.python, ["-I", "-S", "-c",
    "import ast,pathlib,sys; [ast.parse(pathlib.Path(p).read_text(encoding='utf-8')) for p in sys.argv[1:]]",
    path.join(generation, "server.py"), path.join(generation, "chat_server.py")]);
  const first = manifest.generation;
  const successor = await prepareManagedMcpGeneration(options);
  assert.notEqual(successor.manifest.generation, first);
  assert.equal(lifecycle.readManagedMcpManifest(managed).generation, successor.manifest.generation);
  assert.equal(JSON.parse(fs.readFileSync(path.join(managed, "active-generation.json"))).generation, first);
  fs.writeFileSync(path.join(extension, "package.json"), '{"version":"4.0.0"}');
  await assert.rejects(prepareManagedMcpGeneration(options), /Refusing to downgrade/);
  assert.equal(lifecycle.readManagedMcpManifest(managed).generation, successor.manifest.generation);
  allowed = false;
  await assert.rejects(prepareManagedMcpGeneration(options), /review expired/);
  assert.equal(lifecycle.readManagedMcpManifest(managed).generation, successor.manifest.generation);
});

test("successor handshake requires actual version, schemas, generation and Skill/Chat tools", async t => {
  const { managed, extension } = fixture(t);
  const manifest = await stage(managed, extension);
  const tools = ["check_version", "mcp_lifecycle_status", "mcp_lifecycle_quiesce", "add_skill", "update_skill", "delete_skill",
    "knowledge_file_trash", "chat_capabilities", "chat_join", "chat_standby", "chat_post"];
  const version = { ...versions, capabilities: ["managed-lifecycle-v1"], enabled_feature_domains: ["knowledge", "automation"] };
  const runtime = { ...versions, schema: lifecycle.MCP_LIFECYCLE_SCHEMA, generation: manifest.generation, runtimeBuild: manifest.runtimeBuild, phase: "accepting", acceptingNewCalls: true };
  assert.equal(lifecycle.verifyManagedMcpHandshake(manifest, version, runtime, tools).state, "ready");
  for (const bad of [{ ...version, version: "2.17.0" }, { ...version, components: {} },
    { ...version, capabilities: [] }, { ...version, enabled_feature_domains: [] }]) {
    assert.equal(lifecycle.verifyManagedMcpHandshake(manifest, bad, runtime, tools).state, "incompatible");
  }
  for (const bad of [{ ...runtime, generation: "old" }, { ...runtime, phase: "draining" },
    { ...runtime, acceptingNewCalls: false }, { ...runtime, components: {} }, { ...runtime, runtimeBuild: "wrong-build" }]) {
    assert.equal(lifecycle.verifyManagedMcpHandshake(manifest, version, bad, tools).state, "incompatible");
  }
  assert.equal(lifecycle.verifyManagedMcpHandshake(manifest, version, runtime, tools.filter(name => name !== "update_skill")).state, "incompatible");
  const bootstrap = ["check_version", "mcp_lifecycle_status", "mcp_lifecycle_quiesce", "capabilities_describe"];
  const discovered = tools.filter(name => !bootstrap.includes(name)).map(name => ({
    id:`mcp.tool.${name}`, version:1, revision:"a".repeat(64), inputSchema:{ type:"object" }, lifecycle:{ legacyAlias:name },
  }));
  assert.equal(lifecycle.verifyManagedMcpHandshake(manifest, version, runtime, bootstrap, discovered).state, "ready");
  assert.equal(lifecycle.verifyManagedMcpHandshake(manifest, version, runtime, bootstrap, discovered.slice(1)).state, "incompatible");
  assert.equal(lifecycle.verifyManagedMcpHandshake(manifest, version, runtime, bootstrap,
    discovered.map((item, index) => index ? item : { ...item, revision:"b".repeat(64) })).state, "incompatible");
  assert.equal(lifecycle.verifyManagedMcpHandshake(manifest, version, undefined, tools).state, "reconnect-required");
});

test("connected handshake rejects control changes and discovery failure without replay", async t => {
  const { managed, extension } = fixture(t);
  const first = await stage(managed, extension), second = await stage(managed, extension);
  lifecycle.publishManagedMcpGeneration(managed, first);
  const tools = ["check_version", "mcp_lifecycle_status", "mcp_lifecycle_quiesce", "add_skill", "update_skill", "delete_skill",
    "knowledge_file_trash", "chat_capabilities", "chat_join", "chat_standby", "chat_post"];
  const version = { ...versions, capabilities: ["managed-lifecycle-v1"], enabled_feature_domains: ["knowledge", "automation"] };
  const runtime = { ...versions, schema: lifecycle.MCP_LIFECYCLE_SCHEMA, generation: first.generation,
    runtimeBuild: first.runtimeBuild, phase: "accepting", acceptingNewCalls: true };
  const calls = [];
  const result = await lifecycle.handshakeManagedMcpConnection(managed, async name => {
    calls.push(name);
    if (name === "check_version") return version;
    lifecycle.publishManagedMcpGeneration(managed, second);
    return runtime;
  }, tools);
  assert.equal(result.state, "incompatible");
  assert.match(result.reason, /changed during/);
  assert.deepEqual(calls.sort(), ["check_version", "mcp_lifecycle_status"]);
  assert.equal((await lifecycle.handshakeManagedMcpConnection(managed, async () => { throw new Error("connection lost"); }, tools)).state, "reconnect-required");
  assert.equal((await lifecycle.handshakeManagedMcpConnection(managed, () => new Promise(() => {}), tools, 10)).state, "reconnect-required");
});

test("compact managed handshake verifies exact deferred contracts and current lifecycle without invoking leaves", async t => {
  const { managed, extension } = fixture(t);
  const manifest = await stage(managed, extension);
  lifecycle.publishManagedMcpGeneration(managed, manifest);
  const tools = ["check_version", "mcp_lifecycle_status", "mcp_lifecycle_quiesce", "capabilities_describe"];
  const version = { ...versions, capabilities:["managed-lifecycle-v1"], enabled_feature_domains:["knowledge", "automation"] };
  const runtime = { ...versions, schema:lifecycle.MCP_LIFECYCLE_SCHEMA, generation:manifest.generation,
    runtimeBuild:manifest.runtimeBuild, phase:"accepting", acceptingNewCalls:true };
  const calls = [];
  const result = await lifecycle.handshakeManagedMcpConnection(managed, async (name, args) => {
    calls.push(name);
    if (name === "check_version") return version;
    if (name === "mcp_lifecycle_status") return runtime;
    assert.equal(name, "capabilities_describe", "handshake must never invoke a leaf to prove availability");
    const alias = args.operation.slice("mcp.tool.".length);
    return { id:args.operation, version:1, revision:"a".repeat(64), inputSchema:{ type:"object" }, lifecycle:{ legacyAlias:alias } };
  }, tools);
  assert.equal(result.state, "ready");
  assert.equal(calls.filter(name => name === "capabilities_describe").length, 8);
  assert.equal(calls.filter(name => name === "mcp_lifecycle_status").length, 2);
});

test("compatible publication preserves legacy admission while new launchers select the latest runtime", async t => {
  const { managed, extension } = fixture(t);
  const first = await stage(managed, extension), second = await stage(managed, extension);
  lifecycle.publishManagedMcpGeneration(managed, first);
  lifecycle.publishManagedMcpGeneration(managed, second);
  const baseline = JSON.parse(fs.readFileSync(path.join(managed, "active-generation.json"), "utf8"));
  assert.equal(baseline.generation, first.generation, "old lifecycle code must not see a superseding pointer for compatible APIs");
  assert.equal(baseline.compatibilityBaseline, true);
  assert.equal(lifecycle.readManagedMcpManifest(managed).generation, second.generation);
  assert(lifecycle.managedMcpApiCompatible(first, second));
  const incompatible = { ...second, components:{ ...second.components, knowledge:"2.0.0" },
    compatibility:{ protocol:"pkm.mcp.api/1", components:{ ...second.compatibility.components, knowledge:"2" } } };
  assert.equal(lifecycle.managedMcpApiCompatible(first, incompatible), false);
  lifecycle.publishManagedMcpGeneration(managed, incompatible);
  assert.equal(JSON.parse(fs.readFileSync(path.join(managed, "active-generation.json"), "utf8")).generation, second.generation);
});

test("bounded drain waits for real zero calls and never equates missing/uncertain state with completion", async () => {
  let calls = 2;
  const seen = [];
  const result = await lifecycle.waitForManagedMcpDrain(async name => {
    seen.push(name);
    const inFlight = calls--;
    return { schema: lifecycle.MCP_LIFECYCLE_SCHEMA, generation: "old", acceptingNewCalls: false,
      phase: inFlight ? "draining" : "drained", inFlight, uncertainCalls: 0 };
  }, 100, 1);
  assert.equal(result.state, "drained");
  assert.deepEqual(seen, ["mcp_lifecycle_status", "mcp_lifecycle_status", "mcp_lifecycle_status"]);
  assert.equal((await lifecycle.waitForManagedMcpDrain(async () => undefined, 10)).state, "action-required");
  assert.equal((await lifecycle.waitForManagedMcpDrain(() => new Promise(() => {}), 10)).state, "action-required");
  assert.equal((await lifecycle.waitForManagedMcpDrain(async () => ({
    schema: lifecycle.MCP_LIFECYCLE_SCHEMA, generation: "old", acceptingNewCalls: false,
    phase: "action-required", inFlight: 1, uncertainCalls: 1,
  }), 10, 1)).state, "action-required");
});

test("registry observations never claim a client is ready or stale writes drained", async t => {
  const { managed, extension } = fixture(t);
  const manifest = await stage(managed, extension);
  lifecycle.publishManagedMcpGeneration(managed, manifest);
  const directory = path.join(managed, "instances");
  fs.mkdirSync(directory);
  const write = record => fs.writeFileSync(path.join(directory, `${"a".repeat(32)}.json`), JSON.stringify({
    schema: lifecycle.MCP_LIFECYCLE_SCHEMA, phase: "drained", inFlight: 0, uncertainCalls:0, ...record,
  }));
  write({ heartbeatAt: 1 });
  let status = lifecycle.managedMcpLifecycleStatus(managed, 10000);
  assert.equal(status.connectionState, "unverified");
  write({ heartbeatAt:10, uncertainCalls:1 });
  assert.equal(lifecycle.managedMcpLifecycleStatus(managed, 10000).instances[0].completionVerified, false);
  assert.equal(status.instances[0].observedState, "unknown");
  assert.equal(status.instances[0].completionVerified, false);
  write({ heartbeatAt: 10 });
  status = lifecycle.managedMcpLifecycleStatus(managed, 10000);
  assert.equal(status.instances[0].completionVerified, true);
  assert.equal(status.connectionState, "unverified");
});

test("actual generated unified FastMCP performs Skill writes from owned runtime after extension removal", async t => {
  const { root, managed, extension } = fixture(t);
  const repository = path.resolve(__dirname, "..");
  // Use existing build outputs, never build or install dependencies from this test.
  fs.cpSync(path.join(repository, "dist"), path.join(extension, "dist"), { recursive: true });
  fs.cpSync(path.join(repository, "resources"), path.join(extension, "resources"), { recursive: true });
  fs.cpSync(path.join(repository, "modules/pkm-memory-engine/src"), path.join(extension, "modules/pkm-memory-engine/src"), { recursive: true });
  const store = path.join(root, "store");
  fs.mkdirSync(store, { mode: 0o755 });
  fs.mkdirSync(path.join(store, ".pkm", "state"), { recursive: true, mode: 0o700 });
  const configuration = { mcpServerPath: managed, mcpRuntimePath: require("./dev-paths").testVenv };
  const mcp = sourceModule("src/mcp/mcp.ts", {
    vscode: { workspace: { getConfiguration: () => ({ get: (name, fallback) => configuration[name] ?? fallback }) } },
    "../knowledge/filestore": { getStorePath: () => store },
    "../servers/pyenvs": { pyenvList: () => [] },
  });
  const generated = await mcp.generateMcpServer({ extensionPath: extension, globalStorageUri: { fsPath: path.join(root, "storage") } });
  const manifest = lifecycle.readManagedMcpManifest(path.dirname(generated.serverPath));
  assert(manifest.runtimeBuild);
  fs.writeFileSync(path.join(extension, "package.json"), '{"version":"4.0.0"}');
  await assert.rejects(mcp.generateMcpServer({ extensionPath: extension, globalStorageUri: { fsPath: path.join(root, "storage") } }), /Refusing to downgrade managed MCP generation/);
  fs.writeFileSync(path.join(extension, "package.json"), '{"version":"5.0.0"}');
  fs.renameSync(extension, path.join(root, "removed-extension"));
  const script = `
import asyncio, json, os, pathlib, sys
from fastmcp import Client
from fastmcp.client.transports import StdioTransport
async def main():
    transport = StdioTransport(sys.executable, [sys.argv[1]], cwd=str(pathlib.Path(sys.argv[1]).parent),
                               env={**os.environ, "PKM_NODE_EXECUTABLE": sys.argv[2]})
    async with Client(transport, timeout=5) as client:
        tools = [tool.name for tool in await client.list_tools()]
        version = (await client.call_tool("check_version", {})).structured_content
        runtime = (await client.call_tool("mcp_lifecycle_status", {})).structured_content
        deferred = []
        for name in ["add_skill", "update_skill", "delete_skill", "knowledge_file_trash",
                     "chat_capabilities", "chat_join", "chat_standby", "chat_post"]:
            if name not in tools:
                deferred.append((await client.call_tool("capabilities_describe", {"operation":"mcp.tool." + name})).structured_content)
        added = (await client.call_tool("add_skill", {"name":"owned-runtime", "content":"Original", "category":"Tests"})).structured_content
        updated = (await client.call_tool("update_skill", {"name":"owned-runtime", "content":"Updated through immutable runtime"})).structured_content
        assert added["ok"] and updated["ok"], (added, updated)
        memory = (await client.call_tool("capability_call", {
            "operation":"memory.record.propose", "version":1,
            "arguments":{"content":"Immutable Memory survives extension replacement.", "operation_id":"immutable-memory-proposal",
                         "sources":[{"id":"fixture","chat":"fixture","revision":"r1","locator":"message/input"}]}})).structured_content["result"]
        assert memory["status"] == "pending"
        recalled = (await client.call_tool("capability_read", {
            "operation":"memory.record.get", "version":1, "arguments":{"id":memory["id"]}})).structured_content["result"]
        assert recalled["revision"] == memory["revision"]
        print(json.dumps({"version":version,"runtime":runtime,"tools":tools,"deferred":deferred}))
    await transport.close()
asyncio.run(main())
`;
  const result = JSON.parse(execFileSync(require("./dev-paths").testPython, ["-c", script, generated.serverPath, process.execPath], {
    encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PKM_NODE_EXECUTABLE: process.execPath },
  }));
  assert.equal(lifecycle.verifyManagedMcpHandshake(manifest, result.version, result.runtime, result.tools, result.deferred).state, "ready");
  let connectManagedChatMcp;
  const originalLoad = Module._load;
  try {
    Module._load = function(name, ...args) {
      return name === "vscode" ? {} : originalLoad.call(this, name, ...args);
    };
    ({ connectManagedChatMcp } = require("../dist/chat/api-chat-mcp"));
  } finally { Module._load = originalLoad; }
  const connection = await connectManagedChatMcp({
    command: require("./dev-paths").testPython, args: [generated.serverPath],
    cwd: path.dirname(generated.serverPath), env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PKM_NODE_EXECUTABLE: process.execPath },
  }, new AbortController().signal, path.dirname(generated.serverPath));
  try {
    assert.equal(connection.generation, manifest.generation);
    await connection.invoke("mcp_pkm_update_skill", { name: "owned-runtime", content: "Updated through Chat managed transport" },
      new AbortController().signal);
  } finally { await connection.close(); }
  const files = fs.readdirSync(path.join(store, "skills", "Tests"));
  assert(files.some(name => name.endsWith(".md") && fs.readFileSync(path.join(store, "skills", "Tests", name), "utf8").includes("Updated through Chat managed transport")));
});
