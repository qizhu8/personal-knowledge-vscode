import * as vscode from "vscode";
import { randomUUID } from "node:crypto";

export interface CaffeinateChat {
  id: string;
  label: string;
  working: boolean;
  parentId?: string;
}

export function registerCaffeinateCommand(context: vscode.ExtensionContext, report: (message: string) => void): void {
  context.subscriptions.push(vscode.commands.registerCommand("personalKnowledge.caffeinate", async () => {
    try {
      const configure = "personalKnowledge.caffeinate.configure";
      if (!(await vscode.commands.getCommands(true)).includes(configure)) {
        const choice = await vscode.window.showInformationMessage(
          "Caffeinate needs the local PKM companion, including with Remote SSH. Install the bundled UI extension?",
          "Install local companion");
        if (choice !== "Install local companion") return;
        await vscode.commands.executeCommand("workbench.extensions.installExtension",
          vscode.Uri.joinPath(context.extensionUri, "dist", "pkm-caffeinate.vsix"));
      }
      await vscode.commands.executeCommand(configure);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      report(`PKM Caffeinate configuration failed: ${message}`);
      await vscode.window.showErrorMessage(`PKM Caffeinate: ${message}. Check that the companion is installed locally, not on the remote host.`);
      throw error;
    }
  }));
}

export function registerChatCaffeinate(context: vscode.ExtensionContext, chat: {
  caffeinateChats(): CaffeinateChat[];
  onDidChangeRecords: vscode.Event<void>;
}, report: (message: string) => void): void {
  const command = "personalKnowledge.caffeinate.accept";
  const sourceId = randomUUID();
  let sequence = 0, disposed = false, sending = false, pending = false, debounce: ReturnType<typeof setTimeout> | undefined;
  let lastError = "";
  const publish = async () => {
    if (disposed) return;
    if (sending) { pending = true; return; }
    sending = true;
    try {
      if (!(await vscode.commands.getCommands(true)).includes(command)) return;
      const snapshot = { schema: "pkm.caffeinate/v1", sourceId, sequence: sequence++, chats: chat.caffeinateChats() };
      const ack = await vscode.commands.executeCommand<{ schema?: string; sourceId?: string; sequence?: number; local?: boolean }>(command, snapshot);
      if (ack?.schema !== "pkm.caffeinate.ack/v1" || ack.sourceId !== sourceId || ack.sequence !== snapshot.sequence || ack.local !== true) {
        throw new Error("The local PKM Caffeinate companion did not acknowledge the current snapshot.");
      }
      lastError = "";
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (lastError !== message) report(`PKM Caffeinate state delivery failed: ${message}`);
      lastError = message;
    } finally {
      sending = false;
      if (pending) { pending = false; schedule(); }
    }
  };
  const schedule = () => {
    if (disposed || debounce) return;
    debounce = setTimeout(() => { debounce = undefined; void publish(); }, 250);
  };
  const timer = setInterval(() => { void publish(); }, 10_000); timer.unref();
  context.subscriptions.push(chat.onDidChangeRecords(schedule), { dispose() {
    disposed = true; clearInterval(timer); if (debounce) clearTimeout(debounce);
  } });
  void publish();
}
