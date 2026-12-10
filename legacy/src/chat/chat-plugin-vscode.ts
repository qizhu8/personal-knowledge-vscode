import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { createHash } from "crypto";
import { configureChatToolLoopFactory, configureChatPluginAttemptScope } from "./api-chat-client";
import { ChatPluginHost } from "./chat-plugin-host";
import { ChatToolLoopGuard } from "./api-chat-client";
import { configureChatContextFactory, ChatContextPlanner } from "./chat-context";
import { createPluginContextPlanner } from "./chat-plugin-context-host";
import { configureChatEngineProjection, SummaryProjector, summaryDescriptors, ChatConvergence } from "./chat-engine-projection";
import { configureChatPluginUi, refreshChatPluginUi } from "./chat-plugin-ui";

let host: ChatPluginHost | undefined;

export async function refreshDevelopmentChatPlugin(context: vscode.ExtensionContext): Promise<void> {
  if (![vscode.ExtensionMode.Development, vscode.ExtensionMode.Test].includes(context.extensionMode) || !process.env.PKM_BROWSER_DEVELOPMENT_NONCE || !host)
    throw new Error("Chat development refresh requires the isolated source development host.");
  const staged = await host.stage(path.join(context.extensionPath, "dist", "chat-plugin"));
  if (!staged.staged) throw new Error("Chat development staging did not produce a verified candidate.");
  await host.activate(staged.revision, staged.staged.digest, "drained");
  refreshChatPluginUi();
}

export function registerChatPluginRuntime(context: vscode.ExtensionContext, trace: (message: string) => void): void {
  if (host) throw new Error("Chat plugin host is already registered.");
  const namespace = createHash("sha256").update(
    (vscode.workspace.workspaceFolders || []).map(folder => folder.uri.toString()).join("|")).digest("hex").slice(0, 16);
  const build: unknown = JSON.parse(fs.readFileSync(path.join(context.extensionPath, "dist", "build-info.json"), "utf8"));
  if (!build || typeof build !== "object" || !("schema" in build) || build.schema !== "pkm.extension-build/v1"
    || !("files" in build) || !build.files || typeof build.files !== "object"
    || Object.values(build.files).some(value => typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    || !("buildId" in build) || build.buildId !== createHash("sha256").update(JSON.stringify(build.files)).digest("hex"))
    throw new Error("Bundled Chat requires a verified extension build inventory.");
  const plugin = new ChatPluginHost({
    bundledRoot: path.join(context.extensionPath, "dist", "chat-plugin"),
    bundledFiles: Object.fromEntries(Object.entries(build.files)),
    storage: path.join(context.globalStorageUri.fsPath, "chat-plugins", namespace),
    worker: path.join(context.extensionPath, "dist", "chat", "chat-plugin-worker.js"),
    isTrusted: () => vscode.workspace.isTrusted,
    trace: (event, facts) => trace(`PKM Chat plugin ${event}: ${JSON.stringify(facts)}`),
  });
  host = plugin;
  configureChatToolLoopFactory(request => plugin.hasCurrentAttempt() ? plugin.createLoop(request) : new ChatToolLoopGuard(request));
  configureChatPluginAttemptScope((work, owner) => plugin.runAttempt(work, owner));
  configureChatContextFactory((messages, automatic, schema, signal) => plugin.hasCurrentAttempt()
    ? createPluginContextPlanner(plugin, messages, automatic, schema, signal) : new ChatContextPlanner(messages, automatic, schema));
  configureChatEngineProjection(async (evidence, maxBytes, signal, owner) => {
    if (plugin.hasCurrentAttempt()) return plugin.projectSummary(evidence, maxBytes, signal, owner);
    const projector = new SummaryProjector(maxBytes);
    for (const item of summaryDescriptors(evidence)) projector.add(item);
    return projector.finish();
  }, (initial, signal) => plugin.hasCurrentAttempt() ? plugin.createConvergence(initial, signal) : new ChatConvergence(initial));
  configureChatPluginUi(() => plugin.uiRoot());
  const showStatus = () => {
    const status = plugin.snapshot();
    trace(`PKM Chat plugin status: ${JSON.stringify(status)}`);
    void vscode.window.showInformationMessage(`Chat plugin ${status.active.version} (${status.active.digest.slice(0, 12)}); ` +
      `${status.activeAttempts} active attempt(s), ${status.processes.length} engine process(es), ` +
      `${status.processes.reduce((sum, item) => sum + item.activeRequests, 0)} pinned inference request(s). ` +
      `Engine/UI coverage only; running-task migration is not implemented. See the PKM log for details.`);
    return status;
  };
  const activate = async (rollback = false) => {
    const before = plugin.snapshot(), candidate = rollback ? before.previous : before.staged;
    if (!candidate) throw new Error(rollback ? "No previous Chat plugin to roll back to." : "Stage a verified Chat plugin first.");
    const approved = await vscode.window.showWarningMessage(
      `${rollback ? "Roll back" : "Activate"} Chat plugin ${candidate.version}?`, { modal: true,
        detail: `Digest: ${candidate.digest}\nActivation requires drained plugin attempts and resources. Active work blocks switching; nothing will be cancelled or replayed. This updates engine/UI only, not the complete Chat runtime. Running-task migration is not implemented. Data, permissions and tool history are not rolled back.` }, "Activate");
    if (approved !== "Activate") return;
    const status = await plugin.activate(before.revision, candidate.digest, "drained");
    refreshChatPluginUi();
    return status;
  };
  const command = (name: string, work: () => unknown | Promise<unknown>) =>
    vscode.commands.registerCommand(name, async () => {
      try {
        if (name !== "personalKnowledge.chatPluginStatus" && !vscode.workspace.getConfiguration("personalKnowledge").get<boolean>("apiChatPluginDevelopment", false))
          throw new Error("Enable PKM Chat plugin development before staging or switching external bundles.");
        return await work();
      }
      catch (error) {
        trace(`PKM Chat plugin command failed: ${error instanceof Error ? error.message : String(error)}`);
        void vscode.window.showErrorMessage(error instanceof Error ? error.message : "Chat plugin command failed.");
        throw error;
      }
    });
  context.subscriptions.push(
    command("personalKnowledge.chatPluginStatus", showStatus),
    command("personalKnowledge.stageChatPlugin", async () => {
      if (!vscode.workspace.isTrusted) throw new Error("A trusted workspace is required to stage a Chat plugin.");
      const selected = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
        title: "Select a built PKM Chat plugin directory" });
      if (!selected?.[0]) return;
      if (selected[0].scheme !== "file") throw new Error("Select a local-to-extension-host plugin directory.");
      const approved = await vscode.window.showWarningMessage("Run this development Chat plugin?", { modal: true,
        detail: "Only load code you trust. A separate process is fault isolation, NOT an OS security sandbox. Plugin code runs as your OS user. A manifest never grants new tool permissions. Staging runs its ABI readiness check." }, "Trust and stage");
      if (approved !== "Trust and stage") return;
      const status = await plugin.stage(selected[0].fsPath);
      if (!status.staged) throw new Error("Chat plugin staging did not produce a candidate.");
      void vscode.window.showInformationMessage(`Chat plugin ${status.staged.version} staged. Use Activate Staged Plugin to select it.`);
      return status;
    }),
    command("personalKnowledge.activateChatPlugin", () => activate()),
    command("personalKnowledge.rollbackChatPlugin", () => activate(true)),
    { dispose() {
      configureChatToolLoopFactory(undefined); configureChatPluginAttemptScope(undefined); configureChatContextFactory(undefined);
      configureChatEngineProjection(undefined, undefined); configureChatPluginUi(undefined); host = undefined;
      void plugin.dispose().catch(error => trace(`PKM Chat plugin drain failed: ${error instanceof Error ? error.message : String(error)}`));
    } },
  );
}
