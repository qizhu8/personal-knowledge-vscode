import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, readFile, readdir, chmod, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function observeInstalledPluginApi(installed, requireInstalled) {
  const Module = requireInstalled("node:module"), load = Module._load;
  let api;
  Module._load = function (name, parent, ...args) {
    const value = load.call(this, name, parent, ...args);
    if (name === "vscode" && parent?.filename === join(installed, "dist/chat/chat-plugin-vscode.js")) api = value;
    return value;
  };
  return { restore: () => { Module._load = load; }, get api() {
    assert(api, "The actual installed plugin module must load its extension-scoped VS Code API.");
    return api;
  } };
}

export async function runInstalledChatPlugin({ base, installed, library, vscode }) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const status = () => vscode.commands.executeCommand("personalKnowledge.chatPluginStatus");
  const chats = async () => {
    const root = join(library, ".pkm/state/api-chats");
    const records = await Promise.all((await readdir(root, { recursive: true })).filter(name => name.endsWith(".json"))
      .map(async name => JSON.parse(await readFile(join(root, name), "utf8"))));
    return records.map(chat => ({ id: chat.id, permission: chat.permissionMode, messages: chat.messages })).sort((a, b) => a.id.localeCompare(b.id));
  };
  const before = await status(), original = await chats(), hostPid = process.pid;
  assert.equal(before.activeAttempts, 0);
  assert.equal(before.processes.length, 0);
  const configuration = vscode.workspace.getConfiguration("personalKnowledge");
  assert.equal(configuration.get("apiChatPluginDevelopment", false), false, "Bundled Chat must load without development mode.");
  await configuration.update("apiChatPluginDevelopment", true, vscode.ConfigurationTarget.Global);
  const candidate = join(base, "chat-plugin-candidate");
  await cp(join(installed, "dist/chat-plugin"), candidate, { recursive: true });
  await chmod(candidate, 0o700); await chmod(join(candidate, "ui"), 0o700);
  const manifest = JSON.parse(await readFile(join(candidate, "manifest.json"), "utf8"));
  manifest.version = "1.0.1";
  await writeFile(join(candidate, "ui/api-chat.js"), await readFile(join(candidate, "ui/api-chat.js"), "utf8")
    + '\ndocument.documentElement.dataset.pkmPluginVersion = "fixture-1.0.1";\n');
  await writeFile(join(candidate, "engine.cjs"), await readFile(join(candidate, "engine.cjs"), "utf8")
    + '\nmodule.exports = { ...module.exports, installedFixtureGeneration: "1.0.1" };\n');
  for (const name of Object.keys(manifest.files)) {
    await chmod(join(candidate, name), 0o600);
    manifest.files[name] = createHash("sha256").update(await readFile(join(candidate, name))).digest("hex");
  }
  await writeFile(join(candidate, "manifest.json"), JSON.stringify(manifest), { mode: 0o600 });
  await chmod(join(candidate, "manifest.json"), 0o600);
  const states = [];
  const observe = async (stage, selection) => {
    states.push({ stage, selection, hostPid: process.pid });
    await writeFile(join(base, "chat-plugin-step.json"), JSON.stringify({ stage }));
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      let ack;
      try { ack = JSON.parse(await readFile(join(base, "chat-plugin-browser.json"), "utf8")); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (ack?.stage === stage) break;
      await wait(50);
    }
    assert.equal(JSON.parse(await readFile(join(base, "chat-plugin-browser.json"), "utf8")).stage, stage);
    assert.equal(process.pid, hostPid, "Compatible updates must not restart the installed extension host.");
    assert.deepEqual(await chats(), original, "Switching must preserve Chat IDs, permissions and exact messages.");
  };
  const open = vscode.window.showOpenDialog, warning = vscode.window.showWarningMessage;
  try {
    // Only deterministic fixture-owned plugin dialogs are answered; real tool approval stays untouched.
    vscode.window.showOpenDialog = async () => [vscode.Uri.file(await realpath(candidate))];
    vscode.window.showWarningMessage = async message => {
      assert(/^(Run this development Chat plugin|Activate Chat plugin|Roll back Chat plugin)/.test(message));
      return message.startsWith("Run") ? "Trust and stage" : "Activate";
    };
    const staged = await vscode.commands.executeCommand("personalKnowledge.stageChatPlugin");
    assert.equal(staged.active.digest, before.active.digest);
    await observe("staged", staged);
    const active = await vscode.commands.executeCommand("personalKnowledge.activateChatPlugin");
    assert.equal(active.active.digest, staged.staged.digest);
    await observe("activated", active);
    const rolledBack = await vscode.commands.executeCommand("personalKnowledge.rollbackChatPlugin");
    assert.equal(rolledBack.active.digest, before.active.digest);
    await observe("rolled-back", rolledBack);
    await vscode.commands.executeCommand("personalKnowledge.stageChatPlugin");
    const selected = await vscode.commands.executeCommand("personalKnowledge.activateChatPlugin");
    await observe("ready", selected);
    await writeFile(join(base, "chat-plugin-evidence.json"), JSON.stringify({ states, selected: selected.active, hostPid,
      actualInstalledCommands: true, deterministicFixtureDialogs: true, sameWindow: true, sameHost: true, unchangedChatData: true }));
  } finally {
    vscode.window.showOpenDialog = open; vscode.window.showWarningMessage = warning;
  }
}
