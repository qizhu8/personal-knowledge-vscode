import * as fs from "fs";
import * as path from "path";
import * as net from "net";
import * as os from "os";
import { promises as dns } from "dns";
import * as vscode from "vscode";
import type { SharedBrowserOptions } from "./shared-browser-server";
import { SharedBrowserHost } from "./shared-browser-host";

let closeActive: (() => Promise<void>) | undefined;
export async function closeSharedBrowserActivation(): Promise<void> { await closeActive?.(); }

export function registerSharedBrowserActivation(context: vscode.ExtensionContext, options: {
  root(): string;
  assertAdmission(): void;
  createClient: SharedBrowserOptions["createClient"];
  report: SharedBrowserOptions["report"];
  development?: {
    refreshChat(): Promise<void>;
    prepareRestart(): Promise<boolean>;
  };
}): void {
  let opening = false, disposed = false;
  const host = new SharedBrowserHost({
    assets: path.join(context.extensionPath, "dist", "webview"),
    authorization: () => {
      if (!vscode.workspace.isTrusted) throw new Error("Full PKM Browser access requires a trusted workspace.");
      return { root: options.root(),
        scope: (vscode.workspace.workspaceFolders || []).map(folder => folder.uri.toString()).sort().join("\n") };
    },
    assertAdmission: options.assertAdmission, createClient: options.createClient, report: options.report,
  });
  const stop = () => host.stop();
  closeActive = stop;
  const developmentNonce = process.env.PKM_BROWSER_DEVELOPMENT_NONCE;
  if ([vscode.ExtensionMode.Development, vscode.ExtensionMode.Test].includes(context.extensionMode) && developmentNonce && options.development) {
    const development = options.development;
    context.subscriptions.push(vscode.commands.registerCommand("_personalKnowledge.browserDevelopment", async (input: unknown) => {
      if (!input || typeof input !== "object" || !("nonce" in input) || input.nonce !== developmentNonce
        || !("action" in input) || disposed || !vscode.workspace.isTrusted)
        throw new Error("This browser development request is not authorized.");
      if (opening) throw new Error("PKM Browser is already changing.");
      opening = true;
      try {
        if (input.action === "start") {
          const server = host.connection || await host.start();
          return { origin: server.origin, token: server.token };
        }
        if (input.action === "refresh") {
          if (!host.connection) throw new Error("Start the browser development host first.");
          if ("chat" in input && input.chat === true) await development.refreshChat();
          host.refresh();
          return { refreshed: true };
        }
        if (input.action === "stop") {
          if (!await development.prepareRestart()) return { busy: true };
          await stop();
          return { stopped: true };
        }
        throw new Error("Unknown browser development action.");
      } catch (error) {
        options.report(error instanceof Error ? error : new Error(String(error)));
        throw error;
      } finally { opening = false; }
    }));
  }
  const readPem = async (label: string, privateKey = false): Promise<Buffer | undefined> => {
    const selected = await vscode.window.showOpenDialog({ title: label, canSelectMany: false, filters: { PEM: ["pem", "crt", "key"] } });
    if (!selected?.[0]) return undefined;
    const file = selected[0].fsPath, stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(file) !== path.resolve(file) || stat.size > 256 * 1024
      || privateKey && process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))
      throw new Error("Select a bounded regular PEM file. Private keys must be owned by this user and owner-only.");
    return fs.readFileSync(file);
  };
  context.subscriptions.push(vscode.commands.registerCommand("personalKnowledge.openSharedBrowser", async () => {
    if (opening || disposed) return;
    opening = true;
    try {
      if (!host.connection) {
        if (!vscode.workspace.isTrusted) throw new Error("Full PKM Browser access requires a trusted workspace.");
        const accepted = await vscode.window.showWarningMessage(
          "Full PKM Browser access controls this host's PKM, including knowledge changes, Chat, enabled tools and host-side actions. It is not the restricted Notes/transcript browser. Only connect trusted devices.",
          { modal: true }, "Allow full browser access");
        if (accepted !== "Allow full browser access") return;
        const mode = await vscode.window.showQuickPick([
          { label: "Local Access", id: "local", description: "Access only on this machine" },
          { label: "Local Network Access", id: "tls", description: "Access in Local Network" },
        ], { title: "Where do you want to use PKM?" });
        if (!mode) return;
        let tls: SharedBrowserOptions["tls"];
        if (mode.id === "tls") {
          const adapters = Object.entries(os.networkInterfaces()).flatMap(([name, entries]) => {
            const addresses = (entries || []).filter(entry => !entry.internal).map(entry => entry.address);
            return addresses.length ? [{ label: name, description: addresses.join(", "), addresses }] : [];
          });
          if (!adapters.length) throw new Error("No network connection is available. Connect to your local network and try again.");
          const adapter = await vscode.window.showQuickPick(adapters, {
            title: "Which network connection should PKM use?",
            placeHolder: "Choose the Wi-Fi, Ethernet or VPN connection your other devices use",
          });
          if (!adapter) return;
          const origin = await vscode.window.showInputBox({ title: "PKM address on your local network",
            value: `https://${os.hostname()}:8443`,
            prompt: "Use this computer's network name. Other devices must be able to find it. A matching browser security certificate is required.",
            validateInput: value => {
              try {
                const url = new URL(value);
                return url.protocol === "https:" && url.origin === value && url.port !== "0" && !url.username && !url.password
                  && !net.isIP(url.hostname.replace(/^\[|\]$/g, "")) && url.hostname !== "localhost" && !url.hostname.endsWith(".localhost")
                  ? undefined : "Use https:// followed by this computer's network name and optional port, without a page path or IP address.";
              } catch { return "Enter an address such as https://my-computer:8443."; }
            } });
          if (!origin) return;
          const hostname = new URL(origin).hostname;
          const addresses = await dns.lookup(hostname, { all: true }).catch((error: unknown) => {
            if (error instanceof Error && "code" in error && ["ENOTFOUND", "EAI_AGAIN"].includes(String(error.code)))
              throw Object.assign(new Error(`PKM could not find "${hostname}" on your network. Check the computer name and network connection, then try again.`), { cause: error });
            throw error;
          });
          const currentAddresses = new Set((os.networkInterfaces()[adapter.label] || [])
            .filter(entry => !entry.internal).map(entry => entry.address));
          const address = addresses.find(entry => adapter.addresses.includes(entry.address) && currentAddresses.has(entry.address))?.address;
          if (!address) throw new Error(`This network name does not point to the selected connection (${adapter.label}). Choose a matching network name or connection.`);
          const cert = await readPem("Select the browser security certificate for this computer's network name");
          if (!cert) return;
          const key = await readPem("Select the matching private key (keep this file secret)", true);
          if (!key) return;
          tls = { address, origin, cert, key };
        }
        await host.start(tls);
        if (disposed) return;
      }
      const active = host.connection;
      if (!active) throw new Error("PKM Browser did not start.");
      const selected = await vscode.window.showInformationMessage(
        `Open PKM at ${active.origin}/pkm/ and paste the access token to connect. Only share it with devices you trust. Access ends when PKM stops.`,
        "Copy access token and open", "Open browser", "Stop access");
      if (selected === "Stop access") { await stop(); return; }
      if (selected === "Copy access token and open") await vscode.env.clipboard.writeText(active.token);
      if (selected === "Copy access token and open" || selected === "Open browser")
        await vscode.env.openExternal(vscode.Uri.parse(active.origin + "/pkm/"));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      options.report(failure);
      await vscode.window.showErrorMessage(`PKM Browser: ${failure.message}`);
    } finally { opening = false; }
  }), { dispose: () => { disposed = true; void host.close().catch(options.report); } });
}
