const vscode = require("vscode");
const { CaffeinateLeases, protection } = require("./policy.cjs");
const { LocalCaffeinate } = require("./power.cjs");
/** @type {LocalCaffeinate|undefined} */
let controller;

/** @param {import("vscode").ExtensionContext} context */
function activate(context) {
  if (context.extension.extensionKind !== vscode.ExtensionKind.UI) {
    throw new Error("PKM Caffeinate must run on the local UI host, not a remote machine.");
  }
  const leases = new CaffeinateLeases();
  const badge = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, -51);
  badge.command = "personalKnowledge.caffeinate.configure";
  let lastError = "", holding = false, mode = "off", unknown = false;
  /** @type {string[]} */
  let active = [];
  const render = () => {
    badge.text = `$(coffee) Caffeinate: ${lastError ? "error" : holding ? unknown ? "unknown" : mode : mode === "off" ? "off" : "idle"}`;
    badge.tooltip = `Local computer · ${mode} · ${active.length} working Chats (current descendants included)${unknown ? "\nConnection lost: keeping the last working branches awake until reconciliation or Off." : ""}${lastError ? `\n${lastError}` : ""}`;
    badge.show();
  };
  /** @param {unknown} error */
  const report = error => {
    const message = error instanceof Error ? error.message : String(error);
    console.error("PKM Caffeinate:", error);
    if (lastError !== message) void vscode.window.showErrorMessage(`PKM Caffeinate: ${message}`)
      .then(undefined, notificationError => console.error("PKM Caffeinate notification:", notificationError));
    lastError = message; render();
  };
  const local = new LocalCaffeinate(report, value => { holding = value; render(); });
  controller = local;
  const refresh = (retry = false) => {
    try {
      const config = vscode.workspace.getConfiguration("pkmCaffeinate");
      mode = config.get("mode", "off");
      if (mode === "off") leases.clearStale();
      const state = protection(mode, config.get("selectedChats", []), leases.chats());
      active = state.active;
      const nextUnknown = leases.unknown().some(id => active.includes(id));
      if (nextUnknown && !unknown) void vscode.window.showWarningMessage("PKM Caffeinate: backend state is unknown. Keeping the last working branches awake until reconnect or Off.")
        .then(undefined, notificationError => console.error("PKM Caffeinate notification:", notificationError));
      unknown = nextUnknown;
      if (retry || mode === "off") lastError = "";
      void local.request(state.desired, retry).catch(report);
      render();
    } catch (error) { report(error); void local.request(false).catch(report); }
  };
  const timer = setInterval(() => refresh(), 1000); timer.unref();
  context.subscriptions.push(badge,
    vscode.commands.registerCommand("personalKnowledge.caffeinate.accept", snapshot => {
      leases.accept(snapshot); refresh();
      return { schema: "pkm.caffeinate.ack/v1", sourceId: snapshot.sourceId, sequence: snapshot.sequence, local: true };
    }),
    vscode.commands.registerCommand("personalKnowledge.caffeinate.configure", async () => {
      const chosen = await vscode.window.showQuickPick([
        { label: "Off", mode: "off" },
        { label: "While any PKM Chat works", mode: "working" },
        { label: "Infinite (until disabled or VS Code exits)", mode: "infinite" },
        { label: "Selected Chats + current descendants", mode: "selected" },
      ], { title: "PKM Caffeinate · Local computer" });
      if (!chosen) return;
      const config = vscode.workspace.getConfiguration("pkmCaffeinate");
      if (chosen.mode === "selected") {
        /** @type {string[]} */
        const selected = config.get("selectedChats", []);
        const chats = [...new Map(leases.chats().map(chat => [chat.id, chat])).values()];
        if (!chats.length) {
          await vscode.window.showWarningMessage("No connected PKM Chats. Open PKM Chat before selecting a protected branch.");
          return;
        }
        const roots = await vscode.window.showQuickPick(chats.map(chat => ({
          label: chat.label || chat.id, description: chat.id, id: chat.id, picked: selected.includes(chat.id),
        })), { title: "Protect Chats and all current controlled descendants", canPickMany: true });
        if (!roots) return;
        await config.update("selectedChats", roots.map(chat => chat.id), vscode.ConfigurationTarget.Global);
      }
      await config.update("mode", chosen.mode, vscode.ConfigurationTarget.Global);
      refresh(true);
    }),
    vscode.workspace.onDidChangeConfiguration(event => { if (event.affectsConfiguration("pkmCaffeinate")) refresh(true); }),
    { dispose() { clearInterval(timer); void local.dispose().catch(report); } });
  refresh();
}

async function deactivate() { await controller?.dispose(); }
module.exports = { activate, deactivate };
