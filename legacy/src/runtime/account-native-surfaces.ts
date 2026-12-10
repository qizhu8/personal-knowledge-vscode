import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { BrowserSurface, SharedBrowserBinding, SharedBrowserClient } from "./shared-browser-server";
import { PresentationFrame, presentationFrameMeta, presentationProtocol } from "./presentation-frame";

export interface AccountNativeSurfaceEvent {
  type: "account-native-surface";
  clientId: string;
  surfaceId: string;
  event: "message" | "dialog" | "reload" | "navigate" | "receipt";
  payload: unknown;
}

type Surface = {
  clientId: string;
  backend?: SharedBrowserClient;
  dialogs: Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout;
    publication?: number; platformProof?: string }>;
  assertResources?(): void;
  assertReceiptResources?(): void;
  frame?: PresentationFrame;
};
/** Owner-issued snapshot, never reconstructed from native client request data. */
export interface VerifiedNativeResources {
  readonly files: ReadonlyMap<string, Buffer>;
  assertCurrent(): void;
  assertReceiptAuthority?(): void;
}
const runtimeUiNames = ["api-chat.html", "api-chat.js", "api-chat.css", "api-chat-library.js"].sort();
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function inlineVerifiedResources(html: string, resources: VerifiedNativeResources, markers: Map<string, string>): string {
  resources.assertCurrent();
  const nonce = /<script\b[^>]*\bnonce="([A-Za-z0-9+/]+=*)"/.exec(html)?.[1];
  const policy = /<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*content="([^"]+)"/i.exec(html)?.[1];
  const directives = policy?.split(";").map(part => part.trim()).filter(part => /^script-src(?:-elem|-attr)?(?:\s|$)/i.test(part));
  if (!nonce || directives?.length !== 1 || directives[0] !== `script-src 'nonce-${nonce}'`)
    throw new Error("Verified native resources require the existing nonce-only script policy.");
  if (markers.size !== 3) throw new Error("The native runtime UI asset inventory is incompatible.");
  for (const [marker, filename] of markers) {
    const bytes = resources.files.get(filename)!;
    const decode = `new TextDecoder().decode(Uint8Array.from(atob("${bytes.toString("base64")}"),c=>c.charCodeAt(0)))`;
    const css = path.basename(filename) === "api-chat.css";
    if (css && /@import\b|url\s*\(/i.test(bytes.toString("utf8")))
      throw new Error("Native runtime stylesheet URL/import dependencies require a separately verified byte bridge.");
    const pattern = css ? new RegExp(`<link\\b[^>]*\\bhref="${escapeRegex(marker)}"[^>]*>`, "g")
      : new RegExp(`<script\\b[^>]*\\bsrc="${escapeRegex(marker)}"[^>]*>\\s*</script>`, "g");
    const matches = html.match(pattern);
    if (matches?.length !== 1 || !css && !matches[0].includes(`nonce="${nonce}"`))
      throw new Error("A reviewed native runtime asset is not bound to its expected nonce-bearing element.");
    // DOM text preserves verified source without HTML end-tag interpretation, eval, or data URLs.
    const body = css
      ? `const item=document.createElement("style");item.nonce=document.currentScript.nonce;item.id="pkm-chat-styles";item.textContent=${decode};document.currentScript.before(item);`
      : `const item=document.createElement("script");item.nonce=document.currentScript.nonce;item.textContent=${decode};document.currentScript.after(item);`;
    html = html.replace(pattern, () => `<script nonce="${nonce}">{${body}}</script>`);
  }
  if (html.includes("pkm-reviewed-native:")) throw new Error("A native runtime resource was not delivered from verified buffers.");
  resources.assertCurrent();
  return html;
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const keysForReceipt = (args: Record<string, unknown>) => Object.keys(args).sort().join() === "id,receipt";
const within = (filename: string, root: string) => filename === root || filename.startsWith(root + path.sep);
const canonicalIdentity = (filename: string, allowMissing: boolean): boolean => {
  if (!path.isAbsolute(filename) || path.resolve(filename) !== filename) return false;
  let existing = filename;
  for (;;) {
    try { fs.lstatSync(existing); }
    catch (error) {
      if (!allowMissing || (error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      const parent = path.dirname(existing);
      if (parent === existing) return false;
      existing = parent;
      continue;
    }
    try { return fs.realpathSync(existing) === existing; } catch { return false; }
  }
};
const nativeCspSource = /^(?:'self'|https:\/\/(?:\*|[a-z0-9][a-z0-9.-]*)\.vscode-cdn\.net|vscode-resource:|vscode-webview-resource:|vscode-webview:)$/i;

/** Presentation-only IPC: the same owner creates native and browser controllers. */
export function createAccountNativeSurfaces(options: {
  assertCurrent(): void;
  assertReceiptAuthority?(): void;
  assertResource(filename: string): void;
  assertSurface?(surface: BrowserSurface): void;
  verifiedResources?(surface: BrowserSurface): VerifiedNativeResources | undefined;
  createClient(surface: BrowserSurface, binding: SharedBrowserBinding): Promise<SharedBrowserClient>;
  resourceRoots: readonly string[];
  optionalResourceRoots?: readonly string[];
  send(event: AccountNativeSurfaceEvent): void;
  createFrameSession?(surface: BrowserSurface): PresentationFrame;
}) {
  const surfaces = new Map<string, Surface>();
  let closed = false;
  const release = (id: string) => {
    const surface = surfaces.get(id);
    if (!surface) return;
    surfaces.delete(id);
    for (const dialog of surface.dialogs.values()) {
      clearTimeout(dialog.timer);
      dialog.reject(new Error("Native view disconnected while awaiting a reviewed response; no work was replayed."));
    }
    surface.dialogs.clear();
    surface.frame?.close();
    surface.backend?.dispose();
  };
  const owned = (clientId: string, id: unknown) => {
    if (typeof id !== "string") throw new Error("A native surface identity is required.");
    const surface = surfaces.get(id);
    if (!surface || surface.clientId !== clientId) throw new Error("Native surface is not attached to this client.");
    return { surface, id };
  };
  return {
    async control(clientId: string, operation: string, args: Record<string, unknown> = {}): Promise<unknown> {
      if (!uuid.test(clientId) || closed) throw new Error("Native application client is unavailable.");
      if (operation === "detach") { const { id } = owned(clientId, args.id); release(id); return; }
      if (operation === "reply") {
        const { surface } = owned(clientId, args.id);
        if (args.receipt !== undefined) {
          if (Object.keys(args).sort().join() !== "id,platformProof,receipt" || !object(args.receipt))
            throw new Error("Invalid platform dialog reply schema.");
          (options.assertReceiptAuthority || options.assertCurrent)();
          surface.assertReceiptResources?.();
          const receipt = args.receipt;
          const pending = typeof receipt.requestId === "string" ? surface.dialogs.get(receipt.requestId) : undefined;
          if (!surface.frame || !pending?.publication || pending.publication !== receipt.sequence || !pending.platformProof
            || typeof args.platformProof !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(args.platformProof)
            || !timingSafeEqual(Buffer.from(args.platformProof), Buffer.from(pending.platformProof)))
            throw new Error("Native dialog completion was not issued to the platform adapter.");
          if (receipt.operation === "host-dialog-applied") {
            const result = surface.frame.applyHostDialog(receipt);
            clearTimeout(pending.timer); surface.dialogs.delete(String(receipt.requestId));
            return result;
          }
          if (receipt.operation !== "host-dialog-reply") throw new Error("Unsupported platform dialog receipt.");
          return surface.frame.replyHostDialog(receipt, async result => {
            (options.assertReceiptAuthority || options.assertCurrent)();
            surface.assertReceiptResources?.();
            pending.resolve(result);
          });
        }
        const requestId = typeof args.requestId === "string" ? args.requestId : "";
        const pending = surface.dialogs.get(requestId);
        if (!pending) throw new Error("This native response is stale or belongs to another view.");
        if (pending.publication) {
          if (typeof args.error !== "string") throw new Error("Negotiated native dialog requires its tracked platform reply.");
          surface.frame?.failHostDialog(pending.publication);
        }
        clearTimeout(pending.timer);
        surface.dialogs.delete(requestId);
        if (typeof args.error === "string") pending.reject(new Error("Native presentation adapter could not complete the reviewed interaction."));
        else pending.resolve(args.value);
        return;
      }
      if (operation === "receipt") {
        if (!keysForReceipt(args)) throw new Error("Native receipt route accepts only id and receipt.");
        (options.assertReceiptAuthority || options.assertCurrent)();
        const { surface } = owned(clientId, args.id);
        surface.assertReceiptResources?.();
        if (!surface.frame) throw new Error("Native frame did not request receipt negotiation.");
        if (object(args.receipt) && String(args.receipt.operation).startsWith("host-dialog-"))
          throw new Error("Webview receipts cannot substitute for a native platform interaction.");
        return surface.frame.receipt(args.receipt);
      }
      options.assertCurrent();
      if (operation === "dispatch") {
        const { surface } = owned(clientId, args.id);
        if (!surface.backend || !object(args.message)) throw new Error("Native view is not ready for a message.");
        surface.assertResources?.();
        if (surface.frame?.isNegotiated) return { accepted: true, kind: "command-admitted-not-handler-settled",
          sequence: surface.frame.command(args.message, message => surface.backend!.dispatch(message),
            receipt => options.send({ type: "account-native-surface", clientId, surfaceId: String(args.id),
              event: "receipt", payload: receipt })) };
        await surface.backend.dispatch(args.message);
        return;
      }
      if (operation !== "attach") throw new Error("Unsupported native surface operation.");
      const { id, surface, resources, cspSource, frameProtocol } = args;
      if (typeof id !== "string" || !uuid.test(id) || surfaces.has(id)
        || surface !== "panel" && surface !== "chat" && surface !== "applications"
        || typeof cspSource !== "string" || !cspSource.trim() || cspSource.length > 256
        || cspSource.trim().split(/\s+/).some(source => !nativeCspSource.test(source))
        || !Array.isArray(resources) || resources.length > 32
        || frameProtocol !== undefined && frameProtocol !== presentationProtocol)
        throw new Error("Invalid native surface attachment.");
      if (surfaces.size >= 32 || [...surfaces.values()].filter(item => item.clientId === clientId).length >= 8)
        throw new Error("Native surface budget exhausted.");
      options.assertSurface?.(surface);
      const verified = options.verifiedResources?.(surface);
      if (verified) {
        verified.assertCurrent();
        const files = [...verified.files.keys()];
        if (files.length !== 4 || files.map(file => path.basename(file)).sort().join() !== runtimeUiNames.join()
          || files.some(file => path.dirname(file) !== path.dirname(files[0]) || !Buffer.isBuffer(verified.files.get(file))))
          throw new Error("Native runtime resources must be exactly the four approved generation assets.");
      }
      const markers = new Map<string, string>(), markerId = randomUUID();
      const mappings = resources.map((value: unknown) => {
        if (!object(value) || typeof value.root !== "string" || typeof value.uri !== "string")
          throw new Error("Native resources must be inside the owner's reviewed resource roots.");
        const root = value.root;
        const optional = options.optionalResourceRoots?.some(base => within(root, base)) === true;
        if (!canonicalIdentity(root, optional)
          || !options.resourceRoots.some(allowed => within(root, allowed)))
          throw new Error("Native resources must be inside the owner's reviewed resource roots.");
        const uri = new URL(value.uri);
        if (!(["vscode-resource:", "vscode-webview-resource:"].includes(uri.protocol)
          || uri.protocol === "https:" && uri.hostname.endsWith(".vscode-cdn.net"))
          || uri.username || uri.password || uri.search || uri.hash)
          throw new Error("A native webview resource URI is required.");
        return { root: value.root, uri: value.uri.replace(/\/$/, ""), optional };
      });
      if (frameProtocol && !options.createFrameSession) throw new Error("Owner presentation receipt enrollment is unsupported.");
      const record: Surface = { clientId, dialogs: new Map(), assertResources: verified?.assertCurrent,
        assertReceiptResources: verified?.assertReceiptAuthority || verified?.assertCurrent,
        ...(frameProtocol ? { frame: options.createFrameSession!(surface) } : {}) };
      surfaces.set(id, record);
      const send = (event: AccountNativeSurfaceEvent["event"], payload: unknown, uiControl = false) => {
        if (surfaces.get(id) !== record || closed) return false;
        if (uiControl) {
          (options.assertReceiptAuthority || options.assertCurrent)(); record.assertReceiptResources?.();
        } else { options.assertCurrent(); record.assertResources?.(); }
        if (event !== "message" && event !== "receipt" && !(event === "dialog" && object(payload) && payload.publication))
          record.frame?.unsupportedHostPublication(payload);
        const message: AccountNativeSurfaceEvent = { type: "account-native-surface", clientId, surfaceId: id, event, payload };
        if (Buffer.byteLength(JSON.stringify(message)) > 900 * 1024) throw new Error("Native surface response exceeds its IPC budget.");
        options.send(message);
        return true;
      };
      try {
        const backend = await options.createClient(surface, {
          presentationCustody: { transport: "native", client: clientId, document: id, frame: record.frame,
            assertCurrent() {
              (options.assertReceiptAuthority || options.assertCurrent)(); record.assertReceiptResources?.();
              if (closed || surfaces.get(id) !== record) throw new Error("Native document/client custody ended.");
            } },
          cspSource,
          readResource: filename => {
            if (!verified?.files.has(filename)) return undefined;
            options.assertCurrent(); verified.assertCurrent();
            return verified.files.get(filename);
          },
          postMessage: value => send("message", record.frame ? record.frame.publication(value) : value),
          postFullState: (value, projection, coverage) => send("message", record.frame ? record.frame.fullState(value, projection, coverage) : value),
          postTextAppend: (value, cursor, prefix) => send("message", record.frame ? record.frame.textAppend(value, cursor, prefix) : value),
          acceptsTextProjection: () => record.frame?.acceptsTextProjection === true,
          acceptsTerminalText: () => record.frame?.acceptsTerminalText === true,
          sealTextCheckpoint: value => { if (!record.frame) throw new Error("Terminal text owner frame is absent."); record.frame.sealTextCheckpoint(value); },
          requestUiState: operation => {
            if (!record.frame) throw new Error("UI-only owner frame is absent.");
            return record.frame.requestUiState(operation, value => { send("message", value, true); });
          },
          transferUiState: (source, captureId) => {
            if (!record.frame) throw new Error("UI-only destination frame is absent.");
            return source.transferUiState(captureId, record.frame, value => { send("message", value, true); });
          },
          resumeUiStaging: () => {
            if (!record.frame) throw new Error("UI-only owner frame is absent.");
            return record.frame.resumeUiStaging(value => { send("message", value, true); });
          },
          resource(filename, roots) {
            options.assertCurrent();
            const file = path.resolve(filename);
            if (!roots.some(root => within(file, path.resolve(root))))
              throw new Error("Native resource is outside this view's allowed roots.");
            if (verified?.files.has(file)) {
              verified.assertCurrent();
              const marker = `pkm-reviewed-native:${markerId}/${path.basename(file)}`;
              markers.set(marker, file);
              return marker;
            }
            const mapping = mappings.filter(item => within(file, item.root)).sort((a, b) => b.root.length - a.root.length)[0];
            if (!mapping || !canonicalIdentity(mapping.root, mapping.optional) || !canonicalIdentity(file, mapping.optional))
              throw new Error("Native resource identity changed or was not reviewed.");
            if (!mapping.optional || fs.existsSync(file)) options.assertResource(file);
            return mapping.uri + "/" + path.relative(mapping.root, file).split(path.sep).map(encodeURIComponent).join("/");
          },
          request: (kind, payload) => new Promise((resolve, reject) => {
            if (surfaces.get(id) !== record || closed) { reject(new Error("Native view was detached.")); return; }
            if (record.dialogs.size >= 8) { reject(new Error("Native interaction budget exhausted.")); return; }
            const requestId = randomUUID();
            const timer = setTimeout(() => {
              const pending = record.dialogs.get(requestId);
              if (pending?.publication) record.frame?.failHostDialog(pending.publication);
              record.dialogs.delete(requestId);
              reject(new Error("Native interaction expired; no response or consent was inferred."));
            }, 120_000);
            timer.unref();
            record.dialogs.set(requestId, { resolve, reject, timer });
            try {
              const publication = record.frame?.hostDialog(requestId, kind, payload);
              if (publication) {
                const pending = record.dialogs.get(requestId)!;
                pending.publication = Number(publication.sequence); pending.platformProof = randomBytes(32).toString("base64url");
                send("dialog", { requestId, kind, payload, publication, platformProof: pending.platformProof });
              } else send("dialog", { requestId, kind, payload });
            } catch (error) {
              const pending = record.dialogs.get(requestId);
              if (pending?.publication) record.frame?.failHostDialog(pending.publication);
              clearTimeout(timer); record.dialogs.delete(requestId); reject(error);
            }
          }),
          reload: () => { send("reload", null); },
          navigate: (target, state) => { send("navigate", { surface: target, state }); },
        });
        if (surfaces.get(id) !== record || closed) {
          backend.dispose();
          throw new Error("Native view detached while loading; accepted business work was not cancelled.");
        }
        record.backend = backend;
        options.assertCurrent(); verified?.assertCurrent();
        let html = verified ? inlineVerifiedResources(backend.html, verified, markers) : backend.html;
        if (record.frame) html = presentationFrameMeta(html, record.frame);
        if (Buffer.byteLength(JSON.stringify({ html })) > 900 * 1024)
          throw new Error("Native presentation exceeds its IPC budget.");
        options.assertCurrent(); verified?.assertCurrent();
        return { html, ...(record.frame ? { frame: record.frame.identity } : {}) };
      } catch (error) { release(id); throw error; }
    },
    detach(clientId: string) {
      for (const [id, surface] of surfaces) if (surface.clientId === clientId) release(id);
    },
    dispose() {
      closed = true;
      for (const id of surfaces.keys()) release(id);
    },
  };
}
