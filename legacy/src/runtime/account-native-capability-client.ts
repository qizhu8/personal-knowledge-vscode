import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import type { VscodeChatModel } from "../chat/api-chat-vscode";
import type { AccountBackendChild } from "./account-backend";
import { accountApplicationRequest } from "./account-application-client";
import { accountNativeCapabilities, type AccountNativeCapabilityEvent } from "./account-native-capabilities";

type Json = Record<string, unknown>;
type Capability = typeof accountNativeCapabilities[number];
type NativePart = { value?: string; callId?: string; name?: string; input?: unknown; data?: Uint8Array; mimeType?: string };
const object = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const within = (file: string, root: string) => file === root || file.startsWith(root + path.sep);
const api: typeof vscode & {
  LanguageModelTextPart?: new (value: string) => NativePart;
  LanguageModelToolCallPart?: new (id: string, name: string, input: unknown) => NativePart;
  LanguageModelToolResultPart?: new (id: string, content: NativePart[]) => NativePart;
  LanguageModelDataPart?: new (data: Uint8Array, mimeType: string) => NativePart;
} = vscode;

/** Reviewed native effects only; Chat state, execution decisions and tool loops stay in the account owner. */
export async function attachAccountNativeCapabilityClient(child: AccountBackendChild, options: {
  root: string; workspacePaths: readonly string[]; capabilities: readonly Capability[];
  assertCurrent(): void; report(error: Error): void;
}): Promise<{ dispose(): Promise<void> }> {
  if (!child.clientId) throw new Error("Native capability review requires the coordinator's exact client identity.");
  const pending = new Map<string, vscode.CancellationTokenSource>();
  const models = new Map<string, VscodeChatModel>();
  let closed = false, reviewed = false;
  let sdkAppRoot: string | undefined, sdkRevoked = false, githubAccountId: string | undefined;
  const revokeSdk = () => {
    if (sdkRevoked || !sdkAppRoot) return;
    sdkRevoked = true;
    if (!closed && child.connected) void accountApplicationRequest(child, "native-capability", {
      operation: "sdk-revoke", arguments: {},
    }).catch(() => options.report(new Error("SDK authority revocation acknowledgement is unconfirmed.")));
  };
  const sdkSubscription = options.capabilities.includes("models") && typeof vscode.authentication?.onDidChangeSessions === "function"
    ? vscode.authentication.onDidChangeSessions(event => {
      if (event.provider.id !== "github" || !githubAccountId) return;
      revokeSdk();
    }) : undefined;
  const assertCurrent = () => {
    options.assertCurrent();
    if (closed || !child.connected) throw new Error("Reviewed native capability client is unavailable.");
  };
  const assertWorkspace = (filename: string) => {
    const file = fs.realpathSync(filename);
    if (!options.workspacePaths.some(root => within(file, root))
      || !vscode.workspace.workspaceFolders?.some(folder => ["file", "vscode-remote"].includes(folder.uri.scheme)
        && within(file, fs.realpathSync(folder.uri.fsPath))))
      throw new Error("Native context is outside both the reviewed owner scope and this client's open workspace.");
    return file;
  };
  const part = (value: unknown, depth = 0): NativePart => {
    if (!object(value) || depth > 8) throw new Error("Invalid native model part.");
    if (value.kind === "text" && typeof value.value === "string" && api.LanguageModelTextPart)
      return new api.LanguageModelTextPart(value.value);
    if (value.kind === "tool-call" && typeof value.callId === "string" && typeof value.name === "string"
      && object(value.input) && api.LanguageModelToolCallPart)
      return new api.LanguageModelToolCallPart(value.callId, value.name, value.input);
    if (value.kind === "tool-result" && typeof value.callId === "string" && Array.isArray(value.content)
      && api.LanguageModelToolResultPart)
      return new api.LanguageModelToolResultPart(value.callId, value.content.map(item => part(item, depth + 1)));
    if (value.kind === "data" && ["image/png", "image/jpeg"].includes(String(value.mimeType))
      && typeof value.data === "string" && /^[a-zA-Z0-9+/]*={0,2}$/.test(value.data) && api.LanguageModelDataPart)
      return new api.LanguageModelDataPart(Buffer.from(value.data, "base64"), String(value.mimeType));
    throw new Error("This native SDK does not support the reviewed model content; nothing was silently dropped.");
  };
  const message = (value: unknown): vscode.LanguageModelChatMessage | string => {
    if (!object(value)) throw new Error("Invalid native model message.");
    if (typeof value.text === "string") return value.text;
    if ((value.role !== 1 && value.role !== 2) || !Array.isArray(value.content) || value.content.length > 4096)
      throw new Error("Invalid native model role or content.");
    const plain = value.content.every(item => object(item) && item.kind === "text" && typeof item.value === "string");
    const content = plain ? value.content.map(item => object(item) ? String(item.value) : "").join("") : "";
    const name = typeof value.name === "string" ? value.name : undefined;
    const result = value.role === 1 ? vscode.LanguageModelChatMessage.User(content, name) : vscode.LanguageModelChatMessage.Assistant(content, name);
    if (api.LanguageModelTextPart) Object.assign(result, { content: value.content.map(item => part(item)) });
    else if (!plain) throw new Error("This native SDK supports text messages only.");
    return result;
  };
  const serialize = (value: unknown): Json => {
    if (!object(value)) throw new Error("Native provider returned an unsupported model part.");
    if (api.LanguageModelTextPart && value instanceof api.LanguageModelTextPart && typeof value.value === "string")
      return { kind: "text", value: value.value };
    if (api.LanguageModelToolCallPart && value instanceof api.LanguageModelToolCallPart
      && typeof value.callId === "string" && typeof value.name === "string" && object(value.input))
      return { kind: "tool-call", callId: value.callId, name: value.name, input: value.input };
    if (api.LanguageModelDataPart && value instanceof api.LanguageModelDataPart && value.data instanceof Uint8Array
      && ["image/png", "image/jpeg"].includes(String(value.mimeType)))
      return { kind: "data", data: Buffer.from(value.data).toString("base64"), mimeType: value.mimeType };
    throw new Error("Native provider returned an unsupported model part; no opaque result was forwarded.");
  };
  const model = (value: unknown) => {
    if (!object(value) || typeof value.id !== "string" || typeof value.vendor !== "string")
      throw new Error("Choose an exactly discovered native model.");
    const selected = models.get(`${value.vendor}:${value.id}`);
    if (!selected) throw new Error("Native model catalog changed; discover and select the model again.");
    return selected;
  };
  const execute = async (event: AccountNativeCapabilityEvent, cancellation: vscode.CancellationTokenSource): Promise<unknown> => {
    assertCurrent();
    const args: Json = event.arguments;
    if (event.operation === "review") {
      if (reviewed || args.root !== options.root || JSON.stringify(args.workspacePaths) !== JSON.stringify(options.workspacePaths)
        || JSON.stringify(args.capabilities) !== JSON.stringify(options.capabilities))
        throw new Error("Native capability review does not match this exact client, Root and scope.");
      const answer = await vscode.window.showWarningMessage("Attach these native capabilities to the account Backend?",
        { modal: true, detail: `Knowledge Root: ${options.root}\nWorkspaces: ${options.workspacePaths.join(", ")}\nCapabilities: ${options.capabilities.join(", ")}\n\nModel requests send selected Chat content to the selected native provider.${options.capabilities.includes("models") ? "\nModels also permits this VS Code installation's bundled Copilot SDK runtime in isolated backend directories and GitHub user:email session access, including an explicit sign-in prompt when needed. GitHub credentials remain transient, are not logged or persisted, and this authority ends if the client, account or reviewed grant changes." : ""}\nEditor/debug context is read-only and limited to the reviewed workspace. No arbitrary commands, debug evaluation or launch authority is granted. Closing this window removes these capabilities; accepted provider work may be unconfirmed and is never replayed.` },
        "Attach reviewed native capabilities");
      assertCurrent();
      reviewed = answer === "Attach reviewed native capabilities";
      if (reviewed && options.capabilities.includes("models") && typeof vscode.authentication?.getSession === "function"
        && typeof vscode.env?.appRoot === "string" && vscode.env.appRoot.length <= 4096
        && path.isAbsolute(vscode.env.appRoot) && path.resolve(vscode.env.appRoot) === vscode.env.appRoot) {
        sdkAppRoot = vscode.env.appRoot;
        return { accepted: true, sdkRuntime: { schema: "pkm.account.native-sdk-runtime/v1", appRoot: sdkAppRoot } };
      }
      return reviewed;
    }
    if (!reviewed) throw new Error("Native capability review has not completed.");
    if (event.operation.startsWith("models.") && !options.capabilities.includes("models"))
      throw new Error("Native models were not reviewed.");
    if (event.operation === "sdk.githubSession") {
      if (!options.capabilities.includes("models") || !sdkAppRoot || sdkRevoked || vscode.env.appRoot !== sdkAppRoot
        || Object.keys(args).join() !== "interactive" || typeof args.interactive !== "boolean")
        throw new Error("GitHub authentication does not match the exact reviewed SDK runtime/grant.");
      const session = args.interactive
        ? await vscode.authentication.getSession("github", ["user:email"], { createIfNone: true })
        : await vscode.authentication.getSession("github", ["user:email"], { silent: true });
      assertCurrent();
      if (sdkRevoked || vscode.env.appRoot !== sdkAppRoot || cancellation.token.isCancellationRequested)
        throw new Error("SDK authentication authority was revoked before the original session request settled.");
      if (!session) return null;
      if (!session.account.id || !session.scopes.includes("user:email")
        || githubAccountId && githubAccountId !== session.account.id) {
        revokeSdk();
        throw new Error("GitHub account/grant changed; independent native review is required.");
      }
      githubAccountId = session.account.id;
      return { id: session.id, accessToken: session.accessToken, account: { id: session.account.id, label: session.account.label },
        scopes: [...session.scopes] };
    }
    if (event.operation === "models.discover") {
      if (!vscode.lm?.selectChatModels) throw new Error("The native Language Model API is unavailable.");
      const vendor = typeof args.vendor === "string" ? args.vendor : undefined;
      const values = await vscode.lm.selectChatModels(vendor ? { vendor } : {});
      assertCurrent();
      models.clear();
      const catalog = values.filter(item => !["copilotcli", "copilot-sdk"].includes(item.vendor));
      if (catalog.length > 100) throw new Error("Native model catalog exceeds its reviewed budget.");
      return catalog.map(item => {
        const key = `${item.vendor}:${item.id}`;
        if (models.has(key)) throw new Error("Native model identity is ambiguous.");
        const current: VscodeChatModel = item;
        models.set(key, current);
        return { id: current.id, vendor: current.vendor, name: current.name, family: current.family,
          version: current.version, maxInputTokens: current.maxInputTokens,
          maxOutputTokens: current.maxOutputTokens, capabilities: current.capabilities };
      });
    }
    if (event.operation === "models.countTokens") return model(args.model).countTokens(message(args.input), cancellation.token);
    if (event.operation === "models.infer") {
      const assertInference = () => {
        assertCurrent();
        if (cancellation.token.isCancellationRequested) throw new Error("Native provider completion is unconfirmed after cancellation.");
      };
      assertInference();
      if (!Array.isArray(args.messages) || args.messages.length > 4096 || !object(args.options))
        throw new Error("Invalid reviewed native inference.");
      const selected = model(args.model);
      const messages = args.messages.map(value => {
        const result = message(value);
        if (typeof result === "string") throw new Error("Native inference requires a role-bound message.");
        return result;
      });
      if (Object.keys(args.options).some(key => !["justification", "tools", "modelOptions"].includes(key)))
        throw new Error("Native request options exceed the reviewed inference contract.");
      const response: vscode.LanguageModelChatResponse & { stream?: AsyncIterable<unknown> } =
        await selected.sendRequest(messages, { ...args.options,
          justification: "Allow the reviewed account-owned PKM Chat to use its selected model and context." }, cancellation.token);
      const output: Json[] = [];
      let bytes = 0, sequence = 0;
      const accept = async (value: Json) => {
        bytes += Buffer.byteLength(JSON.stringify(value));
        if (bytes > 900 * 1024) throw new Error("Native inference exceeds the reviewed output budget; no continuation was replayed.");
        assertInference();
        if (args.stream === true) await accountApplicationRequest(child, "native-capability", {
          operation: "stream", arguments: { requestId: event.requestId, sequence: sequence++, parts: [value] },
        });
        else {
          const previous = output[output.length - 1];
          if (previous?.kind === "text" && value.kind === "text") previous.value = String(previous.value) + String(value.value);
          else output.push(value);
          if (output.length > 4096) throw new Error("Native inference part budget exhausted.");
        }
      };
      let forwardingFailure: unknown;
      const forward = async (value: unknown, text: boolean) => {
        if (forwardingFailure) return;
        try { await accept(text ? { kind: "text", value } : serialize(value)); }
        catch (error) { forwardingFailure = error; cancellation.cancel(); }
      };
      if (response.stream) for await (const value of response.stream) await forward(value, false);
      else for await (const value of response.text) await forward(value, true);
      if (forwardingFailure) throw forwardingFailure;
      assertInference();
      return args.stream === true ? { completed: true, sequence } : output;
    }
    if (event.operation === "editor.context") {
      if (!options.capabilities.includes("editor-context")) throw new Error("Native editor context was not reviewed.");
      const editor = vscode.window.activeTextEditor;
      if (!editor || !["file", "vscode-remote"].includes(editor.document.uri.scheme))
        throw new Error("No workspace-scoped native text editor is active.");
      const filename = assertWorkspace(editor.document.uri.fsPath);
      const content = editor.document.getText();
      if (Buffer.byteLength(content) > 256 * 1024) throw new Error("Active editor exceeds the reviewed context budget.");
      return { path: filename, version: editor.document.version, language: editor.document.languageId, content,
        selection: { start: editor.selection.start, end: editor.selection.end } };
    }
    if (event.operation === "debug.inspect") {
      if (!options.capabilities.includes("debug-inspection")) throw new Error("Native debug inspection was not reviewed.");
      const session = vscode.debug.activeDebugSession;
      if (!session?.workspaceFolder) throw new Error("No workspace-scoped native debug session is active.");
      return { id: session.id, name: session.name, type: session.type, workspace: assertWorkspace(session.workspaceFolder.uri.fsPath),
        execution: false };
    }
    throw new Error("Native capability operation is not part of the reviewed contract.");
  };
  const receive = (event: AccountNativeCapabilityEvent) => {
    if (event?.type !== "account-native-capability" || event.clientId !== child.clientId || closed) return;
    if (event.operation === "cancel") { pending.get(event.requestId)?.cancel(); return; }
    if (pending.has(event.requestId) || pending.size >= 32) { options.report(new Error("Native capability request budget or identity conflict.")); return; }
    const cancellation = new vscode.CancellationTokenSource();
    pending.set(event.requestId, cancellation);
    void (async () => {
      try {
        const value = await execute(event, cancellation);
        if (!closed) await accountApplicationRequest(child, "native-capability", {
          operation: "reply", arguments: { requestId: event.requestId, ok: true, value },
        });
      } catch {
        options.report(new Error("Reviewed native capability operation failed; provider diagnostics were not copied."));
        cancellation.cancel();
        if (!closed) await accountApplicationRequest(child, "native-capability", {
          operation: "reply", arguments: { requestId: event.requestId, ok: false },
        }).catch(() => options.report(new Error("Native capability failure acknowledgement is unconfirmed.")));
      } finally { pending.delete(event.requestId); cancellation.dispose(); }
    })();
  };
  child.on("message", receive);
  try { await accountApplicationRequest(child, "native-capability", { operation: "attach", arguments: { capabilities: options.capabilities } }); }
  catch (error) { closed = true; sdkSubscription?.dispose(); child.off("message", receive); throw error; }
  return { async dispose() {
    closed = true;
    sdkSubscription?.dispose();
    child.off("message", receive);
    for (const cancellation of pending.values()) cancellation.cancel();
    models.clear();
    if (child.connected) await accountApplicationRequest(child, "native-capability", { operation: "detach", arguments: {} });
  } };
}
