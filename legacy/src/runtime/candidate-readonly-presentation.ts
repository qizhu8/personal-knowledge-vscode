import * as http from "node:http";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Socket } from "node:net";
import { PresentationFrame } from "./presentation-frame";
import type { PluginLifecycleLease } from "./plugin-lifecycle";
import { candidateDomDocument, candidateDomProtocol, type CandidateDomResources } from "./candidate-dom-presentation";
import type { UiStateSnapshot } from "./presentation-ui-state";

const readonlyProtocol = "pkm.presentation.candidate-readonly/v1";
const secret = () => randomBytes(32).toString("hex");
const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
const equals = (left: string, right: string) => {
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

export interface CandidateReadonlyOptions {
  owner: string; generation: string; revision: number;
  bytes: ReadonlyMap<string, Buffer>;
  source: { identity: unknown; sequence: number; hash: string; chat: string };
  message: unknown;
  assertCurrent(): void;
  enroll(): PluginLifecycleLease;
  retired(): void;
  dom?: CandidateDomResources;
  liveOrigin?: string;
  consumeUiCapture?(): UiStateSnapshot;
}

export function assertCandidateReadonlyBytes(bytes: ReadonlyMap<string, Buffer>): void {
  const ui = ["api-chat.html", "api-chat.js", "api-chat.css"].map(name => bytes.get(`ui/${name}`));
  if ([...bytes.values()].reduce((size, value) => size + value.length, 0) > 8 * 1024 * 1024
    || ui.some(value => !value) || ui.reduce((size, value) => size + value!.length, 0) > 4 * 1024 * 1024)
    throw new Error("Candidate read-only presentation exceeds its reviewed byte budget.");
  const css = ui[2]!.toString("utf8");
  // This producer has no CSS image/import decoder; reject rather than acknowledge untracked resources.
  if (!Buffer.from(css).equals(ui[2]!) || /[\\\0]|url\s*\(|@import\b|image(?:-set)?\s*\(|cross-fade\s*\(|paint\s*\(/i.test(css))
    throw new Error("Candidate plain-text staging refuses untracked CSS resources or escaped CSS.");
}

/** Limited Worker or explicitly reviewed first-party DOM; neither publishes a live controller. */
export async function startCandidateReadonlyPresentation(options: CandidateReadonlyOptions) {
  const protocol = options.dom ? candidateDomProtocol : readonlyProtocol;
  // Ports isolate origins, not cookies. Genuine DOM requires a distinct loopback cookie host.
  const address = options.dom ? "127.0.0.2" : "127.0.0.1";
  if (options.dom && (!options.liveOrigin || new URL(options.liveOrigin).hostname === address))
    throw new Error("Candidate DOM requires a distinct live-account cookie host.");
  options.assertCurrent();
  assertCandidateReadonlyBytes(options.bytes);
  const ui = ["api-chat.html", "api-chat.js", "api-chat.css"].map(name => options.bytes.get(`ui/${name}`));
  if (Buffer.byteLength(JSON.stringify(options.message)) > 256 * 1024)
    throw new Error("Candidate read-only presentation exceeds its reviewed byte budget.");
  const sourceBytes = JSON.stringify(options.message);
  if (options.dom && createHash("sha256").update(sourceBytes).digest("hex") !== options.source.hash)
    throw new Error("Candidate DOM requires the exact original canonical source hash.");
  const sourceBinding = { sequence: options.source.sequence, hash: options.source.hash, chat: options.source.chat };
  if (options.dom && ([...options.dom.files.values()].reduce((size, value) => size + value.length, 0) > 8 * 1024 * 1024
    || !options.bytes.has("ui/api-chat-library.js")))
    throw new Error("Candidate DOM captured resources exceed their reviewed byte budget.");
  const lease = options.enroll(), token = secret(), csrf = secret(), cookie = secret(), documentId = randomUUID();
  const cookieName = `pkm_candidate_${secret().slice(0, 16)}`;
  let origin = "", closed = false, uncertain = false, issued = false, authenticated = false, applied = false, taken = false;
  let stream: http.ServerResponse | undefined, closing: Promise<void> | undefined;
  let initialized = false, discardChallenge: string | undefined;
  let uiAttempted = false, uiChallenge: string | undefined, uiLease: PluginLifecycleLease | undefined;
  let resolveUi: (() => void) | undefined, rejectUi: ((error: Error) => void) | undefined;
  let resolveApplication!: () => void, rejectApplication!: (error: Error) => void, resolveDiscard: (() => void) | undefined;
  const application = new Promise<void>((resolve, reject) => { resolveApplication = resolve; rejectApplication = reject; });
  let resolveClosed!: () => void;
  const transportClosed = new Promise<void>(resolve => { resolveClosed = resolve; });
  void application.catch(() => {});
  const sockets = new Set<Socket>();
  const applicationLeases = new Set<PluginLifecycleLease>();
  const assertCurrent = () => {
    options.assertCurrent();
    if (closed || uncertain) throw new Error("Candidate read-only custody is closed or uncertain.");
  };
  const frame = new PresentationFrame({ owner: options.owner, generation: options.generation, revision: options.revision }, {
    applicationKinds: ["state"], assertCurrent, enroll: kind => {
      if (kind !== "resource") throw new Error("PKM_CANDIDATE_READ_ONLY: business lifecycle admission is forbidden.");
      const enrolled = options.enroll(); applicationLeases.add(enrolled);
      return { settle(outcome) { enrolled.settle(outcome); if (outcome === "known") applicationLeases.delete(enrolled); } };
    }, hasOutstandingReceipts: () => applicationLeases.size > 0,
  });
  const unknown = (error: Error) => {
    if (uncertain || closed) return;
    uncertain = true;
    try { lease.settle("unknown"); } catch { /* The original pending journal entry must remain denied. */ }
    try { uiLease?.settle("unknown"); } catch { /* Never clear the original unknown entry. */ }
    rejectApplication(error);
    rejectUi?.(error);
  };
  const close = () => closing ||= (async () => {
    clearTimeout(deadline);
    try { frame.close(); } catch (error) { unknown(error as Error); }
    stream?.end();
    closed = true;
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
    options.retired(); resolveClosed();
  })();
  const deadline = setTimeout(() => {
    unknown(new Error("Candidate finite application/discard deadline expired; custody remains unknown."));
    void close();
  }, 10000);
  deadline.unref?.();

  const workerBootstrap = `
(() => {
  const rawPost=postMessage.bind(self);
  class CandidateReadOnlyRefusal extends Error {
    constructor(channel){super("Candidate read-only quarantine refuses "+channel);this.name="CandidateReadOnlyRefusal";this.code="PKM_CANDIDATE_READ_ONLY";this.channel=channel;}
  }
  const refuse=channel=>function(){throw new CandidateReadOnlyRefusal(channel)};
  const fixed=(owner,key,value)=>Object.defineProperty(owner,key,{value,writable:false,configurable:false});
  const api=Object.freeze(Object.fromEntries(["postMessage","getState","setState","request","navigate","reload"].map(key=>[key,refuse(key)])));
  fixed(self,"PkmWebviewApi",api);fixed(self,"acquireVsCodeApi",refuse("acquireVsCodeApi"));
  for(const key of ["fetch","XMLHttpRequest","WebSocket","WebSocketStream","WebTransport","EventSource","Worker","SharedWorker","BroadcastChannel","importScripts","postMessage","open","alert","confirm","prompt","print","showOpenFilePicker","showSaveFilePicker","showDirectoryPicker"])
    fixed(self,key,refuse(key));
  for(const key of ["localStorage","sessionStorage","indexedDB","caches"])
    Object.defineProperty(self,key,{get:refuse(key),configurable:false});
  const navigation=new Proxy(Object.create(null),{get(_target,key){if(["assign","replace","reload"].includes(key))return refuse("navigation");throw new CandidateReadOnlyRefusal("navigation")},set:refuse("navigation"),defineProperty:refuse("navigation"),deleteProperty:refuse("navigation")});
  Object.defineProperty(self,"location",{get:()=>navigation,set:refuse("navigation"),configurable:false});
  for(const key of ["sendBeacon","registerProtocolHandler"])fixed(navigator,key,refuse(key));
  for(const key of ["credentials","serviceWorker","clipboard","storage"])Object.defineProperty(navigator,key,{get:refuse(key),configurable:false});
  let render,used=false,rendered,requested=false;
  fixed(self,"PkmCandidateReadonly",Object.freeze({bind(producer){
    if(render)throw new CandidateReadOnlyRefusal("duplicate producer");
    render=producer;rawPost({operation:"hello",producer:"pkm.presentation.candidate-readonly/v1"});
  },renderPlainText(message){
    if(requested)throw new CandidateReadOnlyRefusal("duplicate render");
    requested=true;return new Promise(resolve=>{rendered=resolve;rawPost({operation:"render",message})});
  }}));
  self.addEventListener("message",async event=>{
    if(event.data?.operation==="rendered"){rendered?.();return;}
    if(used||!render)return;
    used=true;
    try {await render(event.data.message);}
    catch(error){rawPost({operation:"unsupported"});}
  });
})();`;
  const childBootstrap = `
(() => {
  const identity=IDENTITY,worker=new Worker(URL.createObjectURL(new Blob([WORKER],{type:"text/javascript"})));
  let publication,rendering=false;
  const report=operation=>parent.postMessage({candidate:identity,operation,sequence:publication?.sequence,hash:publication?.hash},PARENT);
  worker.onerror=()=>report("unsupported");
  worker.onmessage=async event=>{
    const value=event.data;
    if(value?.operation==="hello"){
      parent.postMessage({candidate:identity,operation:"hello",producer:value.producer},PARENT);return;
    }
    if(value?.operation==="unsupported"){report("unsupported");return;}
    if(value?.operation!=="render"||!publication||rendering)return;
    rendering=true;
    try {
      const message=value.message;
      if(JSON.stringify(message)!==JSON.stringify(publication.message)||message?.type!=="state"||!message.chat||message.busy
        ||!Array.isArray(message.chat.messages)||message.chat.messages.some(item=>typeof item.content!=="string"||item.images?.length||item.toolCalls?.length))
        throw Error("Candidate requires exact settled plain-text canonical state.");
      const root=document.getElementById("messages");
      const title=document.createElement("h1");title.textContent=message.chat.title||message.chat.id;root.append(title);
      for(const item of message.chat.messages){const row=document.createElement("article");row.dataset.role=item.role;row.textContent=item.content;root.append(row);}
      document.body.dataset.pkmCandidateReadonly="true";
      await Promise.all([...document.querySelectorAll('link[rel="stylesheet"]')].map(link=>link.sheet?Promise.resolve():new Promise((resolve,reject)=>{
        link.addEventListener("load",resolve,{once:true});link.addEventListener("error",reject,{once:true});
      })));
      await document.fonts.ready;
      await Promise.all([...root.querySelectorAll("img")].map(image=>image.decode()));
      await new Promise(resolve=>{const observer=new ResizeObserver(()=>{observer.disconnect();root.getBoundingClientRect();resolve()});observer.observe(root)});
      if(!root.isConnected||!root.getClientRects().length||document.getAnimations().some(animation=>animation.playState==="running"||animation.pending))
        throw Error("Candidate finite layout is unavailable.");
      worker.postMessage({operation:"rendered"});report("applied");
    }catch(error){report("unsupported");}
  };
  window.addEventListener("message",event=>{
    if(event.source!==parent||event.data?.candidate?.nonce!==identity.nonce||publication)return;
    const next=event.data.publication;
    if(!next||["owner","generation","revision","frame","nonce"].some(key=>next[key]!==identity[key]))return;
    publication=next;worker.postMessage({message:next.message});
  });
})();`;

  const server = http.createServer((req, res) => {
    const reply = (status: number, value: unknown, type = "application/json") => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        ...(options.dom && req.url?.startsWith("/asset/") ? { "Access-Control-Allow-Origin": "*" } : {}),
        "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline' data:; img-src data:; font-src data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
      res.end(type === "application/json" ? JSON.stringify(value) : String(value));
    };
    void (async () => {
      const asset = options.dom && req.method === "GET" && req.url?.startsWith("/asset/");
      if (closed || req.headers.host !== new URL(origin).host || req.headers.origin && req.headers.origin !== origin
        && !(asset && req.headers.origin === "null"))
        throw new Error("Foreign candidate document origin.");
      if (asset) {
        assertCurrent();
        const key = new URL(req.url!, origin).pathname.slice("/asset/".length);
        const bytes = key.startsWith("ui/") ? options.bytes.get(key) : options.dom!.files.get(key);
        if (!bytes || !/^(?:ui|host)\/[a-zA-Z0-9._-]+$/.test(key)) throw new Error("Candidate captured asset refused.");
        const type = key.endsWith(".js") ? "application/javascript" : key.endsWith(".css") ? "text/css" : "font/ttf";
        res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*",
          "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" }); res.end(bytes); return;
      }
      const body = async () => {
        if (req.headers["content-type"] !== "application/json") throw new Error("Candidate receipts require JSON.");
        let value = "";
        for await (const chunk of req) { value += chunk; if (Buffer.byteLength(value) > 16384) throw new Error("Candidate receipt budget exhausted."); }
        return JSON.parse(value);
      };
      if (req.method === "POST" && req.url === "/sign-in") {
        assertCurrent();
        const value = await body();
        if (authenticated || typeof value.token !== "string" || !equals(value.token, token)) throw new Error("Candidate authentication refused.");
        authenticated = true;
        res.setHeader("Set-Cookie", `${cookieName}=${cookie}; HttpOnly; SameSite=Strict; Path=/`);
        reply(200, { protocol }); return;
      }
      if (!req.headers.cookie?.split(";").some(value => equals(value.trim(), `${cookieName}=${cookie}`)))
        throw new Error("Candidate document authentication required.");
      if (req.method === "GET" && req.url === "/document") {
        assertCurrent();
        if (issued) throw new Error("Candidate document enrollment is one-use.");
        issued = true;
        if (options.dom) {
          res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'unsafe-inline' ${origin}; worker-src 'none'; style-src 'unsafe-inline' ${origin}; img-src data:; font-src ${origin}; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
          const html = candidateDomDocument(options.dom, options.bytes, frame.identity, origin, documentId, sourceBinding, csrf,
            options.consumeUiCapture ? options.source.identity : undefined);
          res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" }); res.end(html); return;
        }
        const data = (bytes: Buffer, mime: string) => `data:${mime};base64,${bytes.toString("base64")}`;
        const bootstrap = childBootstrap.split("PARENT").join(json(origin)).replace("IDENTITY", json(frame.identity))
          .replace("WORKER", json(`${workerBootstrap}\n${ui[1]!.toString("utf8")}`));
        const child = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline' data:; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">
<link rel="stylesheet" href="${data(ui[2]!, "text/css")}"></head><body style="display:block"><main id="messages" style="display:block;min-height:1px"></main><script>${bootstrap}</script></body></html>`;
        reply(200, `<!doctype html><html><body><iframe title="Read-only candidate" sandbox="allow-scripts" style="width:100%;height:90vh;border:0"></iframe><script>
const frame=document.querySelector("iframe"),identity=${json(frame.identity)},csrf=${json(csrf)};
const post=async value=>{const response=await fetch("/receipt",{method:"POST",headers:{"Content-Type":"application/json","X-Candidate-CSRF":csrf},body:JSON.stringify(value)});if(!response.ok)throw Error("Candidate receipt refused");return response.json()};
window.addEventListener("message",event=>{if(event.source!==frame.contentWindow||JSON.stringify(event.data?.candidate)!==JSON.stringify(identity)||!["hello","applied","unsupported"].includes(event.data.operation))return;
 const value=event.data;post({candidate:identity,operation:value.operation,producer:value.producer,sequence:value.sequence,hash:value.hash}).then(result=>{if(result.publication)frame.contentWindow.postMessage({candidate:identity,publication:result.publication},"*")}).catch(()=>frame.remove())});
const events=new EventSource("/events");
events.onmessage=event=>{if(event.data==="discard"){frame.remove();post({candidate:identity,operation:"discarded",removed:!frame.isConnected}).finally(()=>events.close())}};
events.onerror=()=>{frame.remove();events.close()};
frame.srcdoc=${json(child)};
</script></body></html>`, "text/html"); return;
      }
      if (req.method === "GET" && req.url === "/events") {
        assertCurrent();
        if (!issued || stream) throw new Error("Candidate event custody is unavailable.");
        stream = res; res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" }); res.write(": connected\n\n");
        res.on("close", () => { if (!closed && !resolveDiscard) { unknown(new Error("Candidate document detached.")); void close(); } }); return;
      }
      if (req.method === "POST" && req.url === "/receipt") {
        if (req.headers["x-candidate-csrf"] !== csrf || req.headers.origin !== origin) throw new Error("Candidate receipt client authority refused.");
        const value = await body();
        if (JSON.stringify(value.candidate) !== JSON.stringify(frame.identity)) throw new Error("Candidate frame identity is foreign.");
        if (options.dom) {
          if (value.document !== documentId || JSON.stringify(value.source) !== JSON.stringify(sourceBinding))
            throw new Error("Candidate DOM source/document authority refused.");
          if (value.operation === "discarded" && resolveDiscard && value.challenge === discardChallenge
            && value.kind === "original-dom-context-removed") {
            options.assertCurrent(); resolveDiscard(); reply(200, { protocol, outcome: "original-dom-discard-observed" }); return;
          }
          if (value.operation === "error") {
            if (!["PKM_CANDIDATE_DOM_UI_ERROR", "PKM_CANDIDATE_DOM_PROTOCOL", "PKM_CANDIDATE_DOM_NAVIGATION"].includes(value.code))
              throw new Error("Candidate DOM error code refused.");
            unknown(new Error(value.code)); reply(200, { protocol, outcome: "custody-unknown" }); return;
          }
          if (value.operation === "ui-custody-applied") {
            assertCurrent(); frame.assertSettled();
            if (!uiAttempted || !resolveUi || !uiLease || value.challenge !== uiChallenge)
              throw new Error("Candidate UI custody receipt is stale, foreign or reused.");
            uiLease.settle("known"); uiLease = undefined;
            const resolved = resolveUi; resolveUi = undefined; resolved();
            reply(200, { protocol: "pkm.presentation.candidate-ui-custody/v1", outcome: "ui-restored-disabled" }); return;
          }
        }
        if (!options.dom && value.operation === "discarded" && resolveDiscard && value.removed === true) {
          options.assertCurrent(); resolveDiscard(); reply(200, { protocol, outcome: "discard-observed" }); return;
        }
        assertCurrent();
        if (!issued || !["hello", "applied", "unsupported"].includes(value.operation)) throw new Error("PKM_CANDIDATE_READ_ONLY: command/receipt refused.");
        if (value.operation === "hello" && value.producer !== protocol) throw new Error("Candidate read-only producer negotiation refused.");
        if (options.dom && value.operation === "hello") {
          if (initialized) throw new Error("Candidate DOM initialization is one-use.");
          initialized = true;
        }
        if (options.dom && value.operation !== "hello" && !initialized) throw new Error("Candidate DOM source was not initialized.");
        frame.receipt({ ...frame.identity, operation: value.operation,
          ...(value.operation === "hello" ? {} : { sequence: value.sequence, hash: value.hash }) });
        if (value.operation === "hello") {
          reply(200, { publication: frame.publication(options.dom ? JSON.parse(sourceBytes) : options.message) }); return;
        }
        if (value.operation !== "applied") throw new Error("Candidate finite producer refused application.");
        frame.assertSettled(); applied = true; resolveApplication(); reply(200, { protocol, outcome: "applied" }); return;
      }
      throw new Error("PKM_CANDIDATE_READ_ONLY: route is unavailable.");
    })().catch(error => {
      if (issued && req.url === "/receipt" && req.headers["x-candidate-csrf"] === csrf)
        unknown(options.dom ? new Error("PKM_CANDIDATE_DOM_CUSTODY_REFUSED") : error);
      if (!res.headersSent) reply(403, options.dom ? { code: "PKM_CANDIDATE_DOM_CUSTODY_REFUSED" }
        : { code: "PKM_CANDIDATE_READ_ONLY", error: error.message });
      else res.end();
    });
  });
  server.headersTimeout = 5000; server.requestTimeout = 10000; server.maxConnections = 8;
  server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  try { await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, address, resolve); }); }
  catch (error) { unknown(error as Error); await close(); throw error; }
  origin = `http://${address}:${(server.address() as AddressInfo).port}`;
  return Object.freeze({
    protocol, connection: Object.freeze({ origin, token, document: documentId }), identity: frame.identity,
    // Transport teardown notification, never a successful-custody or application proof.
    whenClosed: () => transportClosed,
    async restoreUi() {
      if (uiAttempted) throw new Error("Candidate UI custody restore is one-use.");
      uiAttempted = true;
      try {
        assertCurrent(); frame.assertSettled();
        if (!options.dom || !options.consumeUiCapture || !applied || !stream)
          throw new Error("Candidate UI custody requires a reviewed receive-only producer and known source application.");
        const snapshot = options.consumeUiCapture();
        uiLease = options.enroll(); uiChallenge = secret();
        await new Promise<void>((resolve, reject) => {
          resolveUi = resolve; rejectUi = reject;
          stream!.write(`data: ${JSON.stringify({ operation: "ui-custody", protocol: "pkm.presentation.candidate-ui-custody/v1",
            candidate: frame.identity, document: documentId, challenge: uiChallenge, source: options.source, snapshot })}\n\n`);
        });
        assertCurrent(); frame.assertSettled();
        return Object.freeze({ protocol: "pkm.presentation.candidate-ui-custody/v1", identity: frame.identity,
          document: documentId, source: Object.freeze({ ...options.source }), outcome: "ui-restored-disabled" });
      } catch (error) {
        unknown(new Error("PKM_CANDIDATE_UI_CUSTODY_UNKNOWN")); await close(); throw error;
      }
    },
    async take() {
      if (taken) throw new Error("Candidate application receipt is one-use.");
      taken = true;
      try {
        await application; assertCurrent(); frame.assertSettled();
        return Object.freeze({ protocol, identity: frame.identity, document: documentId, source: Object.freeze({ ...options.source }),
          outcome: "read-only-applied-not-activated" });
      } catch (error) { unknown(error as Error); await close(); throw error; }
    },
    async discard() {
      if (closing) {
        await closing;
        if (uncertain) throw new Error("Candidate custody remains unknown after teardown.");
        return;
      }
      try {
        assertCurrent();
        if (resolveUi) throw new Error("Candidate UI custody application is still pending.");
        if (issued) {
          if (!stream || !applied) throw new Error("Candidate discard lacks known finite application/event custody.");
          await new Promise<void>((resolve, reject) => {
            resolveDiscard = resolve;
            const timeout = setTimeout(() => reject(new Error("Candidate discard was not observed.")), 1500);
            timeout.unref?.();
            resolveDiscard = () => { clearTimeout(timeout); resolve(); };
            if (options.dom) {
              discardChallenge = secret();
              stream!.write(`data: ${JSON.stringify({ operation: "discard", challenge: discardChallenge })}\n\n`);
            } else stream!.write("data: discard\n\n");
          });
        }
        assertCurrent(); frame.assertSettled(); lease.settle("known");
      } catch (error) { unknown(error as Error); throw error; }
      finally { await close(); }
    },
  });
}
