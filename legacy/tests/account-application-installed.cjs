"use strict";
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const vscode = require("vscode");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function run() {
  const fixture = process.env.PKM_ACCOUNT_INSTALLED_FIXTURE, phase = process.env.PKM_ACCOUNT_INSTALLED_PHASE;
  const navigation = phase.startsWith("navigation");
  const expected = JSON.parse(fs.readFileSync(path.join(fixture, "expected.json"), "utf8"));
  const extension = vscode.extensions.getExtension("uone.personal-knowledge");
  assert(extension);
  assert.equal(extension.extensionPath, expected.installed);
  const activationWaitStarted = performance.now(), wasAlreadyActive = extension.isActive;
  await extension.activate();
  const activationWaitMs = Math.round(performance.now() - activationWaitStarted);
  assert((await vscode.commands.getCommands(true)).includes("personalKnowledge.accountApplicationHost"));
  const host = await vscode.commands.executeCommand("personalKnowledge.hostStatus");
  assert.equal(host.current.pid, process.pid);
  if (phase === "native" || navigation) {
    assert.equal(host.clientMode, "account");
    assert.equal(host.nativeBusinessOwner, false);
    assert.equal((await vscode.commands.getCommands(true)).includes("_personalKnowledge.managedWriterSessionStatus"), false);
  } else assert.equal(host.current.buildId, host.installed.buildId);
  fs.writeFileSync(path.join(fixture, `${phase}-ready.json`), JSON.stringify({
    nativePid: process.pid, buildId: host.current.buildId, activationWaitMs, wasAlreadyActive,
  }));
  if (phase !== "native" && !navigation) await vscode.commands.executeCommand("personalKnowledge.accountApplicationHost");
  const directory = path.join(process.env.HOME, ".pkm-platform/applications",
    createHash("sha256").update(expected.root).digest("hex"));
  const binding = JSON.parse(fs.readFileSync(path.join(directory, "binding.json"), "utf8"));
  assert.match(binding.payloadBuild, /^[a-f0-9]{64}$/);
  const { connectAccountApplication, accountApplicationRequest: rpc } =
    require(path.join(extension.extensionPath, "dist/runtime/account-application-client"));
  const child = await connectAccountApplication(directory, extension.extensionPath);
  child.on("error", error => console.error("Installed driver:", error.message));
  try {
    let status = await rpc(child, "status");
    assert.notEqual(status.pid, process.pid);
    assert.equal(status.fullBusinessHostCutover, false);
    if (phase === "first") {
      for (const type of ["note", "skill"]) await rpc(child, "knowledge", { operation: `${type}-upsert`, arguments: {
        key: type === "note" ? "packaged-prior" : "packaged-skill", expectedDigest: "absent",
        content: type === "note" ? "PACKAGED_PRIOR_SOLUTION: use the saved canonical table." : "PACKAGED_CANONICAL_SKILL",
      } });
      await rpc(child, "system", { operation: "script-save", arguments: {
        path: "packaged.sh", content: "echo PACKAGED_CANONICAL_SCRIPT\n", expectedDigest: "absent", create: true,
      } });
      fs.writeFileSync(path.join(fixture, "first-panel-ready"), "");
      await vscode.commands.executeCommand("personalKnowledge.accountApplicationHost");
      status = await rpc(child, "status");
    }
    assert.equal(status.credentialBridgeAttached, true, "Only the reviewed production SecretStorage adapter may attach.");
    if (navigation) await vscode.commands.executeCommand("personalKnowledge.sidebarView.focus");
    if (phase === "native") {
      assert((await vscode.commands.getCommands(true)).includes("personalKnowledge.startPkmMcp"));
      await assert.rejects(vscode.commands.executeCommand("personalKnowledge.startPkmMcp"),
        /Account public MCP is disabled or requires explicit review/);
      await vscode.commands.executeCommand("personalKnowledge.openPanelTab", "notes");
      await vscode.commands.executeCommand("personalKnowledge.openApiChat");
      assert.deepEqual((await vscode.commands.executeCommand("personalKnowledge.hostStatus")).clientDiagnostics, [],
        "Canonical native presentations must attach without backend or resource errors.");
    }
    fs.writeFileSync(path.join(fixture, `${phase}-status.json`), JSON.stringify({ ...status, directory }));
    const deadline = Date.now() + 180000;
    let drained = false;
    let refreshed = false;
    let located = false;
    while (!fs.existsSync(path.join(fixture, `${phase}-exit`))) {
      if (Date.now() > deadline) throw new Error("Installed browser journey did not complete.");
      if (navigation && !refreshed && fs.existsSync(path.join(fixture, `${phase}-request-refresh`))) {
        await rpc(child, "knowledge", { operation: "note-upsert", arguments: {
          key: "NoteTree/NotesNested/navigation-added", title: "Navigation Added",
          content: "PKM_NATIVE_REFRESHED_CONTENT", expectedDigest: "absent",
        } });
        await vscode.commands.executeCommand("personalKnowledge.refreshTree");
        refreshed = true;
        fs.writeFileSync(path.join(fixture, `${phase}-refreshed`), "");
      }
      if (navigation && !located && fs.existsSync(path.join(fixture, `${phase}-request-locator`))) {
        assert.equal(await vscode.env.clipboard.readText(), expected.navigationNoteLocator);
        await vscode.commands.executeCommand("personalKnowledge.goToPkmPath");
        located = true;
        fs.writeFileSync(path.join(fixture, `${phase}-locator-opened`), "");
      }
      if (!drained && fs.existsSync(path.join(fixture, `${phase}-request-drain`))) {
        assert.equal(await vscode.commands.executeCommand("_personalKnowledge.confirmAccountClientDrain"), "drained");
        drained = true;
        fs.writeFileSync(path.join(fixture, `${phase}-drained`), "");
      }
      if (!drained && fs.existsSync(path.join(fixture, `${phase}-request-client-route`))) {
        await vscode.commands.executeCommand("personalKnowledge.accountApplicationHost");
        assert(require(path.join(extension.extensionPath, "dist/runtime/account-client-routing")).readAccountClientRouting(directory));
        drained = true;
        fs.writeFileSync(path.join(fixture, `${phase}-client-route-ready`), "");
      }
      await wait(100);
    }
    if (navigation) {
      const current = await vscode.commands.executeCommand("personalKnowledge.hostStatus");
      assert.deepEqual(current.clientDiagnostics, []);
      assert.equal(current.owner.pid, status.pid);
      const saved = await rpc(child, "knowledge", { operation: "note-get", arguments: {
        key: "NoteTree/NotesNested/navigation-added",
      } });
      assert.match(saved.value.content, /PKM_NATIVE_REFRESHED_CONTENT/);
      return;
    }
    const saved = await rpc(child, "system", { operation: "script-get", arguments: { path: "packaged.sh" } });
    assert.match(saved.value.content, phase === "native" ? /PACKAGED_CANONICAL_SCRIPT_NATIVE_SAVE/ : /PACKAGED_CANONICAL_SCRIPT_BROWSER_SAVE/);
    if (phase === "native") {
      const current = await vscode.commands.executeCommand("personalKnowledge.hostStatus");
      assert.deepEqual(current.clientDiagnostics, []);
      assert.equal(current.owner.pid, status.pid);
      fs.writeFileSync(path.join(fixture, "native-client-proof.json"), JSON.stringify(current));
    }
  } finally { child.disconnect(); child.unref(); }
}
module.exports = { activate() {
  const fixture = process.env.PKM_ACCOUNT_INSTALLED_FIXTURE, phase = process.env.PKM_ACCOUNT_INSTALLED_PHASE;
  void run().then(() => fs.writeFileSync(path.join(fixture, `${phase}-native-done`), ""), error => {
    fs.writeFileSync(path.join(fixture, "native-failure.json"), JSON.stringify({ error: error.stack }));
    console.error(error);
  });
} };
