import { createHash, randomUUID, timingSafeEqual, X509Certificate } from "node:crypto";
import type { TLSSocket } from "node:tls";
import { z } from "zod";
import { ChatTurnToolError } from "./chat-turn.js";
import type {
  PortalExecutionPeer, PortalExecutionTransport, PortalObservedRequest, PortalTransportSettlement,
} from "./portal-execution.js";

const maximumFrameBytes = 262144;
const frameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("request"), id: z.string().uuid(), method: z.enum(["describe", "select", "execute", "execute-observed"]), input: z.json() }),
  z.strictObject({ type: z.literal("response"), id: z.string().uuid(), result: z.json() }),
  z.strictObject({ type: z.literal("error"), id: z.string().uuid(),
    effect: z.enum(["not-committed", "unknown"]), code: z.enum([
      "PORTAL_AUTHORITY_DENIED", "PORTAL_TARGET_UNAVAILABLE", "PORTAL_OUTCOME_UNKNOWN",
    ]) }),
  z.strictObject({ type: z.literal("cancel"), id: z.string().uuid() }),
]);

/**
 * Attach only after TLS handshake. The pin->backend/account mapping comes from
 * native pairing, never from wire claims. Both peers must supply certificates;
 * servers must set requestCert:true. Pinning replaces CA trust, not encryption.
 */
export function createPortalExecutionTlsTransport(socket: TLSSocket, expectedPeer: PortalExecutionPeer & {
  certificateSha256: string;
}, timeoutMs = 30000): PortalExecutionTransport {
  const certificate = socket.getPeerCertificate();
  const fingerprint = certificate.raw && createHash("sha256").update(certificate.raw).digest();
  const certificateIdentity = certificate.raw && new X509Certificate(certificate.raw);
  if (!socket.encrypted || socket.destroyed || !fingerprint || !/^[a-f0-9]{64}$/.test(expectedPeer.certificateSha256)
    || !timingSafeEqual(fingerprint, Buffer.from(expectedPeer.certificateSha256, "hex"))
    || !certificateIdentity || Date.parse(certificateIdentity.validFrom) > Date.now()
    || Date.parse(certificateIdentity.validTo) <= Date.now() || !expectedPeer.backendId || !expectedPeer.accountId
    || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) {
    socket.destroy();
    throw new ChatTurnToolError("not-committed", "PORTAL_PEER_AUTHENTICATION_FAILED");
  }
  const peer = Object.freeze({ backendId: expectedPeer.backendId, accountId: expectedPeer.accountId });
  const closed = new AbortController();
  const pending = new Map<string, {
    resolve(value: unknown): void; reject(error: Error): void; cleanup(): void;
    actual?(value: PortalTransportSettlement): void;
  }>();
  const active = new Map<string, AbortController>();
  const received = new Set<string>();
  let handler: Parameters<PortalExecutionTransport["serve"]>[0] | undefined;
  let buffer = Buffer.alloc(0);
  const close = () => {
    if (closed.signal.aborted) return;
    closed.abort();
    socket.destroy();
    for (const item of pending.values()) {
      const error = new ChatTurnToolError("unknown", "PORTAL_OUTCOME_UNKNOWN");
      item.cleanup(); item.reject(error); item.actual?.({ status: "unknown", error });
    }
    pending.clear();
    for (const item of active.values()) item.abort();
    active.clear();
  };
  const send = (frame: unknown) => {
    const bytes = Buffer.from(`${JSON.stringify(frame)}\n`);
    if (closed.signal.aborted || bytes.length > maximumFrameBytes || socket.writableLength + bytes.length > maximumFrameBytes * 4)
      throw new ChatTurnToolError("not-committed", "PORTAL_TARGET_UNAVAILABLE");
    socket.write(bytes);
  };
  const receive = (raw: unknown) => {
    const frame = frameSchema.parse(raw);
    if (frame.type === "cancel") { active.get(frame.id)?.abort(); return; }
    if (frame.type !== "request") {
      const item = pending.get(frame.id);
      if (!item) return;
      pending.delete(frame.id); item.cleanup();
      if (frame.type === "error") {
        const error = new ChatTurnToolError(frame.effect, frame.code);
        item.reject(error); item.actual?.({ status: frame.effect === "unknown" ? "unknown" : "failed", error });
      } else {
        item.resolve(frame.result); item.actual?.({ status: "complete", value: frame.result });
      }
      return;
    }
    if (!handler || received.has(frame.id) || received.size >= 10000 || active.size >= 64) { close(); return; }
    received.add(frame.id);
    const controller = new AbortController();
    active.set(frame.id, controller);
    const currentHandler = handler;
    void Promise.resolve().then(() => currentHandler(frame.method, frame.input, controller.signal)).then(
      result => { if (!closed.signal.aborted) send({ type: "response", id: frame.id, result }); },
      error => {
        if (closed.signal.aborted) return;
        const known = error instanceof ChatTurnToolError && ["PORTAL_AUTHORITY_DENIED",
          "PORTAL_TARGET_UNAVAILABLE", "PORTAL_OUTCOME_UNKNOWN"].includes(error.code);
        send({ type: "error", id: frame.id, effect: known ? error.effect : "not-committed",
          code: known ? error.code : "PORTAL_TARGET_UNAVAILABLE" });
      },
    ).catch(close).finally(() => active.delete(frame.id));
  };
  socket.on("data", (chunk: Buffer) => {
    try {
      buffer = Buffer.concat([buffer, chunk]);
      let end: number;
      while ((end = buffer.indexOf(10)) !== -1) {
        if (end + 1 > maximumFrameBytes) throw new Error("Frame limit");
        const line = buffer.subarray(0, end);
        buffer = buffer.subarray(end + 1);
        const text = line.toString("utf8");
        if (!Buffer.from(text, "utf8").equals(line)) throw new Error("Invalid UTF-8");
        receive(JSON.parse(text));
      }
      if (buffer.length >= maximumFrameBytes) throw new Error("Frame limit");
    } catch { close(); }
  });
  socket.on("error", close);
  socket.on("close", close);
  socket.on("end", close);
  const request = (method: string, input: unknown, signal: AbortSignal,
    actual?: (value: PortalTransportSettlement) => void): Promise<unknown> => {
    if (closed.signal.aborted || signal.aborted || pending.size >= 64) {
      const error = new ChatTurnToolError("not-committed", "PORTAL_TARGET_UNAVAILABLE");
      actual?.({ status: "failed", error });
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      const cancel = () => {
        const item = pending.get(id);
        if (!item) return;
        // A caller timeout is not a receiver settlement. Keep the authenticated
        // reply slot until the real handler finishes or the connection is lost.
        if (!actual) pending.delete(id);
        item.cleanup();
        try { send({ type: "cancel", id }); } catch { close(); }
        reject(new ChatTurnToolError("unknown", "PORTAL_OUTCOME_UNKNOWN"));
      };
      const timer = setTimeout(cancel, timeoutMs);
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", cancel); };
      pending.set(id, { resolve, reject, cleanup, ...(actual ? { actual } : {}) });
      signal.addEventListener("abort", cancel, { once: true });
      try { send(frameSchema.parse({ type: "request", id, method, input })); }
      catch (error) {
        pending.delete(id); cleanup();
        const failure = error instanceof Error ? error : new Error(String(error));
        actual?.({ status: "failed", error: failure }); reject(failure);
      }
    });
  };
  return {
    peer, get connected() { return !closed.signal.aborted && !socket.destroyed; }, signal: closed.signal,
    serve(value) {
      if (handler || closed.signal.aborted) throw new Error("Portal transport already served or closed");
      handler = value;
    },
    request,
    requestObserved(method, input, signal): PortalObservedRequest {
      let resolve!: (value: PortalTransportSettlement) => void;
      const settled = new Promise<PortalTransportSettlement>(done => { resolve = done; });
      return { result: request(method, input, signal, resolve), settled };
    },
    close,
  };
}
