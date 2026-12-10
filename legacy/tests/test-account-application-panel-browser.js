"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
const extensionPath = path.dirname(dist);
const { createAccountPanelServices } = require(path.join(dist, "runtime/account-panel-services"));

test("account Sync inspection reads only attached original metadata and preserves failures without claiming live execution", t => {
  const { createAccountGitHubSyncStatus } = require(path.join(dist, "runtime/account-github-sync-status"));
  const { githubSyncCoordinatorDirectory } = require(path.join(dist, "sync/github-sync-coordinator"));
  const base = fs.mkdtempSync(path.join(__dirname, ".sync-status-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "root"), storage = path.join(base, "profile"), directory = path.join(storage, "github-sync");
  fs.mkdirSync(root, { mode: 0o700 });
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const targetFile = path.join(directory, "targets.json");
  const targets = { schema: 1, targets: [{ id: "original-target", name: "Original Sync",
    repository: "https://github.com/fixture/knowledge.git", branch: "main",
    automation: { enabled: true, initialSyncCompleted: true, intervalMinutes: 5, syncOnChange: true },
    lastFailure: { at: "2026-12-10T01:00:00Z", reason: "interval", error: "Bearer SYNTHETIC_SECRET" },
    accessToken: "SYNTHETIC_SECRET" }] };
  fs.writeFileSync(targetFile, JSON.stringify(targets), { mode: 0o600 });
  const coordinator = githubSyncCoordinatorDirectory(storage, root);
  fs.mkdirSync(coordinator, { recursive: true, mode: 0o700 });
  const stateFile = path.join(coordinator, "coordinator.json");
  const saved = { schema: 1, runtime: { "original-target": { status: "error", phase: "fetch",
    lastError: "Bearer SYNTHETIC_SECRET", lastErrorCode: "AUTH_FAILED" } } };
  fs.writeFileSync(stateFile, JSON.stringify(saved), { mode: 0o600 });
  const service = createAccountGitHubSyncStatus({ root, assertCurrent() {} }), client = randomUUID();
  assert.equal(service.read().availability.status, "unavailable");
  assert.equal(service.read().targets, undefined, "Missing source must not look like zero configured targets.");
  service.attach(client, directory);
  const before = [fs.readFileSync(targetFile), fs.readFileSync(stateFile)];
  const snapshot = service.read();
  assert.equal(snapshot.readOnly, true);
  assert.equal(snapshot.statusSource, "original-persisted-metadata");
  assert.equal(snapshot.targets[0].name, "Original Sync");
  assert.equal(snapshot.runtime["original-target"].status, "error");
  assert.equal(snapshot.runtime["original-target"].lastErrorCode, "AUTH_FAILED");
  assert(!JSON.stringify(snapshot).includes("SYNTHETIC_SECRET"));
  assert.deepEqual([fs.readFileSync(targetFile), fs.readFileSync(stateFile)], before);
  fs.writeFileSync(stateFile, "{");
  assert.throws(() => service.read(), /JSON/);
  fs.unlinkSync(stateFile);
  assert.equal(service.read().runtime["original-target"].status, "blocked");
  fs.writeFileSync(targetFile, JSON.stringify({ ...targets, targets: [{ ...targets.targets[0],
    lastSync: { at: "2026-12-10T01:00:00Z", repository: "https://user:SYNTHETIC_SECRET@github.com/fixture/knowledge.git" },
  }] }));
  assert.throws(() => service.read(), /repository contains credentials/);
  fs.writeFileSync(targetFile, JSON.stringify({ ...targets, targets: [...targets.targets, ...targets.targets] }));
  assert.throws(() => service.read(), /duplicated/);
  service.detach(client);
  assert.equal(service.read().availability.status, "unavailable");
});

test("account panel reads bundled Help with original locale and request correlation, including read errors", async t => {
  const { createAccountApplicationPanel } = require(path.join(dist, "runtime/account-application-panel"));
  const messages = [];
  const panel = createAccountApplicationPanel({
    extensionPath, directory: __dirname, root: __dirname,
    binding: { postMessage: message => messages.push(message), resource: filename => filename },
    assertCurrent() {},
    knowledge: async () => { throw new Error("Help must not read Knowledge."); },
    system: async () => { throw new Error("Help must not enter native or system services."); },
    services: {}, state: { get: (_key, fallback) => fallback },
  });
  t.after(() => panel.dispose());
  for (const [language, expected, requestId] of [["en", "en", 21], ["zh-hans", "zh-hans", 22], ["../../package", "en", 23]]) {
    messages.length = 0;
    await panel.dispatch({ command: "helpGuide", language, requestId });
    assert.equal(messages.length, 1);
    assert.equal(messages[0].command, "helpGuide");
    assert.equal(messages[0].data.language, expected);
    assert.equal(messages[0].data.requestId, requestId);
    assert.match(messages[0].data.content, /^# /);
  }
  const readFile = fs.promises.readFile;
  t.after(() => { fs.promises.readFile = readFile; });
  fs.promises.readFile = async (filename, ...args) => {
    if (filename === path.join(extensionPath, "resources/help/en.md"))
      throw new Error("Bundled Help read denied");
    return readFile(filename, ...args);
  };
  messages.length = 0;
  await panel.dispatch({ command: "helpGuide", language: "en", requestId: 24 });
  assert(messages.some(message => message.command === "accountApplicationError"
    && message.operation === "helpGuide" && message.error === "Bundled Help read denied"));
  assert.deepEqual(messages.find(message => message.command === "helpGuide"),
    { command: "helpGuide", data: { language: "en", requestId: 24, error: "Bundled Help read denied" } });
});

test("panel timing is bounded and Root-independent; provider discovery is real and credential-free", t => {
  const directory = path.resolve(__dirname, `.pd-${randomUUID().slice(0, 8)}`);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let configuration = {}, credential = false, reads = 0, fenced = true;
  const service = createAccountPanelServices({ directory,
    configuration: { get: (name, fallback) => {
      reads++;
      if (fenced) throw new Error("Host writer scope is not current and accepting.");
      return configuration[name] ?? fallback;
    } },
    hasApiKey: () => credential });
  service.record({ command: "webviewStartupTiming", scriptStartMs: 1, firstPaintMs: 2, firstContentfulPaintMs: 3 });
  service.record({ command: "webviewLibraryTiming", durationMs: 4, loaded: 3, failed: 0 });
  assert.equal(reads, 0, "Telemetry must not enter even a configuration getter when Root admission is unavailable");
  fenced = false;
  const records = fs.readdirSync(path.join(directory, "diagnostics/panel"))
    .flatMap(file => fs.readFileSync(path.join(directory, "diagnostics/panel", file), "utf8").trim().split("\n").map(JSON.parse));
  assert.deepEqual(records.map(record => record.event), ["webview.startup", "webview.libraries"]);
  const metrics = JSON.parse(fs.readFileSync(path.join(directory, "performance/metrics.json")));
  assert.equal(metrics["startup.webview_libraries_ms"][0].value, 4);
  for (const value of [Infinity, NaN, -1, "100", 3_600_001])
    assert.throws(() => service.record({ command: "webviewLibraryTiming", durationMs: value, loaded: 3, failed: 0 }), /bounded/);
  assert.throws(() => service.record({ command: "webviewLibraryTiming", durationMs: 1, loaded: 1000, failed: 0 }), /bounded/);
  assert.equal(service.backends().availability.status, "unconfigured");
  configuration = { apiChatProvider: "vscode", aiEndpoint: "https://private.example/v1", aiModel: "native-model" };
  assert.equal(service.backends().availability.status, "unavailable");
  assert.deepEqual(service.backends().backends, []);
  configuration.apiChatProvider = "azure-openai";
  assert.equal(service.backends().availability.status, "requires-credential");
  assert.match(service.backends().backends[0].id, /:needkey$/);
  credential = true;
  const azure = service.backends();
  assert.equal(azure.availability.status, "configured");
  assert.deepEqual(azure.backends[0], { id: "azure:native-model", kind: "azure-openai",
    label: "Azure OpenAI · native-model", model: "native-model" });
  assert(!JSON.stringify(azure).includes("private.example"), "Availability must never expose endpoint or credential data");
  configuration.aiEndpoint = 123;
  assert.equal(service.backends().availability.status, "invalid");
  assert.deepEqual(service.backends().backends, []);
});

test("real account-owned canonical browser has a complete startup/navigation/refresh/save automatic contract", {
  timeout: 90000, skip: process.platform !== "linux",
}, async t => {
  const account = require(path.join(dist, "runtime/account-backend"));
  const { connectAccountApplication, accountApplicationRequest: rpc } = require(path.join(dist, "runtime/account-application-client"));
  const { provisionManagedWriterSession } = require(path.join(dist, "runtime/managed-writer-session"));
  const { writeAccountApplicationJson } = require(path.join(dist, "runtime/account-application-state"));
  const { reviewAccountApplicationPayload } = require(path.join(dist, "runtime/account-application-payload"));
  const base = path.resolve(__dirname, `.pb-${randomUUID().slice(0, 8)}`);
  const root = path.join(base, "root"), directory = path.join(base, "application"), sessionId = randomUUID();
  for (const name of [root, directory]) fs.mkdirSync(name, { recursive: true, mode: 0o700 });
  const previous = { ...process.env };
  process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(base, "backend");
  process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = extensionPath;
  let client;
  t.after(async () => {
    try {
      if (client?.connected) await rpc(client, "close");
      client?.disconnect(); client?.unref();
      const end = Date.now() + 10000;
      while ((await account.inspectAccountBackend())?.roots.some(item => item.state !== "stopped")) {
        if (Date.now() > end) throw new Error("Source panel owner did not cleanly stop.");
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      await account.inspectAccountBackend(true);
      fs.rmSync(base, { recursive: true, force: true });
    } finally {
      for (const name of ["PKM_SERVICE_TEST_BACKEND_DIRECTORY", "PKM_SERVICE_TEST_EXTENSION_ROOT"])
        if (previous[name] === undefined) delete process.env[name]; else process.env[name] = previous[name];
    }
  });
  provisionManagedWriterSession(root, sessionId);
  const stat = fs.lstatSync(root, { bigint: true });
  writeAccountApplicationJson(path.join(directory, "binding.json"), {
    schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`, sessionId,
    workspacePaths: [root], reviewedAt: new Date().toISOString(),
    payloadBuild: reviewAccountApplicationPayload(directory, extensionPath).build,
  });
  writeAccountApplicationJson(path.join(directory, "configuration.json"), {
    apiChatProvider: "openai-compatible", aiEndpoint: "http://127.0.0.1:1/v1", aiModel: "account-provider-model",
  });
  client = await connectAccountApplication(directory, extensionPath);
  client.on("error", () => {});
  await rpc(client, "credential-attach", { bridgeId: randomUUID(), initial: { "personalKnowledge.aiApiKey": "SOURCE_PANEL_SECRET" } });
  for (const [operation, key, content] of [["note-upsert", "browser-note", "# Browser Note\n\nOriginal Note."],
    ["skill-upsert", "Tables/browser-skill", "# Browser Skill\n\nOriginal Skill."]])
    await rpc(client, "knowledge", { operation, arguments: { key, content, expectedDigest: "absent" } });
  await rpc(client, "system", { operation: "script-save", arguments: {
    path: "browser.sh", content: "echo ORIGINAL_SCRIPT\n", expectedDigest: "absent", create: true,
  } });
  const syncDirectory = path.join(base, "native-profile", "github-sync");
  fs.mkdirSync(syncDirectory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(syncDirectory, "targets.json"), JSON.stringify({ schema: 1, targets: [{
    id: "browser-sync", name: "Original browser Sync target", repository: "https://github.com/fixture/knowledge.git",
    branch: "main", automation: { enabled: false, initialSyncCompleted: false, intervalMinutes: 5, syncOnChange: false },
  }] }), { mode: 0o600 });
  await rpc(client, "github-sync-source", { directory: syncDirectory });
  const status = await rpc(client, "status"), input = path.join(base, "browser-input.json"), output = path.join(base, "browser-proof.json");
  assert.equal(status.fullBusinessHostCutover, false);
  fs.writeFileSync(input, JSON.stringify({ connection: status.connection, output }));
  await new Promise((resolve, reject) => {
    const child = spawn("python3", ["-B", path.join(__dirname, "account_application_panel_browser.py"), input],
      { stdio: "inherit", env: process.env });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(new Error(`Canonical panel browser exited ${code}`)));
  });
  const proof = JSON.parse(fs.readFileSync(output, "utf8"));
  assert.deepEqual(proof.errors, []);
  for (const command of ["ready", "list", "detail", "noteFolderPins", "refreshKnowledgeFolder", "reload",
    "saveNote", "saveSkill", "saveScript", "webviewStartupTiming", "webviewLibraryTiming", "listAiBackends", "aiSummary", "noteTodoRead",
    "helpGuide", "githubSyncState", "githubSyncRuntimeSnapshot"])
    assert(proof.commands.includes(command), `Real browser did not exercise ${command}`);
  assert.equal(fs.readFileSync(path.join(root, "scripts/browser.sh"), "utf8"), "echo SOURCE_BROWSER_SCRIPT_SAVE\n");
  assert.match((await rpc(client, "knowledge", { operation: "note-get", arguments: { key: "browser-note" } })).value.content, /SOURCE_BROWSER_NOTE_SAVE/);
  assert.match((await rpc(client, "knowledge", { operation: "skill-get", arguments: { key: "Tables/browser-skill" } })).value.content, /SOURCE_BROWSER_SKILL_SAVE/);
  const events = fs.readdirSync(path.join(directory, "diagnostics/panel"))
    .flatMap(file => fs.readFileSync(path.join(directory, "diagnostics/panel", file), "utf8").trim().split("\n").map(JSON.parse));
  assert(events.some(event => event.event === "webview.startup"));
  assert(events.some(event => event.event === "webview.libraries" && event.loaded === 3 && event.failed === 0));
  if (process.env.PKM_PANEL_SOURCE_PROOF) fs.writeFileSync(process.env.PKM_PANEL_SOURCE_PROOF, JSON.stringify({
    ...proof, completedAt: new Date().toISOString(), sourceCompiled: true,
    reviewedPayloadBuild: status.payloadBuild, installedQualification: false,
  }, null, 2));
  console.log("ACCOUNT_PANEL_BROWSER_PROOF", JSON.stringify(proof));
});
