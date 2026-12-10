const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { withCrossProcessLock } = require("../dist/runtime/cross-process-lock");
const { BackgroundTaskRegistry } = require("../dist/runtime/background-task-registry");

const source = fs.readFileSync(path.join(__dirname, "..", "src", "extension.ts"), "utf8");
const ast = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true);
const declaration = ast.statements.find(statement => ts.isFunctionDeclaration(statement)
  && statement.name?.text === "maintainPkmIntegration");
assert(declaration);
const helper = name => {
  const found = ast.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
  assert(found);
  return found.getText(ast);
};
const compiled = ts.transpileModule(`
let integrationMaintenance;
let integrationMaintenanceErrorShown = false;
let integrationMaintenanceState = "idle";
let integrationMaintenanceError = "";
let newerPkmVersionNotice = "";
let missingPythonSetupInvited = false;
${helper("integrationFailureState")}
${helper("requireMcpPythonSetup")}
${declaration.getText(ast)}
globalThis.maintain = maintainPkmIntegration;
globalThis.integration = () => ({ state: integrationMaintenanceState, error: integrationMaintenanceError });
`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-integration-upgrade-"));
  const model = { serverCurrent: false, healthy: true, newer: false, pythonValid: true, fail: false, holdGenerate: true };
  let releaseGeneration, enterGeneration;
  const generationGate = new Promise(resolve => { releaseGeneration = resolve; });
  const generationStarted = new Promise(resolve => { enterGeneration = resolve; });
  const calls = { generate: 0, repair: 0, refresh: 0, retrieval: 0, dialogs: 0, probes: 0 };
  const registries = [];
  const host = () => {
    const backgroundTaskRegistry = new BackgroundTaskRegistry();
    registries.push(backgroundTaskRegistry);
    const sandbox = vm.createContext({
      path, process, withCrossProcessLock, backgroundTaskRegistry,
      warmMcpPythonProbes: async () => { calls.probes++; },
      activePanel: () => undefined,
      managedMcpServerDirectory: () => root,
      mcpStatus: () => ({ newerThanExpected: model.newer, current: model.serverCurrent,
        installedVersion: "fixture", expectedVersion: "target" }),
      detectMcpPython: () => ({ valid: model.pythonValid, error: "Python unavailable" }),
      mcpRuntimeStatus: () => ({ healthy: model.healthy }),
      mcpRuntimeStatusAsync: async () => ({ healthy: model.healthy }),
      ensureMcpRuntime: async () => {
        calls.repair++;
        await new Promise(resolve => setTimeout(resolve, 10));
        if (model.fail) throw new Error("fixture repair failed");
        model.healthy = true;
        model.serverCurrent = true;
      },
      generateMcpServer: async () => {
        calls.generate++;
        if (model.holdGenerate) { enterGeneration(); await generationGate; }
        if (model.fail) throw new Error("fixture generation failed");
        model.serverCurrent = true;
      },
      refreshMcpDefinitions: () => { calls.refresh++; },
      scheduleRetrievalRefresh: () => { calls.retrieval++; },
      setupProgress: () => {},
      mcpPanelStatusData: () => ({}),
      postToPanel: () => { calls.refresh++; },
      log: { info() {}, warn() {} },
      panel: undefined,
      openMcpSetup() {},
      vscode: { window: {
        showInformationMessage: async () => { calls.dialogs++; },
        showWarningMessage: async () => { calls.dialogs++; },
      } },
    });
    vm.runInContext(compiled, sandbox);
    return sandbox;
  };
  try {
    const first = host();
    const running = first.maintain({});
    assert.equal(first.integration().state, "running");
    assert.strictEqual(first.maintain({}), running, "Duplicate checks in one Host share one background job");
    let completed = false;
    void running.then(() => { completed = true; });
    await generationStarted;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(completed, false, "maintenance must await generation before health checks or terminal readiness");
    assert.equal(first.integration().state, "running");
    assert.equal(registries[0].snapshot().tasks.length, 1);
    model.holdGenerate = false;
    releaseGeneration();
    await running;
    assert.equal(first.integration().state, "ready", first.integration().error);
    assert.equal(calls.generate, 1);
    assert.equal(calls.dialogs, 0, "Successful migrations need no user action");
    assert.equal(registries[0].snapshot().tasks.length, 0);
    await first.maintain({});
    assert.equal(calls.generate, 1, "Repeated healthy checks do not rewrite server code");
    assert.equal(calls.probes, 2, "Even a current MCP version must refresh asynchronous Python/runtime probes on maintenance");

    model.healthy = false;
    model.serverCurrent = false;
    const second = host();
    const third = host();
    await Promise.all([second.maintain({}), third.maintain({})]);
    assert.equal(calls.repair, 1, "Concurrent Hosts serialize and recheck shared runtime state");
    assert.equal(second.integration().state, "ready");
    assert.equal(third.integration().state, "ready");

    model.serverCurrent = false;
    model.fail = true;
    await first.maintain({});
    assert.equal(first.integration().state, "error");
    assert.match(first.integration().error, /fixture generation failed/);
    assert.equal(registries[0].snapshot().tasks.length, 0);
    model.fail = false;
    await first.maintain({});
    assert.equal(first.integration().state, "ready", "A failed migration remains retryable");

    model.pythonValid = false;
    await first.maintain({});
    assert.equal(first.integration().state, "action-required");
    assert.match(first.integration().error, /Python unavailable/);
    model.pythonValid = true;
    model.newer = true;
    const previousGenerate = calls.generate;
    await first.maintain({});
    assert.equal(first.integration().state, "action-required");
    assert.equal(calls.generate, previousGenerate, "An older Host never downgrades a shared newer runtime");
    assert(!fs.existsSync(path.join(root, "integration-upgrade.lock")));
    console.log("Background integration upgrade: no-dialog success, idempotence, concurrent Hosts, failure/retry, missing Python and downgrade protection passed");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function startupDoesNotWaitForInventory() {
  const background = ts.transpileModule(`${helper("initializeStoreBackground")}
    globalThis.initialize = initializeStoreBackground;`,
  { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  for (const failStartup of [false, true]) {
    let releaseIntegration, releaseInventory;
    const integration = new Promise(resolve => { releaseIntegration = resolve; });
    const inventory = new Promise(resolve => { releaseInventory = resolve; });
    let observed = false, starts = 0;
    const sandbox = vm.createContext({
      path, Date, Promise,
      fs: { existsSync: () => true },
      getStorePath: () => "/fixture",
      activePanel: () => undefined,
      observeHostWriter: async (domain, work) => {
        assert.equal(domain, "ui");
        observed = true;
        try { return await work(); } finally { observed = false; }
      },
      schedulePublishedShareRefresh() {}, scheduleRetrievalRefresh() {},
      maintainPkmIntegration: () => integration,
      refreshKnowledgeInventory: () => inventory,
      scopedSyncRefreshState: () => undefined,
      performanceStateDir: "",
    });
    vm.runInContext(background, sandbox);
    const startupError = new Error("fixture native startup failed");
    const running = sandbox.initialize({}, false, async () => {
      starts++;
      if (failStartup) throw startupError;
    });
    const completion = failStartup ? assert.rejects(running, error => error === startupError) : running;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(starts, 0, "native startup must await integration verification");
    releaseIntegration();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(starts, 1, "verified native startup must not wait for the full inventory scan");
    assert.equal(observed, true, "background inventory must retain writer observation even when startup fails");
    releaseInventory();
    await completion;
    assert.equal(observed, false);
  }
  console.log("Background startup: verified integration starts MCP before inventory completes; errors propagate after observed work drains");
}

main().then(startupDoesNotWaitForInventory).catch(error => { console.error(error); process.exitCode = 1; });
