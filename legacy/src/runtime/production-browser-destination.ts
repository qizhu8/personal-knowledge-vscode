import { randomBytes } from "node:crypto";
import { startSharedBrowserServer, type SharedBrowserBinding, type SharedBrowserClient } from "./shared-browser-server";
import { PresentationFrame } from "./presentation-frame";
import { BrowserChatView } from "../ui/browser-webview";
import { renderChatPage } from "../host/chat-renderer";
import type { PluginLifecycleKind, PluginLifecycleLease } from "./plugin-lifecycle";
import type { UiStateSnapshot } from "./presentation-ui-state";

const protocol = "pkm.presentation.production-adoption/v1";
const secret = () => randomBytes(32).toString("hex");
const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
const deferred = <T>() => {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  void promise.catch(() => {});
  return { promise, resolve, reject };
};
export interface ProductionDestinationOptions {
  assets: string; uiRoot: string; bytes: ReadonlyMap<string, Buffer>;
  transaction: string; rootScope: string;
  source: { identity: unknown; sequence: number; hash: string; chat: string }; message: unknown;
  assertCurrent(): void;
  assertBusiness(): void;
  assertStableRoot(): void;
  report(error: Error): void;
  createFrame(enroll: (kind: PluginLifecycleKind) => PluginLifecycleLease, outstanding: () => boolean): PresentationFrame;
  createNormalFrame(surface: import("./shared-browser-server").BrowserSurface): PresentationFrame;
  createNormalClient(surface: import("./shared-browser-server").BrowserSurface, binding: SharedBrowserBinding): Promise<SharedBrowserClient>;
  assertNormalResource(filename: string): void | Buffer;
  assertResource(filename: string): void | Buffer;
  enroll(kind: PluginLifecycleKind): PluginLifecycleLease;
  enrollCustody(): PluginLifecycleLease;
  prepare(view: BrowserChatView, binding: SharedBrowserBinding): {
    commit(): void; activate(): void; suspend(): void; dispatch(message: Record<string, unknown>): Promise<void>;
  };
  retired(): void;
}

/** A distinct authenticated production transport, with startup business admission held. */
export async function startProductionBrowserDestination(options: ProductionDestinationOptions) {
  options.assertCurrent();
  const custody = options.enrollCustody(), ready = deferred<void>();
  const finite = new Set<object>(), controls = new Map<string, {
    challenge: string; lease: PluginLifecycleLease; result: ReturnType<typeof deferred<void>>; applied?: boolean; consumed?: boolean;
  }>();
  let binding: SharedBrowserBinding | undefined, view: BrowserChatView | undefined, frame: PresentationFrame | undefined;
  let receiver: ReturnType<ProductionDestinationOptions["prepare"]> | undefined;
  let actualClient: SharedBrowserClient | undefined;
  let metadata: Record<string, unknown>, issued = false, initialized = false, sourceApplied = false, sourceConsumed = false, restored = false;
  let custodySettled = false;
  let phase: "held" | "committed" | "role-ready" | "active" | "discarding" | "closed" | "unknown" = "held";
  let cleanup: ReturnType<typeof deferred<void>> | undefined, cleanupToken: string | undefined, navigated = false;
  let cleanupApplied = false, cleanupConsumed = false;
  let transportClosed: Promise<void> | undefined;
  const current = () => {
    options.assertCurrent();
    if (phase === "unknown" || phase === "closed") throw new Error("Production destination custody is unavailable.");
  };
  const fail = () => {
    if (phase === "closed" || phase === "unknown") return;
    phase = "unknown";
    let cleanupUnknown = false;
    try { receiver?.suspend(); } catch { cleanupUnknown = true; }
    try { (custodySettled ? options.enrollCustody() : custody).settle("unknown"); }
    catch { /* Existing pending custody or lost Root authority remains denied. */ }
    const error = new Error(cleanupUnknown ? "Production destination cleanup and application are unknown."
      : "Production destination application or acknowledgement is unknown.");
    ready.reject(error); cleanup?.reject(error);
    for (const control of controls.values()) control.result.reject(error);
  };
  const deadline = setTimeout(fail, 10000); deadline.unref();
  const check = (value: Record<string, unknown>, original: PresentationFrame, client: string) => {
    current();
    if (original !== frame || metadata.client !== client
      || Object.entries(metadata).some(([key, expected]) => JSON.stringify(value[key]) !== JSON.stringify(expected)))
      throw new Error("Production document/source/transaction binding changed.");
  };
  const control = (operation: "restore" | "role" | "admit", snapshot?: UiStateSnapshot) => {
    current();
    if (!binding || controls.has(operation)
      || operation === "restore" && phase !== "held"
      || operation === "role" && phase !== "committed"
      || operation === "admit" && phase !== "role-ready")
      throw new Error("Production control is unavailable or reused.");
    const result = deferred<void>(), challenge = secret(), lease = options.enrollCustody();
    controls.set(operation, { challenge, lease, result });
    binding.productionControl!({ binding: metadata, operation, challenge, ...(snapshot ? { snapshot } : {}) });
    return result.promise;
  };
  const server = await startSharedBrowserServer({
    assets: options.assets, loopbackAddress: "127.0.0.2",
    assertCurrent: () => phase === "active" ? options.assertStableRoot() : current(),
    assertReceiptAuthority: options.assertStableRoot,
    report: error => {
      if (phase === "active") options.report(error);
      else if ((error as Error & { code?: string }).code !== "PKM_PRODUCTION_HELD") fail();
    },
    assertResource: filename => phase === "active" ? options.assertNormalResource(filename) : options.assertResource(filename),
    observeClientClose(known, transportClosed) {
      if (phase !== "active") return;
      const closing = options.enrollCustody();
      void transportClosed.then(() => closing.settle(known ? "known" : "unknown")).catch(() => {
        try { closing.settle("unknown"); } catch { /* The original pending close receipt remains denied. */ }
      });
    },
    createFrameSession(surface) {
      if (phase === "active") return options.createNormalFrame(surface);
      current();
      if (surface !== "chat" || frame) throw new Error("Production destination permits one exact Chat document.");
      frame = options.createFrame(kind => {
          const ticket = {}, lease = options.enroll(kind); finite.add(ticket);
          return { settle(outcome) { lease.settle(outcome); if (outcome === "known") finite.delete(ticket); } };
        }, () => finite.size > 0);
      return frame;
    },
    async createClient(surface, destination) {
      if (phase === "active") return options.createNormalClient(surface, destination);
      current();
      if (surface !== "chat" || issued || !destination.presentationCustody?.frame) throw new Error("Production document initialization is one-use.");
      issued = true; binding = destination; view = new BrowserChatView(destination);
      receiver = options.prepare(view, destination);
      view.webview.options = { enableScripts: true, localResourceRoots: [] };
      view.webview.html = renderChatPage({ assets: options.assets, pluginUi: options.uiRoot,
        cspSource: destination.cspSource!, restoreNavigation: true, template: options.bytes.get("ui/api-chat.html"),
        resource: filename => destination.resource(filename, [options.assets, options.uiRoot]) });
      return actualClient = { html: view.webview.html,
        dispatch: message => { current(); return receiver!.dispatch(message); },
        dispose() {
          view!.dispose(); options.retired();
          if (phase !== "active" && phase !== "discarding" && phase !== "closed") fail();
        } };
    },
    productionBoot: {
      metadata(original, client) {
        if (phase === "active") return undefined;
        if (original !== frame || metadata) throw new Error("Production boot metadata is one-use.");
        return metadata = { protocol, transaction: options.transaction, rootScope: options.rootScope,
          source: options.source, target: original.identity, client };
      },
      async receive(value, original, client, replyFinished) {
        try {
        check(value, original, client);
        const operation = String(value.operation);
        const extra = operation === "error" || operation === "source-applied" ? ["code"]
          : operation === "discarded" || operation === "discard-consumed" ? ["documentToken"]
          : /^(restore|role|admit)-(applied|consumed)$/.test(operation) ? ["challenge"] : [];
        if (Object.keys(value).sort().join() !== [...Object.keys(metadata), "operation", ...extra].sort().join())
          throw new Error("Production control schema is not exact.");
        if (operation === "error") {
          if (value.code !== "PKM_PRODUCTION_UI_ERROR") throw new Error("Production error code is not reviewed.");
          fail(); return { kind: "production-error-recorded", code: "PKM_PRODUCTION_UI_ERROR" };
        }
        if (operation === "ready") {
          if (initialized || phase !== "held") throw new Error("Production source initialization is one-use.");
          initialized = true; binding!.postMessage(options.message);
          return { kind: "production-source-issued" };
        }
        if (operation === "source-applied") {
          if (!initialized || phase !== "held") throw new Error("Production source application is stale.");
          if (sourceApplied) throw new Error("Production source application is one-use.");
          original.assertSettled(); sourceApplied = true;
          return { kind: "production-source-applied" };
        }
        if (operation === "source-consumed") {
          if (!sourceApplied || sourceConsumed || phase !== "held") throw new Error("Production source acknowledgement is unissued or reused.");
          original.assertSettled(); sourceConsumed = true;
          void replyFinished.then(() => ready.resolve(), fail);
          return { kind: "production-source-consumed" };
        }
        if (operation === "discarded") {
          if (phase !== "discarding" || !navigated || cleanupApplied || value.documentToken !== cleanupToken)
            throw new Error("Production cleanup proof is unissued.");
          await transportClosed; original.assertSettled(); cleanupApplied = true;
          return { kind: "production-document-discarded" };
        }
        if (operation === "discard-consumed") {
          if (phase !== "discarding" || !cleanupApplied || cleanupConsumed || value.documentToken !== cleanupToken)
            throw new Error("Production cleanup acknowledgement is unissued or reused.");
          cleanupConsumed = true;
          void replyFinished.then(() => cleanup!.resolve(), fail);
          return { kind: "production-discard-consumed" };
        }
        const name = operation.replace(/-(applied|consumed)$/, ""), pending = controls.get(name);
        if (!pending || ![name + "-applied", name + "-consumed"].includes(operation) || value.challenge !== pending.challenge)
          throw new Error("Production control evidence is stale or unissued.");
        original.assertSettled();
        if (operation === name + "-consumed") {
          if (!pending.applied || pending.consumed) throw new Error("Production control acknowledgement is unissued or reused.");
          pending.consumed = true; pending.lease.settle("known");
          void replyFinished.then(() => pending.result.resolve(), fail);
          return { kind: "production-control-consumed", operation: name, challenge: value.challenge };
        }
        if (pending.applied) throw new Error("Production control application is one-use.");
        if (name === "restore") { if (phase !== "held" || restored) throw new Error("Production UI restoration is one-use."); restored = true; }
        if (name === "role") { if (phase !== "committed") throw new Error("Production role was not committed."); phase = "role-ready"; }
        if (name === "admit" && phase !== "role-ready") throw new Error("Production admission was not prepared.");
        pending.applied = true;
        return { kind: "production-control-applied", operation: name, challenge: value.challenge };
        } catch (error) { fail(); throw error; }
      },
      navigation(challenge, original, client, csrf) {
        current();
        if (original !== frame || metadata.client !== client || phase !== "discarding" || navigated
          || challenge !== controls.get("discard")?.challenge) throw new Error("Production cleanup navigation is unissued.");
        navigated = true; cleanupToken = secret();
        const nonce = secret();
        return { nonce, html: `<!doctype html><html><body><main>Production staging discarded.</main><script nonce="${nonce}">
document.addEventListener("DOMContentLoaded",async()=>{await document.fonts.ready;
if(document.querySelector("#prompt,#messages")||globalThis.PkmWebviewApi)throw Error("cleanup");
const send=async operation=>{const response=await fetch(location.pathname,{method:"POST",headers:{"Content-Type":"application/json","X-PKM-CSRF":${json(csrf)}},
body:JSON.stringify({...${json(metadata)},operation,documentToken:${json(cleanupToken)}})});if(!response.ok)throw Error("cleanup-transport");return response.json();};
if((await send("discarded")).kind!=="production-document-discarded")throw Error("cleanup-application");
if((await send("discard-consumed")).kind!=="production-discard-consumed")throw Error("cleanup-consumption");
document.querySelector("main").dataset.acknowledged="true";});
</script></body></html>` };
      },
      assertBusiness(message) {
        if (phase === "active") { options.assertBusiness(); return; }
        current();
        const health = Object.keys(message).sort().join() === "command,id,type" && message.command === "hostHealth"
          && message.type === "hostHealth" && /^host-health-[0-9]{1,12}$/.test(String(message.id));
        if (phase === "role-ready" && health) return;
        throw Object.assign(new Error("PKM_PRODUCTION_HELD: no business command was queued."), { code: "PKM_PRODUCTION_HELD" });
      },
    },
  }).catch(error => { fail(); clearTimeout(deadline); throw error; });
  return Object.freeze({
    connection: Object.freeze({ origin: server.origin, token: server.token }),
    ready: ready.promise,
    get identity() { if (!frame || !metadata) throw new Error("Production document is not authenticated."); return metadata; },
    get destinationBinding() { return binding!; },
    get client() { if (!actualClient) throw new Error("Production client is not authenticated."); return actualClient; },
    async restore(snapshot: UiStateSnapshot) { await ready.promise; return control("restore", snapshot); },
    commit() { current(); if (!restored || phase !== "held") throw new Error("Production receiver is not ready to commit."); receiver!.commit(); phase = "committed"; },
    role: () => control("role"),
    admit: () => control("admit"),
    finalize() { current(); if (phase !== "role-ready") throw new Error("Production role is not acknowledged."); frame!.assertSettled(); custody.settle("known"); custodySettled = true; receiver!.activate(); phase = "active"; clearTimeout(deadline); },
    async discard() {
      current(); if (phase !== "held" || !binding) throw new Error("Production destination cannot roll back.");
      cleanup = deferred<void>(); transportClosed = binding.observeProductionTransportClose!();
      const challenge = secret(); controls.set("discard", { challenge, lease: custody, result: cleanup });
      phase = "discarding"; binding.productionControl!({ binding: metadata, operation: "discard", challenge });
      await cleanup.promise; phase = "closed"; clearTimeout(deadline); await server.close(); custody.settle("known"); custodySettled = true;
    },
    fail,
    close() {
      if (phase === "active") phase = "closed";
      clearTimeout(deadline);
      return server.close();
    },
  });
}
