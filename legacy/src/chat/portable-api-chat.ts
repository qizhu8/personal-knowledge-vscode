import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { UnsupportedChatHostCapabilityError, type ChatControllerContext, type ChatControllerRuntime } from "./chat-controller-runtime";
import type { ChatKnowledgeRetriever } from "./chat-retrieval";
import { loadChatRuntimePlugin } from "./chat-runtime-plugin-loader";
import type { PortableChatController } from "./chat-runtime-plugin-contract";
import { PluginLifecycleGate, PluginLifecycleJournal } from "../runtime/plugin-lifecycle";
import { assertPresentationLifecycle, createPresentationLifecycle, type PresentationLifecycle } from "../runtime/presentation-lifecycle";

const uiStagingOwners = new WeakMap<object, { assertCurrent(): void; ui: PresentationLifecycle }>();
const uiStagingRetirements = new WeakMap<object, {
  controller: PortableChatController; scope: object; take(): import("./chat-controller-runtime").ChatControllerRetirement;
}>();
export interface PortableUiRetirementCustody {
  assertCurrent(): void;
}
/** Only the coordinator holding the original private preparation and scope can take this permit. */
export function transferPortableUiRetirement(controller: PortableChatController, preparation: object, scope: object) {
  const held = uiStagingRetirements.get(preparation);
  if (!held || held.controller !== controller || held.scope !== scope)
    throw new Error("Retirement transfer requires the original controller, preparation and owner scope.");
  return held.take();
}
/** Owner-only reversible lifecycle fence; never exposes the retirement commit capability. */
export function preparePortableUiStaging(controller: PortableChatController, custody?: PortableUiRetirementCustody) {
  const owner = uiStagingOwners.get(controller);
  if (!owner) throw new Error("UI staging requires the actual enrolled portable owner.");
  owner.assertCurrent();
  const retirement = controller.prepareRetirement();
  let released = false, transferred = false, claimed = false;
  const release = () => {
    if (released) return;
    owner.ui.assertSettled();
    retirement.release(); released = true;
  };
  const preparation = {
    assertCurrent: owner.assertCurrent,
    enroll() {
      if (released || transferred) throw new Error("UI staging control issuer was released or transferred.");
      return owner.ui.enroll();
    },
    release() {
      if (transferred) throw new Error("UI staging retirement belongs to its publication coordinator.");
      release();
    },
  };
  if (custody) uiStagingRetirements.set(preparation, { controller, scope: custody, take() {
    owner.assertCurrent(); custody.assertCurrent();
    if (owner.ui.status().unknown) throw new Error("Stable UI custody has unknown effects.");
    if (released || claimed) throw new Error("Retirement ownership transfer is one-use.");
    claimed = true; transferred = true;
    let attempted = false, committed = false, returned = false;
    return Object.freeze({
      commit() {
        if (released || returned || attempted) throw new Error("Transferred retirement permit is no longer usable.");
        attempted = true;
        owner.assertCurrent(); custody.assertCurrent();
        if (owner.ui.status().unknown) throw new Error("Stable UI custody has unknown effects.");
        retirement.commit();
        committed = true;
      },
      release() {
        if (returned) return;
        returned = true;
        if (committed) { retirement.release(); released = true; }
        else transferred = false;
      },
    });
  } });
  return preparation;
}

export interface PortableApiChatOptions {
  manager?: ChatControllerRuntime["manager"];
  taskTree?: ChatControllerRuntime["taskTree"];
  presentationLifecycle?: PresentationLifecycle;
  runtimePlugin?: { directory: string; assertResource?(filename: string): void; assertEffect?(): void };
  context: ChatControllerContext;
  /** Existing owner/custody admission. This factory neither adopts nor registers a Root. */
  authorization: { root: string; assertCurrent(): void };
  workspacePaths: readonly string[];
  isTrusted(): boolean;
  configuration: ChatControllerRuntime["configuration"];
  dialogs: ChatControllerRuntime["dialogs"];
  render: ChatControllerRuntime["render"];
  retrieval: ChatKnowledgeRetriever;
  builtinTools?: ChatControllerRuntime["builtinTools"];
  actionRequest?: ChatControllerRuntime["actionRequest"];
  memoryPython?: ChatControllerRuntime["memoryPython"];
  connectMcp?: ChatControllerRuntime["connectMcp"];
  nativeClient?: { readonly toolsAvailable: boolean; native: ChatControllerRuntime["native"] };
  focusChat?: ChatControllerRuntime["focusChat"];
  language?: string;
  storageNamespace?: string;
  bindExecutionTools?: ChatControllerRuntime["bindExecutionTools"];
  remoteExecutionSelected?: ChatControllerRuntime["remoteExecutionSelected"];
  executionTargetIdentity?: ChatControllerRuntime["executionTargetIdentity"];
  initialBuiltinTools?: readonly string[] | (() => readonly string[]);
}

/** Admit owner capabilities, then construct Chat exclusively from its verified business artifact. */
export function createPortableApiChat(options: PortableApiChatOptions): PortableChatController {
  options.authorization.assertCurrent();
  if (!path.isAbsolute(options.authorization.root)) throw new Error("Portable Chat requires an explicitly authorized absolute Knowledge Root.");
  const root = fs.realpathSync(options.authorization.root);
  if (!fs.statSync(root).isDirectory()) throw new Error("Portable Chat requires an existing authorized Knowledge Root directory.");
  const folders = options.workspacePaths.map((directory, index) => {
    const fsPath = fs.realpathSync(directory), uri = pathToFileURL(fsPath).href;
    if (!fs.statSync(fsPath).isDirectory()) throw new Error("Portable Chat workspace paths must be existing directories.");
    return { index, name: path.basename(fsPath), uri: { scheme: "file", fsPath, toString: () => uri } };
  });
  let assertPluginCurrent: (() => void) | undefined;
  const assertCurrent = () => {
    options.authorization.assertCurrent();
    if (fs.realpathSync(options.authorization.root) !== root) throw new Error("Portable Chat Root custody changed; no operation was retargeted.");
    assertPluginCurrent?.();
  };
  const unsupported = (capability: string): never => { throw new UnsupportedChatHostCapabilityError(capability); };
  const lifecycleJournal = new PluginLifecycleJournal(fs.realpathSync(options.context.globalStorageUri.fsPath));
  const ui = options.presentationLifecycle || createPresentationLifecycle(options.context.globalStorageUri.fsPath,
    root, () => { options.authorization.assertCurrent(); if (!options.isTrusted()) throw new Error("Stable presentation trust was revoked."); });
  assertPresentationLifecycle(ui, options.context.globalStorageUri.fsPath, root);
  const runtime: ChatControllerRuntime = {
    manager: options.manager && {
      projects: () => { assertCurrent(); return options.manager!.projects(); },
      inspect: (...args) => { assertCurrent(); return options.manager!.inspect(...args); },
      bind: (...args) => { assertCurrent(); options.runtimePlugin?.assertEffect?.(); return options.manager!.bind(...args); },
      checkpoint: (...args) => { assertCurrent(); options.runtimePlugin?.assertEffect?.(); return options.manager!.checkpoint(...args); },
      tree: (...args) => { assertCurrent(); options.runtimePlugin?.assertEffect?.(); return options.manager!.tree(...args); },
      enqueue: (...args) => { assertCurrent(); options.runtimePlugin?.assertEffect?.(); return options.manager!.enqueue(...args); },
      assertExecution: (...args) => { assertCurrent(); return options.manager!.assertExecution(...args); },
    },
    taskTree: options.taskTree,
    lifecycle: new PluginLifecycleGate(() => {
      try { assertCurrent(); return options.isTrusted(); } catch { return false; }
    }, lifecycleJournal),
    hasLifecycleReceipts: () => { assertCurrent(); return lifecycleJournal.hasUncertainty(); },
    ...(options.storageNamespace ? { storageNamespace: options.storageNamespace } : {}),
    bindExecutionTools: options.bindExecutionTools,
    remoteExecutionSelected: options.remoteExecutionSelected,
    executionTargetIdentity: options.executionTargetIdentity,
    knowledgeRoot: () => { assertCurrent(); return root; },
    configuration: () => { assertCurrent(); return options.configuration(); },
    workspaceFolders: () => { assertCurrent(); return folders; },
    isTrusted: () => { assertCurrent(); return options.isTrusted(); },
    language: options.language || "en", version: `node:${process.versions.node}`,
    dialogs: options.dialogs,
    nativeMcp: false,
    get nativeToolsAvailable() { return options.nativeClient?.toolsAvailable === true; },
    connectMcp: options.connectMcp,
    initializeChat: chat => {
      if (options.initialBuiltinTools) chat.builtinTools = [...(typeof options.initialBuiltinTools === "function"
        ? options.initialBuiltinTools() : options.initialBuiltinTools)];
      else if (!options.builtinTools) chat.builtinTools = ["session_info"];
      chat.vscodeTools = [];
    },
    render: (...args) => { assertCurrent(); options.render(...args); },
    get textProjectionSupported() { return selection.identity.textCoverageSupported === true; },
    isTextProjectionView: view => selection.identity.textCoverageSupported === true
      && (view.webview as unknown as { acceptsTextProjection?(): boolean }).acceptsTextProjection?.() === true,
    isTerminalTextView: view => selection.identity.terminalTextSupported === true
      && (view.webview as unknown as { acceptsTerminalText?(): boolean }).acceptsTerminalText?.() === true,
    sealTextCheckpoint: async (view, value) => {
      assertCurrent();
      const port = view.webview as unknown as { sealTextCheckpoint?(value: import("./chat-text-projection").TerminalTextSeal): PromiseLike<boolean> };
      if (!selection.identity.terminalTextSupported || !port.sealTextCheckpoint) throw new Error("Terminal text owner port is unsupported.");
      const lease = runtime.lifecycle!.admit("resource");
      try { if (!await port.sealTextCheckpoint(value)) throw new Error("Terminal text checkpoint was not accepted."); lease.settle("known"); }
      catch (error) { lease.settle("unknown"); throw error; }
    },
    publishFullState: (view, state, projection, coverage) => {
      assertCurrent();
      const webview = view.webview as typeof view.webview & {
        postFullState?(state: unknown, projection: { id: string; revision: number },
          coverage?: readonly import("./chat-text-projection").InlineTextCoverage[]): PromiseLike<boolean>;
      };
      const lease = runtime.lifecycle!.admit("resource");
      try {
        const delivery = selection.identity.stateReplacementSupported && webview.postFullState
          ? webview.postFullState(state, projection, selection.identity.textCoverageSupported ? coverage : undefined) : webview.postMessage(state);
        void Promise.resolve(delivery).then(accepted => lease.settle(accepted ? "known" : "unknown"),
          () => lease.settle("unknown"));
      } catch (error) { lease.settle("unknown"); throw error; }
    },
    publishTextAppend: (view, delta, cursor, prefix) => {
      assertCurrent();
      const webview = view.webview as typeof view.webview & {
        postTextAppend?(delta: unknown, cursor: import("./chat-text-projection").TextCursor, prefix: string): PromiseLike<boolean>;
      };
      const lease = runtime.lifecycle!.admit("resource");
      try {
        const delivery = selection.identity.textCoverageSupported && webview.postTextAppend
          ? webview.postTextAppend(delta, cursor, prefix) : webview.postMessage(delta);
        void Promise.resolve(delivery).then(value => lease.settle(value ? "known" : "unknown"), () => lease.settle("unknown"));
      } catch (error) { lease.settle("unknown"); throw error; }
    },
    builtinTools: (...args) => {
      assertCurrent();
      if (options.builtinTools) return options.builtinTools(...args);
      if (options.taskTree) return [];
      if (args[0].every(name => name === "session_info")) return [];
      return unsupported(`builtin tools (${args[0].join(", ")}) without an explicitly bound tool runtime`);
    },
    actionRequest: options.actionRequest || (() => unsupported("native Actions")),
    memoryPython: options.memoryPython || (() => unsupported("Python-backed Memory without an explicitly configured runtime")),
    focusChat: options.focusChat,
    native: options.nativeClient?.native || unsupported,
  };
  const selection = loadChatRuntimePlugin(options.runtimePlugin?.directory
    || path.join(options.context.extensionPath, "dist/chat-runtime-plugin"), options.runtimePlugin?.assertResource,
    () => { assertCurrent(); options.runtimePlugin?.assertEffect?.(); });
  assertPluginCurrent = selection.assertCurrent;
  assertCurrent();
  if (options.taskTree && selection.plugin.developmentTaskProtocol !== "pkm.development-task-execution/v1")
    throw new UnsupportedChatHostCapabilityError("development task execution in this older runtime artifact");
  if (options.manager && selection.plugin.managerRoleProtocol !== "pkm.chat-manager-role/v1")
    throw new UnsupportedChatHostCapabilityError("explicit Manager role enforcement in this older runtime artifact");
  const controller = selection.plugin.create({ context: options.context, retrieval: options.retrieval, runtime });
  const retirementSupported = typeof controller.prepareRetirement === "function";
  if (!retirementSupported) Object.defineProperty(controller, "prepareRetirement", {
    value: () => { throw new UnsupportedChatHostCapabilityError("controller retirement in this older runtime artifact"); },
  });
  Object.defineProperty(controller, "runtimePlugin", { value: Object.freeze({ ...selection.identity, retirementSupported }), enumerable: true });
  uiStagingOwners.set(controller, { assertCurrent: () => { assertCurrent(); if (!options.isTrusted()) throw new Error("UI staging trust was revoked."); },
    ui });
  return controller as PortableChatController;
}
