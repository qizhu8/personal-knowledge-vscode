import * as fs from "node:fs";
import * as path from "node:path";
import { URI } from "vscode-uri";
import { createPortableApiChat, preparePortableUiStaging, transferPortableUiRetirement, type PortableApiChatOptions } from "../chat/portable-api-chat";
import { assertPresentationLifecycle, createPresentationLifecycle } from "./presentation-lifecycle";
import { PluginLifecycleJournal } from "./plugin-lifecycle";
import { renderChatPage } from "../host/chat-renderer";
import { withHostUi } from "../host/ui-context";
import { BrowserChatView } from "../ui/browser-webview";
import { SharedBrowserHost } from "./shared-browser-host";
import type { BrowserSurface, SharedBrowserBinding, SharedBrowserClient, SharedBrowserOptions } from "./shared-browser-server";
import type { CanonicalAgentQueue, CanonicalQueueRuntime } from "../chat/agent-control";
import { ChatRuntimeGenerations } from "../chat/chat-runtime-generations";
import { verifyChatRuntimePlugin } from "../chat/chat-runtime-plugin-loader";
import type { PortableChatController } from "../chat/chat-runtime-plugin-contract";
import { createHash, randomUUID } from "node:crypto";
import { PresentationFrame } from "./presentation-frame";
import { assertCandidateReadonlyBytes, startCandidateReadonlyPresentation } from "./candidate-readonly-presentation";
import { candidateDomHostFiles, type CandidateDomResources } from "./candidate-dom-presentation";
import { startProductionBrowserDestination } from "./production-browser-destination";

export interface AccountCanonicalQueuePort {
  /** Private typed owner work, under the same business-generation admission fence. */
  manage<T>(work: () => T | Promise<T>): Promise<T>;
  attach(runtime: CanonicalQueueRuntime): Promise<void>;
  projection(chatId: string): Promise<ReturnType<CanonicalAgentQueue["projection"]>>;
  control(...args: Parameters<CanonicalAgentQueue["control"]>): Promise<ReturnType<CanonicalAgentQueue["control"]>>;
  advance(chatId: string): Promise<void>;
  recoverOutbox(chatId: string): Promise<void>;
  apply(...args: Parameters<CanonicalAgentQueue["apply"]>): Promise<ReturnType<CanonicalAgentQueue["apply"]>>;
  reconcileAndApply(...args: Parameters<CanonicalAgentQueue["reconcileAndApply"]>): Promise<ReturnType<CanonicalAgentQueue["reconcileAndApply"]>>;
  finish(...args: Parameters<CanonicalAgentQueue["finish"]>): Promise<ReturnType<CanonicalAgentQueue["finish"]>>;
}

export interface PortableChatBrowserOptions extends Omit<PortableApiChatOptions, "render" | "focusChat"> {
  assets: string;
  observeWriter<T>(work: () => Promise<T>, cancellation: boolean): Promise<T>;
  report(error: Error): void;
  tls?: SharedBrowserOptions["tls"];
  loopbackPort?: SharedBrowserOptions["loopbackPort"];
  createSurface?: SharedBrowserOptions["createClient"];
  assertResource?: SharedBrowserOptions["assertResource"];
  assertActivationAuthority?(): void;
  presentationOwnerId?: string;
}

/** Embeds canonical Chat in an existing authorized owner; it never acquires or adopts a Root. */
export async function startPortableChatBrowser(options: PortableChatBrowserOptions) {
  const assets = fs.realpathSync(options.assets);
  let closed = false, closing = false, changing = false, publicationUncertain = false, publicationPending = false, inFlight = 0, pendingPresentations = 0;
  let staging: { id: string; uncertain: boolean } | undefined;
  let stagingControls: ReturnType<typeof preparePortableUiStaging> | undefined;
  const assertOwner = () => {
    if (closed || closing) throw new Error("Independent Chat host is closing.");
    options.authorization.assertCurrent();
    if (!options.isTrusted()) throw new Error("Independent Chat host trust was revoked.");
  };
  const assertCurrent = () => {
    assertOwner();
    if (changing || publicationUncertain) throw new Error("Chat runtime publication is fencing new admission; uncertain publication requires reconciliation.");
    if (staging) throw new Error("All-frame UI staging fences attachments and ordinary business admission.");
    uiLifecycle.assertSettled();
  };
  assertOwner();
  if (new PluginLifecycleJournal(fs.realpathSync(options.context.globalStorageUri.fsPath)).hasUncertainty())
    throw new Error("Historical business lifecycle receipts remain unresolved; no owner was adopted or cleared.");
  const uiLifecycle = options.presentationLifecycle
    || createPresentationLifecycle(options.context.globalStorageUri.fsPath, options.authorization.root, assertOwner);
  assertPresentationLifecycle(uiLifecycle, options.context.globalStorageUri.fsPath, options.authorization.root);
  const uiStatus = () => {
    try { return uiLifecycle.status(); }
    catch { return { pending: true, unknown: true, deny: true, unavailable: true }; }
  };
  assertCurrent();
  const generations = new ChatRuntimeGenerations(fs.realpathSync(options.context.globalStorageUri.fsPath),
    fs.realpathSync(options.authorization.root), assertOwner);
  const persisted = generations.selection();
  let selectedRevision = persisted?.revision || 0;
  let external = persisted ? generations.resolve(persisted.digest) : undefined;
  const buildController = (selected = external, candidate = false) => {
    let accepted = !candidate, built: PortableChatController | undefined;
    const assertAccepted = () => { assertOwner(); if (!accepted) throw new Error("Candidate readiness cannot perform business operations before publication."); };
    const context = options.context;
    const deferred = <T extends object>(owner: T): T => new Proxy(owner, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        return typeof value === "function" ? (...args: unknown[]) => { assertAccepted(); return Reflect.apply(value, target, args); } : value;
      },
    });
    const subscriptions: typeof context.subscriptions = [];
    try { built = createPortableApiChat({ ...options,
      ...(options.manager ? { manager: deferred(options.manager) } : {}),
      presentationLifecycle: uiLifecycle,
      authorization: { ...options.authorization, assertCurrent: assertOwner },
      runtimePlugin: selected ? { directory: selected.directory, assertResource: () => selected.assertCurrent(), assertEffect: assertAccepted }
        : { ...options.runtimePlugin, directory: options.runtimePlugin?.directory || path.join(options.context.extensionPath, "dist/chat-runtime-plugin"),
          assertEffect: () => { assertAccepted(); options.runtimePlugin?.assertEffect?.(); } },
      isTrusted: () => accepted && options.isTrusted(),
      context: { ...context, subscriptions,
        workspaceState: { get: context.workspaceState.get.bind(context.workspaceState),
          update: (...args) => { assertAccepted(); return context.workspaceState.update(...args); } },
        globalState: { get: context.globalState.get.bind(context.globalState),
          update: (...args) => { assertAccepted(); return context.globalState.update(...args); } },
        secrets: deferred(context.secrets) },
      configuration: () => {
        const owner = options.configuration();
        return { get: owner.get.bind(owner), update: (...args) => { assertAccepted(); return owner.update(...args); } };
      },
      dialogs: deferred(options.dialogs),
      retrieval: new Proxy(options.retrieval, { apply(target, receiver, args) {
        assertAccepted(); return Reflect.apply(target, receiver, args);
      } }),
      ...(options.memoryPython ? { memoryPython: () => { assertAccepted(); return options.memoryPython!(); } } : {}),
      ...(options.builtinTools ? { builtinTools: (...args) => { assertAccepted(); return options.builtinTools!(...args); } } : {}),
      ...(options.bindExecutionTools ? { bindExecutionTools: (...args) => { assertAccepted(); return options.bindExecutionTools!(...args); } } : {}),
      ...(options.remoteExecutionSelected ? { remoteExecutionSelected: (...args) => { assertAccepted(); return options.remoteExecutionSelected!(...args); } } : {}),
      ...(options.executionTargetIdentity ? { executionTargetIdentity: (...args) => { assertAccepted(); return options.executionTargetIdentity!(...args); } } : {}),
      ...(options.actionRequest ? { actionRequest: (...args) => { assertAccepted(); return options.actionRequest!(...args); } } : {}),
      ...(options.connectMcp ? { connectMcp: (...args) => { assertAccepted(); return options.connectMcp!(...args); } } : {}),
      ...(options.nativeClient ? { nativeClient: deferred(options.nativeClient) } : {}),
    render: (view, _context, restoreNavigation) => {
      assertAccepted();
      if (!built) throw new Error("Controller construction must settle before rendering.");
      view.webview.options = { enableScripts: true, localResourceRoots: [URI.file(assets), URI.file(built.runtimePlugin.uiRoot)] };
      view.webview.html = renderChatPage({ assets, pluginUi: built.runtimePlugin.uiRoot, restoreNavigation, cspSource: view.webview.cspSource,
        template: (view.webview as BrowserChatView["webview"]).readResource?.(path.join(built.runtimePlugin.uiRoot, "api-chat.html")),
        resource: filename => view.webview.asWebviewUri(URI.file(filename)).toString() });
    },
    });
      for (const name of ["agentControl", "runHostWriter", "createCanonicalQueueController", "setHostWriterObserver", "dispose"] as const)
        if (typeof built[name] !== "function") throw new Error(`Candidate controller readiness is missing ${name}.`);
    } catch (error) {
      try { if (typeof built?.dispose === "function") built.dispose(); }
      finally { for (const subscription of subscriptions) subscription.dispose(); }
      throw error;
    }
    built.setHostWriterObserver(async (work, cancellation) => {
    assertAccepted();
    assertCurrent();
    inFlight++;
    try { return await options.observeWriter(work, cancellation); }
    finally { inFlight--; }
  });
    return { controller: built, accept: () => { accepted = true; }, retire: () => { accepted = false; } };
  };
  let generation = buildController();
  let controller = generation.controller;
  const presentationOwner = options.presentationOwnerId || randomUUID(), frames = new Set<PresentationFrame>();
  const uiTransferAuthority = Object.freeze({});
  const createControllerFrame = (current: PortableChatController, revision: number, transport: "browser" | "native",
    assertFrame: () => void, enrollment = (kind: Parameters<NonNullable<PortableChatController["enrollPresentationReceipt"]>>[0]) =>
      current.enrollPresentationReceipt!(kind), outstanding = () => current.hasPresentationReceipts!() || uiLifecycle.status().pending) => {
    if (typeof current.enrollPresentationReceipt !== "function" || typeof current.hasPresentationReceipts !== "function")
      throw new Error("This controller/UI does not support presentation receipt enrollment.");
    if (frames.size >= 128) throw new Error("Owner presentation frame budget exhausted.");
    const digest = current.runtimePlugin.digest;
    const frame = new PresentationFrame({ owner: presentationOwner, generation: digest, revision }, {
      applicationKinds: [...(current.runtimePlugin.presentationApplications || []), ...(current.runtimePlugin.uiStagingSupported ? ["showChat"] : [])],
      stateReplacement: current.runtimePlugin.stateReplacementSupported,
      textCoverage: current.runtimePlugin.textCoverageSupported,
      terminalText: current.runtimePlugin.terminalTextSupported,
      hostDialogs: current.runtimePlugin.hostDialogsSupported ? transport : undefined,
      uiState: current.runtimePlugin.uiStateSupported,
      uiInputRecovery: current.runtimePlugin.uiInputRecoverySupported,
      uiLifecycle,
      uiRetirement: transport === "browser" && current.runtimePlugin.uiRetirementSupported,
      uiTransferAuthority: current.runtimePlugin.uiTransferSupported ? uiTransferAuthority : undefined,
      assertCurrent: assertFrame,
      enroll: enrollment,
      enrollUiControl: () => stagingControls ? stagingControls.enroll() : uiLifecycle.enroll(),
      hasOutstandingReceipts: outstanding,
      retired: value => { frames.delete(value); },
    });
    frames.add(frame);
    return frame;
  };
  const createFrameSession = (surface: BrowserSurface, transport: "browser" | "native" = "browser") => {
    assertCurrent();
    if (surface !== "chat") throw new Error("Presentation receipts require Chat.");
    const current = controller, revision = selectedRevision;
    return createControllerFrame(current, revision, transport, () => {
      assertOwner();
      if (controller !== current || selectedRevision !== revision)
        throw new Error("Presentation receipt controller generation changed.");
    });
  };
  let queue: CanonicalAgentQueue | undefined;
  let queueRuntime: CanonicalQueueRuntime | undefined;
  let guardedQueueRuntime: CanonicalQueueRuntime | undefined;
  const admitted = <T>(work: () => T | Promise<T>): Promise<T> => {
    assertCurrent();
    return controller.runHostWriter(async () => {
      assertCurrent();
      try { return { status: "fulfilled" as const, value: await work() }; }
      catch (error) {
        // A verified pre-effect denial is an explicit result, not an unknown writer.
        if (!queue?.isAdmissionDenied(error)) throw error;
        return { status: "denied" as const, error };
      }
    }, false).then(outcome => {
      if (outcome.status === "denied") throw outcome.error;
      return outcome.value;
    });
  };
  const currentQueue = () => {
    assertCurrent();
    if (!queue) throw new Error("The account canonical queue runtime is not attached.");
    return queue;
  };
  const canonicalQueue: AccountCanonicalQueuePort = {
    manage: work => admitted(work),
    attach: runtime => admitted(() => {
      if (queueRuntime === runtime) return;
      if (queueRuntime) throw new Error("The account canonical queue runtime is already attached; replacement is not permitted.");
      const guarded: CanonicalQueueRuntime = {
        ...(runtime.prepareModel ? { prepareModel: (chatId: string, modelId: string) => {
          assertCurrent(); return runtime.prepareModel!(chatId, modelId);
        } } : {}),
        ...(runtime.workers ? { workers: {
          ready: (...args: Parameters<NonNullable<CanonicalQueueRuntime["workers"]>["ready"]>) => {
            assertCurrent(); return runtime.workers!.ready(...args);
          },
          dispatch: (...args: Parameters<NonNullable<CanonicalQueueRuntime["workers"]>["dispatch"]>) => {
            assertCurrent(); return runtime.workers!.dispatch(...args);
          },
        } } : {}),
        ...(runtime.classifyBlocker ? { classifyBlocker: (error: unknown) => runtime.classifyBlocker!(error) } : {}),
        ...(runtime.bindFreshTasks ? { bindFreshTasks: (...args: Parameters<NonNullable<CanonicalQueueRuntime["bindFreshTasks"]>>) => {
          assertOwner(); return runtime.bindFreshTasks!(...args);
        } } : {}),
        ...(runtime.admitFreshTask ? { admitFreshTask: (...args: Parameters<NonNullable<CanonicalQueueRuntime["admitFreshTask"]>>) => {
          assertCurrent(); return runtime.admitFreshTask!(...args);
        } } : {}),
        ...(runtime.admitRestoreTask ? { admitRestoreTask: (...args: Parameters<NonNullable<CanonicalQueueRuntime["admitRestoreTask"]>>) => {
          assertCurrent(); return runtime.admitRestoreTask!(...args);
        } } : {}),
        ...(runtime.verifiedSuspendedTask ? { verifiedSuspendedTask: (...args: Parameters<NonNullable<CanonicalQueueRuntime["verifiedSuspendedTask"]>>) => {
          assertOwner(); return runtime.verifiedSuspendedTask!(...args);
        } } : {}),
        ...(runtime.verifiedStoppedHistory ? { verifiedStoppedHistory: (...args: Parameters<NonNullable<CanonicalQueueRuntime["verifiedStoppedHistory"]>>) => {
          assertOwner(); return runtime.verifiedStoppedHistory!(...args);
        } } : {}),
        ...(runtime.prepareControllerRetirement ? { prepareControllerRetirement: () => {
          assertOwner(); return runtime.prepareControllerRetirement!();
        } } : {}),
        ...(runtime.ownsRunningTask ? { ownsRunningTask: (...args: Parameters<NonNullable<CanonicalQueueRuntime["ownsRunningTask"]>>) => {
          assertCurrent(); return runtime.ownsRunningTask!(...args);
        } } : {}),
        authorize: (...args) => { assertCurrent(); return runtime.authorize(...args); },
        authorizeEvent: (...args) => { assertCurrent(); return runtime.authorizeEvent(...args); },
        requestInput: (...args) => { assertCurrent(); return runtime.requestInput(...args); },
        reconcile: (...args) => { assertCurrent(); return runtime.reconcile(...args); },
        checkpoint: (...args) => { assertCurrent(); return runtime.checkpoint(...args); },
        validateRestore: (...args) => { assertCurrent(); return runtime.validateRestore(...args); },
        dispatch: (...args) => { assertCurrent(); return runtime.dispatch(...args); },
      };
      queue = controller.createCanonicalQueueController(guarded);
      queueRuntime = runtime;
      guardedQueueRuntime = guarded;
    }),
    projection: chatId => admitted(() => currentQueue().projection(chatId)),
    control: (...args) => admitted(() => currentQueue().control(...args)),
    advance: chatId => admitted(() => currentQueue().advance(chatId)),
    recoverOutbox: chatId => admitted(() => currentQueue().recoverOutbox(chatId)),
    apply: (...args) => admitted(() => currentQueue().apply(...args)),
    reconcileAndApply: (...args) => admitted(() => currentQueue().reconcileAndApply(...args)),
    finish: (...args) => admitted(() => currentQueue().finish(...args)),
  };
  const surfaces = new Set<SharedBrowserClient>();
  type PresentationRegistration = { surface: BrowserSurface; binding: SharedBrowserBinding; ready: boolean;
    custody?: SharedBrowserBinding["presentationCustody"] };
  const registrations = new Map<object, PresentationRegistration>();
  const candidateBarriers = new WeakMap<object, (digest: string, sourceFrame: string, dom?: boolean) => ReturnType<typeof startCandidateReadonlyPresentation>>();
  const retirementBarriers = new WeakMap<object, () => {
    commitBusinessRetirement(): void; retire(): Promise<Record<string, unknown>>; abort(): Promise<void>;
  }>();
  const singletonBarriers = new WeakMap<object, (digest: string, revision: number) => Promise<{
    connection: Readonly<{ origin: string; token: string }>; complete(): Promise<Record<string, unknown>>;
  }>>();
  const productionDestinations = new Set<Awaited<ReturnType<typeof startProductionBrowserDestination>>>();
  let presentationEpoch = 0;
  const bundledUi = path.join(options.runtimePlugin?.directory || path.join(options.context.extensionPath, "dist/chat-runtime-plugin"), "ui");
  const uiFiles = ["api-chat.html", "api-chat.js", "api-chat.css", "api-chat-library.js"];
  const assertResource = (filename: string): Buffer | void => {
    assertCurrent();
    const file = path.resolve(filename);
    if (external && file.startsWith(assets + path.sep) && uiFiles.includes(path.basename(file)))
      throw new Error("Bundled Chat UI is not the currently admitted generation.");
    if (file.startsWith(generations.directory + path.sep) || file.startsWith(bundledUi + path.sep)) {
      const name = path.relative(controller.runtimePlugin.uiRoot, file);
      if (!uiFiles.includes(name)) throw new Error("This resource is not in the currently admitted Chat runtime generation.");
      const verified = external ? generations.resolve(controller.runtimePlugin.digest)
        : verifyChatRuntimePlugin(path.dirname(controller.runtimePlugin.uiRoot), options.runtimePlugin?.assertResource);
      if (verified.identity.digest !== controller.runtimePlugin.digest) throw new Error("The admitted Chat UI generation changed.");
      if (!external) options.assertResource?.(filename);
      return verified.bytes.get(`ui/${name}`)!;
    }
    if (options.assertResource) return options.assertResource(filename);
    if (!file.startsWith(assets + path.sep) && !file.startsWith(bundledUi + path.sep))
      throw new Error("Resource is outside the currently admitted asset roots.");
  };
  const createSurface = async (surface: BrowserSurface, binding: SharedBrowserBinding): Promise<SharedBrowserClient> => {
    assertCurrent();
    const registration: PresentationRegistration = { surface, binding, ready: false,
      custody: binding.presentationCustody && Object.freeze({ ...binding.presentationCustody }) }, registrationKey = {};
    registrations.set(registrationKey, registration); presentationEpoch++;
    pendingPresentations++;
    let registered = false;
    try {
    let client: SharedBrowserClient;
    if (surface !== "chat") {
      if (!options.createSurface) throw new Error("This independently bound owner exposes Chat only; the full business-host cutover is not available.");
      const panel = await options.createSurface(surface, binding);
      try { assertCurrent(); } catch (error) { panel.dispose(); throw error; }
      client = { get html() { return panel.html; }, dispose: () => panel.dispose(),
        async dispatch(message) {
          assertCurrent(); inFlight++;
          try { await withHostUi(binding, () => panel.dispatch(message)); }
          finally { inFlight--; }
        } };
    } else {
      const view = new BrowserChatView(binding);
      let receive: ReturnType<typeof controller.attachBrowserView>;
      try { receive = controller.attachBrowserView(view); }
      catch (error) { view.dispose(); throw error; }
      client = { get html() { return view.webview.html; },
        dispatch: message => withHostUi(binding, () => receive(message)),
        dispose: () => view.dispose() };
    }
    let disposed = false;
    const tracked: SharedBrowserClient = { get html() { return client.html; },
      async dispatch(message) {
        assertCurrent();
        if (disposed) throw new Error("The account application surface was detached.");
        await client.dispatch(message);
      },
      dispose() { if (disposed) return; disposed = true; surfaces.delete(tracked);
        registrations.delete(registrationKey); presentationEpoch++; client.dispose(); } };
    surfaces.add(tracked);
    registration.ready = true; registered = true;
    return tracked;
    } finally {
      pendingPresentations--;
      if (!registered) { registrations.delete(registrationKey); presentationEpoch++; }
    }
  };
  /** Closed-world UI custody only: no controller/queue publication or task migration permit. */
  const stagePresentations = async () => {
    assertCurrent();
    const session = { id: randomUUID(), uncertain: false };
    staging = session;
    const selected = controller, revision = selectedRevision, digest = selected.runtimePlugin.digest;
    let epoch = presentationEpoch;
    let census: PresentationRegistration[] = [];
    const sources = new Map<PresentationFrame, ReturnType<PresentationFrame["stagingSource"]>>();
    const captures = new Map<PresentationFrame, string>();
    const touched = new Set<typeof census[number]>();
    let consumed = false, releasing: Promise<void> | undefined, released = false, candidates = 0, retiring = false;
    const assertCensus = () => {
      assertOwner();
      options.assertActivationAuthority?.();
      stagingControls?.assertCurrent();
      const drift = staging !== session ? "session" : session.uncertain ? "uncertain" : controller !== selected ? "controller"
        : selectedRevision !== revision || selected.runtimePlugin.digest !== digest ? "generation"
        : presentationEpoch !== epoch ? "epoch" : registrations.size !== census.length || census.length > 128 ? "membership" : undefined;
      if (drift) throw new Error(`All-frame UI staging membership/generation/authority drifted or became uncertain (${drift}).`);
      for (const entry of census) {
        if (entry.custody && (["transport", "client", "document", "frame", "assertCurrent"] as const)
          .some(key => entry.binding.presentationCustody?.[key] !== entry.custody![key]))
          throw new Error("All-frame transport/client/document custody changed.");
        entry.custody?.assertCurrent();
      }
    };
    const release = () => {
      if (candidates) return Promise.reject(new Error("Discard the read-only candidate before releasing source custody."));
      if (retiring) return Promise.reject(new Error("Prepared retirement belongs to its private owner coordinator."));
      return releasing ||= (async () => {
      consumed = true;
      const results = touched.size ? await Promise.allSettled([...touched].map(entry => entry.binding.resumeUiStaging!())) : [];
      try {
        assertCensus();
        if (results.some(result => result.status === "rejected"))
          throw new Error("All-frame UI staging input retirement is partial or uncertain; business remains fenced.");
        for (const entry of touched) {
          const frame = entry.custody!.frame!;
          frame.stagingSource(); frame.assertStagingSource(sources.get(frame)!);
        }
        stagingControls?.release(); stagingControls = undefined;
        staging = undefined; released = true;
      } catch (error) { session.uncertain = true; throw error; }
      })();
    };
    try {
      if (!selected.runtimePlugin.uiStagingSupported) throw new Error("All-frame staging requires a reviewed UI staging producer.");
      options.assertActivationAuthority?.();
      const retirementScope = Object.freeze({ assertCurrent() {
        if (consumed || released || candidates)
          throw new Error("Retirement transfer requires the original unconsumed source barrier.");
        assertCensus();
        for (const entry of census) {
          const frame = entry.custody!.frame!;
          frame.assertStagingCapture(sources.get(frame)!, captures.get(frame)!);
        }
      } });
      stagingControls = preparePortableUiStaging(selected, retirementScope);
      epoch = presentationEpoch; census = [...registrations.values()];
      if (!census.length || census.some(entry => !entry.ready || entry.surface !== "chat" || !entry.custody?.frame
        || !entry.binding.requestUiState || !entry.binding.resumeUiStaging))
        throw new Error("All attached and pending clients must support authenticated Chat UI staging; legacy/unsupported clients refuse the barrier.");
      const registeredFrames = new Set(census.map(entry => entry.custody!.frame!));
      if (registeredFrames.size !== census.length || frames.size !== registeredFrames.size || [...frames].some(frame => !registeredFrames.has(frame)))
        throw new Error("All-frame UI staging census does not cover every owner frame.");
      assertCensus();
      for (const entry of census) {
        const frame = entry.custody!.frame!;
        sources.set(frame, frame.stagingSource());
      }
      for (const frame of registeredFrames) frame.assertSettled();
      const evidence: Record<string, unknown>[] = [];
      for (let index = 0; index < census.length; index++) {
        assertCensus();
        const entry = census[index], custody = entry.custody!, frame = custody.frame!;
        touched.add(entry);
        const freeze = await entry.binding.requestUiState!("freeze");
        if (freeze.outcome !== "completed") throw new Error("An attached document refused actual UI freeze.");
        assertCensus();
        const capture = await entry.binding.requestUiState!("capture");
        if (capture.outcome !== "completed" || typeof capture.captureId !== "string")
          throw new Error("An attached document refused private UI capture.");
        frame.assertStagingSource(sources.get(frame)!);
        captures.set(frame, capture.captureId);
        evidence.push(Object.freeze({ transport: custody.transport, client: custody.client, document: custody.document,
          identity: frame.identity, source: sources.get(frame), freeze: Object.freeze(freeze), capture: Object.freeze(capture) }));
      }
      const verify = () => {
        assertCensus();
        for (const entry of census) {
          const frame = entry.custody!.frame!;
          frame.assertStagingCapture(sources.get(frame)!, captures.get(frame)!);
        }
      };
      verify();
      const handle = Object.freeze({ protocol: "pkm.presentation.ui-staging/v1", id: session.id,
        take() {
          if (consumed || released || retiring) throw new Error("Private UI staging receipt is one-use and no longer available.");
          consumed = true;
          try { verify(); } catch (error) { session.uncertain = true; throw error; }
          return Object.freeze({ protocol: "pkm.presentation.ui-staging/v1", id: session.id, owner: presentationOwner,
            generation: digest, revision, epoch, census: Object.freeze(evidence) });
        },
        release, abort: release });
        singletonBarriers.set(handle, async (targetDigest, expectedRevision) => {
          verify();
          if (expectedRevision !== revision || census.length !== 1 || census[0].custody?.transport !== "browser")
            throw new Error("Singleton cutover requires the exact idle browser revision and census.");
          const target = generations.resolve(targetDigest);
          if (targetDigest === digest || !target.identity.productionAdoptionSupported)
            throw new Error("Singleton cutover requires a distinct reviewed production-adoption generation.");
          const entry = census[0], sourceFrame = entry.custody!.frame!, source = sources.get(sourceFrame)!;
          const capture = captures.get(sourceFrame)!;
          const message = sourceFrame.readonlyStagingSource(source, capture);
          const construction = uiLifecycle.enroll();
          let candidate: ReturnType<typeof buildController>;
          try { candidate = buildController(target, true); }
          catch (error) { construction.settle("unknown"); throw error; }
          if (!candidate.controller.prepareBrowserAdoption || !candidate.controller.prepareBrowserQueueAdoption) {
            candidate.controller.dispose();
            construction.settle("known");
            throw new Error("Reviewed production controller lacks its actual receiver adoption implementation.");
          }
          let publicationAttempted = false, bound: ReturnType<typeof uiLifecycle.cutover> | undefined;
          let retirement: ReturnType<NonNullable<ReturnType<typeof retirementBarriers.get>>> | undefined;
          let publication: ReturnType<typeof generations.publishPending> | undefined;
          let normalRegistration: object | undefined, normalSurface: SharedBrowserClient | undefined;
          const assertTarget = () => {
            assertOwner(); target.assertCurrent();
            if (publicationAttempted) {
              if (controller !== candidate.controller || selectedRevision !== revision + 1)
                throw new Error("Published production controller/queue selection is unavailable.");
            } else verify();
          };
          let destination: Awaited<ReturnType<typeof startProductionBrowserDestination>>;
          try {
            destination = await startProductionBrowserDestination({
              assets, uiRoot: target.identity.uiRoot, bytes: target.bytes,
              transaction: session.id,
              rootScope: createHash("sha256").update(fs.realpathSync(options.authorization.root)).digest("hex"),
              source: { identity: sourceFrame.identity, ...source }, message,
              assertCurrent: assertTarget, assertBusiness: assertCurrent,
              assertStableRoot: assertOwner, report: options.report,
              createFrame: (enroll, outstanding) => createControllerFrame(candidate.controller, revision + 1,
                "browser", assertTarget, enroll, outstanding),
              createNormalFrame: createFrameSession, createNormalClient: createSurface,
              assertNormalResource: assertResource,
              assertResource(filename) {
                assertTarget();
                if (filename.startsWith(target.identity.uiRoot + path.sep))
                  return target.bytes.get(`ui/${path.basename(filename)}`);
                return options.assertResource?.(filename);
              },
              enroll: kind => publicationAttempted ? candidate.controller.enrollPresentationReceipt!(kind) : uiLifecycle.enroll(),
              enrollCustody: () => uiLifecycle.enroll(),
              prepare: (view, binding) => {
                const receiver = candidate.controller.prepareBrowserAdoption!(view, source.chat);
                return { commit: receiver.commit, activate: receiver.activate, suspend: receiver.suspend,
                  dispatch: value => withHostUi(binding, () => receiver.dispatch(value)) };
              },
              retired() {
                if (normalRegistration) { registrations.delete(normalRegistration); presentationEpoch++; }
                if (normalSurface) surfaces.delete(normalSurface);
                if (destination?.destinationBinding?.presentationCustody?.frame)
                  frames.delete(destination.destinationBinding.presentationCustody.frame);
              },
            });
            productionDestinations.add(destination);
          } catch (error) { candidate.controller.dispose(); construction.settle("unknown"); throw error; }
          let cutoverStep = "source-readiness";
          const completion = (async (): Promise<Record<string, unknown>> => {
            try {
              await destination.ready;
              cutoverStep = "ui-restore";
              await destination.restore(sourceFrame.consumeCandidateUiCapture(source, capture));
              verify(); target.assertCurrent();
              bound = uiLifecycle.cutover(session.id, {
                source: { identity: sourceFrame.identity, ...source },
                retirementTransaction: session.id, target: destination.identity,
                digest: targetDigest, revision: revision + 1,
              }, () => { assertOwner(); target.assertCurrent(); });
              retirement = retirementBarriers.get(handle)!();
              const nextQueue = guardedQueueRuntime ? candidate.controller.prepareBrowserQueueAdoption!(guardedQueueRuntime) : undefined;
              verify(); options.assertActivationAuthority?.();
              cutoverStep = "publication";
              publication = generations.publishPending(targetDigest, revision, () => {
                retirement!.commitBusinessRetirement();
                generation.retire(); generation = candidate; controller = candidate.controller;
                queue = nextQueue; external = target; selectedRevision = revision + 1;
                publicationAttempted = true; publicationPending = true; candidate.accept(); destination.commit();
              });
              cutoverStep = "production-role"; await destination.role();
              cutoverStep = "source-retirement"; await retirement.retire();
              cutoverStep = "production-admission"; await destination.admit();
              assertTarget();
              const destinationBinding = destination.destinationBinding, frame = destinationBinding.presentationCustody!.frame!;
              frame.assertSettled();
              destination.finalize();
              normalRegistration = {};
              normalSurface = destination.client;
              registrations.set(normalRegistration, { surface: "chat", binding: destinationBinding, ready: true,
                custody: Object.freeze({ ...destinationBinding.presentationCustody! }) });
              surfaces.add(normalSurface); frames.add(frame); presentationEpoch++;
              staging = undefined; stagingControls = undefined;
              bound.settle("known"); construction.settle("known");
              publication.finalize();
              publicationPending = false;
              return { kind: "singleton-browser-cutover-finalized", digest: targetDigest, revision: revision + 1,
                transaction: session.id, pid: process.pid, connection: destination.connection };
            } catch (error) {
              let durableUnknown = publicationAttempted;
              try { durableUnknown ||= generations.publication.hasUncertainty(); } catch { durableUnknown = true; }
              if (durableUnknown) {
                publicationUncertain = true; publicationPending = true; destination.fail();
                try { construction.settle("unknown"); } catch { /* Publication journal retains durable denial. */ }
                try { publication?.fail(); } catch { /* Existing durable pending publication remains denied. */ }
                throw new Error(`Singleton cutover publication remains pending/unknown at ${cutoverStep}; the target selection was not rolled back.`);
              }
              try {
                cutoverStep = "destination-discard";
                await destination.discard(); productionDestinations.delete(destination);
                cutoverStep = "candidate-custody-settlement";
                candidate.controller.dispose(); bound?.settle("known"); construction.settle("known");
                cutoverStep = "source-input-recovery";
                if (retirement) await retirement.abort(); else await release();
              } catch {
                destination.fail();
                throw new Error(`Singleton cutover failed before publication at ${cutoverStep} with unresolved UI custody; input recovery remains reserved.`);
              }
              throw error;
            }
          })();
          void completion.catch(() => {});
          return Object.freeze({ connection: destination.connection, complete: () => completion });
        });
      retirementBarriers.set(handle, () => {
        verify();
        if (retiring || consumed || candidates || census.length !== 1 || census[0].custody?.transport !== "browser"
          || !selected.runtimePlugin.uiRetirementSupported || !census[0].binding.prepareUiRetirement)
          throw new Error("Source retirement supports only one reviewed idle browser document.");
        const entry = census[0], frame = entry.custody!.frame!;
        const pinned = verifyChatRuntimePlugin(path.dirname(selected.runtimePlugin.uiRoot));
        if (pinned.identity.digest !== digest) throw new Error("Source retirement generation pin changed.");
        const authority = uiLifecycle.retirement(session.id, () => {
          assertOwner(); options.assertActivationAuthority?.(); pinned.assertCurrent();
          if (staging !== session || session.uncertain || released)
            throw new Error("Stable source retirement transaction ended or became uncertain.");
          entry.custody!.assertCurrent();
        });
        const port = entry.binding.prepareUiRetirement!(authority, sources.get(frame)!, captures.get(frame)!);
        let loan: ReturnType<typeof transferPortableUiRetirement>;
        try { loan = transferPortableUiRetirement(selected, stagingControls!, retirementScope); }
        catch (error) { port.cancel(); throw error; }
        retiring = true;
        let attempted = false, businessRetired = false;
        return Object.freeze({
          commitBusinessRetirement() {
            if (attempted) throw new Error("Business retirement commit is one-use.");
            attempted = true; loan.commit(); businessRetired = true;
          },
          async retire() {
            if (!businessRetired) throw new Error("Retire the source business generation before its document.");
            return port.retire();
          },
          async abort() {
            if (attempted) throw new Error("Attempted business retirement cannot be rolled back.");
            port.cancel(); loan.release(); retiring = false;
            await release();
          },
        });
      });
      candidateBarriers.set(handle, async (digest, sourceFrame, dom) => {
        if (retiring) throw new Error("Prepared source retirement cannot stage another candidate.");
        if (consumed || released || candidates) throw new Error("Source staging handle is one-use or already owns a candidate.");
        verify();
        const candidate = generations.resolve(digest);
        if (digest === selected.runtimePlugin.digest || (dom ? !candidate.identity.candidateDomSupported
          || !candidate.identity.presentationOnlySupported : !candidate.identity.candidateReadonlySupported))
          throw new Error("A distinct reviewed candidate with the exact read-only producer is required.");
        if (dom && !browser.connection) throw new Error("Candidate DOM requires an authenticated browser transport; native candidate rendering is unsupported.");
        assertCandidateReadonlyBytes(candidate.bytes);
        const frame = census.find(entry => entry.custody!.frame!.identity.frame === sourceFrame)?.custody!.frame;
        if (!frame) throw new Error("Candidate source frame is not in this private barrier census.");
        const source = sources.get(frame)!;
        const message = frame.readonlyStagingSource(source, captures.get(frame)!);
        let resources: CandidateDomResources | undefined;
        const files = new Map<string, Buffer>();
        const readHostAsset = (name: string) => {
          // Private, already-fenced presentation resource lane, never ordinary admission.
          verify();
          const filename = path.join(assets, name);
          if (!fs.realpathSync(filename).startsWith(assets + path.sep)) throw new Error("Candidate host asset escaped the reviewed root.");
          const checked = options.assertResource?.(filename);
          return Buffer.from(checked || fs.readFileSync(filename));
        };
        if (dom) {
          for (const name of candidateDomHostFiles) files.set(`host/${name}`, readHostAsset(name));
          resources = { assets, uiRoot: candidate.identity.uiRoot, files };
        }
        consumed = true; candidates++;
        let retired = false;
        const retire = () => { if (!retired) { retired = true; candidates--; } };
        try {
          return await startCandidateReadonlyPresentation({ owner: presentationOwner, generation: digest, revision,
            bytes: candidate.bytes, source: { identity: frame.identity, ...source }, message, dom: resources,
            liveOrigin: browser.connection?.origin,
            consumeUiCapture: dom && candidate.identity.candidateUiCustodySupported
              ? () => { verify(); return frame.consumeCandidateUiCapture(source, captures.get(frame)!); } : undefined,
            assertCurrent() {
              verify(); generations.resolve(digest).assertCurrent();
              if (dom) for (const name of candidateDomHostFiles)
                if (!readHostAsset(name).equals(files.get(`host/${name}`)!)) throw new Error("Candidate reviewed host asset changed.");
            },
            enroll: () => stagingControls!.enroll(), retired: retire });
        } catch (error) { retire(); throw error; }
      });
      return handle;
    } catch (error) {
      if (!stagingControls && !touched.size) { staging = undefined; throw error; }
      try { await release(); }
      catch { throw new Error("All-frame UI staging failed with partial/unknown custody; input recovery remains reserved and business stays fenced."); }
      throw error;
    }
  };
  const browser = new SharedBrowserHost({
    assets, report: options.report, assertAdmission: assertCurrent, assertResource,
    assertReceiptAuthority: assertOwner, createFrameSession,
    loopbackPort: options.loopbackPort,
    authorization: () => ({ root: options.authorization.root,
      scope: options.workspacePaths.map(directory => fs.realpathSync(directory)).sort().join("\n") }),
    createClient: createSurface,
  });
  try { await browser.start(options.tls); }
  catch (error) {
    try { await browser.close(); }
    finally { controller.dispose(); }
    throw error;
  }
  const assertClosable = () => {
    if (closing || publicationUncertain || controller.isBusy || inFlight > 0 || pendingPresentations > 0)
      throw new Error("Independent Chat host has active or uncertain work; nothing was cancelled or replayed.");
    uiLifecycle.assertSettled();
    try { for (const frame of frames) frame.assertSettled(); }
    catch { throw new Error("Independent Chat host has active or uncertain work: presentation receipts require reconciliation; nothing was cancelled or replayed."); }
  };
  return {
    assertClosable,
    canonicalQueue,
    preparePresentationRetirement(barrier: object) {
      const prepare = retirementBarriers.get(barrier);
      if (!prepare) throw new Error("Source retirement requires this owner's original private barrier.");
      return prepare();
    },
    assertResource,
    nativeChatResources() {
      assertCurrent();
      if (!external) return undefined;
      const identity = controller.runtimePlugin, snapshot = generations.resolve(identity.digest);
      const files = new Map(uiFiles.map(name => [path.join(identity.uiRoot, name), Buffer.from(snapshot.bytes.get(`ui/${name}`)!)]));
      const assertReceiptAuthority = () => {
        assertOwner();
        if (controller.runtimePlugin.digest !== identity.digest || controller.runtimePlugin.uiRoot !== identity.uiRoot)
          throw new Error("The native presentation generation changed before delivery.");
        generations.resolve(identity.digest).assertCurrent();
      };
      return { files, assertReceiptAuthority, assertCurrent: () => { assertCurrent(); assertReceiptAuthority(); } };
    },
    runtimePluginStatus: () => ({ ...controller.runtimePlugin, revision: selectedRevision, publicationUncertain, publicationPending,
      uiCustody: uiStatus(),
      nativePresentationSupported: true, attachedPresentations: surfaces.size, pendingPresentations,
      attachedPresentationHandoff: "disabled:full-presentation-handoff-unavailable",
      presentationReceiptProtocol: "pkm.presentation.receipts/v1" }),
    get connection() { return browser.connection; },
    createSurface,
    createClient: createSurface,
    createFrameSession,
    stagePresentations,
    async startSingletonBrowserCutover(digest: string, revision: number) {
      assertCurrent();
      const target = generations.resolve(digest);
      const attached = [...registrations.values()];
      if (!target.identity.productionAdoptionSupported || revision !== selectedRevision || surfaces.size !== 1
        || attached.length !== 1 || !attached[0].ready || attached[0].custody?.transport !== "browser"
        || !controller.runtimePlugin.uiRetirementSupported || !controller.runtimePlugin.uiTransferSupported
        || pendingPresentations || inFlight)
        throw new Error("Explicit singleton cutover requires one settled reviewed browser and the exact target revision.");
      const barrier = await stagePresentations();
      try { return await singletonBarriers.get(barrier)!(digest, revision); }
      catch (error) { await barrier.abort(); throw error; }
    },
    stageCandidatePresentation(barrier: object, digest: string, sourceFrame: string) {
      const prepare = candidateBarriers.get(barrier);
      if (!prepare) throw new Error("An original owner-private source staging handle is required.");
      return prepare(digest, sourceFrame);
    },
    stageCandidateDomPresentation(barrier: object, digest: string, sourceFrame: string) {
      const prepare = candidateBarriers.get(barrier);
      if (!prepare) throw new Error("An original owner-private source staging handle is required.");
      return prepare(digest, sourceFrame, true);
    },
    get isBusy() { return controller.isBusy || inFlight > 0 || pendingPresentations > 0 || !!staging || uiStatus().deny; },
    control(operation: string, args: Record<string, unknown>) {
      assertCurrent();
      if (options.taskTree && operation === "send") {
        if (typeof args.chatId !== "string") throw new Error("Development task execution requires an explicit Chat identity.");
        options.taskTree.assertChatExecution(args.chatId);
      }
      if (operation === "runtime-plugin") {
        const action = args.operation;
        if (action === "status") return Promise.resolve({ ...controller.runtimePlugin, revision: selectedRevision, publicationUncertain,
          nativePresentationSupported: true, attachedPresentations: surfaces.size, pendingPresentations,
          attachedPresentationHandoff: "disabled:full-presentation-handoff-unavailable",
          presentationReceiptProtocol: "pkm.presentation.receipts/v1" });
        if (action === "stage") return Promise.resolve(generations.stage(String(args.directory || ""), String(args.digest || "")));
        if (action !== "activate") return Promise.reject(new Error("Choose runtime-plugin status, stage or activate."));
        if (surfaces.size || pendingPresentations || inFlight) return Promise.reject(new Error(
          "Detach all presentations and settle admissions before activation. Attached handoff requires negotiated owner/generation-bound frame acknowledgements and transport settlement, complete UI freeze/restore and controller resource proof. Attached activation remains disabled; no presentation or task was cancelled."));
        changing = true;
        let retirement: ReturnType<PortableChatController["prepareRetirement"]> | undefined;
        let candidate: ReturnType<typeof buildController> | undefined;
        let accepted = false;
        try {
          options.assertActivationAuthority?.();
          for (const frame of frames) frame.assertSettled();
          retirement = controller.prepareRetirement();
          const selected = generations.resolve(String(args.digest || ""));
          candidate = buildController(selected, true);
          const nextQueue = guardedQueueRuntime ? candidate.controller.createCanonicalQueueController(guardedQueueRuntime) : undefined;
          selected.assertCurrent(); assertOwner(); options.assertActivationAuthority?.();
          const revision = args.revision;
          if (!Number.isSafeInteger(revision) || Number(revision) < 0) throw new Error("Activate the exact reviewed publication revision.");
          generations.publish(selected.identity.digest, Number(revision), () => {
            retirement!.commit();
            generation.retire();
            generation = candidate!;
            controller = candidate!.controller;
            queue = nextQueue;
            external = selected;
            selectedRevision = Number(revision) + 1;
            candidate!.accept();
            accepted = true;
          });
          return Promise.resolve({ ...controller.runtimePlugin, revision: Number(revision) + 1,
            pid: process.pid, nativePresentationSupported: true });
        } catch (error) {
          try { publicationUncertain = generations.publication.hasUncertainty(); }
          catch { publicationUncertain = true; }
          if (!accepted) candidate?.controller.dispose();
          return Promise.reject(error);
        } finally { retirement?.release(); changing = false; }
      }
      return controller.runHostWriter(() => controller.agentControl(operation, args), operation === "cancel");
    },
    stopBrowser: () => browser.stop(),
    async startBrowser() { assertCurrent(); return browser.start(options.tls); },
    async close(): Promise<void> {
      if (closed) return;
      assertClosable();
      closing = true;
      try {
        await controller.drainManagedWriter();
        await browser.close();
        for (const destination of productionDestinations) await destination.close();
        for (const surface of surfaces) surface.dispose();
        controller.dispose();
        closed = true;
      } finally { closing = false; }
    },
  };
}
