import * as vscode from "../ui/browser-vscode";
import { inspectAccountBackend, reconcileAccountBackendLaunch, stopAccountBackend, type AccountBackendRoot } from "./account-backend";

export function registerAccountBackendManagement(context: vscode.ExtensionContext): void {
  const assertTrusted = () => {
    if (!vscode.workspace.isTrusted) throw new Error("Trust this workspace before managing the account Backend.");
  };
  context.subscriptions.push(vscode.commands.registerCommand("personalKnowledge.accountBackend", async () => {
    try {
      assertTrusted();
      const current = await inspectAccountBackend();
      if (!current) {
        await vscode.window.showInformationMessage("No account Backend is running. Inspection did not start one.");
        return;
      }
      const choices: Array<vscode.QuickPickItem & { record?: AccountBackendRoot; stop?: boolean }> = current.roots.map(record => ({
        label: `${record.subsystem}: ${record.state}`,
        description: record.root,
        detail: `${record.pid ? `Process ${record.pid}. ` : "No observed process identity. "}${
          record.state === "action-required" ? "Review process exit only; business effects remain unknown." : "Launch receipt, not a business completion certificate."}`,
        record,
      }));
      if (current.roots.every(record => record.state === "stopped")) choices.push({
        label: "Stop idle account Backend", description: "Explicit idle stop; clients may reconnect on the next launch.", stop: true,
      });
      if (!choices.length) choices.push({ label: "No Root launches recorded", detail: "No services were started by inspection." });
      const selected = await vscode.window.showQuickPick(choices, {
        title: `Account Backend ${current.id} / process ${current.pid}`, matchOnDescription: true,
      });
      if (!selected) return;
      if (selected.stop) {
        if (await vscode.window.showWarningMessage("Stop the idle account Backend?", { modal: true },
          "Stop idle Backend") !== "Stop idle Backend") return;
        assertTrusted();
        if (!await stopAccountBackend(current)) throw new Error("Account Backend is unavailable; stop was not acknowledged.");
        await vscode.window.showInformationMessage("Idle account Backend stopped. No Root work was replayed.");
        return;
      }
      const record = selected.record;
      if (record?.state !== "action-required") return;
      const reason = await vscode.window.showInputBox({
        title: "Review an unobserved account Backend launch",
        prompt: "Describe your review. Only a verified dead process can be acknowledged; domain custody and uncertain effects are not resolved.",
        validateInput: value => !value.trim() || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)
          ? "Provide a nonempty single-line review reason, at most 1,024 characters. Do not include secrets." : undefined,
      });
      if (reason === undefined) return;
      if (await vscode.window.showWarningMessage("Acknowledge this launch's process exit without inferring its business outcome?",
        { modal: true, detail: `${record.root}\n${record.subsystem} / ${record.requestId}\nNo process will be killed, adopted or replayed.` },
        "Acknowledge process exit") !== "Acknowledge process exit") return;
      assertTrusted();
      const result = await reconcileAccountBackendLaunch({
        backendId: current.id, backendPid: current.pid, root: record.root,
        subsystem: record.subsystem, requestId: record.requestId, reason,
      });
      if (!result) throw new Error("Account Backend is unavailable; process-exit review was not acknowledged.");
      await vscode.window.showInformationMessage("Process exit acknowledged. Domain recovery remains authoritative; no business success or replay was inferred.");
    } catch (error) {
      console.error("PKM account Backend management:", error);
      await vscode.window.showErrorMessage(error instanceof Error ? error.message : "Account Backend management failed.");
    }
  }));
}
