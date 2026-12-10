import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { sharedManagedRequest, SharedManagedResponseError, type SharedManagedBinding } from "./shared-managed-client.js";
import { readRelayRendezvous, type RelayScope } from "./shared-relay-rendezvous.js";

type Phase = "connecting" | "connected" | "disconnected" | "reconnecting" | "blocked" | "closed";
type UncertainReceipt = { id: string; serviceId: string; operation: string; argumentsSha256: string; at: string };
type DispatchGeneration = { selectionRevision: string; generation: string; runtimeBuild: string; catalogSha256: string };
function dispatchGeneration(value: unknown): DispatchGeneration {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid MCP dispatch generation.");
  const fields = value as Record<string, unknown>;
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
  const sha = /^[a-f0-9]{64}$/;
  if (Object.keys(fields).length !== 4 || typeof fields.selectionRevision !== "string" || !uuid.test(fields.selectionRevision)
    || typeof fields.generation !== "string" || !uuid.test(fields.generation)
    || typeof fields.runtimeBuild !== "string" || !sha.test(fields.runtimeBuild)
    || typeof fields.catalogSha256 !== "string" || !sha.test(fields.catalogSha256))
    throw new Error("Invalid MCP dispatch generation.");
  return { selectionRevision: fields.selectionRevision, generation: fields.generation,
    runtimeBuild: fields.runtimeBuild, catalogSha256: fields.catalogSha256 };
}
export class SharedRelayConnection {
  private binding: SharedManagedBinding;
  private clientId = randomUUID();
  private revision?: string;
  private phase: Phase = "connecting";
  private lastError = "";
  private lastConnectedAt?: string;
  private reconnects = 0;
  private candidateRevision?: string;
  private rejectedRevision?: string;
  private attempts = 0;
  private nextAttemptAt = 0;
  private serviceObservedAt?: string;
  private servicePhase = "unknown";
  private catalogSha256?: string;
  private generation?: DispatchGeneration;
  private inFlight = 0;
  private checking?: Promise<void>;
  private closed = false;
  private quiesced = false;
  private readonly uncertain = new Map<string, UncertainReceipt>();
  private logBytes = 0;
  private readonly logFile?: string;
  private readonly receiptDirectory?: string;
  private timer?: NodeJS.Timeout;
  constructor(binding: SharedManagedBinding,
    private readonly reconnect?: { filename: string; scope: RelayScope },
    private readonly pollMs = 2000) {
    this.binding = binding;
    if (reconnect) {
      const record = readRelayRendezvous(reconnect.filename, reconnect.scope);
      if (JSON.stringify(record.binding) !== JSON.stringify(binding))
        throw new Error("Initial MCP relay binding does not match the authorized host publication.");
      this.revision = record.revision;
      const directory = path.join(path.dirname(reconnect.filename), "diagnostics",
        path.basename(reconnect.filename, ".json"));
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const stat = fs.lstatSync(directory);
      if (fs.realpathSync(directory) !== directory || !stat.isDirectory()
        || stat.uid !== process.getuid?.() || (stat.mode & 0o077))
        throw new Error("MCP connection diagnostics must be private and owner-controlled.");
      this.receiptDirectory = directory;
      this.logFile = path.join(directory, `${process.pid}-${randomUUID()}.jsonl`);
      fs.closeSync(fs.openSync(this.logFile, "wx", 0o600));
      for (const name of fs.readdirSync(directory).filter(name => /^uncertain-[a-f0-9-]{36}\.json$/.test(name))) {
        const filename = path.join(directory, name), stat = fs.lstatSync(filename);
        if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o077)
          || fs.realpathSync(filename) !== filename || stat.size > 8192)
          throw new Error("Unsafe MCP uncertain receipt; no automatic cleanup.");
        const receipt: UncertainReceipt = JSON.parse(fs.readFileSync(filename, "utf8"));
        if (receipt.id !== name.slice(10, -5) || typeof receipt.operation !== "string"
          || !/^[a-f0-9]{64}$/.test(receipt.argumentsSha256) || typeof receipt.at !== "string"
          || typeof receipt.serviceId !== "string")
          throw new Error("Invalid MCP uncertain receipt; explicit review required.");
        this.uncertain.set(receipt.id, receipt);
      }
    }
  }
  private trace(event: string, facts: Record<string, unknown> = {}): void {
    if (!this.logFile) return;
    const line = JSON.stringify({ schema: "pkm.mcp-connection-log/v1", at: new Date().toISOString(),
      event, phase: this.phase, clientId: this.clientId, serviceId: this.binding.serviceId, ...facts }) + "\n";
    if (this.logBytes + Buffer.byteLength(line) > 1024 * 1024) {
      // Unknown-effect receipts are separate and never removed by log rotation.
      for (let i = 2; i >= 1; i--) {
        const source = `${this.logFile}.${i}`, target = `${this.logFile}.${i + 1}`;
        if (fs.existsSync(source)) fs.renameSync(source, target);
      }
      fs.renameSync(this.logFile, `${this.logFile}.1`);
      fs.closeSync(fs.openSync(this.logFile, "wx", 0o600));
      this.logBytes = 0;
    }
    fs.appendFileSync(this.logFile, line);
    this.logBytes += Buffer.byteLength(line);
  }
  private transition(phase: Phase, error = ""): void {
    if (this.phase !== phase || this.lastError !== error) {
      this.phase = phase; this.lastError = error;
      this.trace("connection.state", { error });
    }
  }
  snapshot() {
    return { schema: "pkm.mcp-connection/v1", phase: this.phase, serviceId: this.binding.serviceId,
      clientId: this.clientId, lastConnectedAt: this.lastConnectedAt, reconnects: this.reconnects,
      inFlight: this.inFlight, uncertainCalls: this.uncertain.size,
      service: { phase: this.servicePhase, observedAt: this.serviceObservedAt },
      uncertainReceipts: [...this.uncertain.values()].slice(-20), error: this.lastError,
      automaticReplay: false, quiesced: this.quiesced,
      dispatchGeneration: this.generation ?? null,
      reconnectScope: this.reconnect ? "same-authorized-account-root-slot-role" : "fixed-binding",
      diagnostics: this.logFile ?? null };
  }
  async start(): Promise<Record<string, unknown>> {
    const result = await sharedManagedRequest(this.binding, "/shared/enroll", { clientId: this.clientId });
    const catalog = await sharedManagedRequest(this.binding, "/shared/tools", { clientId: this.clientId });
    if (!Array.isArray(catalog.tools)) throw new Error("MCP relay tool catalog is invalid.");
    this.catalogSha256 = createHash("sha256").update(JSON.stringify(catalog.tools)).digest("hex");
    if (result.dispatchGeneration !== undefined)
      this.generation = await this.acknowledgeGeneration(this.binding, this.clientId, result.dispatchGeneration);
    this.servicePhase = "accepting"; this.serviceObservedAt = new Date().toISOString();
    this.lastConnectedAt = new Date().toISOString();
    this.transition("connected");
    if (this.reconnect) {
      this.timer = setInterval(() => {
        void this.check().catch(error => {
          // check records connection errors; a persistence failure must remain visible.
          console.error("PKM MCP connection check failed:", error instanceof Error ? error.message : String(error));
        });
      }, this.pollMs);
      this.timer.unref();
    }
    return result;
  }
  private async acknowledgeGeneration(binding: SharedManagedBinding, clientId: string, value: unknown) {
    const generation = dispatchGeneration(value);
    if (generation.catalogSha256 !== this.catalogSha256)
      throw new Error("MCP tool catalog changed; explicit client refresh is required.");
    const acknowledged = await sharedManagedRequest(binding, "/shared/ack", { clientId, dispatchGeneration: generation }, 2000);
    if (acknowledged.acknowledged !== true
      || JSON.stringify(dispatchGeneration(acknowledged.dispatchGeneration)) !== JSON.stringify(generation))
      throw new Error("MCP generation acknowledgment changed before dispatch.");
    this.trace("connection.generation-acknowledged", { ...generation });
    return generation;
  }
  private async refreshGeneration() {
    if (!this.generation) return;
    const binding = this.binding, clientId = this.clientId;
    const catalog = await sharedManagedRequest(binding, "/shared/tools", { clientId }, 2000);
    const generation = dispatchGeneration(catalog.dispatchGeneration);
    if (!Array.isArray(catalog.tools)
      || createHash("sha256").update(JSON.stringify(catalog.tools)).digest("hex") !== this.catalogSha256)
      throw new Error("MCP tool catalog changed; explicit client refresh is required.");
    if (JSON.stringify(generation) === JSON.stringify(this.generation)) return;
    const acknowledged = await this.acknowledgeGeneration(binding, clientId, generation);
    if (this.closed || this.binding !== binding || this.clientId !== clientId)
      throw new Error("MCP binding changed during generation acknowledgment; no call dispatched.");
    this.generation = acknowledged;
  }
  private check(): Promise<void> {
    return this.checking ??= this.checkOnce().finally(() => { this.checking = undefined; });
  }
  private async checkOnce(): Promise<void> {
    if (this.closed || this.quiesced || !this.reconnect || this.inFlight) return;
    let record;
    try { record = readRelayRendezvous(this.reconnect.filename, this.reconnect.scope); }
    catch (error) {
      this.transition("blocked", error instanceof Error ? error.message : String(error));
      return;
    }
    if (record.revision === this.revision && this.phase === "connected") {
      if (this.serviceObservedAt && Date.now() - Date.parse(this.serviceObservedAt) < this.pollMs) return;
      try {
        const response = await sharedManagedRequest(this.binding, "/shared/call",
          { clientId: this.clientId, name: "mcp_lifecycle_status", arguments: {} }, 2000);
        const result = response.result;
        const health = result.structuredContent;
        if (result.isError || !health || typeof health.phase !== "string")
          throw new Error("MCP service health response is invalid.");
        this.servicePhase = health.phase;
        this.serviceObservedAt = new Date().toISOString();
        const freshnessPending = health.phase === "action-required" && health.acceptingNewCalls === false
          && health.uncertainCalls === 0 && health.admissionRefusal?.code === "STALE_PARTICIPANT"
          && health.admissionRefusal.effect === "not-committed" && health.admissionRefusal.retryable === true;
        if (health.phase !== "accepting" && !freshnessPending)
          this.transition("disconnected", `MCP service is ${health.phase}.`);
      } catch (error) {
        this.servicePhase = "unknown";
        this.transition("disconnected", error instanceof Error ? error.message : String(error));
      }
      return;
    }
    if (this.candidateRevision !== record.revision) {
      this.candidateRevision = record.revision; this.attempts = 0; this.nextAttemptAt = 0;
    }
    if (this.rejectedRevision === record.revision) return;
    if (this.attempts >= 5) {
      this.transition("blocked", "MCP reconnect exhausted five bounded attempts; explicit host restart or review required.");
      return;
    }
    if (Date.now() < this.nextAttemptAt) return;
    this.attempts++;
    this.transition("reconnecting");
    const clientId = randomUUID(), started = Date.now();
    try {
      const enrollment = await sharedManagedRequest(record.binding, "/shared/enroll", { clientId }, 5000);
      const catalog = await sharedManagedRequest(record.binding, "/shared/tools", { clientId }, 5000);
      if (!Array.isArray(catalog.tools)
        || createHash("sha256").update(JSON.stringify(catalog.tools)).digest("hex") !== this.catalogSha256) {
        this.rejectedRevision = record.revision;
        throw new Error("MCP tool catalog changed; explicit client refresh is required.");
      }
      if (this.generation && enrollment.dispatchGeneration === undefined) {
        this.rejectedRevision = record.revision;
        throw new Error("MCP successor lacks generation fencing; explicit client refresh is required.");
      }
      const generation = enrollment.dispatchGeneration === undefined ? undefined
        : await this.acknowledgeGeneration(record.binding, clientId, enrollment.dispatchGeneration);
      // Revalidate after awaiting enrollment; never adopt a revoked or replaced publication.
      const latest = readRelayRendezvous(this.reconnect.filename, this.reconnect.scope);
      if (latest.revision !== record.revision) throw new Error("MCP reconnect publication changed during enrollment.");
      if (this.closed || this.quiesced) throw new Error("MCP relay closed or quiesced during reconnect.");
      const oldBinding = this.binding, oldClientId = this.clientId;
      this.binding = record.binding; this.clientId = clientId; this.revision = record.revision;
      this.generation = generation;
      this.servicePhase = "accepting"; this.serviceObservedAt = new Date().toISOString();
      this.attempts = 0; this.nextAttemptAt = 0;
      this.reconnects++; this.lastConnectedAt = new Date().toISOString();
      this.transition("connected");
      this.trace("connection.reconnected", { previousServiceId: oldBinding.serviceId,
        elapsedMs: Date.now() - started, reconnects: this.reconnects });
      try { await sharedManagedRequest(oldBinding, "/shared/leave", { clientId: oldClientId }, 2000); }
      catch (error) { this.trace("connection.previous-leave-failed", { reason: error instanceof Error ? error.message : String(error) }); }
    } catch (error) {
      this.nextAttemptAt = Date.now() + 1000 * 2 ** this.attempts;
      if (error instanceof SharedManagedResponseError && [401, 403].includes(error.status))
        this.rejectedRevision = record.revision;
      this.transition(this.rejectedRevision === record.revision ? "blocked" : "disconnected",
        error instanceof Error ? error.message : String(error));
      this.trace("connection.reconnect-failed", { elapsedMs: Date.now() - started });
      try { await sharedManagedRequest(record.binding, "/shared/leave", { clientId }, 2000); }
      catch (cleanupError) { this.trace("connection.enrollment-cleanup-failed",
        { reason: cleanupError instanceof Error ? cleanupError.message : String(cleanupError) }); }
    }
  }
  async request(route: "/shared/tools" | "/shared/ack" | "/shared/call", input: Record<string, unknown> = {}) {
    await this.check();
    if (this.closed || this.phase !== "connected" || this.quiesced && route !== "/shared/call")
      throw new Error(`MCP connection ${this.phase}: ${this.lastError || "No request dispatched."}`);
    if (!this.quiesced) await this.refreshGeneration();
    if (this.reconnect && !this.quiesced) {
      try {
        const current = readRelayRendezvous(this.reconnect.filename, this.reconnect.scope);
        if (current.revision !== this.revision)
          throw new Error("MCP host changed while existing requests are pinned; no new call dispatched.");
      } catch (error) {
        this.transition("blocked", error instanceof Error ? error.message : String(error));
        throw error;
      }
    }
    if (this.quiesced && !["mcp_lifecycle_status", "mcp_lifecycle_quiesce"].includes(String(input.name)))
      throw new Error("MCP relay quiesced; no new business call dispatched.");
    if (input.name === "mcp_lifecycle_quiesce") this.quiesced = true;
    const binding = this.binding, clientId = this.clientId, requestId = randomUUID(), started = Date.now();
    this.trace("request.started", { requestId, operation: input.name ?? "tools/list",
      argumentsSha256: createHash("sha256").update(JSON.stringify(input.arguments ?? {})).digest("hex") });
    this.inFlight++;
    try {
      const result = route === "/shared/ack"
        ? { acknowledged: true, dispatchGeneration: await this.acknowledgeGeneration(binding, clientId, input.dispatchGeneration) }
        : await sharedManagedRequest(binding, route, { ...input, clientId,
          ...(this.generation ? { dispatchGeneration: this.generation } : {}) });
      this.trace("request.finished", { requestId, operation: input.name ?? "tools/list", elapsedMs: Date.now() - started });
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const reportedUnknown = error instanceof SharedManagedResponseError && error.status === 200
        && error.response.effect === "unknown" && typeof error.response.receiptId === "string"
        && /^[a-f0-9-]{36}$/.test(error.response.receiptId);
      if (error instanceof SharedManagedResponseError && [401, 403].includes(error.status)) {
        this.rejectedRevision = this.revision;
        this.transition("blocked", `MCP credential rejected; explicit authorization required. ${reason}`);
      } else if (!reportedUnknown && !(error instanceof SharedManagedResponseError && error.status === 409
        && error.response.effect === "not-committed")) this.transition("disconnected", reason);
      const knownRefusal = error instanceof SharedManagedResponseError
        && ([401, 403, 409].includes(error.status) || error.response.effect === "not-committed");
      if (!knownRefusal && route === "/shared/call"
        && !["mcp_lifecycle_status", "mcp_lifecycle_quiesce"].includes(String(input.name))) {
        const receipt: UncertainReceipt = { id: requestId, serviceId: binding.serviceId, operation: String(input.name),
          argumentsSha256: createHash("sha256").update(JSON.stringify(input.arguments ?? {})).digest("hex"),
          at: new Date().toISOString() };
        this.uncertain.set(receipt.id, receipt);
        if (this.receiptDirectory) {
            const fd = fs.openSync(path.join(this.receiptDirectory, `uncertain-${receipt.id}.json`), "wx", 0o600);
            try { fs.writeFileSync(fd, JSON.stringify(receipt)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
            const directory = fs.openSync(this.receiptDirectory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
            try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
        }
        this.trace("request.uncertain", { ...receipt, reason, elapsedMs: Date.now() - started });
        throw new Error(`MCP ${reportedUnknown ? "backend reported" : "response lost;"} outcome unknown. Receipt ${requestId}. No replay. ${reason}`);
      }
      this.trace("request.failed", { requestId, operation: input.name ?? "tools/list", reason, elapsedMs: Date.now() - started });
      throw error;
    } finally { this.inFlight--; }
  }
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    await this.checking;
    this.transition("closed");
    try { await sharedManagedRequest(this.binding, "/shared/leave", { clientId: this.clientId }, 2000); }
    catch (error) {
      this.trace("connection.leave-failed", { reason: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }
  statusResult(): CallToolResult {
    const value = this.snapshot();
    return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
  }
}
