import * as path from "node:path";
import * as vscode from "vscode";
import { readAccountMcpBinding } from "../mcp/mcp-account-binding";
import type { AccountPublicMcpDefinition } from "./account-application-protocol";

type Definition = { label: string; command: string; args: string[]; env: Record<string, string>; version: string };
type Provider = {
  onDidChangeMcpServerDefinitions: vscode.Event<void>;
  provideMcpServerDefinitions(): Promise<Definition[]>;
  resolveMcpServerDefinition(definition?: Definition): Promise<Definition>;
};
type NativeMcpApi = {
  lm?: { registerMcpServerDefinitionProvider(id: string, provider: Provider): vscode.Disposable };
  McpStdioServerDefinition?: new (label: string, command: string, args: string[], env: Record<string, string>,
    version: string) => Definition;
};

export function registerAccountNativeMcp(context: vscode.ExtensionContext, options: {
  root: string; assertCurrent(): void; definition(): Promise<AccountPublicMcpDefinition>;
}): void {
  const api = vscode as typeof vscode & NativeMcpApi;
  if (!api.lm?.registerMcpServerDefinitionProvider || !api.McpStdioServerDefinition) {
    console.warn("PKM_ACCOUNT_NATIVE_MCP_UNAVAILABLE: This host has no native MCP definition API. Use the reviewed stable CLI registration.");
    return;
  }
  const Constructor = api.McpStdioServerDefinition;
  const changed = new vscode.EventEmitter<void>();
  const allowed = () => {
    options.assertCurrent();
    const binding = readAccountMcpBinding();
    if (binding?.knowledgeRoot !== undefined && binding.knowledgeRoot !== options.root)
      throw new Error("PKM MCP belongs to another reviewed account Root; no definition was retargeted.");
    return binding?.registrationOwner !== "manual-user";
  };
  const definition = async () => {
    if (!allowed()) throw new Error("PKM MCP uses a manual registration; this native provider cannot replace it.");
    const launch = await options.definition();
    if (!allowed()) throw new Error("PKM MCP registration ownership changed during discovery.");
    if (!launch.enabled) {
      if (launch.reason === "review-required")
        console.warn("PKM_ACCOUNT_NATIVE_MCP_REVIEW_REQUIRED: Review account public MCP before connecting.");
      return;
    }
    if (!path.isAbsolute(launch.command) || launch.args.length !== 4
      || !path.isAbsolute(launch.args[0]) || launch.args[1] !== "--root" || launch.args[2] !== options.root
      || !["--read-only", "--writable"].includes(launch.args[3])
      || launch.env.ELECTRON_RUN_AS_NODE !== "1" || typeof launch.version !== "string")
      throw new Error("Account owner returned an invalid stable MCP definition; no legacy fallback was started.");
    return new Constructor("pkm", launch.command, launch.args, launch.env, launch.version);
  };
  const provider: Provider = {
    onDidChangeMcpServerDefinitions: changed.event,
    async provideMcpServerDefinitions() {
      if (!allowed()) return [];
      const current = await definition();
      return current ? [current] : [];
    },
    async resolveMcpServerDefinition() {
      const current = await definition();
      if (!current) throw new Error("Account public MCP is disabled or requires explicit review.");
      return current;
    },
  };
  context.subscriptions.push(changed, api.lm.registerMcpServerDefinitionProvider("personalKnowledge.pkm", provider),
    vscode.commands.registerCommand("personalKnowledge.startPkmMcp", async () => {
      await provider.resolveMcpServerDefinition();
      changed.fire();
      await vscode.commands.executeCommand("workbench.mcp.startServer", "uone.personal-knowledge/pkm", { waitForLiveTools: true });
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration("personalKnowledge")) changed.fire();
    }));
}
