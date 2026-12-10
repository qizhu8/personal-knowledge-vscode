import * as fs from "fs";
import * as path from "path";
import * as vscode from "../ui/browser-vscode";
import { FeaturePluginHost } from "./host";
import { inspectPlugin, PluginStore } from "./registry";
import { type PluginSelection } from "./contracts";
import { localizedText } from "../ui/localization";

export interface ExternalPluginItem {
  id: string;
  title: string;
  description: string;
  version: string;
  digest: string;
  enabled: boolean;
  active: boolean;
  pending: boolean;
  previous: boolean;
  error?: string;
  commands: Array<{ id: string; title: string }>;
  installed: boolean;
}
export interface PluginCenterController {
  snapshot(): { revision: string; items: ExternalPluginItem[]; error?: string };
  action(type: string, id: string | undefined, revision: string, command?: string, enabled?: boolean): Promise<void>;
  subscribe(listener: () => void): { dispose(): void };
  readonly isBusy: boolean;
  dispose(): Promise<void>;
  drain(): Promise<void>;
}
export function initializeFeaturePlugins(context: vscode.ExtensionContext,
  admission?: { observe<T>(work: () => Promise<T>): Promise<T> }): PluginCenterController {
  const text = (key: string) => localizedText(context.extensionPath, `applications.plugins.${key}`);
  const store = new PluginStore(path.join(context.globalStorageUri.fsPath, "feature-plugins"));
  const log = vscode.window.createOutputChannel("PKM Plugins");
  const report = (id: string, error: Error) => {
    log.appendLine(`[${id}] ${error.message}`);
    void vscode.window.showErrorMessage(`PKM plugin ${id}: ${error.message}`);
  };
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  const views = new Set<vscode.WebviewPanel>();
  const host = new FeaturePluginHost({
    store, worker: path.join(__dirname, "worker.js"), isTrusted: () => vscode.workspace.isTrusted,
    report, onBusyChange: notify,
    async showMessage(selection, message) { await vscode.window.showInformationMessage(`${selection.manifest.name}: ${message}`); },
    async openView(selection, title, content) {
      const panel = vscode.window.createWebviewPanel(`pkm.plugin.${selection.manifest.id}`, `${selection.manifest.name}: ${title}`,
        vscode.ViewColumn.Active, { enableScripts: false, localResourceRoots: [] });
      views.add(panel); panel.onDidDispose(() => views.delete(panel));
      const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
      }[character]!));
      panel.webview.html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';"></head>
<body><h1>${escape(title)}</h1><pre>${escape(content)}</pre></body></html>`;
    },
  });
  const assertTrusted = () => { if (!vscode.workspace.isTrusted) throw new Error(text("trustRequired")); };
  const run = async (id: string, command: string) => {
    try { await (admission ? admission.observe(() => host.invoke(id, command)) : host.invoke(id, command)); }
    catch (error) { report(id, error instanceof Error ? error : new Error(String(error))); throw error; }
    finally { notify(); }
  };
  const command = (name: string, handler: () => Promise<unknown>) => vscode.commands.registerCommand(name, async () => {
    try { return await handler(); }
    catch (error) { report("host", error instanceof Error ? error : new Error(String(error))); throw error; }
  });
  const controller: PluginCenterController = {
    get isBusy() { return host.isBusy; },
    snapshot() {
      let state;
      try { state = store.snapshot(); }
      catch (error) {
        return { revision: "unavailable", items: [], error: error instanceof Error ? error.message : String(error) };
      }
      const items = state.registry.plugins.map(record => {
        let selected: PluginSelection | undefined;
        let error = host.errors.get(record.id);
        try { selected = store.selection(record.id, record.digest); }
        catch (failure) { error = failure instanceof Error ? failure.message : String(failure); }
        const active = host.active.get(record.id);
        return {
          id: record.id, title: selected?.manifest.name || record.id, description: selected?.manifest.description || error || "",
          version: selected?.manifest.version || "?", digest: record.digest, enabled: record.enabled,
          active: !!active, pending: record.enabled !== !!active || !!active && record.digest !== active.digest,
          previous: !!record.previous, installed: true, commands: active?.manifest.contributes.commands || [], ...(error ? { error } : {}),
        };
      });
      for (const [id, active] of host.active) {
        if (!items.some(item => item.id === id)) items.push({
          id, title: active.manifest.name, description: active.manifest.description, version: active.manifest.version,
          digest: active.digest, enabled: false, active: true, pending: true, previous: false,
          commands: active.manifest.contributes.commands, installed: false,
        });
      }
      return { revision: state.revision, items };
    },
    async action(type, id, revision, commandId, enabled) {
      assertTrusted();
      if (store.snapshot().revision !== revision) throw new Error(text("stale"));
      if (type === "plugin.create") {
        const target = await vscode.window.showSaveDialog({ title: text("create"), saveLabel: text("create") });
        if (!target) return;
        if (target.scheme !== "file") throw new Error(text("localOnly"));
        assertTrusted();
        const sdk: { init(directory: string): string } = require("../plugin-sdk/bin/pkm-plugin.cjs");
        const directory = sdk.init(target.fsPath);
        await vscode.window.showInformationMessage(`${text("create")}: ${directory}`);
      } else if (type === "plugin.install" || type === "plugin.update") {
        const selected = await vscode.window.showOpenDialog({
          canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title: text("chooseDirectory"),
        });
        if (!selected?.[0]) return;
        if (selected[0].scheme !== "file") throw new Error(text("localOnly"));
        const candidate = inspectPlugin(selected[0].fsPath);
        if (type === "plugin.update" && candidate.manifest.id !== id) throw new Error(text("identityMismatch"));
        const approved = await vscode.window.showWarningMessage(text("trustTitle"), {
          modal: true, detail: `${candidate.manifest.name} ${candidate.manifest.version}\n${candidate.manifest.id}\nSHA-256: ${candidate.digest}\n\n${text("trustDetail")}`,
        }, text("trustInstall"));
        if (approved !== text("trustInstall")) return;
        assertTrusted();
        await store.install(candidate, revision);
      } else if (type === "plugin.toggle" && id && typeof enabled === "boolean") {
        if (enabled) {
          const record = store.snapshot().registry.plugins.find(item => item.id === id);
          if (!record) throw new Error(text("notInstalled"));
          const selected = store.selection(id, record.digest);
          const approved = await vscode.window.showWarningMessage(text("trustTitle"), { modal: true,
            detail: `${selected.manifest.name} ${selected.manifest.version}\nSHA-256: ${selected.digest}\n\n${text("trustDetail")}`,
          }, text("trustEnable"));
          if (approved !== text("trustEnable")) return;
          assertTrusted();
        }
        await store.toggle(id, enabled, revision);
      } else if (type === "plugin.remove" && id) {
        const approved = await vscode.window.showWarningMessage(text("removeTitle"), { modal: true, detail: `${id}\n${text("removeDetail")}` }, text("remove"));
        if (approved !== text("remove")) return;
        assertTrusted(); await store.remove(id, revision);
      } else if (type === "plugin.rollback" && id) {
        const record = store.snapshot().registry.plugins.find(item => item.id === id);
        if (!record?.previous) throw new Error(text("invalidRequest"));
        const previous = store.selection(id, record.previous);
        const approved = await vscode.window.showWarningMessage(text("rollbackTitle"), { modal: true,
          detail: `${previous.manifest.name} ${previous.manifest.version}\nSHA-256: ${previous.digest}\n\n${text("removeDetail")}`,
        }, text("rollback"));
        if (approved !== text("rollback")) return;
        assertTrusted(); await store.rollback(id, revision);
      } else if (type === "plugin.run" && id && commandId) {
        await run(id, commandId);
      } else throw new Error(text("invalidRequest"));
      notify();
    },
    subscribe(listener) { listeners.add(listener); return { dispose() { listeners.delete(listener); } }; },
    async drain() {
      await host.drain();
      await controller.dispose();
    },
    async dispose() {
      fs.unwatchFile(path.join(store.root, "registry.json"), notify);
      listeners.clear(); for (const panel of views) panel.dispose(); views.clear();
      await host.dispose();
    },
  };
  for (const [id, selection] of host.active) {
    const registrations: vscode.Disposable[] = [];
    try {
      for (const contribution of selection.manifest.contributes.commands) registrations.push(
        vscode.commands.registerCommand(`pkm.plugin.${id}.${contribution.id}`, () => run(id, contribution.id)),
      );
      context.subscriptions.push(...registrations);
    } catch (error) {
      for (const registration of registrations) registration.dispose();
      const failure = error instanceof Error ? error : new Error(String(error));
      host.errors.set(id, failure.message); report(id, failure);
    }
  }
  context.subscriptions.push(log,
    command("personalKnowledge.createPlugin", () => controller.action("plugin.create", undefined, store.snapshot().revision)),
    command("personalKnowledge.installPlugin", () => controller.action("plugin.install", undefined, store.snapshot().revision)),
    command("personalKnowledge.runPluginCommand", async () => {
      const choices = [...host.active].flatMap(([id, selection]) => selection.manifest.contributes.commands.map(command => ({
        label: command.title, description: selection.manifest.name, detail: id, pluginId: id, commandId: command.id,
      })));
      const chosen = await vscode.window.showQuickPick(choices, { title: text("run") });
      if (chosen) await run(chosen.pluginId, chosen.commandId);
    }),
    { dispose() {
      void controller.dispose().catch(error => report("host", error instanceof Error ? error : new Error(String(error))));
    } },
  );
  fs.watchFile(path.join(store.root, "registry.json"), { persistent: false, interval: 1500 }, notify);
  return controller;
}
