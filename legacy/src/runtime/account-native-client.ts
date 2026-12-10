import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as vscode from "vscode";
import { createHash, randomUUID } from "node:crypto";
import { accountApplicationRequest, connectAccountApplication } from "./account-application-client";
import { readAccountClientRouting } from "./account-client-routing";
import { attachReviewedAccountCredentials } from "./account-credential-adapter";
import type { AccountNativeSurfaceEvent } from "./account-native-surfaces";
import type { AccountBackendChild } from "./account-backend";
import { loadedExtensionBuild } from "./extension-host-runtime";
import { attachAccountNativeCapabilityClient } from "./account-native-capability-client";
import { accountNativeCapabilities } from "./account-native-capabilities";
import { createAccountNativeNavigation, accountNavigationItemPath, type AccountNavigationItem } from "./account-native-navigation";
import { parsePkmLocator } from "../knowledge/knowledge-locator";
import { localizedText } from "../ui/localization";
import { registerAccountNativeMcp } from "./account-native-mcp";

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, fallback = "") => typeof value === "string" ? value : fallback;
const failurePage = (error: unknown) => {
  const message = (error instanceof Error ? error.message : "Account connection failed.")
    .replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'"></head>
<body><h2>PKM account connection unavailable</h2><p role="alert">${message}</p>
<p>Reopen PKM to reconnect. No legacy owner was started, and accepted work was not replayed or cancelled.</p></body></html>`;
};

async function nativeInteraction(kind: string, payload: Record<string, unknown>): Promise<unknown> {
  if (kind === "input") return await vscode.window.showInputBox({ title: text(payload.title, "PKM"),
    prompt: [text(payload.prompt), text(payload.error)].filter(Boolean).join("\n"), value: text(payload.value),
    placeHolder: text(payload.placeholder), password: payload.password === true }) ?? null;
  if (kind === "pick") {
    if (!Array.isArray(payload.items) || payload.items.length > 2000) throw new Error("Invalid account selection.");
    const items = payload.items.map((item, index) => {
      if (!object(item) || typeof item.label !== "string") throw new Error("Invalid account selection item.");
      return { index, label: item.label, description: text(item.description), detail: text(item.detail),
        picked: item.picked === true, kind: item.separator === true ? vscode.QuickPickItemKind.Separator : vscode.QuickPickItemKind.Default };
    });
    if (payload.multiple === true) {
      const values = await vscode.window.showQuickPick(items, { title: text(payload.title, "PKM"), canPickMany: true });
      return values?.map(item => item.index) ?? null;
    }
    const value = await vscode.window.showQuickPick(items, { title: text(payload.title, "PKM") });
    return value ? [value.index] : null;
  }
  if (kind === "message") {
    if (!Array.isArray(payload.items) || payload.items.length > 20) throw new Error("Invalid account confirmation.");
    const items = payload.items.map((item, index) => {
      const title = typeof item === "string" ? item : object(item) ? text(item.label) : "";
      if (!title) throw new Error("Invalid account confirmation item.");
      return { title, index };
    });
    if (!items.length) { await vscode.window.showInformationMessage(text(payload.title, "PKM")); return null; }
    const selected = await vscode.window.showWarningMessage(text(payload.title, "PKM"),
      { modal: true, detail: text(payload.detail) }, ...items);
    return selected?.index ?? null;
  }
  if (kind === "editor") {
    if (typeof payload.value !== "string" || Buffer.byteLength(payload.value) > 2 * 1024 * 1024)
      throw new Error("Account editor requires bounded text.");
    const document = await vscode.workspace.openTextDocument({ content: payload.value, language: text(payload.language, "markdown") });
    await vscode.window.showTextDocument(document, { preview: false });
    const answer = await vscode.window.showInformationMessage(text(payload.title, "Review account document"),
      "Use edited text", "Cancel");
    if (answer !== "Use edited text") return null;
    if (document.isClosed) throw new Error("The reviewed editor was closed; no content was applied.");
    return document.getText();
  }
  throw new Error(`Native presentation interaction ${kind} is unavailable.`);
}

/** Runs before legacy activation. A reviewed account route never falls back to native business ownership. */
export async function activateAccountApplicationClient(context: vscode.ExtensionContext, currentRoot: () => string,
  presentationOptions: { frameProtocol?: "pkm.presentation.receipts/v1" } = {}): Promise<boolean> {
  const root = currentRoot();
  if (!root || !path.isAbsolute(root)) return false;
  const directory = path.join(os.homedir(), ".pkm-platform", "applications", createHash("sha256").update(root).digest("hex"));
  const binding = readAccountClientRouting(directory);
  if (!binding) return false;
  const originalBinding = JSON.stringify(binding);
  const assertCurrent = () => {
    if (!vscode.workspace.isTrusted || currentRoot() !== root
      || JSON.stringify(readAccountClientRouting(directory)) !== originalBinding)
      throw new Error("The reviewed account client or trusted Knowledge Root changed; reconnect explicitly.");
  };
  assertCurrent();
  let connection: Promise<AccountBackendChild> | undefined;
  let credentialAdapter: { dispose(): Promise<void> } | undefined;
  let nativeAdapter: { dispose(): Promise<void> } | undefined;
  let disposed = false;
  const views = new Map<string, { webview: vscode.Webview; surface: "panel" | "chat"; ready: boolean;
    events: AccountNativeSurfaceEvent[]; initialMessages: Record<string, unknown>[];
    frame?: Record<string, unknown>; deliveries: Set<Promise<void>>;
    uiControls: Map<number, { hash: unknown; challenge: unknown; operation: unknown; recoveryChallenge?: unknown;
      delivery: Promise<void>; ownerReplyDelivery?: Promise<void>; consumed: boolean; recoveryConsumed: boolean }>;
    dialogs?: Map<string, Promise<void>>; dialogIds?: Set<string> }>();
  const errors: string[] = [];
  const report = (error: unknown) => {
    if (errors.length >= 32) errors.shift();
    errors.push(error instanceof Error ? error.name : "Unknown");
    console.error("PKM_ACCOUNT_NATIVE_CLIENT_FAILED", error instanceof Error ? error.message : "Unknown failure");
  };
  const request = async (operation: string, args: Record<string, unknown>) =>
    accountApplicationRequest(await connect(), "native-surface", { operation, arguments: args });
  const detach = (id: string) => {
    return connection ? connection.then(child => child.connected
      ? accountApplicationRequest(child, "native-surface", { operation: "detach", arguments: { id } }) : undefined).catch(report)
      : Promise.resolve();
  };
  const post = (id: string, view: NonNullable<ReturnType<typeof views.get>>, payload: unknown) => {
    const bound = object(payload) && payload.kind === "publication" ? payload
      : object(payload) && object(payload.receipt) ? payload.receipt : undefined;
    if (bound && view.frame && ["protocol", "owner", "generation", "revision", "frame", "nonce"]
      .some(key => bound[key] !== view.frame![key])) {
      report(new Error("Stale native document publication/receipt rejected.")); return;
    }
    if (view.deliveries.size >= 128) throw new Error("Native delivery promise budget exhausted.");
    const control = object(payload) && payload.kind === "publication" && object(payload.message)
      && payload.message.type === "ui-state-control" ? payload : undefined;
    if (control && (!Number.isSafeInteger(control.sequence) || view.uiControls.has(Number(control.sequence)) || view.uiControls.size >= 64))
      throw new Error("Native UI control delivery is duplicate or exceeds its bound.");
    let delivery: Promise<void>;
    try { delivery = Promise.resolve(view.webview.postMessage(payload)).then(value => {
      if (!value) throw new Error("Native webview rejected publication delivery.");
    }); } catch (error) { delivery = Promise.reject(error); }
    if (control) {
      const message = control.message as Record<string, unknown>;
      view.uiControls.set(Number(control.sequence), { hash: control.hash, challenge: message.challenge,
        operation: message.operation, recoveryChallenge: object(message.recovery) ? message.recovery.challenge : undefined,
        delivery, consumed: false, recoveryConsumed: false });
    }
    const tracked = delivery.catch(async error => {
      report(error);
      if (view.frame && object(payload) && payload.kind === "publication") {
        await request("receipt", { id, receipt: { ...view.frame, operation: "delivery-uncertain",
          sequence: payload.sequence, hash: payload.hash } }).catch(report);
      }
    }).finally(() => { view.deliveries.delete(tracked); });
    view.deliveries.add(tracked);
    return delivery;
  };
  const deliver = (event: AccountNativeSurfaceEvent) => {
    const view = views.get(event.surfaceId);
    if (!view) return;
    if (event.event === "message") {
      if (object(event.payload) && (event.payload.command === "accountApplicationError" || event.payload.type === "initializationError"))
        report(new Error("The account owner rejected a native presentation request."));
      if (!view.ready) {
        if (view.events.length >= 128) throw new Error("Native startup event budget exhausted.");
        view.events.push(event);
      } else post(event.surfaceId, view, event.payload);
    } else if (event.event === "receipt") {
      post(event.surfaceId, view, { type: "__pkmPresentationCommandResult", receipt: event.payload });
    } else if (event.event === "dialog") {
      if (!object(event.payload) || typeof event.payload.requestId !== "string" || !object(event.payload.payload))
        throw new Error("Invalid native account interaction.");
      const { requestId, kind, payload } = event.payload;
      view.dialogs ||= new Map();
      view.dialogIds ||= new Set();
      if (view.dialogIds.has(requestId) || view.dialogIds.size >= 4096 || view.dialogs.size >= 8)
        throw new Error("Native platform dialog is duplicate or exceeds its budget.");
      view.dialogIds.add(requestId);
      const publication = object(event.payload.publication) ? event.payload.publication : undefined;
      const platformProof = event.payload.platformProof;
      const current = () => {
        assertCurrent();
        if (views.get(event.surfaceId) !== view || publication && (!view.frame
          || ["protocol", "owner", "generation", "revision", "frame", "nonce"].some(key => publication[key] !== view.frame![key])))
          throw new Error("Native platform dialog document changed.");
      };
      const work = (async () => {
        try {
          current();
          if (publication && (publication.kind !== "host-control" || !object(publication.message)
            || publication.message.protocol !== "pkm.presentation.host-dialog/v1"
            || publication.message.requestId !== requestId || publication.message.kind !== kind
            || JSON.stringify(publication.message.payload) !== JSON.stringify(payload) || typeof platformProof !== "string"))
            throw new Error("Invalid native platform dialog binding.");
          const value = await nativeInteraction(text(kind), payload);
          current();
          if (publication) {
            const bound: Record<string, unknown> = { ...view.frame, sequence: publication.sequence, hash: publication.hash, requestId };
            const result = await request("reply", { id: event.surfaceId, platformProof,
              receipt: { ...bound, operation: "host-dialog-reply", value } });
            current();
            if (!object(result) || result.kind !== "host-dialog-reply-handler-settled-not-task-completed"
              || Object.keys(bound).some(key => result[key] !== bound[key]))
              throw new Error("Native owner dialog reply was not confirmed.");
            await request("reply", { id: event.surfaceId, platformProof,
              receipt: { ...bound, operation: "host-dialog-applied" } });
          } else await request("reply", { id: event.surfaceId, requestId, value });
        } catch {
          console.error("PKM_ACCOUNT_NATIVE_INTERACTION_UNCONFIRMED");
          await request("reply", { id: event.surfaceId, requestId, error: "Native presentation interaction failed." }).catch(report);
        }
      })().finally(() => { view.dialogs!.delete(requestId); });
      view.dialogs.set(requestId, work);
    } else if (event.event === "navigate") {
      if (!object(event.payload)) throw new Error("Invalid native account navigation.");
      if (event.payload.surface === "chat") void vscode.commands.executeCommand("personalKnowledge.openApiChat").then(undefined, report);
      else void openPanel(object(event.payload.state) ? event.payload.state : {}).catch(report);
    } else if (event.event === "reload") {
      view.ready = false;
      view.webview.html = "";
      void request("detach", { id: event.surfaceId }).then(() => attach(view.webview, event.surfaceId, view.surface)).catch(error => {
        view.webview.html = failurePage(error); report(error);
      });
    }
  };
  let ownerResourceRoots: string[] | undefined;
  const connect = (): Promise<AccountBackendChild> => {
    assertCurrent();
    if (disposed) return Promise.reject(new Error("Native account client was disposed."));
    if (!connection) connection = (async () => {
      const child = await connectAccountApplication(directory, context.extensionPath);
      child.on("error", report);
      child.on("message", (event: AccountNativeSurfaceEvent) => {
        if (event?.type !== "account-native-surface") return;
        if (event.clientId !== child.clientId) return;
        try { deliver(event); } catch (error) { report(error); }
      });
      child.once("exit", () => {
        connection = undefined;
        ownerResourceRoots = undefined;
        for (const view of views.values()) view.webview.html = failurePage(new Error("Account owner exited before reconnection; no work was replayed."));
      });
      try {
        const status = await accountApplicationRequest(child, "status");
        const syncDirectory = path.join(context.globalStorageUri.fsPath, "github-sync");
        if (fs.existsSync(syncDirectory))
          await accountApplicationRequest(child, "github-sync-source", { directory: syncDirectory }).catch(report);
        const advertisedRoots: unknown = status.nativeResourceRoots;
        if (advertisedRoots !== undefined) {
          if (!Array.isArray(advertisedRoots) || !advertisedRoots.length || advertisedRoots.length > 64)
            throw new Error("Account owner returned invalid native resource roots.");
          ownerResourceRoots = advertisedRoots.map(value => {
            if (typeof value !== "string" || !path.isAbsolute(value))
              throw new Error("Account owner returned invalid native resource roots.");
            return value;
          });
        }
        if (status.credentialPersistence === "reviewed-secret-storage-bridge" && !status.credentialBridgeAttached)
          credentialAdapter = await attachReviewedAccountCredentials(child, context.secrets, assertCurrent);
        if (disposed) throw new Error("Native account client detached during connection.");
        return child;
      } catch (error) { child.disconnect(); child.unref(); throw error; }
    })().catch(error => { connection = undefined; throw error; });
    return connection;
  };
  const roots = [
    ...[path.join(context.extensionPath, "dist/webview"), path.join(context.extensionPath, "dist/chat-runtime-plugin/ui"),
      path.join(context.extensionPath, "node_modules/marked")]
      .filter(filename => fs.existsSync(filename)).map(filename => fs.realpathSync(filename)),
    ...["notes", "skills", "papers"].map(name => path.join(root, name)), path.join(directory, "subscriptions/cache"),
  ];
  const attach = async (webview: vscode.Webview, id: string, surface: "panel" | "chat" = "panel") => {
    assertCurrent();
    await connect();
    const resourceRoots = ownerResourceRoots || roots;
    webview.options = { enableScripts: true, localResourceRoots: resourceRoots.map(filename => vscode.Uri.file(filename)) };
    const result = await request("attach", { id, surface, cspSource: webview.cspSource,
      ...(surface === "chat" && presentationOptions.frameProtocol ? { frameProtocol: presentationOptions.frameProtocol } : {}),
      resources: resourceRoots.map(filename => ({ root: filename, uri: webview.asWebviewUri(vscode.Uri.file(filename)).toString() })) });
    if (!views.has(id)) { await detach(id); return; }
    try { assertCurrent(); if (disposed) throw new Error("Native account client detached during presentation loading."); }
    catch (error) { await detach(id); throw error; }
    if (!object(result) || typeof result.html !== "string") throw new Error("Account owner returned invalid presentation.");
    if (object(result.frame)) views.get(id)!.frame = result.frame;
    webview.html = result.html;
  };
  const bind = async (view: vscode.WebviewPanel | vscode.WebviewView, surface: "panel" | "chat",
    initialMessages: Record<string, unknown>[] = []) => {
    const id = randomUUID(), state = { webview: view.webview, surface, ready: false,
      events: [] as AccountNativeSurfaceEvent[], initialMessages, deliveries: new Set<Promise<void>>(),
      uiControls: new Map(),
      frame: undefined as Record<string, unknown> | undefined };
    views.set(id, state);
    let receiptTail = Promise.resolve(), inputRecoveryTail = Promise.resolve(), pendingReceipts = 0;
    const listener = view.webview.onDidReceiveMessage((message: unknown) => {
      if (!object(message)) { report(new Error("Invalid native view message.")); return; }
      const bound = message.type === "__pkmPresentationReceipt" && object(message.receipt) ? message.receipt
        : message.protocol ? message : undefined;
      if (bound && (!state.frame || ["protocol", "owner", "generation", "revision", "frame", "nonce"]
        .some(key => bound[key] !== state.frame![key]))) {
        report(new Error("Stale native document command/receipt rejected.")); return;
      }
      if (message.type === "__pkmPresentationReceipt") {
        if (Object.keys(message).sort().join() !== "receipt,type" || !object(message.receipt)) {
          report(new Error("Invalid receipt-only native envelope.")); return;
        }
        if (pendingReceipts >= 128) { report(new Error("Native receipt promise budget exhausted.")); return; }
        pendingReceipts++;
        const recoveryReceipt = typeof message.receipt.operation === "string"
          && ["ui-input-recovered", "ui-recovery-retired"].includes(message.receipt.operation);
        const settled = (recoveryReceipt ? inputRecoveryTail : receiptTail).then(async () => {
          const receipt = message.receipt as Record<string, unknown>;
          const ui = receipt.operation === "ui-state-result" || recoveryReceipt ? state.uiControls.get(Number(receipt.sequence)) : undefined;
          if (receipt.operation === "ui-state-result" || recoveryReceipt) {
            if (!ui || (recoveryReceipt ? ui.recoveryConsumed || ui.operation !== "freeze" : ui.consumed)
              || receipt.hash !== ui.hash || receipt.challenge !== (recoveryReceipt ? ui.recoveryChallenge : ui.challenge))
              throw new Error("Native UI result has no matching actually delivered owner control.");
            await ui.delivery;
            if (receipt.operation === "ui-recovery-retired") {
              const resume = Number.isSafeInteger(receipt.resumeSequence) && state.uiControls.get(Number(receipt.resumeSequence));
              if (!resume || resume.operation !== "resume" || !resume.consumed || resume.hash !== receipt.resumeHash || !resume.ownerReplyDelivery)
                throw new Error("Native recovery retirement has no actually delivered owner resume acknowledgment.");
              await resume.ownerReplyDelivery;
            }
            if (views.get(id) !== state) throw new Error("Native UI control document was detached before settlement.");
          }
          if (typeof receipt.operation === "string" && ["applied", "projection-settled", "replaced", "ui-state-result"].includes(receipt.operation))
            await Promise.all([...state.deliveries]);
          const result = await request("receipt", { id, receipt: message.receipt });
          if (ui) {
            if (views.get(id) !== state || !object(result)
              || (recoveryReceipt ? typeof result.kind !== "string" || !["ui-input-recovery-settled-not-task-completed", "ui-input-recovery-observed-not-reconciled"].includes(result.kind)
                : result.kind !== "ui-only-control-settled-not-task-completed" || result.operation !== ui.operation)
              || ["protocol", "owner", "generation", "revision", "frame", "nonce"]
                .some(key => result[key] !== state.frame?.[key]) || result.sequence !== receipt.sequence
              || result.hash !== ui.hash || result.challenge !== (recoveryReceipt ? ui.recoveryChallenge : ui.challenge))
              throw new Error("Native UI control owner settlement was not confirmed.");
            if (recoveryReceipt) ui.recoveryConsumed = true; else ui.consumed = true;
            ui.ownerReplyDelivery = post(id, state, { type: "__pkmPresentationUiStateResult", receipt: result });
          }
          return result;
        });
        if (recoveryReceipt) inputRecoveryTail = settled.then(() => undefined, () => undefined);
        else {
          receiptTail = settled.then(() => undefined);
          void receiptTail.catch(() => {});
        }
        void settled.catch(() => {});
        void settled.then(() => {
          if (object(message.receipt) && message.receipt.operation === "hello")
            post(id, state, { type: "__pkmPresentationNegotiated", identity: state.frame });
        }).catch(error => {
          report(error);
          if (views.get(id) === state && object(message.receipt)
            && typeof message.receipt.operation === "string" && ["ui-state-result", "ui-input-recovered", "ui-recovery-retired"].includes(message.receipt.operation))
            post(id, state, { type: "__pkmPresentationUiStateResult", receipt: {
              ...state.frame, kind: "ui-only-control-rejected-not-task-completed",
              sequence: message.receipt.sequence, hash: message.receipt.hash, challenge: message.receipt.challenge,
            } });
        }).finally(() => { pendingReceipts--; });
        return;
      }
      const body = state.frame && object(message.message) ? message.message : message;
      if (!state.ready && (body.command === "ready" || body.type === "ready")) {
        state.ready = true;
        for (const event of state.events.splice(0)) post(id, state, event.payload);
      }
      void request("dispatch", { id, message }).then(() => {
        if (state.ready) for (const initial of state.initialMessages.splice(0)) post(id, state, initial);
      }).catch(error => { report(error); post(id, state, {
        command: "accountApplicationError", type: "initializationError",
        message: error instanceof Error ? error.message : "Account request failed.",
        error: error instanceof Error ? error.message : "Account request failed.",
      }); });
    });
    view.onDidDispose(() => {
      views.delete(id); listener.dispose();
      detach(id);
    });
    try { await attach(view.webview, id, surface); }
    catch (error) { view.webview.html = failurePage(error); report(error); }
    return id;
  };
  let mainPanel: vscode.WebviewPanel | undefined;
  const openPanel = async (state: Record<string, unknown> = {}) => {
    assertCurrent();
    if (state.tab === "envs") state = { ...state, tab: "environments" };
    const message = state.type && state.key ? { command: "openItem", type: state.type, key: state.key }
      : typeof state.environmentId === "string" ? { command: "focusEnvironment", environmentId: state.environmentId }
      : state.tab ? { command: "openTab", tab: state.tab } : undefined;
    if (mainPanel) {
      mainPanel.reveal();
      const entry = [...views].find(([, view]) => view.webview === mainPanel!.webview);
      if (message && entry) {
        if (entry[1].ready) post(entry[0], entry[1], message);
        else entry[1].initialMessages.push(message);
      }
      return;
    }
    const panel = vscode.window.createWebviewPanel("personalKnowledge", "Personal Knowledge Manager", vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: roots.map(filename => vscode.Uri.file(filename)) });
    mainPanel = panel;
    panel.onDidDispose(() => { if (mainPanel === panel) mainPanel = undefined; });
    await bind(panel, "panel", message ? [message] : []);
  };
  const register = <T extends unknown[]>(name: string, callback: (...args: T) => unknown) =>
    context.subscriptions.push(vscode.commands.registerCommand(name, callback));
  register("personalKnowledge.open", () => openPanel());
  register("personalKnowledge.openPanelTab", (tab: string) => openPanel({ tab }));
  register("personalKnowledge.openHelp", () => openPanel({ tab: "help" }));
  register("personalKnowledge.openEmbeddedActions", () => openPanel({ tab: "actions" }));
  register("personalKnowledge.openEmbeddedActionLibrary", () => openPanel({ tab: "actionLibrary" }));
  register("personalKnowledge.openActions", () => openPanel({ tab: "actions" }));
  register("personalKnowledge.openActionLibrary", () => openPanel({ tab: "actionLibrary" }));
  register("personalKnowledge.openEnvironments", (environmentId = "") => {
    if (typeof environmentId !== "string") throw new Error("Select an existing account-owned environment.");
    return openPanel({ tab: "environments", environmentId });
  });
  register("personalKnowledge.copyNavigationPath", async (item: AccountNavigationItem) => {
    assertCurrent();
    const locator = accountNavigationItemPath(item);
    await vscode.env.clipboard.writeText(locator);
    vscode.window.setStatusBarMessage(`$(copy) Copied PKM path: ${locator}`, 4000);
  });
  register("personalKnowledge.goToPkmPath", async (provided?: string) => {
    assertCurrent();
    let locator = provided;
    if (locator === undefined) {
      const clipboard = (await vscode.env.clipboard.readText()).trim();
      locator = await vscode.window.showInputBox({
        title: "Go to PKM Path", prompt: "Paste a PKM path from an Agent response or Copy Path.",
        placeHolder: "pkm://knowledge/knowledge_ee2a7651bc4adc35bbf81ef7",
        value: /^`?pkm:\/\//i.test(clipboard) ? clipboard : "", ignoreFocusOut: true,
        validateInput(value) {
          try { parsePkmLocator(value); return undefined; }
          catch (error) { return error instanceof Error ? error.message : "Enter a valid PKM path."; }
        },
      });
      if (locator === undefined) return;
    }
    if (typeof locator !== "string") throw new Error("Enter a PKM path.");
    const target = await accountApplicationRequest(await connect(), "knowledge", {
      operation: "resolve-locator", arguments: { locator },
    });
    assertCurrent();
    if (object(target) && target.kind === "panel" && typeof target.type === "string"
      && ["note", "skill", "paper", "script"].includes(target.type) && typeof target.key === "string"
      && typeof target.tab === "string") return openPanel({ tab: target.tab, type: target.type, key: target.key });
    if (object(target) && target.kind === "chat" && typeof target.locator === "string")
      return vscode.commands.executeCommand("personalKnowledge.openApiChat", target.locator);
    throw new Error("The account owner returned an unsupported PKM navigation target.");
  });
  for (const [command, tab, type] of [
    ["openSkill", "skills", "skill"], ["openNote", "notes", "note"],
    ["openPaper", "papers", "paper"], ["openScript", "scripts", "script"],
  ]) register(`personalKnowledge.${command}`, (key: string) => {
    if (typeof key !== "string" || !key) throw new Error("Select an existing account-owned content item.");
    return openPanel({ tab, type, key });
  });
  register("personalKnowledge.accountNativeCapabilities", async () => {
    assertCurrent();
    if (nativeAdapter) {
      if (await vscode.window.showWarningMessage("Detach this window's reviewed native capabilities?",
        { modal: true, detail: "No capability will move to another client. Accepted model inference may remain unconfirmed; detachment does not authorize replay or a clean owner handoff." },
        "Detach native capabilities") !== "Detach native capabilities") return;
      await nativeAdapter.dispose();
      nativeAdapter = undefined;
      return;
    }
    const chosen = await vscode.window.showQuickPick(accountNativeCapabilities.map(id => ({
      id, label: id, description: id === "models" ? "Selected native model provider" : "Read-only, reviewed workspace scope",
    })), { title: "Native capabilities to review for the account Backend", canPickMany: true });
    if (!chosen?.length) return;
    assertCurrent();
    nativeAdapter = await attachAccountNativeCapabilityClient(await connect(), {
      root, workspacePaths: binding.workspacePaths, capabilities: chosen.map(item => item.id), assertCurrent, report,
    });
  });
  let chatSurface: Promise<string> | undefined;
  register("personalKnowledge.openApiChat", async (locator?: string) => {
    await vscode.commands.executeCommand("personalKnowledge.apiChat.focus");
    if (locator === undefined) return;
    if (typeof locator !== "string" || !chatSurface) throw new Error("Open an existing account-owned Chat first.");
    const matches: Array<{ id: string }> = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = await accountApplicationRequest(await connect(), "chat", { operation: "list", arguments: { offset, limit: 100 } });
      if (!object(page) || !Array.isArray(page.chats)) throw new Error("Account owner returned an invalid Chat inventory.");
      for (const chat of page.chats)
        if (object(chat) && typeof chat.id === "string" && (chat.id === locator || chat.chatUrl === locator))
          matches.push({ id: chat.id });
      if (page.nextOffset !== null && (!Number.isSafeInteger(page.nextOffset) || Number(page.nextOffset) <= offset))
        throw new Error("Account owner returned an invalid Chat inventory cursor.");
      offset = page.nextOffset === null ? null : Number(page.nextOffset);
    }
    if (matches.length !== 1) throw new Error("Choose one existing Chat in the account owner's namespace; native Chat history was not adopted.");
    await request("dispatch", { id: await chatSurface, message: { type: "select", id: matches[0].id } });
  });
  register("personalKnowledge.hostStatus", async () => {
    const status = await accountApplicationRequest(await connect(), "status");
    return { current: { ...loadedExtensionBuild, pid: process.pid }, owner: {
      pid: status.pid, root, capabilities: status.capabilities, fullBusinessHostCutover: status.fullBusinessHostCutover,
    }, clientMode: "account", nativeBusinessOwner: false, clientDiagnostics: errors.slice() };
  });
  context.subscriptions.push(vscode.window.registerWebviewViewProvider("personalKnowledge.apiChat", {
    resolveWebviewView: async view => {
      const loading = bind(view, "chat");
      chatSurface = loading;
      view.onDidDispose(() => { if (chatSurface === loading) chatSurface = undefined; });
      await loading;
    },
  }, { webviewOptions: { retainContextWhenHidden: true } }));
  const navigation = createAccountNativeNavigation(async (command, operation, arguments_) =>
    accountApplicationRequest(await connect(), command, { operation, arguments: arguments_ }),
  key => localizedText(context.extensionPath, key, {}, {
    setting: vscode.workspace.getConfiguration("personalKnowledge").get<string>("uiLanguage", "auto"),
    language: vscode.env.language,
  }));
  const treeChanged = new vscode.EventEmitter<AccountNavigationItem | undefined>();
  const tree = vscode.window.createTreeView<AccountNavigationItem>("personalKnowledge.sidebarView", { treeDataProvider: {
    onDidChangeTreeData: treeChanged.event,
    getTreeItem(node) {
      const expandable = node.kind === "module" || node.kind === "area" || node.kind === "folder";
      const item = new vscode.TreeItem(node.label, expandable
        ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
      item.id = node.id;
      item.description = node.description;
      if (node.icon) item.iconPath = new vscode.ThemeIcon(node.icon);
      if (node.kind === "page" || node.kind === "area")
        item.command = { command: "personalKnowledge.openPanelTab", title: node.label, arguments: [node.tab] };
      if (node.kind === "item") {
        const command = node.tab === "notes" ? "openNote" : node.tab === "skills" ? "openSkill"
          : node.tab === "papers" ? "openPaper" : node.tab === "scripts" ? "openScript"
          : node.tab === "envs" ? "openEnvironments" : undefined;
        item.command = command ? { command: `personalKnowledge.${command}`, title: node.label, arguments: [node.key] }
          : { command: "personalKnowledge.openPanelTab", title: node.label, arguments: [node.tab] };
      }
      return item;
    },
    getChildren: node => navigation.children(node),
  } });
  register("personalKnowledge.refreshTree", () => { assertCurrent(); treeChanged.fire(undefined); });
  context.subscriptions.push(treeChanged, tree);
  registerAccountNativeMcp(context, { root, assertCurrent,
    definition: async () => accountApplicationRequest(await connect(), "public-mcp-definition") });
  context.subscriptions.push({ dispose() {
    disposed = true;
    mainPanel?.dispose();
    views.clear();
    if (connection) void connection.then(async child => {
      try { await nativeAdapter?.dispose(); await credentialAdapter?.dispose(); } catch (error) { report(error); }
      finally { child.disconnect(); child.unref(); }
    }).catch(report);
  } });
  return true;
}
