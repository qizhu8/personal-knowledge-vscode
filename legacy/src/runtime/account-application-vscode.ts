import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import * as vscode from "../ui/browser-vscode";
import { accountApplicationDirectory, assertAccountApplicationBinding, readAccountApplicationJson,
  assertPublicAccountApplicationSettings, writeAccountApplicationJson, type AccountApplicationBinding } from "./account-application-state";
import { accountApplicationConfigurationKeys } from "./account-application-protocol";
import { accountApplicationRequest, connectAccountApplication, reviewAccountApplicationUpgrade } from "./account-application-client";
import { reviewAccountApplicationPayload } from "./account-application-payload";
import { enrollExistingManagedWriterSession } from "./managed-writer-session";
import type { AccountBackendChild } from "./account-backend";
import { inspectAccountBackend } from "./account-backend";
import { manageAccountPortalExecution } from "./account-portal-management";
import { attachReviewedAccountCredentials } from "./account-credential-adapter";
import { readAccountClientRouting, reviewAccountClientRouting } from "./account-client-routing";

/** An explicit native adapter, not the application owner. Disconnect never terminates account work. */
export function registerAccountApplicationManagement(context: vscode.ExtensionContext, currentRoot: () => string): void {
  let attached: { child: AccountBackendChild; root: string; dispose(): void } | undefined;
  const assertTrusted = (root: string) => {
    if (!vscode.workspace.isTrusted || currentRoot() !== root)
      throw new Error("The reviewed trusted Knowledge Root changed; reconnect explicitly.");
  };
  context.subscriptions.push({ dispose: () => { attached?.dispose(); attached = undefined; } });
  context.subscriptions.push(vscode.commands.registerCommand("personalKnowledge.accountApplicationHost", async () => {
    try {
      if (process.platform !== "linux") throw new Error("The account application Host currently requires Linux managed-owner admission.");
      const root = currentRoot();
      assertTrusted(root);
      if (attached && attached.root !== root) { attached.dispose(); attached = undefined; }
      if (!path.isAbsolute(root) || fs.realpathSync(root) !== root) throw new Error("Configure an existing canonical Knowledge Root first.");
      const platform = path.join(os.homedir(), ".pkm-platform");
      fs.mkdirSync(platform, { recursive: true, mode: 0o700 });
      const directory = accountApplicationDirectory(path.join(platform, "applications"), root);
      const bindingPath = path.join(directory, "binding.json");
      let binding: AccountApplicationBinding | undefined;
      try { binding = readAccountApplicationJson(bindingPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (!binding) {
        const answer = await vscode.window.showWarningMessage("Start the account-owned Node application Host?",
          { modal: true, detail: "Opt-in, Linux only. Canonical Chat, workspace panel, Notes/Skills/Scripts, environment registration and reviewed Action authoring run in Node; this is not the full system-app migration. Chat gets a separate owner namespace; existing native Chats are not adopted. Public settings are copied once to account-private storage. The existing API key is supplied in memory through a reviewed SecretStorage adapter; never written as plaintext. Accepted work continues after VS Code closes. Native VS Code models/debugging and Action/environment execution are unavailable; execution targets require independent reviewed permissions. Existing managed-owner admission is required; no Root is created, adopted or taken over. Exact application bytes are reviewed before launch." },
          "Review and start account Host");
        if (answer !== "Review and start account Host") return;
        assertTrusted(root);
        const sessionId = enrollExistingManagedWriterSession(root);
        if (!sessionId) throw new Error("This Root has no existing managed-owner session. Review/enroll it through the managed ownership workflow first; no session was created.");
        const stat = fs.lstatSync(root, { bigint: true });
        binding = { schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`, sessionId,
          workspacePaths: (vscode.workspace.workspaceFolders || []).filter(folder => folder.uri.scheme === "file")
            .map(folder => fs.realpathSync(folder.uri.fsPath)), reviewedAt: new Date().toISOString() };
        assertAccountApplicationBinding(binding);
        const configuration = vscode.workspace.getConfiguration("personalKnowledge");
        const publicSettings = Object.fromEntries(accountApplicationConfigurationKeys.flatMap(key => {
          const value = configuration.get(key);
          return value === undefined ? [] : [[key, value]];
        }));
        assertPublicAccountApplicationSettings(publicSettings);
        if (publicSettings.apiChatProvider === "vscode")
          throw new Error("Configure an OpenAI-compatible or Azure model before starting this Node Host. Native VS Code models are not supported; no model was silently changed.");
        binding.payloadBuild = reviewAccountApplicationPayload(directory, context.extensionPath).build;
        writeAccountApplicationJson(path.join(directory, "configuration.json"), publicSettings);
        writeAccountApplicationJson(bindingPath, binding);
      }
      assertAccountApplicationBinding(binding);
      const selected = await vscode.window.showQuickPick([
        { label: "Open account-owned Chat", operation: "open" },
        { label: "Open account-owned workspace panel", operation: "panel" },
        { label: "Inspect account application Host", operation: "status" },
        { label: "Review and attach credential adapter", operation: "credentials" },
        { label: "Use the account Backend for normal VS Code clients after drain", operation: "clients" },
        { label: "Review this thin client's native model/editor/debug capabilities", operation: "native" },
        { label: "Manage reviewed execution targets and receiver authority", operation: "portal" },
        { label: "Review Python runtime for canonical Action authoring", operation: "python" },
        { label: "Review payload upgrade after a clean owner drain", operation: "upgrade" },
        { label: "Stop idle account application Host", operation: "close" },
      ], { title: "Account application Host (explicit partial migration)" });
      if (!selected) return;
      assertTrusted(root);
      if (selected.operation === "native") {
        if (!readAccountClientRouting(directory))
          throw new Error("Review account Backend client routing and reload this window before attaching native capabilities.");
        await vscode.commands.executeCommand("personalKnowledge.accountNativeCapabilities");
        return;
      }
      if (selected.operation === "clients") {
        if (readAccountClientRouting(directory)) {
          await vscode.window.showInformationMessage("This Root already selects the account Backend. Reload older windows to use their thin clients; no owner or work was restarted.");
          return;
        }
        if (await vscode.window.showWarningMessage("Use this account Backend for normal PKM clients?",
          { modal: true, detail: "Every registered native profile must independently drain first; a stopped process is not proof of completion. After reload, normal Chat and workspace panels use the same Node owner as browsers. Native extensions become presentation/SecretStorage adapters and do not start their legacy business runtimes. This explicitly reviews use of this account's SecretStorage adapter in trusted clients. Existing native Chats are not adopted. Only capabilities implemented by the account owner are available; missing features never fall back to a hidden native owner. This is not authorization for unrelated writers, remote execution or secret sharing." },
          "Review thin clients and drain this window") !== "Review thin clients and drain this window") return;
        assertTrusted(root);
        const drained = await vscode.commands.executeCommand("_personalKnowledge.confirmAccountClientDrain");
        if (drained !== "drained") {
          if (drained === "cancelled") return;
          throw new Error("This native profile did not provide domain-drain evidence. Account client routing was not changed.");
        }
        assertTrusted(root);
        reviewAccountClientRouting(directory);
        const answer = await vscode.window.showInformationMessage(
          "Account Backend selected for this Root's normal clients. Reload each window; accepted account work continues without replay.", "Reload this window");
        if (answer === "Reload this window") await vscode.commands.executeCommand("workbench.action.reloadWindow");
        return;
      }
      if (selected.operation === "upgrade") {
        if (await vscode.window.showWarningMessage("Review switching this drained account application's exact payload?",
          { modal: true, detail: "The old owner must have exited cleanly and completed its managed domain drain. Application code, assets and module dependencies are pinned. A loaded old launcher cannot approve changed bytes: reload first. No work is adopted, started or replayed by this review." },
          "Review drained payload switch") !== "Review drained payload switch") return;
        assertTrusted(root);
        const build = await reviewAccountApplicationUpgrade(directory, context.extensionPath);
        await vscode.window.showInformationMessage(`Reviewed application payload ${build.slice(0, 12)}. Open the account Host explicitly when ready; no work was replayed.`);
        return;
      }
      if (selected.operation !== "open" && selected.operation !== "panel") {
        const backend = await inspectAccountBackend();
        if (!backend?.roots.some(record => record.root === root && record.subsystem === "application-host" && record.state === "running")) {
          await vscode.window.showInformationMessage("No live account application Host is running. Use Open account-owned Chat to start the reviewed Host; this inspection did not start one.");
          return;
        }
      }
      const child = attached?.child.connected ? attached.child : await connectAccountApplication(directory, context.extensionPath);
      const report = (error: Error) => console.error("PKM_ACCOUNT_APPLICATION_CLIENT", error.message);
      child.on("error", report);
      try {
        let status = await accountApplicationRequest(child, "status");
        if (selected.operation === "credentials"
          || selected.operation === "open" && status.credentialPersistence === "reviewed-secret-storage-bridge" && !status.credentialBridgeAttached) {
          if (await vscode.window.showWarningMessage("Attach this window's SecretStorage adapter to the account Host?",
            { modal: true, detail: "The current API key is copied into Host memory only and remains usable after this window disconnects. Credential changes are persisted only through this explicit, trusted adapter. If it becomes unavailable, changes fail closed. No existing credential adapter is replaced. Root authorization and business execution stay in the Node Host." },
            "Attach reviewed adapter") !== "Attach reviewed adapter") return;
          assertTrusted(root);
          const adapter = await attachReviewedAccountCredentials(child, context.secrets, () => assertTrusted(root));
          attached = { child, root, dispose: () => {
            void adapter.dispose().catch(report).finally(() => { child.disconnect(); child.unref(); });
          } };
          status = await accountApplicationRequest(child, "status");
        }
        if (selected.operation === "portal") {
          assertTrusted(root);
          await manageAccountPortalExecution(child, () => assertTrusted(root));
        } else if (selected.operation === "python") {
          const input = await vscode.window.showInputBox({ prompt: "Existing absolute Python 3.10+ executable (no environment is created)" });
          if (!input) return;
          if (!path.isAbsolute(input)) throw new Error("Provide an existing absolute Python executable.");
          const program = path.resolve(input), sha256 = createHash("sha256").update(fs.readFileSync(program)).digest("hex");
          if (await vscode.window.showWarningMessage("Review this exact account-owned Action Python runtime?",
            { modal: true, detail: `${program}\nSHA256 ${sha256}\nRuns --version once, then canonical Action authoring/query APIs. This does not grant effect execution, tests, network or trust authority. Existing Python dependencies must already be installed.` },
            "Review exact Python runtime") !== "Review exact Python runtime") return;
          assertTrusted(root);
          if (createHash("sha256").update(fs.readFileSync(program)).digest("hex") !== sha256) throw new Error("Python changed during review.");
          await accountApplicationRequest(child, "system", { operation: "configure-python", arguments: { program, reviewed: true } });
          await vscode.window.showInformationMessage("Reviewed Python runtime configured. Action/Recipe/environment effects still require their independent exact reviews.");
        } else if (selected.operation === "close") {
          if (await vscode.window.showWarningMessage("Stop this idle account application Host?", { modal: true,
            detail: "Active or uncertain work refuses shutdown. Nothing is cancelled or replayed." }, "Stop idle Host") !== "Stop idle Host") return;
          assertTrusted(root);
          await accountApplicationRequest(child, "close");
          attached?.dispose(); attached = undefined;
        } else if (selected.operation === "open" || selected.operation === "panel") {
          const surface = selected.operation === "panel" ? "panel" : "chat";
          const action = await vscode.window.showInformationMessage(
            `Account-owned ${surface}: ${status.connection.origin}/pkm/${surface} — bookmark this local address. It stays available after VS Code closes while the account Host runs. The access token stays separate and changes on restart.`, 
            "Copy access token and open");
          if (action === "Copy access token and open") {
            await vscode.env.clipboard.writeText(status.connection.token);
            await vscode.env.openExternal(vscode.Uri.parse(`${status.connection.origin}/pkm/${surface}`));
          }
        } else {
          await vscode.window.showInformationMessage(`Account Node Host process ${status.pid}; ${status.busy ? "busy" : "idle"}. Full business-host cutover: not available. Credential persistence: ${status.credentialPersistence}.`);
        }
      } finally {
        if (attached?.child !== child) { child.disconnect(); child.unref(); }
      }
    } catch (error) {
      await vscode.window.showErrorMessage(error instanceof Error ? error.message : "Account application Host failed.");
    }
  }));
}
