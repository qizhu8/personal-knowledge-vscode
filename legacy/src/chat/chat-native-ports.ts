import type * as vscode from "vscode";

export type NativeModelCapability = "native model discovery" | "native model inference";
export type NativeToolCapability = "native tool discovery" | "native tools";
export type NativePlatformCapability = "native commands" | "native window" | "native resources" | "editor workspace"
  | "editor filesystem" | "native picker decoration" | "desktop integration" | "native library actions"
  | "native progress" | "Copilot SDK discovery";

export interface CopilotSdkNativeHost {
  readonly env?: Pick<typeof vscode.env, "appRoot">;
  readonly authentication?: Pick<typeof vscode.authentication, "getSession">;
  readonly sdkRuntime?: {
    readonly appRoot: string;
    assertCurrent(): void;
    onDidRevoke(listener: () => void): { dispose(): void };
  };
  isUnknownSettlement?(error: unknown): boolean;
}

export interface NativeModelHost extends CopilotSdkNativeHost {
  assertCurrent?(): void;
  readonly lm: Pick<typeof vscode.lm, "selectChatModels">;
  readonly CancellationTokenSource: new () => Pick<vscode.CancellationTokenSource, "token" | "cancel" | "dispose">;
  readonly LanguageModelChatMessage: Pick<typeof vscode.LanguageModelChatMessage, "User" | "Assistant">;
  readonly LanguageModelTextPart?: new (value: string) => { value: string };
  readonly LanguageModelToolCallPart?: new (callId: string, name: string, input: object) => { callId: string; name: string; input: object };
  readonly LanguageModelToolResultPart?: new (callId: string, content: unknown[]) => { callId: string; content: unknown[] };
  readonly LanguageModelDataPart?: new (data: Uint8Array, mimeType: string) => { data: Uint8Array; mimeType: string };
}

export interface NativeToolHost {
  readonly workspace: Pick<typeof vscode.workspace, "isTrusted">;
  readonly CancellationTokenSource: new () => Pick<vscode.CancellationTokenSource, "token" | "cancel" | "dispose">;
  readonly LanguageModelTextPart?: new (value: string) => { value: string };
  readonly lm?: {
    selectChatModels?: typeof vscode.lm.selectChatModels;
    readonly tools?: readonly { name: string; description: string; inputSchema?: object }[];
    invokeTool?(name: string, options: { input: Record<string, unknown>; toolInvocationToken: undefined },
      token: vscode.CancellationToken): Thenable<{ content: readonly unknown[] }>;
  };
}

/** Portable adapters implement only these reviewed ports; platform UI remains native-only. */
export interface ChatNativePorts {
  (capability: NativeModelCapability): NativeModelHost;
  (capability: NativeToolCapability): NativeToolHost;
  (capability: NativePlatformCapability): typeof vscode;
}
