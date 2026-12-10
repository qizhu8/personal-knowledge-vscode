import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { UnsupportedChatHostCapabilityError } from "../chat/chat-controller-runtime";
import type * as vscode from "vscode";
import type { NativeModelCapability, NativeToolCapability, NativePlatformCapability, NativeModelHost, NativeToolHost } from "../chat/chat-native-ports";
import { accountNativeCapabilities } from "./account-application-protocol";
import type { ReviewedAccountSdkHostFactory } from "./account-sdk-host";
export { accountNativeCapabilities } from "./account-application-protocol";

type Json = Record<string, any>;
type Capability = typeof accountNativeCapabilities[number];
export interface AccountNativeCapabilityEvent {
  type: "account-native-capability";
  clientId: string;
  requestId: string;
  operation: "review" | "models.discover" | "models.countTokens" | "models.infer" | "sdk.githubSession" | "editor.context" | "debug.inspect" | "cancel";
  arguments: Json;
}
const object = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const uuid = /^[a-f0-9-]{36}$/;

class Cancellation {
  private listeners = new Set<() => void>();
  private cancelled = false;
  readonly token: vscode.CancellationToken;
  constructor() {
    const owner = this;
    this.token = {
      get isCancellationRequested() { return owner.cancelled; },
      onCancellationRequested(listener, thisArgs, disposables) {
        const call = () => { listener.call(thisArgs, undefined); };
        owner.listeners.add(call);
        if (owner.cancelled) call();
        const disposable = { dispose() { owner.listeners.delete(call); } };
        disposables?.push(disposable);
        return disposable;
      },
    };
  }
  cancel() { if (this.cancelled) return; this.cancelled = true; for (const listener of this.listeners) listener(); }
  dispose() { this.listeners.clear(); }
}
class TextPart { constructor(readonly value: string) {} }
class ToolCallPart { constructor(readonly callId: string, readonly name: string, readonly input: object) {} }
class ToolResultPart { constructor(readonly callId: string, readonly content: unknown[]) {} }
class DataPart { constructor(readonly data: Uint8Array, readonly mimeType: string) {} }
type ResponsePart = TextPart | ToolCallPart | DataPart;
type Stream = { sequence: number; bytes: number; queue: ResponsePart[]; done: boolean; error?: Error;
  wake?(): void; cancel?(): void };

/** Explicit native-client authority, distinct from merely attaching a presentation surface. */
export function createAccountNativeCapabilities(options: {
  root: string; workspacePaths: readonly string[];
  assertCurrent(): void;
  send(event: AccountNativeCapabilityEvent): void;
  markUncertain(detail: string): void;
}) {
  type Attachment = { clientId: string; generation: string; capabilities: Set<Capability>;
    sdk?: { schema: "pkm.account.native-sdk-runtime/v1"; appRoot: string }; sdkRevoked?: boolean;
    githubAccountId?: string; sdkListeners: Set<() => void> };
  let attached: Attachment | undefined;
  let reviewing: { clientId: string; generation: string } | undefined, closed = false;
  const pending = new Map<string, { clientId: string; operation: AccountNativeCapabilityEvent["operation"];
    resolve(value: unknown): void; reject(error: Error): void; revoke(error: Error): void;
    timer: NodeJS.Timeout; stream?: Stream }>();
  const unknownErrors = new WeakSet<object>();
  const unknown = (message: string) => { const error = new Error(message); unknownErrors.add(error); return error; };
  const models = new Map<string, Json>();
  const check = () => {
    options.assertCurrent();
    if (closed) throw new Error("Native capability attachment is closed.");
  };
  const requestObserved = (clientId: string, operation: AccountNativeCapabilityEvent["operation"], args: Json,
    token?: vscode.CancellationToken, stream?: Stream): { result: Promise<any>; actual: Promise<any> } => {
    check();
    if (pending.size >= 32) throw new Error("Native capability request budget exhausted.");
    if (token?.isCancellationRequested) throw new Error("Native request cancelled before dispatch.");
    if (Buffer.byteLength(JSON.stringify(args)) > 900 * 1024) throw new Error("Native capability request exceeds its IPC budget; no request was sent.");
    const requestId = randomUUID();
    let cancellation: { dispose(): void } | undefined;
    let publicResolve!: (value: any) => void, publicReject!: (error: Error) => void;
    const result = new Promise<any>((resolve, reject) => { publicResolve = resolve; publicReject = reject; });
    const actual = new Promise<any>((resolve, reject) => {
      let revoked: Error | undefined;
      const finish = (error?: Error, value?: unknown) => {
        const item = pending.get(requestId);
        if (!item) return;
        pending.delete(requestId); clearTimeout(item.timer); cancellation?.dispose();
        const failure = revoked || error;
        if (stream) { stream.done = true; stream.error = failure; stream.wake?.(); }
        if (failure) { publicReject(failure); reject(failure); }
        else { publicResolve(value); resolve(value); }
      };
      const uncertain = () => {
        if (operation === "models.infer" || operation === "sdk.githubSession")
          options.markUncertain("An attached native model/authentication request has an unconfirmed outcome. No replay or clean owner handoff is safe.");
      };
      const notifyCancellation = () => {
        try { options.send({ type: "account-native-capability", clientId, requestId, operation: "cancel", arguments: {} }); }
        catch {}
      };
      const cancel = () => {
        if (!pending.has(requestId)) return;
        revoke(unknown("Native capability request cancelled; actual custody remains held until the original producer replies."));
        notifyCancellation();
      };
      const revoke = (error: Error) => {
        if (revoked) return;
        revoked = error; clearTimeout(timer);
        uncertain(); publicReject(error);
      };
      const timer = setTimeout(() => {
        revoke(unknown("Native capability deadline expired; actual custody remains held and no terminal result was inferred."));
        notifyCancellation();
      },
        operation === "models.infer" ? 1_800_000 : 120_000);
      timer.unref();
      pending.set(requestId, { clientId, operation, resolve: value => finish(undefined, value), reject: error => finish(error), revoke, timer, stream });
      if (stream) stream.cancel = cancel;
      cancellation = token?.onCancellationRequested(cancel);
      if (!pending.has(requestId)) { cancellation?.dispose(); return; }
      try { options.send({ type: "account-native-capability", clientId, requestId, operation, arguments: args }); }
      catch { revoke(unknown("Reviewed native capability delivery is unconfirmed; original custody is quarantined.")); }
    });
    void result.catch(() => {}); void actual.catch(() => {});
    return { result, actual };
  };
  const request = (clientId: string, operation: AccountNativeCapabilityEvent["operation"], args: Json) =>
    requestObserved(clientId, operation, args).result;
  const requireClient = (capability: Capability) => {
    check();
    if (!attached?.capabilities.has(capability)) throw new UnsupportedChatHostCapabilityError(`reviewed attached native ${capability}`);
    return attached;
  };
  const invoke = async (capability: Capability, operation: AccountNativeCapabilityEvent["operation"], args: Json,
    token?: vscode.CancellationToken, stream?: Stream) => {
    const client = requireClient(capability);
    const value = await requestObserved(client.clientId, operation, args, token, stream).actual;
    check();
    if (attached !== client) throw new Error("Native capability attachment changed; no result was retargeted.");
    return value;
  };
  const part = (value: any): Json => {
    if (value instanceof TextPart) return { kind: "text", value: value.value };
    if (value instanceof ToolCallPart) return { kind: "tool-call", callId: value.callId, name: value.name, input: value.input };
    if (value instanceof ToolResultPart) return { kind: "tool-result", callId: value.callId, content: value.content.map(part) };
    if (value instanceof DataPart) return { kind: "data", mimeType: value.mimeType, data: Buffer.from(value.data).toString("base64") };
    throw new Error("Unsupported native model part; no opaque object was forwarded.");
  };
  const message = (value: any): Json => {
    if (typeof value === "string") return { text: value };
    if (object(value) && typeof value.content === "string" && [1, 2].includes(value.role))
      return { role: value.role, content: [{ kind: "text", value: value.content }], ...(typeof value.name === "string" ? { name: value.name } : {}) };
    if (!object(value) || !Array.isArray(value.content) || ![1, 2].includes(value.role))
      throw new Error("Unsupported native model message.");
    return { role: value.role, content: value.content.map(part), ...(typeof value.name === "string" ? { name: value.name } : {}) };
  };
  const responsePart = (entry: unknown): ResponsePart => {
    if (!object(entry)) throw new Error("Invalid native inference part.");
    if (entry.kind === "text" && typeof entry.value === "string" && Buffer.byteLength(entry.value) <= 64 * 1024)
      return new TextPart(entry.value);
    if (entry.kind === "tool-call" && typeof entry.callId === "string" && entry.callId.length <= 512
      && typeof entry.name === "string" && entry.name.length <= 512 && object(entry.input)
      && Buffer.byteLength(JSON.stringify(entry.input)) <= 32 * 1024)
      return new ToolCallPart(entry.callId, entry.name, entry.input);
    if (entry.kind === "data" && ["image/png", "image/jpeg"].includes(entry.mimeType) && typeof entry.data === "string"
      && entry.data.length <= 768 * 1024 && /^[A-Za-z0-9+/]*={0,2}$/.test(entry.data))
      return new DataPart(Buffer.from(entry.data, "base64"), entry.mimeType);
    throw new Error("Unsupported or oversized native inference part; no opaque result was accepted.");
  };
  const iterate = async function* (stream: Stream): AsyncGenerator<ResponsePart> {
    try {
      for (;;) {
        const next = stream.queue.shift();
        if (next) {
          stream.bytes -= next instanceof DataPart ? next.data.length : Buffer.byteLength(JSON.stringify(next));
          yield next; continue;
        }
        if (stream.done) { if (stream.error) throw stream.error; return; }
        await new Promise<void>(resolve => { stream.wake = resolve; });
        stream.wake = undefined;
      }
    } finally { if (!stream.done) stream.cancel?.(); }
  };
  const tools = () => [
    ...(attached?.capabilities.has("editor-context") ? [{
      name: "account_editor_context", description: "Read the attached native editor's current document and selection within the reviewed workspace.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    }] : []),
    ...(attached?.capabilities.has("debug-inspection") ? [{
      name: "account_debug_inspect", description: "Inspect attached native debug session metadata. Does not launch, evaluate, mutate or send arbitrary DAP requests.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    }] : []),
  ];
  const host = {
    isUnknownSettlement(error: unknown) {
      for (let depth = 0; error && typeof error === "object" && depth < 8; depth++) {
        if (unknownErrors.has(error)) return true;
        error = (error as { cause?: unknown }).cause;
      }
      return false;
    },
    CancellationTokenSource: Cancellation,
    LanguageModelTextPart: TextPart, LanguageModelToolCallPart: ToolCallPart,
    LanguageModelToolResultPart: ToolResultPart, LanguageModelDataPart: DataPart,
    LanguageModelChatMessage: {
      User: (content: string, name?: string): vscode.LanguageModelChatMessage => ({ role: 1, content, name }),
      Assistant: (content: string, name?: string): vscode.LanguageModelChatMessage => ({ role: 2, content, name }),
    },
    workspace: { get isTrusted() { check(); return true; } },
    lm: {
      get tools() { check(); return tools(); },
      async selectChatModels(selector?: { vendor?: string }) {
        const values = await invoke("models", "models.discover", { vendor: selector?.vendor || null });
        if (!Array.isArray(values) || values.length > 100) throw new Error("Invalid reviewed native model catalog.");
        models.clear();
        return values.map(value => {
          if (!object(value) || typeof value.id !== "string" || !value.id || value.id.length > 512
            || typeof value.vendor !== "string" || !/^[a-zA-Z0-9._-]{1,128}$/.test(value.vendor)
            || value.vendor === "copilotcli" || value.vendor === "copilot-sdk" || typeof value.name !== "string"
            || !Number.isSafeInteger(value.maxInputTokens) || value.maxInputTokens < 256)
            throw new Error("Invalid reviewed native model identity or limits.");
          const key = `${value.vendor}:${value.id}`;
          if (models.has(key)) throw new Error("Duplicate native model identity.");
          const model = { id: value.id, vendor: value.vendor, name: value.name.slice(0, 512),
            family: String(value.family || ""), version: String(value.version || ""),
            maxInputTokens: value.maxInputTokens, maxOutputTokens: value.maxOutputTokens,
            capabilities: { ...(value.capabilities?.toolCalling === undefined ? {} : { toolCalling: value.capabilities.toolCalling === true }),
              imageInput: value.capabilities?.imageInput === true } };
          models.set(key, model);
          const current = () => {
            requireClient("models");
            if (models.get(key) !== model) throw new Error("Native model catalog changed; refresh explicitly before inference.");
          };
          return { ...model,
            async countTokens(input: vscode.LanguageModelChatMessage | string, token?: vscode.CancellationToken) {
              current();
              const count = await invoke("models", "models.countTokens", { model: { id: model.id, vendor: model.vendor }, input: message(input) }, token);
              if (!Number.isSafeInteger(count) || count < 0) throw new Error("Native token count is unavailable.");
              return count;
            },
            async sendRequest(messages: vscode.LanguageModelChatMessage[], requestOptions: Json = {}, token?: vscode.CancellationToken) {
              current();
              const stream: Stream = { sequence: 0, bytes: 0, queue: [], done: false };
              void invoke("models", "models.infer", { model: { id: model.id, vendor: model.vendor },
                messages: messages.map(message), options: requestOptions, stream: true }, token, stream).catch(error => {
                stream.done = true; stream.error = error instanceof Error ? error : new Error("Native inference failed.");
                stream.wake?.();
              });
              const output = iterate(stream);
              return { stream: output, text: (async function* () {
                for await (const item of output) if (item instanceof TextPart) yield item.value;
              })() };
            } };
        });
      },
      async invokeTool(name: string, args: { input: Json }, token: vscode.CancellationToken) {
        if (!tools().some(tool => tool.name === name) || !object(args.input) || Object.keys(args.input).length)
          throw new Error("Native tool is outside the reviewed read-only capability contract.");
        const value = await invoke(name === "account_editor_context" ? "editor-context" : "debug-inspection",
          name === "account_editor_context" ? "editor.context" : "debug.inspect", {}, token);
        return { content: [new TextPart(JSON.stringify(value))] };
      },
    },
  };
  const revokeSdk = (client: Attachment) => {
    if (client.sdkRevoked) return;
    client.sdkRevoked = true;
    for (const listener of [...client.sdkListeners]) {
      try { listener(); }
      catch { options.markUncertain("An SDK authority revocation observer failed; clean owner handoff is not safe."); }
    }
    client.sdkListeners.clear();
  };
  const detach = (clientId: string) => {
    if (attached?.clientId === clientId) { revokeSdk(attached); attached = undefined; models.clear(); }
    if (reviewing?.clientId === clientId) reviewing = undefined;
    for (const item of [...pending.values()]) if (item.clientId === clientId) {
      options.markUncertain("Native client detached with original producer custody outstanding; no clean handoff was inferred.");
      item.revoke(unknown("Reviewed native client detached; original producer custody is quarantined, never replayed."));
    }
  };
  function native(capability: NativeModelCapability): NativeModelHost;
  function native(capability: NativeToolCapability): NativeToolHost;
  function native(capability: NativePlatformCapability): never;
  function native(capability: string): NativeModelHost & NativeToolHost {
    if (["native model discovery", "native model inference"].includes(capability)) {
      const client = requireClient("models");
      return new Proxy(host, { get(target, key, receiver) {
        if (key === "assertCurrent") return () => {
          check();
          if (attached !== client) throw new Error("The exact reviewed native model attachment changed.");
        };
        return Reflect.get(target, key, receiver);
      } });
    }
    else if (["native tool discovery", "native tools"].includes(capability)) {
      if (!attached || !tools().length) throw new UnsupportedChatHostCapabilityError("reviewed attached native tools");
    } else throw new UnsupportedChatHostCapabilityError(capability);
    return host;
  }
  return {
    status: () => ({ attached: !!attached, capabilities: [...(attached?.capabilities || [])], inFlight: pending.size }),
    get toolsAvailable() { return !!attached && (attached.capabilities.has("editor-context") || attached.capabilities.has("debug-inspection")); },
    native,
    reviewedSdkHost: ((binding) => {
      check();
      if (binding.root !== options.root || JSON.stringify(binding.workspacePaths) !== JSON.stringify(options.workspacePaths))
        throw new Error("SDK capability belongs to a different reviewed Root/workspace binding.");
      const client = requireClient("models"), metadata = client.sdk;
      if (!metadata || client.sdkRevoked) return undefined;
      const current = () => {
        check();
        if (attached !== client || client.sdkRevoked || client.sdk !== metadata)
          throw new Error("The exact reviewed SDK client/account/grant generation was revoked.");
      };
      const sdkRuntime = Object.freeze({ appRoot: metadata.appRoot, assertCurrent: current,
        onDidRevoke(listener: () => void) {
          current(); client.sdkListeners.add(listener);
          return { dispose() { client.sdkListeners.delete(listener); } };
        } });
      const getSession = (async (provider: string, scopes: readonly string[], parameters: vscode.AuthenticationGetSessionOptions = {}) => {
        current();
        if (provider !== "github" || JSON.stringify(scopes) !== '["user:email"]'
          || Object.keys(parameters).some(key => key !== "createIfNone" && key !== "silent")
          || parameters.createIfNone !== undefined && typeof parameters.createIfNone !== "boolean"
          || parameters.silent !== undefined && typeof parameters.silent !== "boolean")
          throw new Error("SDK authentication exceeds the independently reviewed GitHub session contract.");
        const session = await invoke("models", "sdk.githubSession", { interactive: parameters.createIfNone === true });
        current();
        if (session === undefined || session === null) {
          if (parameters.createIfNone === true) throw new Error("The reviewed interactive GitHub session request did not return a session.");
          return undefined;
        }
        if (!object(session) || typeof session.accessToken !== "string" || !session.accessToken || session.accessToken.length > 64 * 1024
          || typeof session.id !== "string" || !object(session.account) || typeof session.account.id !== "string"
          || !session.account.id || typeof session.account.label !== "string" || !Array.isArray(session.scopes)
          || !session.scopes.includes("user:email") || session.scopes.some((scope: unknown) => typeof scope !== "string"))
          throw new Error("Reviewed SDK authentication returned an invalid session.");
        if (client.githubAccountId && client.githubAccountId !== session.account.id) {
          revokeSdk(client);
          throw new Error("SDK GitHub account changed; a new independent native review is required.");
        }
        client.githubAccountId = session.account.id;
        return session as unknown as vscode.AuthenticationSession;
      }) as typeof vscode.authentication.getSession;
      return { assertCurrent: current, host: { sdkRuntime,
        env: Object.freeze({ appRoot: metadata.appRoot }), authentication: { getSession } } };
    }) satisfies ReviewedAccountSdkHostFactory,
    async control(clientId: string, operation: string, args: Json = {}): Promise<unknown> {
      if (!uuid.test(clientId)) throw new Error("A coordinator-bound native client identity is required.");
      if (operation === "stream") {
        const item = pending.get(String(args.requestId || ""));
        if (!item || item.clientId !== clientId || item.operation !== "models.infer" || !item.stream)
          throw new Error("Native inference stream is stale or belongs to another client.");
        const stream = item.stream;
        try {
          if (!Number.isSafeInteger(args.sequence) || args.sequence !== stream.sequence
            || !Array.isArray(args.parts) || args.parts.length < 1 || args.parts.length > 16)
            throw new Error("Native inference sequence changed; no part was replayed.");
          const parts = args.parts.map(responsePart);
          const bytes = parts.reduce((total: number, part: ResponsePart) =>
            total + (part instanceof DataPart ? part.data.length : Buffer.byteLength(JSON.stringify(part))), 0);
          if (stream.queue.length + parts.length > 64 || stream.bytes + bytes > 900 * 1024)
            throw new Error("Native inference exceeded its bounded consumer queue.");
          stream.sequence++; stream.bytes += bytes; stream.queue.push(...parts); stream.wake?.();
          return { sequence: args.sequence };
        } catch (error) {
          options.markUncertain("Native inference stream ownership or delivery is unconfirmed; no replay or clean handoff was inferred.");
          stream.cancel?.();
          throw error;
        }
      }
      if (operation === "reply") {
        const item = pending.get(String(args.requestId || ""));
        if (!item || item.clientId !== clientId) throw new Error("Native capability response is stale or belongs to another client.");
        if (Buffer.byteLength(JSON.stringify(args.value ?? null)) > 900 * 1024) throw new Error("Native capability response exceeds its IPC budget.");
        if (args.ok === true && item.stream && (!object(args.value) || args.value.completed !== true
          || args.value.sequence !== item.stream.sequence)) {
          item.stream.cancel?.();
          throw new Error("Native inference completion does not match the delivered stream.");
        }
        if (args.ok === true) item.resolve(args.value);
        else item.reject(new Error("Reviewed native client rejected the capability request; no fallback or replay was attempted."));
        return;
      }
      if (operation === "detach") { detach(clientId); return; }
      if (operation === "sdk-revoke") {
        check();
        if (attached?.clientId !== clientId || !attached.capabilities.has("models"))
          throw new Error("SDK revocation belongs to a different native attachment.");
        revokeSdk(attached);
        return;
      }
      check();
      if (operation !== "attach" || !Array.isArray(args.capabilities) || !args.capabilities.length
        || args.capabilities.some((id: unknown) => !accountNativeCapabilities.includes(id as Capability))
        || new Set(args.capabilities).size !== args.capabilities.length)
        throw new Error("Select exact supported native capabilities for independent review.");
      if (attached || reviewing) throw new Error("A native capability client is already attached or under review. Explicitly detach before changing authority.");
      if (pending.size) throw new Error("Unresolved original native capability custody prevents replacing reviewed client authority.");
      const capabilities = [...args.capabilities] as Capability[];
      const review = { clientId, generation: randomUUID() };
      reviewing = review;
      try {
        const answer = await request(clientId, "review", { root: options.root, workspacePaths: options.workspacePaths,
          capabilities, notice: "Native models may send reviewed Chat content to the selected provider. Models attachment also permits the bundled SDK runtime in isolated backend directories and reviewed GitHub user:email authentication access; no session/token persistence or logging. Editor/debug access is read-only and workspace-scoped. No arbitrary commands or DAP execution are delegated." });
        check();
        if (reviewing !== review) throw new Error("Native capability review was detached; no authority was retained.");
        if (answer !== true && (!object(answer) || answer.accepted !== true
          || Object.keys(answer).some(key => !["accepted", "sdkRuntime"].includes(key))))
          throw new Error("Native capability review declined.");
        let sdk: Attachment["sdk"];
        if (object(answer) && answer.sdkRuntime !== undefined) {
          const value = answer.sdkRuntime;
          if (!capabilities.includes("models") || !object(value)
            || Object.keys(value).sort().join() !== "appRoot,schema"
            || value.schema !== "pkm.account.native-sdk-runtime/v1" || typeof value.appRoot !== "string"
            || !value.appRoot || value.appRoot.length > 4096 || value.appRoot.includes("\0")
            || !path.isAbsolute(value.appRoot) || path.resolve(value.appRoot) !== value.appRoot)
            throw new Error("Native SDK metadata is not the canonical independently reviewed runtime.");
          sdk = Object.freeze({ schema: value.schema, appRoot: value.appRoot });
        }
        attached = { clientId, generation: randomUUID(), capabilities: new Set(capabilities), sdk, sdkListeners: new Set() };
        return { attached: true, capabilities, inFlight: pending.size };
      } finally { if (reviewing === review) reviewing = undefined; }
    },
    detach,
    dispose() {
      closed = true;
      if (attached) detach(attached.clientId);
      for (const item of [...pending.values()]) item.revoke(unknown("Native capability owner closed with original custody unresolved."));
    },
  };
}
