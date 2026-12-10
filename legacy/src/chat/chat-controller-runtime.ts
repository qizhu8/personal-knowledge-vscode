import type * as vscode from "vscode";
import type { ApiChatTool } from "./api-chat-client";
import type { createBuiltinTools } from "./api-chat-tools";
import type { ApiConversation } from "./api-chat-store";
import type { ManagedChatMcp } from "./api-chat-mcp";
import type { ChatNativePorts } from "./chat-native-ports";
import type { PluginLifecycleGate } from "../runtime/plugin-lifecycle";
import type { DevelopmentTaskExecutionGate } from "./development-task-contract";
import type { ChatManagerBackend } from "./chat-manager-policy";
import type {
  DevelopmentTaskChildScope, DevelopmentTaskExecution,
} from "./development-task-harness";

export interface ChatDevelopmentTaskToolObserver {
  observe<T>(name: string, args: Readonly<Record<string, unknown>>,
    start: (scope: DevelopmentTaskChildScope) => Pick<DevelopmentTaskExecution<T>, "result" | "settled">): Promise<T>;
}

export interface ChatControllerRetirement {
  /** Retires only this business generation; never drains or reopens its authority owner. */
  commit(): void;
  release(): void;
}

export class UnsupportedChatHostCapabilityError extends Error {
  constructor(readonly capability: string) {
    super(`This Chat host does not support ${capability}. No native operation was performed.`);
    this.name = "UnsupportedChatHostCapabilityError";
  }
}

export interface ChatControllerContext {
  readonly extensionPath: string;
  readonly globalStorageUri: { readonly fsPath: string };
  readonly workspaceState: Pick<vscode.Memento, "get" | "update">;
  readonly globalState: Pick<vscode.Memento, "get" | "update">;
  readonly secrets: Pick<vscode.SecretStorage, "get" | "store" | "delete">;
  readonly subscriptions: vscode.Disposable[];
}

export interface ChatWorkspaceFolder {
  readonly uri: Pick<vscode.Uri, "scheme" | "fsPath" | "toString">;
  readonly name: string;
  readonly index: number;
}

/** Capabilities supplied by the owner of the controller, not an emulated VS Code module. */
export interface ChatControllerRuntime {
  readonly manager?: ChatManagerBackend;
  readonly taskTree?: DevelopmentTaskExecutionGate;
  readonly   lifecycle?: PluginLifecycleGate;
  hasLifecycleReceipts?(): boolean;
  /** Explicit owner namespace; omitted for existing workspace-derived native storage. */
  readonly storageNamespace?: string;
  knowledgeRoot(): string;
  configuration(): Pick<vscode.WorkspaceConfiguration, "get" | "update">;
  workspaceFolders(): readonly ChatWorkspaceFolder[];
  isTrusted(): boolean;
  readonly language: string;
  readonly version: string;
  readonly dialogs: Pick<typeof vscode.window, "showQuickPick" | "showWarningMessage" | "showInformationMessage" |
    "showErrorMessage" | "showInputBox"> & { assertAvailable?(): void };
  render(view: vscode.WebviewView, context: ChatControllerContext, restoreNavigation?: boolean): void;
  publishFullState?(view: vscode.WebviewView, state: Record<string, unknown>, projection: { id: string; revision: number },
    coverage?: readonly import("./chat-text-projection").InlineTextCoverage[]): void;
  publishTextAppend?(view: vscode.WebviewView, delta: Record<string, unknown>,
    cursor: import("./chat-text-projection").TextCursor, prefix: string): void;
  readonly textProjectionSupported?: boolean;
  isTextProjectionView?(view: vscode.WebviewView): boolean;
  isTerminalTextView?(view: vscode.WebviewView): boolean;
  sealTextCheckpoint?(view: vscode.WebviewView, value: import("./chat-text-projection").TerminalTextSeal): Promise<void>;
  builtinTools(...args: Parameters<typeof createBuiltinTools>): ApiChatTool[];
  /** Final ordinary-tool routing, before capability aliases; selected remote failures must not fall back locally. */
  bindExecutionTools?(chatId: string, tools: ApiChatTool[], observer?: ChatDevelopmentTaskToolObserver): ApiChatTool[];
  remoteExecutionSelected?(chatId: string): boolean;
  executionTargetIdentity?(chatId: string): string;
  initializeChat?(chat: ApiConversation): void;
  readonly nativeMcp?: boolean;
  readonly nativeToolsAvailable?: boolean;
  connectMcp?(signal: AbortSignal): Promise<ManagedChatMcp>;
  focusChat?(): PromiseLike<unknown>;
  actionRequest(method: string, params: Record<string, unknown>): Promise<any>;
  memoryPython(): { path: string; valid: boolean; error: string };
  /** Native-only operations must be rejected explicitly by independent hosts. */
  readonly native: ChatNativePorts;
}

export function requireNativeChatHost(): typeof vscode {
  try { return require("../ui/browser-vscode") as typeof vscode; }
  catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "MODULE_NOT_FOUND"
      || !/Cannot find module ['"]vscode['"]/.test((error as Error).message)) throw error;
    throw new UnsupportedChatHostCapabilityError("VS Code integration");
  }
}

export function nativeChatControllerRuntime(context?: vscode.ExtensionContext): ChatControllerRuntime {
  const host = requireNativeChatHost();
  return {
    knowledgeRoot: () => (require("../knowledge/filestore") as typeof import("../knowledge/filestore")).getStorePath(),
    configuration: () => host.workspace.getConfiguration("personalKnowledge"),
    workspaceFolders: () => host.workspace.workspaceFolders || [],
    isTrusted: () => host.workspace.isTrusted,
    get language() { return host.env.language; },
    get version() { return host.version; },
    dialogs: host.window,
    nativeMcp: true,
    nativeToolsAvailable: true,
    render: (view, application, restore) => (require("./api-chat-shell") as typeof import("./api-chat-shell"))
      .renderApiChat(view, context || { extensionUri: host.Uri.file(application.extensionPath) }, restore),
    builtinTools: (...args) => (require("./api-chat-tools") as typeof import("./api-chat-tools")).createBuiltinTools(...args),
    focusChat: () => host.commands.executeCommand("personalKnowledge.apiChat.focus"),
    actionRequest: (method, params) => {
      if (!context) throw new UnsupportedChatHostCapabilityError("native Actions context");
      return (require("../runtime/application-policy") as typeof import("../runtime/application-policy"))
        .automationApplication().actionRequest(context, method, params);
    },
    memoryPython: () => (require("../mcp/mcp") as typeof import("../mcp/mcp")).detectMcpPython(),
    native: () => host,
  };
}
