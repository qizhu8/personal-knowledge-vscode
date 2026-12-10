const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

async function run() {
  const expected = JSON.parse(process.env.PKM_APPLICATION_QUALIFICATION);
  const extension = vscode.extensions.getExtension("uone.personal-knowledge");
  assert(extension, "The production PKM package was not discovered.");
  assert.equal(path.resolve(extension.extensionPath), expected.extensionRoot,
    "Qualification must use the installed isolated production package, not the checkout/development extension.");
  if (expected.corrupt) {
    await assert.rejects(() => extension.activate(), /integrity check failed/,
      "A corrupt installed application must prevent activation, not become false enabled.");
    fs.writeFileSync(expected.result, JSON.stringify({ scenario: expected.scenario, integrityRejected: true }));
    return;
  }
  await extension.activate();
  assert.equal(extension.isActive, true);
  const load = relative => require(path.join(extension.extensionPath, "dist", relative));
  const policy = load("runtime/application-policy.js");
  const configuration = vscode.workspace.getConfiguration("personalKnowledge");
  assert.deepEqual(configuration.get("enabledApplications"), expected.selection,
    "Missing payloads must retain the existing profile's explicit selection.");
  for (const id of ["research", "retrieval"]) {
    assert.equal(policy.applicationInstalled(id), expected.installed[id], `${id} installation status`);
    assert.equal(policy.applicationEnabled(id), expected.installed[id], `${id} effective admission`);
    if (!expected.installed[id]) assert.throws(() => policy.assertApplicationEnabled(id), /not installed.*preserved/);
  }
  assert.equal(policy.applicationEnabled("skill-router"), expected.installed.retrieval);
  if (!expected.installed.retrieval)
    assert.throws(() => policy.assertApplicationEnabled("skill-router"), /matching retrieval application package/);
  for (const id of ["automation", "collaboration", "developer-tools"])
    assert.equal(policy.applicationEnabled(id), true);
  const store = load("knowledge/filestore.js");
  assert.equal(path.resolve(store.getStorePath()), expected.knowledge, "Never use an account's real Knowledge Root.");
  const { createRetrievalSnapshot } = load("retrieval/retrieval-snapshot.js");
  const { lexicalPanelSearch } = load("retrieval/panel-search.js");
  const snapshot = createRetrievalSnapshot({
    skills: store.skillList().map(skill => store.skillGet(skill.name)),
    notes: store.noteList().map(note => store.noteGet(note.slug)), scripts: [],
    subscriptionGroups: [], readSubscription() { assert.fail("This isolated profile has no subscriptions."); },
  });
  const result = lexicalPanelSearch(snapshot, "Plotly", "note", expected.scenario);
  assert.equal(result.model_invoked, false);
  assert.equal(result.hits.length, 1, "Core lexical Note search must work without full Retrieval.");
  assert(snapshot.documents.some(document => document.content_type === "skill"), "Core Skill snapshot must remain available.");
  if (expected.installed.research)
    assert(store.paperList().some(paper => paper.slug === "retained"), "Existing Research must work when installed and enabled.");
  else assert.throws(() => store.paperList(), /not installed/);
  assert(fs.readFileSync(path.join(expected.knowledge, "papers/retained.md"), "utf8").includes("Retained Research bytes"),
    "An unavailable Research application must not delete existing papers.");
  if (!expected.installed.retrieval) {
    assert(!Object.keys(require.cache).some(file => file.startsWith(extension.extensionPath)
      && /(?:retrieval-worker|retrieval-model-environment|retrieval-model-download)\.js$/.test(file)),
    "Base activation/core search must not load optional worker/model modules.");
  }
  const commands = await vscode.commands.getCommands(true);
  for (const command of ["personalKnowledge.openActions", "personalKnowledge.openApplications", "personalKnowledge.hostStatus"])
    assert(commands.includes(command), `Missing core command: ${command}`);
  const chat = await vscode.commands.executeCommand("personalKnowledge.chatPluginStatus");
  assert.match(chat.active.digest, /^[a-f0-9]{64}$/, "Core Chat must retain its admitted bundled application.");
  const host = await vscode.commands.executeCommand("personalKnowledge.hostStatus");
  assert.equal(host.current.pid, process.pid);
  assert.equal(host.current.buildId, host.installed.buildId);
  fs.writeFileSync(expected.result, JSON.stringify({
    scenario: expected.scenario, activated: true, productionPackage: extension.extensionPath,
    retainedSelection: configuration.get("enabledApplications"), installed: expected.installed,
    coreLexicalSearch: true, coreSkillSnapshot: true, coreChat: true, buildId: host.current.buildId,
  }));
}
module.exports = { run };
