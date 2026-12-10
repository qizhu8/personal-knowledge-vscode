#!/usr/bin/env node
"use strict";
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { createHash, randomBytes, randomUUID } = require("node:crypto");
const http = require("node:http");
const project = path.resolve(__dirname, "..");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
async function until(check, label, timeout = 120000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const result = await check(); if (result) return result; await wait(100); }
  throw new Error(`Timed out: ${label}`);
}
async function main() {
  const navigationOnly = process.argv.includes("--native-navigation");
  if (!process.argv.includes("--inside")) {
    const vsix = path.resolve(process.argv[2] || path.join(project, `personal-knowledge-${require("../package.json").version}.vsix`));
    const editor = process.env.PKM_VSCODE_EXECUTABLE || "/home/yuwang8/.cache/pkm-vscode-test/vscode-linux-x64-1.143.0/code";
    const xvfb = process.env.PKM_TRIAL_XVFB || "/home/yuwang8/.cache/pkm-vscode-test/tools/xvfb/usr/bin/Xvfb";
    const chromium = spawnSync("python3", ["-B", "-c",
      "from playwright.sync_api import sync_playwright\nwith sync_playwright() as p: print(p.chromium.executable_path)"],
    { encoding: "utf8" });
    assert.equal(chromium.status, 0, chromium.stderr);
    for (const file of [editor, xvfb, chromium.stdout.trim()]) fs.accessSync(file, fs.constants.X_OK);
    const args = require("./run-next-trial-private-display").privateNamespaceArgs(
      [process.execPath, __filename, "--inside", vsix, editor, xvfb, chromium.stdout.trim(),
        ...(navigationOnly ? ["--native-navigation"] : [])]);
    const result = spawnSync("unshare", args, { cwd: project, env: { PATH: process.env.PATH },
      stdio: "inherit", timeout: 600000 });
    if (result.error || result.status) throw result.error || new Error(`Installed qualifier failed: ${result.status ?? result.signal}`);
    return;
  }
  process.umask(0o077);
  const [, vsix, editor, xvfb, chromium] = process.argv.slice(2);
  const id = randomUUID(), fixture = path.join(project, `.account-installed-${id}`);
  const home = path.join(fixture, "home"), user = path.join(fixture, "user"), extensions = path.join(fixture, "extensions");
  const root = path.join(fixture, "knowledge"), driver = path.join(extensions, "pkm-tests.account-installed-driver-0.0.0"), local = path.join(fixture, "local");
  for (const dir of [home, path.join(user, "User"), extensions, root, driver, local]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  process.chdir(fixture);
  const shortLocal = `/proc/${process.pid}/cwd/local`;
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_CACHE_HOME: path.join(home, ".cache"), XDG_DATA_HOME: path.join(home, ".local/share"),
    TMPDIR: shortLocal, TMP: shortLocal, TEMP: shortLocal, XDG_RUNTIME_DIR: shortLocal, DISPLAY: "127.0.0.1:93",
    XAUTHORITY: path.join(fixture, "Xauthority"), PKM_ACCOUNT_INSTALLED_FIXTURE: fixture,
    PKM_ACCOUNT_CHROMIUM: chromium, HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1",
    NO_PROXY: "127.0.0.1,localhost" };
  Object.assign(process.env, env);
  const children = new Set();
  const launch = (file, args) => {
    const child = spawn(file, args, { cwd: fixture, env, stdio: "inherit" });
    children.add(child); child.once("exit", () => children.delete(child)); return child;
  };
  const command = (file, args) => {
    const result = spawnSync(file, args, { cwd: fixture, env, encoding: "utf8", timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
    if (result.error || result.status) throw result.error || new Error(result.stderr || `${file}: ${result.status}`);
    return result.stdout;
  };
  const execute = async (file, args) => {
    const child = launch(file, args);
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`${path.basename(file)} exited ${code ?? signal}`)));
    });
  };
  let display, server, client, installed, account, rpc, success = false;
  let release;
  const gate = new Promise(resolve => { release = resolve; }), requests = [];
  try {
    command("ip", ["link", "set", "lo", "up"]);
    fs.writeFileSync(env.XAUTHORITY, "", { mode: 0o600 });
    command("xauth", ["-f", env.XAUTHORITY, "add", env.DISPLAY, "MIT-MAGIC-COOKIE-1", randomBytes(16).toString("hex")]);
    display = launch(xvfb, [":93", "-screen", "0", "1440x1100x24", "-nolock", "-nolisten", "unix", "-nolisten", "local",
      "-listen", "tcp", "-auth", env.XAUTHORITY]);
    await until(() => spawnSync("xdpyinfo", ["-display", env.DISPLAY], { env, stdio: "ignore" }).status === 0, "private display");
    const cli = path.join(path.dirname(editor), "bin/code");
    command(cli, ["--no-sandbox", `--user-data-dir=${user}`, `--extensions-dir=${extensions}`, "--install-extension", vsix]);
    const packageDirectory = fs.readdirSync(extensions).find(name => name.startsWith("uone.personal-knowledge-"));
    assert(packageDirectory, "Actual VSIX installation was not discovered.");
    installed = path.join(extensions, packageDirectory);
    const build = require(path.join(installed, "dist/runtime/extension-host-runtime"));
    const runtime = build.readInstalledExtensionRuntime(installed, "uone.personal-knowledge");
    assert(runtime?.build?.buildId || runtime?.build?.build, "Installed build metadata is required.");
    require(path.join(installed, "dist/runtime/managed-writer-session")).provisionManagedWriterSession(root, randomUUID());
    fs.writeFileSync(path.join(driver, "package.json"), JSON.stringify({
      name: "account-installed-driver", publisher: "pkm-tests", version: "0.0.0", engines: { vscode: "^1.90.0" },
      main: "./index.cjs", activationEvents: ["onStartupFinished"],
    }));
    fs.copyFileSync(path.join(project, "tests/account-application-installed.cjs"), path.join(driver, "index.cjs"));
    server = http.createServer(async (request, response) => {
      if (request.method === "GET") { response.end(JSON.stringify({ data: [{ id: "installed-owner-model" }] })); return; }
      let raw = ""; for await (const chunk of request) raw += chunk;
      requests.push({ input: JSON.parse(raw), authorization: request.headers.authorization });
      fs.writeFileSync(path.join(fixture, `accepted-${requests.length}.json`), "{}");
      if (requests.length === 1) { fs.writeFileSync(path.join(fixture, "accepted.json"), "{}"); await gate; }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`data: ${JSON.stringify({ id: "installed-owner", model: "installed-owner-model",
        choices: [{ index: 0, delta: { role: "assistant", content: "PACKAGED_ACCOUNT_OWNER_REPLY" }, finish_reason: null }] })}\n\n`
        + `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
    fs.writeFileSync(path.join(user, "User/settings.json"), JSON.stringify({
      "personalKnowledge.storePath": root, "personalKnowledge.openOnStartup": false,
      "personalKnowledge.enabledApplications": [], "personalKnowledge.apiChatProvider": "openai-compatible",
      "personalKnowledge.aiEndpoint": endpoint, "personalKnowledge.aiModel": "installed-owner-model",
      "personalKnowledge.apiChatCapabilityProfile": "legacy", "personalKnowledge.apiChatActivityCreditLimit": -1,
      "personalKnowledge.apiChatModelProfiles": [{ id: "installed-owner-model", model: "installed-owner-model",
        status: "active", contextWindow: 128000, maxOutputTokens: 4096 }],
      "security.workspace.trust.enabled": false, "extensions.autoUpdate": false, "extensions.autoCheckUpdates": false,
      "update.mode": "none", "telemetry.telemetryLevel": "off", "workbench.startupEditor": "none", "window.dialogStyle": "custom",
    }));
    const expected = { fixture, installed, root, endpoint };
    fs.writeFileSync(path.join(fixture, "expected.json"), JSON.stringify(expected));
    async function nativePhase(phase) {
      env.PKM_ACCOUNT_INSTALLED_PHASE = phase;
      const code = launch(editor, [root, `--user-data-dir=${user}`, `--extensions-dir=${extensions}`,
          `--extensionDevelopmentPath=${driver}`, "--disable-gpu",
          "--no-sandbox", "--password-store=basic", "--skip-welcome", "--skip-release-notes",
          "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=9357"]);
      const exited = new Promise(resolve => code.once("exit", resolve));
      await execute("python3", ["-B", path.join(project, "tests/account_application_installed_ui.py"), phase]);
      await until(() => fs.existsSync(path.join(fixture, `${phase}-browser.json`)), "browser receipt");
      fs.writeFileSync(path.join(fixture, `${phase}-exit`), "");
      await until(() => {
        const failure = path.join(fixture, "native-failure.json");
        if (fs.existsSync(failure)) throw new Error(fs.readFileSync(failure, "utf8"));
        return fs.existsSync(path.join(fixture, `${phase}-native-done`));
      }, "ordinary native driver cleanup");
      code.kill("SIGTERM");
      await exited;
    }
    if (navigationOnly) {
      fs.mkdirSync(path.join(root, "notes/NoteTree/EmptyNotes"), { recursive: true });
      fs.mkdirSync(path.join(root, "papers/PaperTree/PapersNested"), { recursive: true });
      fs.writeFileSync(path.join(root, "papers/PaperTree/PapersNested/navigation-paper.md"),
        "---\ntitle: Navigation Paper\n---\n\nPKM_NATIVE_PAPER_CONTENT\n");
      const settings = path.join(fixture, "account-public-settings.json");
      fs.writeFileSync(settings, JSON.stringify({
        apiChatProvider: "openai-compatible", aiEndpoint: endpoint, aiModel: "installed-owner-model", enabledApplications: [],
      }));
      const cli = path.join(installed, "dist/runtime/account-application-cli.js");
      command(process.execPath, [cli, "configure", "--root", root, "--review-account-host", "--settings", settings]);
      command(process.execPath, [cli, "clients", "--root", root]);
      account = require(path.join(installed, "dist/runtime/account-backend"));
      const api = require(path.join(installed, "dist/runtime/account-application-client"));
      rpc = api.accountApplicationRequest;
      const directory = path.join(home, ".pkm-platform/applications", createHash("sha256").update(root).digest("hex"));
      client = await api.connectAccountApplication(directory, installed);
      client.on("error", error => console.error("Installed navigation qualifier IPC:", error.message));
      for (const [operation, key, title, content] of [
        ["note-upsert", "NoteTree/NotesNested/navigation-note", "Navigation Note", "PKM_NATIVE_NOTE_CONTENT"],
        ["note-upsert", "navigation-uncategorized", "Navigation Unclassified", "PKM_NATIVE_UNCLASSIFIED_CONTENT"],
        ["skill-upsert", "SkillTree/SkillsNested/navigation-skill", undefined, "PKM_NATIVE_SKILL_CONTENT"],
      ]) await rpc(client, "knowledge", { operation, arguments: { key, title, content, expectedDigest: "absent" } });
      const python = command("python3", ["-B", "-c", "import sys; print(sys.executable)"]).trim();
      await rpc(client, "system", { operation: "environment-add", arguments: { reviewed: true, environment: {
        name: "Navigation Environment", manager: "other", python, path: path.dirname(path.dirname(python)),
      } } });
      const notes = await rpc(client, "knowledge", { operation: "note-list", arguments: { limit: 10 } });
      const navigationNote = notes.items.find(note => note.title === "Navigation Note");
      assert.equal(typeof navigationNote?.slug, "string");
      expected.navigationNoteLocator = `pkm://notes/${navigationNote.slug.split("/").map(encodeURIComponent).join("/")}`;
      fs.writeFileSync(path.join(fixture, "expected.json"), JSON.stringify(expected));
      const initial = await rpc(client, "status");
      const syncDirectory = path.join(user, "User/globalStorage/uone.personal-knowledge/github-sync");
      fs.mkdirSync(syncDirectory, { recursive: true, mode: 0o700 });
      const syncTargets = path.join(syncDirectory, "targets.json");
      fs.writeFileSync(syncTargets, JSON.stringify({ schema: 1, targets: [{
        id: "installed-saved-sync", name: "Original installed Sync target",
        repository: "https://github.com/fixture/knowledge.git", branch: "main",
        automation: { enabled: false },
        lastSync: { at: "2026-12-09T07:55:00Z", commit: "a".repeat(40) },
      }] }), { mode: 0o600 });
      const syncDigest = digest(syncTargets);
      await nativePhase("navigation");
      await nativePhase("navigation-reopen");
      assert.equal(digest(syncTargets), syncDigest, "Native Help/Settings must not change original Sync targets.");
      const final = await rpc(client, "status");
      assert.equal(final.pid, initial.pid, "Closing and reopening native navigation must preserve the account owner.");
      assert.equal(final.admission.state, "accepting");
      assert.equal(final.admission.inFlight, 0);
      assert.equal(requests.length, 0, "Navigation must never submit inference.");
      const profiles = require(path.join(installed, "dist/runtime/managed-writer-session"))
        .discoverManagedProfiles(root, JSON.parse(fs.readFileSync(path.join(directory, "binding.json"), "utf8")).sessionId);
      const accountProfile = createHash("sha256").update(`account-application:${directory}`).digest("hex");
      assert(profiles.every(profile => profile.profileId === accountProfile || profile.state === "drained"));
      await rpc(client, "close"); client.disconnect(); client.unref(); client = undefined;
      await until(async () => (await account.inspectAccountBackend())?.roots.every(item => item.state === "stopped"), "navigation owner clean exit");
      await account.inspectAccountBackend(true);
      const report = { schema: "pkm.account-native-navigation-installed-qualification/v1", successful: true,
        completedAt: new Date().toISOString(), vsix, sha256: digest(vsix), build: runtime.build, ownerPid: initial.pid,
        phases: Object.fromEntries(["navigation", "navigation-reopen"].map(phase =>
          [phase, JSON.parse(fs.readFileSync(path.join(fixture, `${phase}-browser.json`), "utf8"))])),
        inferenceRequests: requests.length, nativeLegacyBusinessProfileStarted: false, cleanOwnerDrain: true };
      const reportPath = path.join(project, `.account-native-navigation-report-${id}.json`);
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
      console.log("ACCOUNT_NATIVE_NAVIGATION_QUALIFICATION", JSON.stringify({ ...report, reportPath }));
      success = true;
      return;
    }
    await nativePhase("first");
    account = require(path.join(installed, "dist/runtime/account-backend"));
    const api = require(path.join(installed, "dist/runtime/account-application-client"));
    rpc = api.accountApplicationRequest;
    const first = JSON.parse(fs.readFileSync(path.join(fixture, "first-status.json"), "utf8"));
    process.kill(first.pid, 0);
    assert.equal(requests.length, 1, "Exactly one real browser request must have been accepted.");
    assert.equal(requests[0].authorization, "Bearer SYNTHETIC_INSTALLED_SECRET");
    assert.match(JSON.stringify(requests[0].input.messages), /PACKAGED_PRIOR_SOLUTION/);
    client = await api.connectAccountApplication(first.directory, installed);
    client.on("error", error => console.error("Installed qualifier IPC:", error.message));
    let status = await rpc(client, "status");
    assert.equal(status.pid, first.pid, "Closing actual VS Code must not replace the account business owner.");
    await until(async () => !(await rpc(client, "status")).credentialBridgeAttached, "native credential adapter detach");
    assert.equal(status.busy, true);
    release();
    await until(async () => !(await rpc(client, "status")).busy, "accepted inference completes without VS Code");
    const listed = await rpc(client, "chat", { operation: "list", arguments: {} });
    const chat = await rpc(client, "chat", { operation: "get", arguments: { chatId: listed.chats[0].id } });
    assert.match(JSON.stringify(chat), /PACKAGED_ACCOUNT_OWNER_REPLY/);
    assert.equal(requests.length, 1, "Client reattachment must not replay inference.");
    client.disconnect(); client.unref(); client = undefined;
    await nativePhase("second");
    const second = JSON.parse(fs.readFileSync(path.join(fixture, "second-status.json"), "utf8"));
    assert.equal(second.pid, first.pid);
    assert.equal(requests.length, 2, "Reopened browser sends one explicitly requested second turn, never a replay.");
    assert.equal(requests[1].authorization, "Bearer SYNTHETIC_INSTALLED_SECRET");
    client = await api.connectAccountApplication(first.directory, installed);
    client.on("error", () => {});
    await until(async () => !(await rpc(client, "status")).busy, "final idle owner");
    await rpc(client, "close"); client.disconnect(); client.unref(); client = undefined;
    await until(async () => (await account.inspectAccountBackend())?.roots.every(item => item.state === "stopped"), "clean managed owner exit");
    await nativePhase("cold");
    const cold = JSON.parse(fs.readFileSync(path.join(fixture, "cold-status.json"), "utf8"));
    assert.notEqual(cold.pid, first.pid, "An explicitly reopened cleanly drained owner must be a new process.");
    assert.equal(requests.length, 3, "The cold owner must not replay old work.");
    assert.equal(requests[2].authorization, "Bearer SYNTHETIC_INSTALLED_SECRET",
      "A fresh owner without cached credentials must receive the key from the reviewed real SecretStorage adapter.");
    client = await api.connectAccountApplication(first.directory, installed);
    client.on("error", () => {});
    await until(async () => !(await rpc(client, "status")).busy, "cold owner completes explicit turn");
    client.disconnect(); client.unref(); client = undefined;
    await nativePhase("native");
    const native = JSON.parse(fs.readFileSync(path.join(fixture, "native-status.json"), "utf8"));
    const nativeProof = JSON.parse(fs.readFileSync(path.join(fixture, "native-client-proof.json"), "utf8"));
    assert.equal(native.pid, cold.pid, "Normal native surfaces and browsers must share the same cold-started account business owner.");
    assert.equal(nativeProof.nativeBusinessOwner, false);
    assert.deepEqual(nativeProof.clientDiagnostics, []);
    assert.equal(requests.length, 4, "The default native client sends exactly one explicit fourth turn, not a reconnect replay.");
    assert.equal(requests[3].authorization, "Bearer SYNTHETIC_INSTALLED_SECRET");
    const profiles = require(path.join(installed, "dist/runtime/managed-writer-session"))
      .discoverManagedProfiles(root, JSON.parse(fs.readFileSync(path.join(first.directory, "binding.json"), "utf8")).sessionId);
    const accountProfile = createHash("sha256").update(`account-application:${first.directory}`).digest("hex");
    assert(profiles.filter(profile => profile.profileId !== accountProfile).every(profile => profile.state === "drained"),
      "Default thin clients must not register another native business profile.");
    client = await api.connectAccountApplication(first.directory, installed);
    client.on("error", () => {});
    await until(async () => !(await rpc(client, "status")).busy, "default native turn completes without replay");
    await rpc(client, "close"); client.disconnect(); client.unref(); client = undefined;
    await until(async () => (await account.inspectAccountBackend())?.roots.every(item => item.state === "stopped"), "cold owner clean managed exit");
    await account.inspectAccountBackend(true);
    const report = { schema: "pkm.account-application-installed-qualification/v1", successful: true,
      completedAt: new Date().toISOString(), pidNamespace: "private Linux PID namespace",
      vsix, sha256: digest(vsix), build: runtime.build, nativeEditor: editor, activationAndCommand: true,
      actualPayloadAndCredentialReview: true, freshManagedRootProvisionedBeforeClients: true,
      nativeLaunchMode: "installed PKM with ancillary development driver; no extension test mode",
      canonicalKnowledgeAndScript: true, realBrowserChat: true, ownerSurvivedNativeExit: true,
      reattachedSamePid: true, persistedSecretStorage: true, inferenceRequests: requests.length,
      actualDefaultNativeClients: true, nativeAndBrowserSameOwner: native.pid === cold.pid,
      nativeLegacyBusinessProfileStarted: false, nativeClientDiagnostics: nativeProof.clientDiagnostics,
      processProof: { ownerPid: first.pid, reattachedOwnerPid: second.pid, cleanColdRestartPid: cold.pid,
        defaultClientOwnerPid: native.pid,
        nativePids: ["first", "second", "cold", "native"].map(phase => JSON.parse(fs.readFileSync(path.join(fixture, `${phase}-ready.json`), "utf8")).nativePid) },
      partialPanelWarnings: [...new Set(["first", "second", "cold", "native"].flatMap(phase =>
        JSON.parse(fs.readFileSync(path.join(fixture, `${phase}-browser.json`), "utf8")).panelWarnings))],
      timings: Object.fromEntries(["first", "second", "cold", "native"].map(phase => {
        const native = JSON.parse(fs.readFileSync(path.join(fixture, `${phase}-ready.json`), "utf8"));
        const browser = JSON.parse(fs.readFileSync(path.join(fixture, `${phase}-browser.json`), "utf8"));
        return [phase, { activationWaitMs: native.activationWaitMs, wasAlreadyActive: native.wasAlreadyActive,
          panelToNotesMs: browser.panelToNotesMs, chatToComposerMs: browser.chatToComposerMs }];
      })),
      noReplay: true, fullBusinessHostCutover: false, testPasswordStore: "VS Code basic isolated profile" };
    report.reportPath = path.join(project, `.account-installed-report-${id}.json`);
    fs.writeFileSync(report.reportPath, JSON.stringify(report, null, 2));
    console.log("ACCOUNT_INSTALLED_QUALIFICATION", JSON.stringify(report));
    success = true;
  } finally {
    release?.();
    if (client) { try { await rpc(client, "close"); } catch {} client.disconnect(); client.unref(); }
    if (account) { try { await account.inspectAccountBackend(true); } catch {} }
    server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await wait(500);
    if (success) fs.rmSync(fixture, { recursive: true, force: true });
    else console.error("RETAINED_ACCOUNT_INSTALLED_FIXTURE", fixture);
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
