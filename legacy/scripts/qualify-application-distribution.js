#!/usr/bin/env node
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createHash, randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { runTests } = require("@vscode/test-electron");
const { packageDistribution } = require("./package-application-distribution");
const { install, audit } = require("./application-distribution");
const { stopFixtureServices } = require("./stop-fixture-services");

const hash = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
function command(name, args, options = {}) {
  const result = spawnSync(name, args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, ...options });
  if (result.error || result.status !== 0) throw new Error(result.stderr || result.error?.message || `${name} exited ${result.status}`);
  return result.stdout;
}
function assertStopped(workspace) {
  const processes = command("ps", ["-eo", "pid=,args="]).split("\n").filter(line => {
    const pid = Number(line.trim().split(/\s+/, 1)[0]);
    return pid !== process.pid && pid !== process.ppid && line.includes(workspace);
  });
  assert.deepEqual(processes, [], "Offline application installation requires every isolated host/service process to be stopped.");
}
async function qualify(vsix, output) {
  if (process.platform !== "linux") throw new Error("This production-host qualification currently requires Linux process inspection.");
  vsix = path.resolve(vsix); output = path.resolve(output);
  const root = path.resolve(__dirname, "..");
  const editor = process.env.PKM_VSCODE_EXECUTABLE
    || path.join(os.homedir(), ".cache/pkm-vscode-test/vscode-linux-x64-1.143.0/code");
  if (!fs.existsSync(editor)) throw new Error("Set PKM_VSCODE_EXECUTABLE to an existing production VS Code executable; qualification does not install one.");
  const legacyDigest = hash(vsix), release = packageDistribution(vsix, output);
  const workspace = process.env.PKM_APPLICATION_QUALIFICATION_FIXTURE_PARENT
    ? fs.mkdtempSync(path.join(path.resolve(process.env.PKM_APPLICATION_QUALIFICATION_FIXTURE_PARENT), ".aq-"))
    : path.join(root, `.application-production-${randomUUID()}`);
  const driver = path.join(workspace, "driver"), runtime = path.join(workspace, "runtime");
  fs.mkdirSync(driver, { recursive: true }); fs.mkdirSync(runtime, { mode: 0o700 });
  fs.writeFileSync(path.join(driver, "package.json"), JSON.stringify({
    name: "application-distribution-qualification", publisher: "pkm-tests", version: "0.0.0",
    engines: { vscode: "^1.90.0" },
  }));
  const scenarios = [], selection = ["research", "retrieval", "skill-router"];
  const version = JSON.parse(fs.readFileSync(path.join(release.base, "package.json"), "utf8")).version;
  const packageName = `uone.personal-knowledge-${version}`;
  const baseExtensions = path.join(workspace, "base-extensions"), base = path.join(baseExtensions, packageName);
  fs.mkdirSync(baseExtensions); fs.cpSync(release.base, base, { recursive: true });
  const retrievalExtensions = path.join(workspace, "retrieval-extensions"), retrievalOnly = path.join(retrievalExtensions, packageName);
  fs.mkdirSync(retrievalExtensions); fs.cpSync(release.base, retrievalOnly, { recursive: true });
  const fullExtensions = path.join(workspace, "full-extensions"), full = path.join(fullExtensions, packageName);
  fs.mkdirSync(fullExtensions);
  command("unzip", ["-q", vsix, "extension/*", "-d", path.join(workspace, "full-source")]);
  fs.renameSync(path.join(workspace, "full-source/extension"), full);
  function profile(name) {
    const directory = path.join(workspace, name), home = path.join(directory, "home");
    const knowledge = path.join(directory, "knowledge"), userData = path.join(directory, "user-data");
    for (const relative of ["notes", "skills", "papers"]) fs.mkdirSync(path.join(knowledge, relative), { recursive: true });
    fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(path.join(userData, "User"), { recursive: true });
    fs.writeFileSync(path.join(knowledge, "notes/plot.md"), '---\ntitle: "Plot"\ntype: "general"\n---\nUse Plotly for charts.\n');
    fs.writeFileSync(path.join(knowledge, "skills/tables.md"), '---\nname: "tables"\ndescription: "Build tables"\n---\nUse saved table designs.\n');
    fs.writeFileSync(path.join(knowledge, "papers/retained.md"), '---\ntitle: "Retained"\n---\nRetained Research bytes\n');
    fs.writeFileSync(path.join(userData, "User/settings.json"), JSON.stringify({
      "personalKnowledge.storePath": knowledge, "personalKnowledge.enabledApplications": selection,
      "personalKnowledge.openOnStartup": false, "personalKnowledge.logLevel": "debug",
      "security.workspace.trust.enabled": false, "extensions.autoUpdate": false,
      "extensions.autoCheckUpdates": false, "update.mode": "none", "telemetry.telemetryLevel": "off",
    }, null, 2));
    return { directory, home, knowledge, userData,
      storage: path.join(userData, "User/globalStorage/uone.personal-knowledge") };
  }
  const baseProfile = profile("base-profile"), retrievalProfile = profile("retrieval-profile"), fullProfile = profile("full-profile");
  async function stopped(extensionRoot, state) {
    await stopFixtureServices({ fixtureRoot: workspace, extensionRoot, storage: state.storage,
      knowledge: state.knowledge, home: state.home });
    assertStopped(workspace);
  }
  async function launch(scenario, extensionRoot, state, installed, corrupt = false) {
    assertStopped(workspace);
    const result = path.join(workspace, `${scenario}.json`);
    const expected = { scenario, extensionRoot, knowledge: state.knowledge, selection, installed, corrupt, result };
    const isolation = {
      HOME: state.home, USERPROFILE: state.home, XDG_CONFIG_HOME: path.join(state.home, ".config"),
      XDG_DATA_HOME: path.join(state.home, ".local/share"), XDG_CACHE_HOME: path.join(state.home, ".cache"),
      XDG_RUNTIME_DIR: runtime, TMPDIR: runtime, TMP: runtime, TEMP: runtime,
      GIT_AUTHOR_NAME: "PKM Application Qualification", GIT_AUTHOR_EMAIL: "pkm-qualification@example.invalid",
      GIT_COMMITTER_NAME: "PKM Application Qualification", GIT_COMMITTER_EMAIL: "pkm-qualification@example.invalid",
      PKM_APPLICATION_QUALIFICATION: JSON.stringify(expected),
    };
    try {
      await runTests({
        vscodeExecutablePath: editor, extensionDevelopmentPath: driver,
        extensionTestsPath: path.join(root, "tests/application-distribution-installed"),
        extensionTestsEnv: isolation,
        launchArgs: [state.knowledge, `--user-data-dir=${state.userData}`,
          `--extensions-dir=${path.dirname(extensionRoot)}`, "--disable-gpu", "--no-sandbox",
          "--password-store=basic", "--skip-welcome", "--skip-release-notes",
          ...(process.env.DISPLAY ? [] : ["--ozone-platform=headless"])],
      });
      assert(fs.existsSync(result), `Production host did not report completed assertions: ${scenario}`);
      scenarios.push(JSON.parse(fs.readFileSync(result, "utf8")));
    } finally { await stopped(extensionRoot, state); }
  }
  try {
    await launch("base-missing-payloads", base, baseProfile, { research: false, retrieval: false });
    install(retrievalOnly, path.join(output, "retrieval"));
    await launch("retrieval-installed-research-missing", retrievalOnly, retrievalProfile, { research: false, retrieval: true });
    const packageFile = path.join(output, "research/package.json"), originalPackage = fs.readFileSync(packageFile);
    const changed = JSON.parse(originalPackage); changed.hostVersion = "0.0.0";
    fs.writeFileSync(packageFile, JSON.stringify(changed));
    try { assert.throws(() => install(base, path.join(output, "research")), /does not match/); }
    finally { fs.writeFileSync(packageFile, originalPackage); }
    assertStopped(workspace);
    install(base, path.join(output, "research"));
    await launch("research-installed-retrieval-missing", base, baseProfile, { research: true, retrieval: false });
    const implementation = path.join(base, "applications/research/runtime.cjs"), bytes = fs.readFileSync(implementation);
    fs.appendFileSync(implementation, "\n// integrity qualification\n");
    try { await launch("corrupt-research-rejected", base, baseProfile, { research: true, retrieval: false }, true); }
    finally { assertStopped(workspace); fs.writeFileSync(implementation, bytes); }
    install(base, path.join(output, "retrieval"));
    await launch("optional-applications-installed", base, baseProfile, { research: true, retrieval: true });
    await launch("unchanged-full-legacy", full, fullProfile, { research: true, retrieval: true });
    assert.equal(hash(vsix), legacyDigest, "The complete legacy artifact must remain byte-identical.");
    const filter = await import(pathToFileURL(path.join(base, "next-runtime/server/dist/optional-application-tools.js")).href);
    assert.equal(filter.installedApplicationToolFilter(path.join(base, "next-runtime/server"))("retrieval_status"), true);
    const report = {
      schema: "pkm.application-distribution-qualification/v1", sourceVsix: vsix, sourceSha256: legacyDigest,
      baseVsix: release.baseVsix, baseAudit: audit(release.base), stoppedBeforeEveryInstall: true,
      productionEditor: editor, mismatchedPackageRejected: true, scenarios,
    };
    fs.writeFileSync(path.join(output, "qualification.json"), JSON.stringify(report, null, 2) + "\n");
    return report;
  } finally {
    assertStopped(workspace);
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}
if (require.main === module) {
  const [vsix, output, extra] = process.argv.slice(2);
  if (!vsix || !output || extra) throw new Error("Usage: qualify-application-distribution.js <verified-full.vsix> <new-deliverable-output-directory>");
  qualify(vsix, output).then(report => console.log(JSON.stringify(report))).catch(error => {
    console.error(error); process.exitCode = 1;
  });
}
module.exports = { qualify };
