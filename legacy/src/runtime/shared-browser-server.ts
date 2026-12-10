import * as fs from "fs";
import * as path from "path";
import * as http from "http";
import * as https from "https";
import { randomBytes, randomUUID, timingSafeEqual, createHash } from "crypto";
import type { AddressInfo } from "net";
import { PresentationFrame, presentationFrameMeta, type PresentationRetirement } from "./presentation-frame";
import type { PresentationRetirementAuthority } from "./presentation-lifecycle";

export type BrowserSurface = "panel" | "chat" | "applications";
export interface SharedBrowserClient {
  html: string;
  dispatch(message: Record<string, unknown>): Promise<void>;
  dispose(): void;
}
export interface SharedBrowserBinding {
  readonly cspSource?: string;
  postMessage(message: unknown): boolean;
  productionControl?(message: unknown): void;
  observeProductionTransportClose?(): Promise<void>;
  postFullState?(message: unknown, projection: { id: string; revision: number },
    coverage?: readonly import("../chat/chat-text-projection").InlineTextCoverage[]): boolean;
  postTextAppend?(message: unknown, cursor: import("../chat/chat-text-projection").TextCursor, prefix: string): boolean;
  acceptsTextProjection?(): boolean;
  acceptsTerminalText?(): boolean;
  sealTextCheckpoint?(value: import("./presentation-text").TerminalTextSeal): void;
  requestUiState?(operation: import("./presentation-ui-state").UiStateOperation): Promise<Record<string, unknown>>;
  transferUiState?(source: PresentationFrame, captureId: string): Promise<Record<string, unknown>>;
  presentationCustody?: { transport: "browser" | "native"; client: string; document: string;
    frame?: PresentationFrame; assertCurrent(): void };
  resumeUiStaging?(): Promise<void>;
  prepareUiRetirement?(authority: PresentationRetirementAuthority, source: { sequence: number; hash: string; chat: string },
    captureId: string): { retire(): Promise<Record<string, unknown>>; cancel(): void };
  resource(filename: string, roots: readonly string[]): string;
  /** Optional owner-reviewed template bytes, without reopening the mapped source file. */
  readResource?(filename: string): Buffer | undefined;
  request(kind: string, payload: Record<string, unknown>): Promise<unknown>;
  reload(): void;
  navigate(surface: BrowserSurface, state?: Record<string, unknown>): void;
}
export interface SharedBrowserOptions {
  assets: string;
  assertCurrent(): void;
  createClient(surface: BrowserSurface, binding: SharedBrowserBinding): Promise<SharedBrowserClient>;
  report(error: Error): void;
  tls?: { address: string; origin: string; cert: Buffer; key: Buffer };
  /** Optional fixed loopback port; omitted for window-lifetime browser hosts. */
  loopbackPort?: number;
  loopbackAddress?: "127.0.0.2";
  productionBoot?: {
    metadata(frame: PresentationFrame, client: string): Record<string, unknown> | undefined;
    receive(value: Record<string, unknown>, frame: PresentationFrame, client: string, replyFinished: Promise<void>): Promise<Record<string, unknown>>;
    navigation(challenge: string, frame: PresentationFrame, client: string, csrf: string): { html: string; nonce: string };
    assertBusiness(message: Record<string, unknown>): void;
  };
  assertResource?(filename: string): void | Buffer;
  assertReceiptAuthority?(): void;
  createFrameSession?(surface: BrowserSurface): PresentationFrame;
  observeClientClose?(known: boolean, transportClosed: Promise<void>): void;
}
const secret = () => randomBytes(32).toString("base64url");
const equal = (left: string, right: string) => {
  const a = createHash("sha256").update(left).digest(), b = createHash("sha256").update(right).digest();
  return timingSafeEqual(a, b);
};
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const mime = (filename: string) => ({
  ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".woff2": "font/woff2", ".ttf": "font/ttf",
}[path.extname(filename).toLowerCase()] || "application/octet-stream");
const csp = "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'";
type Session = { csrf: string; expires: number };
type Client = { session: string; events: Array<{ id: number; data: string }>; sequence: number;
  size: number; stream?: http.ServerResponse; transportClosed?: Promise<void>; backend?: SharedBrowserClient; lastSeen: number;
  dialogs: Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout; publication?: number }>;
  frame?: PresentationFrame; retirement?: { cap: PresentationRetirement; started: boolean; navigated: boolean;
    streamClosed: boolean; token?: string; sourceStream?: http.ServerResponse }; retired?: boolean };

export async function startSharedBrowserServer(options: SharedBrowserOptions) {
  options.assertCurrent();
  const token = secret(), cookieName = `pkm_host_${randomBytes(8).toString("hex")}`;
  const sessions = new Map<string, Session>(), clients = new Map<string, Client>();
  const resources = new Map<string, string>();
  const rootIds = new Map<string, string>();
  let closed = false, origin = "", loginAttempts = 0, loginWindow = Date.now();
  let closeWork: Promise<void> | undefined;
  const asset = (name: string) => fs.readFileSync(path.join(options.assets, name));
  let bridge = asset("shared-browser-bridge.js"), styles = asset("shared-browser-theme.css");
  function disposeClient(id: string, evidence: "authenticated" | "retired" | "lost" = "lost") {
    const client = clients.get(id);
    if (client && options.observeClientClose) {
      let known = evidence === "retired";
      if (evidence === "authenticated" && client.transportClosed) {
        try { known = client.frame?.snapshot().ready === true && !client.dialogs.size; } catch { known = false; }
      }
      options.observeClientClose(known, client.transportClosed || Promise.resolve());
    }
    clients.delete(id);
    client?.stream?.end();
    for (const dialog of client?.dialogs.values() || []) {
      clearTimeout(dialog.timer); dialog.reject(new Error("Browser view disconnected while awaiting a host prompt."));
    }
    client?.dialogs.clear();
    client?.retirement?.cap.fail();
    client?.frame?.close();
    try { client?.backend?.dispose(); }
    catch (error) { options.report(error instanceof Error ? error : new Error(String(error))); }
  }
  const queue = (client: Client, value: unknown, channel = "message", uiControl = false) => {
    if (closed) return;
    if (channel === "receipt" || uiControl) (options.assertReceiptAuthority || options.assertCurrent)();
    else options.assertCurrent();
    const data = `event: ${channel}\nid: ${++client.sequence}\ndata: ${JSON.stringify(value)}\n\n`;
    if (Buffer.byteLength(data) > 4 * 1024 * 1024) throw new Error("Browser response exceeds 4 MiB.");
    client.events.push({ id: client.sequence, data }); client.size += Buffer.byteLength(data);
    while (client.events.length > 128 || client.size > 8 * 1024 * 1024) {
      client.size -= Buffer.byteLength(client.events.shift()!.data);
    }
    if (client.stream) {
      client.stream.write(data);
      if (client.stream.writableLength > 8 * 1024 * 1024) { client.stream.end(); client.stream = undefined; }
    }
  };
  const deliver = (id: string, client: Client, value: unknown, channel = "message"): boolean => {
    if (!clients.has(id) || closed) return false;
    try { queue(client, value, channel); return true; }
    catch (error) {
      options.report(error instanceof Error ? error : new Error(String(error)));
      disposeClient(id); return false;
    }
  };
  const resource = (filename: string, roots: readonly string[]) => {
    const file = path.resolve(filename);
    const root = roots.map(value => path.resolve(value)).filter(value =>
      file === value || file.startsWith(value + path.sep)).sort((a, b) => b.length - a.length)[0];
    if (!root || fs.existsSync(root) && fs.realpathSync(root) !== root) throw new Error("Browser resource is outside approved webview roots.");
    let id = rootIds.get(root);
    if (!id) { id = secret(); rootIds.set(root, id); resources.set(id, root); }
    return `${origin}/pkm/resource/${id}/${path.relative(root, file).split(path.sep).map(encodeURIComponent).join("/")}`;
  };
  const cookie = (value: string, maxAge: number) => `${cookieName}=${value}; Path=/pkm/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${options.tls ? "; Secure" : ""}`;
  async function body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new Error("Expected application/json.");
    const chunks: Buffer[] = []; let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) throw new Error("Browser request exceeds 4 MiB.");
      chunks.push(chunk);
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!object(value)) throw new Error("Expected a JSON object.");
    return value;
  }
  const server = options.tls ? https.createServer({ cert: options.tls.cert, key: options.tls.key }) : http.createServer();
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.maxConnections = 64;
  server.on("request", (req, res) => {
    const reply = (status: number, value: unknown, type = "application/json", headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer", "Content-Security-Policy": csp, ...headers });
      res.end(req.method === "HEAD" ? undefined : type === "application/json" ? JSON.stringify(value) : value);
    };
    void (async () => {
      const receiptRequest = req.method === "POST" && /^\/pkm\/client\/[a-f0-9-]{36}\/receipt$/.test(
        new URL(req.url || "/", origin).pathname);
      const retirementRequest = /^\/pkm\/client\/[a-f0-9-]{36}\/retirement\/[a-f0-9]{64}$/.test(
        new URL(req.url || "/", origin).pathname);
      if (receiptRequest || retirementRequest) (options.assertReceiptAuthority || options.assertCurrent)();
      else options.assertCurrent();
      const expected = new URL(origin);
      if (closed || req.headers.host !== expected.host || req.headersDistinct.host?.length !== 1
        || req.headers.origin !== undefined && req.headers.origin !== origin
        || req.headers["sec-fetch-site"] === "cross-site"
        || !options.tls && !["127.0.0.1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress || "")) {
        reply(403, { error: "Browser origin or host is not authorized." }); return;
      }
      const url = new URL(req.url || "/", origin);
      const fontFingerprint = ["GET", "HEAD"].includes(req.method || "") && url.pathname.startsWith("/pkm/resource/")
        && /\.(?:ttf|woff2)$/.test(url.pathname) && /^\?[a-f0-9]{32,64}$/.test(url.search);
      if (url.search && !fontFingerprint) { reply(400, { error: "Query credentials and query paths are not accepted." }); return; }
      if (req.method === "GET" && url.pathname === "/pkm/") {
        reply(200, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/pkm/theme.css"><script defer src="/pkm/bridge.js"></script><title>PKM Browser sign in</title></head>
<body class="pkm-browser-sign-in"><main><h1>PKM</h1><p>Connect to this machine's existing PKM.</p>
<form id="pkm-browser-sign-in"><label>Access token <input name="token" type="password" required autocomplete="off"></label>
<button type="submit">Connect</button><p role="alert" id="pkm-browser-error"></p></form>
<p>This grants full control of this PKM host, including Chat and enabled tools. Use only a trusted device.</p></main></body></html>`, "text/html"); return;
      }
      if (req.method === "GET" && ["/pkm/bridge.js", "/pkm/theme.css"].includes(url.pathname)) {
        reply(200, url.pathname.endsWith(".js") ? bridge : styles, url.pathname.endsWith(".js") ? "text/javascript" : "text/css"); return;
      }
      if (req.method === "POST" && url.pathname === "/pkm/sign-in") {
        if (req.headers.origin !== origin) { reply(403, { error: "An exact same-origin sign-in is required." }); return; }
        if (Date.now() - loginWindow > 60_000) { loginWindow = Date.now(); loginAttempts = 0; }
        if (++loginAttempts > 20) { reply(429, { error: "Too many sign-in attempts. Wait one minute." }); return; }
        const value = await body(req);
        options.assertCurrent();
        if (closed) throw new Error("Browser access was stopped.");
        if (typeof value.token !== "string" || value.token.length > 512 || !equal(value.token, token)) {
          reply(401, { error: "Access token is not valid." }); return;
        }
        if (sessions.size >= 16) { reply(429, { error: "Browser session limit reached. Sign out unused sessions." }); return; }
        const id = secret();
        sessions.set(id, { csrf: secret(), expires: Date.now() + 8 * 60 * 60_000 });
        reply(200, { ok: true }, "application/json", { "Set-Cookie": cookie(id, 8 * 60 * 60) }); return;
      }
      const sid = (req.headers.cookie || "").split(/;\s*/).find(value => value.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
      const session = sid ? sessions.get(sid) : undefined;
      if (!session || session.expires <= Date.now()) {
        if (req.method === "GET" && /^\/pkm\/(?:view\/)?(?:panel|chat|applications)$/.test(url.pathname)) reply(303, "", "text/plain", { Location: "/pkm/" });
        else reply(401, { error: "Browser session expired or was revoked. Sign in again." });
        return;
      }
      if (!["GET", "HEAD"].includes(req.method || "") &&
        (req.headers.origin !== origin || req.headers["x-pkm-csrf"] !== session.csrf)) {
        reply(403, { error: "Same-origin CSRF proof is required." }); return;
      }
      if (req.method === "POST" && url.pathname === "/pkm/sign-out") {
        sessions.delete(sid!);
        for (const [id, client] of clients) if (client.session === sid) disposeClient(id);
        reply(200, { ok: true }, "application/json", { "Set-Cookie": cookie("", 0) }); return;
      }
      if (["GET", "HEAD"].includes(req.method || "") && url.pathname.startsWith("/pkm/resource/")) {
        const parts = url.pathname.slice("/pkm/resource/".length).split("/").map(decodeURIComponent), root = resources.get(parts.shift() || "");
        if (!root || !parts.length || parts.some(part => !part || part === "." || part === ".." || /[/\\\0:]/.test(part))) {
          reply(404, { error: "Resource not found." }); return;
        }
        const filename = path.join(root, ...parts), stat = fs.lstatSync(filename);
        if (!stat.isFile() || stat.nlink !== 1 || fs.realpathSync(filename) !== filename || stat.size > 32 * 1024 * 1024)
          throw new Error("Resource is not a bounded regular file.");
        const verified = options.assertResource?.(filename);
        reply(200, Buffer.isBuffer(verified) ? verified : fs.readFileSync(filename), mime(filename), {
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        }); return;
      }
      if (req.method === "GET" && ["/pkm/panel", "/pkm/chat", "/pkm/applications"].includes(url.pathname)) {
        const selected = url.pathname.slice("/pkm/".length);
        const surfaces = [["panel", "PKM"], ["chat", "Chat"], ["applications", "Applications"]];
        reply(200, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="pkm-browser-csrf" content="${session.csrf}"><link rel="stylesheet" href="/pkm/theme.css">
<script defer src="/pkm/bridge.js"></script><title>PKM</title></head>
<body class="pkm-browser-workspace" data-surface="${selected}">
<header id="pkm-browser-navigation"><div role="tablist" aria-label="PKM workspace">
${surfaces.map(([surface, label]) => `<button type="button" role="tab" id="pkm-tab-${surface}" data-surface="${surface}" aria-controls="pkm-view-${surface}" aria-selected="${surface === selected}" tabindex="${surface === selected ? 0 : -1}">${label}</button>`).join("")}
</div><button type="button" id="pkm-browser-sign-out">Sign out</button></header>
${surfaces.map(([surface]) => `<section role="tabpanel" id="pkm-view-${surface}" aria-labelledby="pkm-tab-${surface}"${surface === selected ? "" : " hidden"}></section>`).join("")}
<p role="alert" id="pkm-browser-error" hidden></p></body></html>`, "text/html"); return;
      }
      if (req.method === "GET" && ["/pkm/view/panel", "/pkm/view/chat", "/pkm/view/applications", "/pkm/view/chat/receipts"].includes(url.pathname)) {
        if (clients.size >= 32) { reply(429, { error: "Too many browser views. Close unused tabs." }); return; }
        const id = randomUUID(), client: Client = { session: sid!, events: [], sequence: 0, size: 0, lastSeen: Date.now(), dialogs: new Map() };
        clients.set(id, client);
        try {
          if (url.pathname.endsWith("/receipts")) {
            if (!options.createFrameSession) throw new Error("This owner does not support presentation receipt sessions.");
            client.frame = options.createFrameSession("chat");
          }
          client.backend = await options.createClient(url.pathname.includes("/chat") ? "chat" : url.pathname.endsWith("applications") ? "applications" : "panel", {
            presentationCustody: { transport: "browser", client: id, document: id, frame: client.frame,
              assertCurrent() {
                (options.assertReceiptAuthority || options.assertCurrent)();
                if (closed || clients.get(id) !== client || sessions.get(sid!) !== session || session.expires <= Date.now())
                  throw new Error("Browser document/session custody ended.");
              } },
            resource, postMessage: value => deliver(id, client, client.frame ? client.frame.publication(value) : value),
            ...(options.productionBoot ? { productionControl: (value: unknown) => queue(client, value, "production", true) } : {}),
            ...(options.productionBoot ? { observeProductionTransportClose: () => new Promise<void>((resolve, reject) => {
              const stream = client.stream;
              if (!stream) { reject(new Error("Production transport is detached.")); return; }
              stream.once("close", resolve);
            }) } : {}),
            postFullState: (value, projection, coverage) => deliver(id, client, client.frame ? client.frame.fullState(value, projection, coverage) : value),
            postTextAppend: (value, cursor, prefix) => deliver(id, client, client.frame ? client.frame.textAppend(value, cursor, prefix) : value),
            acceptsTextProjection: () => client.frame?.acceptsTextProjection === true,
            acceptsTerminalText: () => client.frame?.acceptsTerminalText === true,
            sealTextCheckpoint: value => { if (!client.frame) throw new Error("Terminal text owner frame is absent."); client.frame.sealTextCheckpoint(value); },
            requestUiState: operation => {
              if (!client.frame) throw new Error("UI-only owner frame is absent.");
              return client.frame.requestUiState(operation, value => queue(client, value, "message", true));
            },
            transferUiState: (source, captureId) => {
              if (!client.frame) throw new Error("UI-only destination frame is absent.");
              return source.transferUiState(captureId, client.frame, value => queue(client, value, "message", true));
            },
            resumeUiStaging: () => {
              if (!client.frame) throw new Error("UI-only owner frame is absent.");
              return client.frame.resumeUiStaging(value => queue(client, value, "message", true));
            },
            prepareUiRetirement: (authority, source, captureId) => {
              if (!client.frame || client.retirement || !client.stream)
                throw new Error("Source retirement requires its original connected browser document.");
              const cap = client.frame.prepareUiRetirement(authority, source, captureId);
              const retirement = { cap, started: false, navigated: false, streamClosed: false,
                token: undefined as string | undefined, sourceStream: undefined as http.ServerResponse | undefined };
              client.retirement = retirement;
              return Object.freeze({
                retire() {
                  if (retirement.started || clients.get(id) !== client || !client.stream)
                    throw new Error("Source retirement transport was reused or detached.");
                  retirement.started = true;
                  retirement.sourceStream = client.stream;
                  client.stream.once("close", () => { retirement.streamClosed = true; });
                  return cap.retire(value => queue(client, { ...value,
                    url: `/pkm/client/${id}/retirement/${value.challenge}` }, "retirement", true));
                },
                cancel() { cap.cancel(); client.retirement = undefined; },
              });
            },
            reload: () => { client.frame?.unsupportedHostPublication({ reload: true }); deliver(id, client, { reload: true }, "host"); },
            navigate: (surface, state) => {
              client.frame?.unsupportedHostPublication({ navigate: `/pkm/${surface}`, state });
              deliver(id, client, { navigate: `/pkm/${surface}`, state }, "host");
            },
            request: (kind, payload) => new Promise((resolve, reject) => {
              if (!clients.has(id) || closed) { reject(new Error("Browser view was detached.")); return; }
              if (client.dialogs.size >= 8) { reject(new Error("Too many pending browser prompts.")); return; }
              const requestId = randomUUID();
              const timer = setTimeout(() => {
                const pending = client.dialogs.get(requestId);
                if (pending?.publication) client.frame?.failHostDialog(pending.publication);
                client.dialogs.delete(requestId); reject(new Error("Browser host prompt timed out. No choice was submitted."));
              }, 180_000);
              timer.unref();
              client.dialogs.set(requestId, { resolve, reject, timer });
              try {
                const publication = client.frame?.hostDialog(requestId, kind, payload);
                if (publication) {
                  client.dialogs.get(requestId)!.publication = Number(publication.sequence);
                  queue(client, publication, "host");
                } else {
                  client.frame?.unsupportedHostPublication({ dialog: { id: requestId, kind, ...payload } });
                  queue(client, { dialog: { id: requestId, kind, ...payload } }, "host");
                }
              }
              catch (error) {
                const pending = client.dialogs.get(requestId);
                if (pending?.publication) client.frame?.failHostDialog(pending.publication);
                clearTimeout(timer); client.dialogs.delete(requestId); reject(error);
              }
            }),
          });
          if (closed || !clients.has(id)) { client.backend.dispose(); throw new Error("Browser view authorization ended during startup."); }
          options.assertCurrent();
          const production = options.productionBoot && client.frame ? options.productionBoot.metadata(client.frame, id) : undefined;
          const productionMeta = production
            ? `<meta name="pkm-production-boot" content="${Buffer.from(JSON.stringify(production)).toString("base64")}">` : "";
          const browserHtml = client.backend.html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, "")
            .replace("<head>", `<head>${productionMeta}<meta name="pkm-browser-client" content="${id}"><meta name="pkm-browser-csrf" content="${session.csrf}">
<link rel="stylesheet" href="/pkm/theme.css"><script src="/pkm/bridge.js"></script>`);
          const html = client.frame ? presentationFrameMeta(browserHtml, client.frame) : browserHtml;
          reply(200, html, "text/html", {
            "Content-Security-Policy": csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'"),
          });
        } catch (error) { disposeClient(id); throw error; }
        return;
      }
      const retiring = /^\/pkm\/client\/([a-f0-9-]{36})\/retirement\/([a-f0-9]{64})$/.exec(url.pathname);
      if (retiring) {
        const client = clients.get(retiring[1]), retirement = client?.retirement;
        if (!client || client.session !== sid || !retirement || !retirement.started
          || retirement.cap.envelope.challenge !== retiring[2])
          throw new Error("Source retirement belongs to another authenticated document.");
        retirement.cap.assertCurrent();
        if (req.method === "GET") {
          if (retirement.navigated || req.headers["sec-fetch-dest"] !== "document" || req.headers["sec-fetch-mode"] !== "navigate")
            throw new Error("Source retirement requires a fresh authenticated document navigation.");
          retirement.navigated = true; retirement.token = secret();
          const nonce = secret(), envelope = retirement.cap.envelope;
          reply(200, `<!doctype html><html><head><meta charset="utf-8"><title>PKM retired presentation</title></head>
<body><main id="pkm-retired-document">This presentation was retired.</main><script nonce="${nonce}">
document.addEventListener("DOMContentLoaded",async()=>{try{
await document.fonts.ready;
if(document.querySelector("#prompt,#messages")||globalThis.PkmWebviewApi)throw Error("retirement-dom");
const response=await fetch(${JSON.stringify(url.pathname)},{method:"POST",credentials:"same-origin",
headers:{"Content-Type":"application/json","X-PKM-CSRF":${JSON.stringify(session.csrf)}},
body:JSON.stringify({envelope:${JSON.stringify({ ...envelope, outcome: "retired-document" })},documentToken:${JSON.stringify(retirement.token)}})});
if(!response.ok)throw Error("retirement-ack");
const receipt=await response.json();if(receipt.kind!=="source-document-retired-not-controller-published")throw Error("retirement-receipt");
document.querySelector("main").dataset.acknowledged="true";
}catch{document.querySelector("main").dataset.unknown="true";}});
</script></body></html>`, "text/html", {
            "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
          });
          return;
        }
        if (req.method !== "POST") throw new Error("Unsupported source retirement operation.");
        const value = await body(req);
        if (!retirement.streamClosed && retirement.sourceStream) await new Promise<void>((resolve, reject) => {
          const stream = retirement.sourceStream!;
          const finish = () => { clearTimeout(timer); resolve(); };
          const timer = setTimeout(() => {
            stream.removeListener("close", finish);
            reject(new Error("Old presentation transport closure remains unknown."));
          }, 10000);
          timer.unref?.();
          stream.once("close", finish);
        });
        retirement.cap.assertCurrent();
        if (!retirement.navigated || !retirement.streamClosed || !retirement.token
          || Object.keys(value).sort().join() !== "documentToken,envelope"
          || typeof value.documentToken !== "string" || !equal(value.documentToken, retirement.token))
          throw new Error("Source document/transport retirement is not proven.");
        const receipt = retirement.cap.acknowledge(value.envelope);
        client.retired = true;
        disposeClient(retiring[1], "retired");
        reply(200, receipt);
        return;
      }
      const match = /^\/pkm\/client\/([a-f0-9-]{36})\/(events|message|close|receipt|production)(?:\/([a-f0-9]{64}))?$/.exec(url.pathname);
      const client = match ? clients.get(match[1]) : undefined;
      if (!match || match[3] && match[2] !== "production" || !client || client.session !== sid) { reply(404, { error: "Browser view is not available." }); return; }
      client.lastSeen = Date.now();
      if (req.method === "GET" && match[2] === "production") {
        if (!options.productionBoot || !client.frame || req.headers["sec-fetch-dest"] !== "document"
          || req.headers["sec-fetch-mode"] !== "navigate") throw new Error("Production cleanup requires document navigation.");
        const document = options.productionBoot.navigation(match[3] || "", client.frame, match[1], session.csrf);
        reply(200, document.html, "text/html", { "Content-Security-Policy":
          `default-src 'none'; script-src 'nonce-${document.nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
        return;
      }
      if (req.method === "POST" && match[2] === "production") {
        if (!options.productionBoot || !client.frame) throw new Error("Production adoption is not enabled.");
        const value = await body(req);
        const replyFinished = new Promise<void>((resolve, reject) => {
          res.once("finish", resolve);
          res.once("close", () => { if (!res.writableFinished) reject(new Error("Production acknowledgement transport was interrupted.")); });
        });
        void replyFinished.catch(error => options.report(error instanceof Error ? error : new Error("Production acknowledgement failed.")));
        reply(200, await options.productionBoot.receive(value, client.frame, match[1], replyFinished));
        return;
      }
      if (req.method === "POST" && match[2] === "receipt") {
        const value = await body(req);
        (options.assertReceiptAuthority || options.assertCurrent)();
        if (closed || clients.get(match[1]) !== client || sessions.get(sid!) !== session || session.expires <= Date.now())
          throw new Error("Presentation receipt authority ended during delivery.");
        if (!client.frame) throw new Error("This frame did not request receipt negotiation.");
        if (value.operation === "host-dialog-reply") {
          const pending = typeof value.requestId === "string" ? client.dialogs.get(value.requestId) : undefined;
          if (!pending?.publication || pending.publication !== value.sequence) throw new Error("Host dialog reply was not issued.");
          const receipt = await client.frame.replyHostDialog(value, async result => {
            (options.assertReceiptAuthority || options.assertCurrent)();
            if (closed || clients.get(match[1]) !== client || sessions.get(sid!) !== session || session.expires <= Date.now())
              throw new Error("Host dialog reply authority ended.");
            clearTimeout(pending.timer); pending.resolve(result);
          });
          client.dialogs.delete(String(value.requestId));
          reply(200, receipt);
        } else reply(200, client.frame.receipt(value));
        return;
      }
      if (req.method === "POST" && match[2] === "close") {
        disposeClient(match[1], "authenticated"); reply(200, { ok: true }); return;
      }
      if (req.method === "GET" && match[2] === "events") {
        const after = req.headers["last-event-id"] === undefined ? 0 : Number(req.headers["last-event-id"]);
        if (!Number.isSafeInteger(after) || after < 0 || after > client.sequence || after < (client.events[0]?.id ?? 1) - 1) {
          reply(409, { error: "Browser event history expired. Reload the interface; operations were not replayed." }); return;
        }
        client.stream?.end(); client.stream = res;
        client.transportClosed = new Promise(resolve => res.once("close", resolve));
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no",
          "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
        res.write(": connected\n\n");
        for (const event of client.events) if (event.id > after) res.write(event.data);
        res.on("close", () => { if (client.stream === res) client.stream = undefined; });
        return;
      }
      if (req.method === "POST" && match[2] === "message") {
        const message = await body(req);
        options.productionBoot?.assertBusiness(client.frame?.isNegotiated && object(message.message) ? message.message : message);
        options.assertCurrent();
        if (closed || clients.get(match[1]) !== client || sessions.get(sid!) !== session || session.expires <= Date.now())
          throw new Error("Browser authorization ended before request admission.");
        if (!client.backend) throw new Error("Browser backend is not ready.");
        if (client.frame?.isNegotiated) {
          const sequence = client.frame.command(message, async value => {
            if (value.type === "__pkmHostDialog") {
              const pending = typeof value.id === "string" ? client.dialogs.get(value.id) : undefined;
              if (!pending) throw new Error("Host prompt is no longer pending.");
              if (pending.publication) throw new Error("Negotiated host dialog requires its receipt-only reply.");
              clearTimeout(pending.timer); client.dialogs.delete(String(value.id)); pending.resolve(value.value);
            } else if (["openApiChat", "openApplications", "openSharedBrowser", "duplicatePanel"].includes(String(value.command))) {
              const navigation = { navigate: value.command === "openApiChat" ? "/pkm/chat"
                : value.command === "openApplications" ? "/pkm/applications" : "/pkm/panel",
                newTab: value.command === "duplicatePanel" || value.command === "openSharedBrowser" };
              client.frame!.unsupportedHostPublication(navigation);
              queue(client, navigation, "host");
            } else await client.backend!.dispatch(value);
          },
            value => queue(client, value, "receipt"));
          reply(202, { accepted: true, sequence, kind: "command-admitted-not-handler-settled" }); return;
        }
        if (message.type === "__pkmHostDialog") {
          const dialog = typeof message.id === "string" ? client.dialogs.get(message.id) : undefined;
          if (!dialog) { reply(409, { error: "This host prompt is no longer pending." }); return; }
          clearTimeout(dialog.timer); client.dialogs.delete(String(message.id)); dialog.resolve(message.value);
        } else if (message.command === "openApiChat" || message.command === "openApplications" || message.command === "openSharedBrowser" || message.command === "duplicatePanel") {
          queue(client, { navigate: message.command === "openApiChat" ? "/pkm/chat" : message.command === "openApplications" ? "/pkm/applications" : "/pkm/panel",
            newTab: message.command === "duplicatePanel" || message.command === "openSharedBrowser" }, "host");
        } else {
          void client.backend.dispatch(message).catch(error => {
            const failure = error instanceof Error ? error : new Error(String(error));
            options.report(failure);
            if (clients.has(match[1])) {
              try { queue(client, { error: failure.message }, "host"); }
              catch (error) { options.report(error instanceof Error ? error : new Error(String(error))); disposeClient(match[1]); }
            }
          });
        }
        reply(202, { accepted: true }); return;
      }
      reply(405, { error: "Method is not supported." });
    })().catch(error => {
      const failure = error instanceof Error ? error : new Error(String(error));
      options.report(failure);
      if (!res.headersSent) reply(400, { error: "PKM browser request failed. Check the host log; do not automatically retry changes." });
      else res.end();
    });
  });
  const address = options.tls?.address || options.loopbackAddress || "127.0.0.1";
  if (options.tls) {
    const url = new URL(options.tls.origin);
    if (url.protocol !== "https:" || url.origin !== options.tls.origin || url.port === "0" || url.username || url.password
      || ["0.0.0.0", "::"].includes(address)) throw new Error("Use an exact HTTPS origin and a specific bind interface.");
    origin = url.origin;
  }
  if (options.loopbackPort !== undefined && (!Number.isInteger(options.loopbackPort)
    || options.loopbackPort < 1 || options.loopbackPort > 65535 || options.tls))
    throw new Error("A fixed loopback port must be between 1 and 65535 and cannot be combined with HTTPS.");
  await new Promise<void>((resolve, reject) => {
    server.once("error", error => {
      if ((error as NodeJS.ErrnoException).code === "EADDRINUSE" && options.loopbackPort)
        reject(new Error(`PKM Browser loopback port ${options.loopbackPort} is occupied. The bookmark was not changed; free that port and start again.`));
      else reject(error);
    });
    server.listen(options.tls ? Number(new URL(origin).port || 443) : options.loopbackPort || 0, address, resolve);
  });
  if (!options.tls) origin = `http://${address}:${(server.address() as AddressInfo).port}`;
  server.on("error", options.report);
  const timer = setInterval(() => {
    try {
      (options.assertReceiptAuthority || options.assertCurrent)();
      for (const [id, session] of sessions) if (session.expires <= Date.now()) sessions.delete(id);
      for (const [id, client] of clients) {
        if (!sessions.has(client.session) || !client.stream && Date.now() - client.lastSeen > 5 * 60_000) disposeClient(id);
        else if (client.stream) { client.lastSeen = Date.now(); client.stream.write(": heartbeat\n\n"); }
      }
    } catch (error) {
      options.report(error instanceof Error ? error : new Error(String(error)));
      void close();
    }
  }, 10_000);
  timer.unref();
  function close(): Promise<void> {
    return closeWork ??= (async () => {
      closed = true; clearInterval(timer); sessions.clear();
      for (const id of clients.keys()) disposeClient(id);
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    })();
  }
  return { origin, token, close, refresh() {
    options.assertCurrent();
    bridge = asset("shared-browser-bridge.js");
    styles = asset("shared-browser-theme.css");
    for (const [id, client] of clients) deliver(id, client, { reload: true }, "host");
  } };
}
