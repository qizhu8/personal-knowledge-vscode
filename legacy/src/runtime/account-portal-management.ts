import * as vscode from "../ui/browser-vscode";
import { accountApplicationRequest } from "./account-application-client";
import type { AccountBackendChild } from "./account-backend";
import { portalNodeToolNames } from "./portal-node-tools";

/** Native-only management. No pairing code, private key or permission control is exposed as a model tool. */
export async function manageAccountPortalExecution(child: AccountBackendChild, assertCurrent: () => void = () => {}): Promise<void> {
  const call = (operation: string, args: Record<string, unknown> = {}) => {
    assertCurrent();
    return accountApplicationRequest(child, "portal", { operation, arguments: args });
  };
  const status = await call("status");
  const action = await vscode.window.showQuickPick([
    { label: "Review and enable backend execution receiver", id: "configure" },
    { label: "Import a receiver-generated public endpoint identity", id: "pair" },
    { label: "Select a Chat's execution target", id: "select" },
    { label: "Explicitly return a Chat to local execution", id: "local" },
    { label: "Reconnect reviewed receiver listener", id: "listen" },
    { label: "Disconnect (selected targets remain unavailable)", id: "disconnect" },
    { label: "Revoke all incoming/local execution authority", id: "revoke" },
  ], { title: `Portal execution targets · ${status.listening ? "listening" : "not listening"} · debugger unavailable` });
  if (!action) return;
  const review = async (detail: string) => await vscode.window.showWarningMessage("Review exact Portal execution authority", {
    modal: true, detail: `${detail}\n\nNo local fallback, credential copying, inferred grant or automatic replay. Debugger capability is not implemented. Existing work may have an unknown outcome after disconnection.`,
  }, "Approve exact configuration") === "Approve exact configuration";
  if (action.id === "pair") {
    const raw = await vscode.window.showInputBox({ prompt: "Paste only the receiver-generated pkm.portal.endpoint/v1 JSON (public identity; never a private key or credential)." });
    if (!raw) return;
    const endpoint = JSON.parse(raw);
    if (!await review(`Native pairing pin; independently verify the certificate fingerprint with the receiver:\n${JSON.stringify(endpoint, null, 2)}\nPairing alone grants no execution authority.`)) return;
    await call("pair", { endpoint, reviewed: true });
    return;
  }
  if (action.id === "configure") {
    const key = await vscode.window.showInputBox({ prompt: "Existing account-private PEM TLS private-key absolute path (never paste its contents)." });
    if (!key) return;
    const cert = await vscode.window.showInputBox({ prompt: "Matching PEM TLS public certificate absolute path." });
    if (!cert) return;
    const cwd = await vscode.window.showInputBox({ prompt: "Exact existing Root/workspace directory to authorize as execution cwd and file scope." });
    if (!cwd) return;
    const host = await vscode.window.showInputBox({ prompt: "Explicit TLS bind address. 127.0.0.1 is loopback/forwarding only; LAN/public exposure requires separate network review.", value: "127.0.0.1" });
    if (!host) return;
    const portText = await vscode.window.showInputBox({ prompt: "Explicit TLS port (1-65535).", value: "47839" });
    if (!portText) return;
    const tools = await vscode.window.showQuickPick(portalNodeToolNames.map(name => ({ label: name, id: name })),
      { title: "Receiving backend tool allowlist · 8-hour grant", canPickMany: true });
    if (!tools?.length) return;
    const programsText = tools.some(tool => tool.id === "run_process") ? await vscode.window.showInputBox({
      prompt: "Exact canonical native executable absolute paths, separated by semicolons. Programs are NOT sandboxed and run as this OS account.",
    }) : "";
    if (programsText === undefined) return;
    const peers = await vscode.window.showQuickPick(status.peers.map((peer: any) => ({
      label: peer.label, id: peer.id, detail: `${peer.backendId} / ${peer.accountId} / SHA256 ${peer.certificateSha256}`,
    })), { title: "Independent receiving grant: allow ONLY these verified peer identities", canPickMany: true });
    if (!peers) return;
    const local = await vscode.window.showQuickPick([
      { label: "Do not grant local Chat filesystem/process authority", value: false },
      { label: "Also grant these tools to local Chat (writes/programs still require Chat approval)", value: true },
    ], { title: "Separate local execution permission" });
    if (!local) return;
    const configuration = { key, cert, cwd, host, port: Number(portText), tools: tools.map(tool => tool.id),
      programs: programsText.split(";").map(value => value.trim()).filter(Boolean), peers: peers.map((peer: any) => peer.id), local: local.value };
    if (!await review(`${JSON.stringify(configuration, null, 2)}\nCertificate paths stay local. Executables may read/write outside the file scope and access the network. No tool authority is inherited from Root ownership. First configure with no peers to export an identity, exchange public identities, then reconfigure the independent inbound allowlist.`)) return;
    const endpoint = await call("configure", { ...configuration, reviewed: true });
    if (await vscode.window.showInformationMessage(`Receiver identity: ${JSON.stringify(endpoint)}`, "Copy public endpoint identity") === "Copy public endpoint identity")
      await vscode.env.clipboard.writeText(JSON.stringify(endpoint));
    return;
  }
  if (action.id === "select" || action.id === "local") {
    assertCurrent();
    const chats = await accountApplicationRequest(child, "chat", { operation: "list", arguments: {} });
    const list: Array<{ title?: string; id: string }> = Array.isArray(chats) ? chats : chats.chats || [];
    const chat = await vscode.window.showQuickPick(list.map((item: any) => ({ label: item.title || item.id, id: item.id })),
      { title: "Select the exact owning canonical Chat (not the active editor)" });
    if (!chat) return;
    if (action.id === "local") {
      if (await review(`Explicitly select LOCAL execution for Chat ${chat.id}. Old remote-bound turns remain invalid; this does not replay unfinished work.`))
        await call("local", { chatId: chat.id, reviewed: true });
      return;
    }
    const peer = await vscode.window.showQuickPick<{ label: string; id: string; detail: string }>(status.peers.map((item: any) => ({ label: item.label, id: item.id,
      detail: `${item.backendId} / ${item.accountId} @ ${item.host}:${item.port}` })), { title: "Select paired execution backend" });
    if (!peer) return;
    // Persist unavailable-remote first. A failed handshake must never leave the old local target active.
    const inspected = await call("inspect-target", { chatId: chat.id, targetId: peer.id });
    const tools = await vscode.window.showQuickPick(portalNodeToolNames.map(name => ({ label: name, id: name })),
      { title: "Explicitly enable these ordinary tools for this Chat on the selected backend", canPickMany: true });
    if (!tools?.length) return;
    if (!await review(`Exact authenticated receiver context:\n${JSON.stringify(inspected.context, null, 2)}\nChat: ${chat.id}\nTools: ${tools.map(tool => tool.id).join(", ")}\nAuthorizes sharing only these tool arguments with that exact backend context. Incoming permission is independently controlled by the receiver.`)) return;
    await call("select-target", { chatId: chat.id, context: inspected.context, tools: tools.map(tool => tool.id), reviewed: true });
    return;
  }
  if (await review(`${action.label}. Existing selected targets never silently become local.`))
    await call(action.id, { reviewed: true });
}
