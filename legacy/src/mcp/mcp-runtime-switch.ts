import * as vscode from "vscode";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { createNextMcpOwnerBroker } from "../runtime/next-mcp-owner-broker";
import { createMcpClientPool } from "../runtime/mcp-client-pool";
import { createLegacyMcpProviderOwner } from "../runtime/legacy-mcp-provider-owner";
import { createNextMcpBrokerProvider } from "../runtime/next-mcp-broker-provider";
import { pinMcpRuntimeTarget, readMcpRuntimeTarget, type McpRuntimeSelection } from "./mcp-runtime-target";
import type { ManagedChatMcpLaunch } from "../chat/api-chat-mcp";

type Launch = { command: string; args: string[]; env?: Record<string, string>; cwd: string; version: string };
type Definition = {
  label: string; command: string; args: string[]; env: Record<string, string | number | null>;
  version?: string; cwd?: unknown;
};
const selectionKey = "pkm.mcpRuntimeSelection.v1";
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function versionResult(response: unknown): Record<string, unknown> {
  if (!record(response) || response.isError) throw new Error("MCP check_version failed.");
  let raw: unknown = response.structuredContent;
  if (raw === undefined && Array.isArray(response.content)) {
    const parts = response.content;
    if (parts.some(part => !record(part) || part.type !== "text" || typeof part.text !== "string"))
      throw new Error("Invalid MCP version content.");
    raw = JSON.parse(parts.map(part => part.text).join(""));
  }
  if (!record(raw)) throw new Error("MCP check_version returned no runtime identity.");
  return raw;
}

/** Replaces one owned native MCP transport, never an application's storage owner. */
export function createMcpRuntimeSwitch<T extends Definition>(context: vscode.ExtensionContext, options: {
  root(): string;
  assertCurrent(): void;
  legacyLaunch(): Launch;
  cwd: unknown;
  createDefinition(label: string, command: string, args: string[], env: Record<string, string>, version: string): T;
}) {
  const changed = new vscode.EventEmitter<void>();
  const supervisor = path.join(context.extensionPath, "resources/next_mcp_subreaper.py");
  const supervisorHash = hash(readFileSync(supervisor));
  let selection = context.globalState.get<McpRuntimeSelection>(selectionKey);
  let owner: Awaited<ReturnType<typeof createLegacyMcpProviderOwner>> | undefined;
  let initializing: Promise<void> | undefined;
  let route: ReturnType<typeof createNextMcpBrokerProvider<T>> | undefined;
  let switching = false, disposed = false, disposing = false;
  let closeTask: Promise<void> | undefined;
  let verifiedInstance: string | undefined;
  const current = () => {
    if (disposed || !vscode.workspace.isTrusted) throw new Error("Trusted MCP host is unavailable.");
    options.assertCurrent();
  };
  const clientFactory = (target: McpRuntimeSelection | undefined) => async () => {
    current();
    const root = options.root(), selected = target && readMcpRuntimeTarget(target, root);
    const rootIdentity = lstatSync(root);
    const launch = selected ? {
      command: selected.command.path, args: [selected.entry.path, ...selected.args],
      env: { ELECTRON_RUN_AS_NODE: "1" }, cwd: selected.cwd,
    } : options.legacyLaunch();
    const python = options.legacyLaunch().command;
    let verified = !selected;
    return createNextMcpOwnerBroker({
      verifyOnInitialize: true,
      drainOnDisconnect: true,
      assertCurrent() {
        current();
        const now = lstatSync(root);
        if (options.root() !== root || now.dev !== rootIdentity.dev || now.ino !== rootIdentity.ino || !lstatSync(supervisor).isFile()
          || hash(readFileSync(supervisor)) !== supervisorHash)
          throw new Error("The owned MCP launch changed.");
        if (target) readMcpRuntimeTarget(target, root);
      },
      launch: () => ({ command: python, args: ["-B", supervisor, launch.command, ...launch.args],
        cwd: launch.cwd, env: launch.env || {} }),
      admitRequest(message) {
        return verified || ["initialize", "tools/list", "ping"].includes(String(message.method))
          || message.method === "tools/call" && record(message.params)
            && ["check_version", "mcp_lifecycle_status", "mcp_lifecycle_quiesce"].includes(String(message.params.name));
      },
      verifyVersion(response) {
        const raw = versionResult(response);
        if (selected && (raw.version !== selected.expectedVersion
          || !record(raw.runtime) || raw.runtime.runtimeBuild !== selected.runtimeBuild))
          throw new Error("The connected MCP does not match the selected v5 version/build. Business operations remain blocked.");
        verified = true;
      },
      async verifyOwnedDescendantsExited(child) {
        if (child.exitCode !== 0 || child.signalCode !== null || hash(readFileSync(supervisor)) !== supervisorHash)
          throw new Error("The supervised MCP process tree did not exit cleanly.");
      },
    });
  };
  const factory = (target: McpRuntimeSelection | undefined) => async () => {
    current();
    const root = options.root(), identity = lstatSync(root);
    const createClient = clientFactory(target);
    return createMcpClientPool(async () => {
      current();
      const now = lstatSync(root);
      if (options.root() !== root || now.dev !== identity.dev || now.ino !== identity.ino)
        throw new Error("The selected MCP pool belongs to another Knowledge Root.");
      return createClient();
    });
  };
  function bindRoute() {
    if (!owner) throw new Error("MCP runtime owner is unavailable.");
    route?.dispose();
    const instance = owner.status().id;
    route = createNextMcpBrokerProvider({
      executable: process.execPath, bridge: path.join(context.extensionPath, "dist/runtime/next-mcp-stdio-bridge.js"),
      cwd: options.cwd,
      payloadVersion: hash(instance), assertCurrent: current,
      environment: () => {
        if (!owner) throw new Error("MCP runtime owner is unavailable.");
        return owner.definitionEnvironment(instance);
      },
      createDefinition: options.createDefinition,
    });
  }
  async function ready() {
    current();
    if (owner) return;
    return initializing ??= (async () => {
      const created = await createLegacyMcpProviderOwner(factory(selection));
      if (disposed) { created.dispose(); throw new Error("MCP runtime host closed during startup."); }
      owner = created;
      try { bindRoute(); }
      catch (error) { owner = undefined; created.dispose(); throw error; }
    })().catch(error => { initializing = undefined; throw error; });
  }
  const status = () => ({
    selected: selection ? "v5" : "legacy", transport: owner?.status() ?? null,
    switching, connectionVerified: owner !== undefined && owner.status().id === verifiedInstance,
    scope: "this native MCP connection only; not root migration, PKM Chat or other clients",
  });
  async function verify(startSelected = false) {
    await ready();
    const instance = owner!.status().id;
    const deadline = Date.now() + 30_000;
    while (!owner!.status().connection?.initialized) {
      current();
      if (owner!.status().id !== instance || owner!.status().state !== "accepting")
        throw new Error("The selected MCP transport changed or failed before initialization.");
      if (Date.now() >= deadline) throw new Error("Native MCP initialization timed out. Start the server and explicitly verify it; no business request was replayed.");
      if (startSelected && !owner!.status().connection) {
        // Native provider discovery is asynchronous; Start is idempotent and
        // can initially find no registered definition after a window reload.
        await vscode.commands.executeCommand("workbench.mcp.startServer", "uone.personal-knowledge/pkm");
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const response = await owner!.checkVersion(instance, AbortSignal.timeout(10_000));
    current();
    if (owner!.status().id !== instance) throw new Error("MCP runtime changed during version verification.");
    const raw = versionResult(response);
    verifiedInstance = instance;
    return { ...status(), connectionVerified: true, runtime: raw };
  }
  async function select(filename?: string) {
    if (switching) throw new Error("An MCP runtime switch is already in progress.");
    current();
    const next = filename ? pinMcpRuntimeTarget(filename, options.root()) : undefined;
    const target = next && readMcpRuntimeTarget(next, options.root());
    switching = true;
    try {
      await ready();
      const instance = owner!.status().id;
      const reviewedRoot = options.root();
      const needsNewActivation = owner!.status().state === "unknown";
      const decision = await vscode.window.showWarningMessage(
        needsNewActivation ? "Select this MCP runtime for the next activation?"
          : target ? "Switch this native PKM MCP connection to v5?" : "Switch this native PKM MCP connection back to the managed runtime?",
        { modal: true, detail: `${reviewedRoot}\n\n${target ? `${target.command.path}\n${JSON.stringify([target.entry.path, ...target.args])}\nBuild: ${target.runtimeBuild}` : "Use the existing managed PKM launcher."}\n\n${needsNewActivation
          ? "The current transport outcome is unconfirmed. This only saves your explicit target selection and reloads the window; it does not claim the previous process drained, kill a process, replay requests, or restore data. Reconcile any uncertain prior business operation before resubmitting it."
          : "The exact owned process drains before replacement. Other clients and PKM Chat are not switched. This does not migrate or restore databases, authorize v5 storage adoption, or undo writes. Failed startup stays stopped; it never silently restarts another engine or replays tools."}` },
        needsNewActivation ? "Save target and reload" : "Drain and switch",
      );
      current();
      if (decision !== (needsNewActivation ? "Save target and reload" : "Drain and switch")) return { cancelled: true };
      if (reviewedRoot !== options.root()) throw new Error("Knowledge Root changed during runtime review.");
      if (next) readMcpRuntimeTarget(next, reviewedRoot);
      if (needsNewActivation) {
        await context.globalState.update(selectionKey, next);
        setImmediate(() => {
          void vscode.commands.executeCommand("workbench.action.reloadWindow").then(undefined, () => {
            console.error("PKM runtime target was saved; window reload did not finish in this activation. Reload explicitly and verify the connection.");
          });
        });
        return { reloadRequested: true, connectionVerified: false };
      }
      if (owner!.status().state !== "stopped") {
        const retired = await owner!.retire(instance, async signal => {
          current();
          return !signal.aborted;
        });
        if (retired.state !== "drained-and-stopped") throw new Error("MCP retirement is unconfirmed; the selected runtime was not changed.");
      }
      await vscode.commands.executeCommand("workbench.mcp.stopServer", "uone.personal-knowledge/pkm");
      current();
      await context.globalState.update(selectionKey, next);
      selection = next;
      await owner!.restart(instance, factory(next));
      bindRoute(); changed.fire();
      await new Promise<void>(resolve => setImmediate(resolve));
      return { ...await verify(true), switching: false };
    } finally { switching = false; }
  }
  async function pause() {
    if (switching) throw new Error("An MCP runtime transition is already in progress.");
    current(); switching = true;
    try {
      await ready();
      const instance = owner!.status().id;
      const approved = await vscode.window.showWarningMessage("Pause this native PKM MCP connection for engine maintenance?", {
        modal: true, detail: "The exact owned MCP process drains and exits. No replacement is started, no database is changed, and other Chat/CLI connections are not stopped. Switch back or start the selected runtime explicitly after maintenance.",
      }, "Drain and pause");
      current();
      if (approved !== "Drain and pause") return { cancelled: true };
      if (owner!.status().state !== "stopped") {
        const retired = await owner!.retire(instance, async signal => {
          current(); return !signal.aborted;
        });
        if (retired.state !== "drained-and-stopped") throw new Error("MCP pause is unconfirmed; inspect retained process state.");
      }
      await vscode.commands.executeCommand("workbench.mcp.stopServer", "uone.personal-knowledge/pkm");
      verifiedInstance = undefined;
      void vscode.window.showInformationMessage("Native PKM MCP is paused. No replacement engine or database restoration was started.");
      return { ...status(), switching: false, paused: true };
    } finally { switching = false; }
  }
  context.subscriptions.push(changed,
    vscode.commands.registerCommand("personalKnowledge.switchMcpRuntime", async (filename?: string) => {
      try {
        if (filename !== undefined && typeof filename !== "string") throw new Error("Expected an absolute target JSON path.");
        const picked = filename || (await vscode.window.showOpenDialog({
          canSelectMany: false, filters: { "MCP runtime target": ["json"] },
          title: "Select the private, pinned v5 MCP runtime target",
        }))?.[0]?.fsPath;
        if (!picked) return { cancelled: true };
        const result = await select(picked);
        if (!("cancelled" in result) && !("reloadRequested" in result))
          void vscode.window.showInformationMessage("Native PKM MCP connection switched and check_version verified. This is not storage-migration verification.");
        return result;
      } catch (error) {
        void vscode.window.showErrorMessage(`PKM MCP switch did not complete: ${error instanceof Error ? error.message : String(error)}. No tool was replayed; inspect runtime status before retrying.`);
        throw error;
      }
    }),
    vscode.commands.registerCommand("personalKnowledge.restoreManagedMcpRuntime", async () => {
      try { return await select(); }
      catch (error) {
        void vscode.window.showErrorMessage(`PKM managed runtime restore did not complete: ${error instanceof Error ? error.message : String(error)}. Storage was not restored.`);
        throw error;
      }
    }),
    vscode.commands.registerCommand("personalKnowledge.pauseMcpRuntime", async () => {
      try { return await pause(); }
      catch (error) {
        void vscode.window.showErrorMessage(`PKM MCP pause failed: ${error instanceof Error ? error.message : String(error)}.`);
        throw error;
      }
    }),
    vscode.commands.registerCommand("personalKnowledge.mcpRuntimeStatus", async () => {
      const report = status();
      void vscode.window.showInformationMessage(`PKM MCP: ${report.selected}; transport ${report.transport?.state || "not started"}. Run Verify MCP Runtime Connection to verify the connected process.`);
      return report;
    }),
    vscode.commands.registerCommand("personalKnowledge.verifyMcpRuntime", async () => {
      try {
        const report = await verify();
        void vscode.window.showInformationMessage(`PKM MCP verified: ${report.selected}; version ${String(report.runtime.version)}.`);
        return report;
      } catch (error) {
        void vscode.window.showErrorMessage(`PKM MCP verification failed: ${error instanceof Error ? error.message : String(error)}.`);
        throw error;
      }
    }));
  return {
    onDidChangeMcpServerDefinitions: changed.event,
    chatLaunch(): ManagedChatMcpLaunch | undefined {
      current();
      if (switching || disposing) throw new Error("The PKM runtime selection is changing or closing.");
      if (!selection) return undefined;
      const selected = selection, root = options.root(), target = readMcpRuntimeTarget(selected, root);
      return {
        launch: { command: target.command.path, args: [target.entry.path, ...target.args],
          env: { ELECTRON_RUN_AS_NODE: "1" }, cwd: target.cwd },
        gateway: {
          managedRoot: target.cwd, version: target.expectedVersion, runtimeBuild: target.runtimeBuild,
          assertCurrent() {
            current();
            if (disposing || switching || selection !== selected || options.root() !== root)
              throw new Error("PKM Chat runtime selection changed; drain the old connection before reconnecting.");
            readMcpRuntimeTarget(selected, root);
          },
        },
      };
    },
    refresh() { changed.fire(); },
    async resume() {
      if (switching) throw new Error("An MCP runtime transition is already in progress.");
      current(); switching = true;
      try {
        await ready();
        if (owner!.status().state === "stopped") {
          await owner!.restart(owner!.status().id, factory(selection));
          bindRoute();
          changed.fire();
        } else if (owner!.status().state !== "accepting") {
          throw new Error(`The owned MCP exit is unconfirmed: ${owner!.status().connection?.detail || "inspect it before starting a replacement."}`);
        }
      } finally { switching = false; }
    },
    async start() {
      await this.resume();
      const report = await verify(true);
      void vscode.window.showInformationMessage(`PKM MCP verified: ${report.selected}; version ${String(report.runtime.version)}.`);
      return report;
    },
    async provideMcpServerDefinitions() {
      if (disposing) throw new Error("MCP runtime host is closing.");
      current(); await ready();
      return route!.provideMcpServerDefinitions();
    },
    async resolveMcpServerDefinition(definition: T) {
      if (disposing) throw new Error("MCP runtime host is closing.");
      current(); await ready();
      return route!.resolveMcpServerDefinition(definition);
    },
    close() {
      disposing = true;
      return closeTask ??= (async () => {
        if (initializing) await initializing;
        if (owner && owner.status().state !== "stopped") {
          const result = await owner.retire(owner.status().id, async () => true);
          if (result.state !== "drained-and-stopped") throw new Error("Owned MCP shutdown is unconfirmed.");
        }
      })();
    },
    dispose() {
      if (disposed || disposing) return;
      void this.close().then(() => {
        disposed = true; route?.dispose(); owner?.dispose();
      }, error => {
        console.error(`PKM MCP host disposal could not confirm drained exit: ${error instanceof Error ? error.message : "unknown failure"}`);
      });
    },
  };
}
