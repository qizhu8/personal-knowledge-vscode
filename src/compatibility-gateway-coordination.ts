import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { constants } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compatibilityMcpConfiguration } from "./compatibility-mcp.js";
import { acquireCompatibilityGatewayCustody, type ExternalParticipantRetirement } from "./compatibility-gateway-custody.js";
import { inspectRecoveryProcessState } from "./compatibility-gateway-recovery.js";
import { originalMcpPrivateBytes } from "./original-mcp-root-custody.js";
import { assertOriginalMcpBrokerDirectory, originalMcpBrokerProcessPin } from "./original-mcp-relay.js";
import { CompatibilityParticipantFreshnessError, startCompatibilityGatewayAuthority, type CompatibilityGatewayHost, type CompatibilityGatewaySelection,
  type CompatibilitySwitchExpectation, type CompatibilityRuntimeTarget,
  type VerifiedCompatibilityGateway } from "./compatibility-gateway-authority.js";
import { assertCompatibilityRuntimePayloadHost, type RuntimeGenerationIdentity,
  type RuntimePayloadDescriptor } from "./compatibility-runtime-generations.js";
import { openCompatibilityRuntimeSelection, runtimePayloadDescriptorSchema,
  type RuntimeSelectionRecord } from "./compatibility-runtime-selection.js";

type Json = Record<string, any>;
type Custody = Awaited<ReturnType<typeof acquireCompatibilityGatewayCustody>>;
type Authority = Awaited<ReturnType<typeof startCompatibilityGatewayAuthority>>;
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const directory = (root: string) => join(root, ".pkm/state/compatibility-gateway");
const pending = (root: string) => join(directory(root), "owner-pending.json");
const descriptorPath = (root: string) => join(directory(root), "owner-live.json");
const denied = () => new Error("Compatibility custody belongs to another window or requires recovery. No fallback was started.");
class ExternalParticipantUnavailable extends Error {}
const hex = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const uuid = (value: unknown) => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
function loopback(origin: unknown): origin is string {
  if (typeof origin !== "string") return false;
  try { const url = new URL(origin); return url.origin === origin && url.protocol === "http:"
    && url.hostname === "127.0.0.1" && !!url.port; } catch { return false; }
}
function processHeld(pin: ReturnType<typeof originalMcpBrokerProcessPin>) {
  try { if (!isDeepStrictEqual(originalMcpBrokerProcessPin(pin.pid), pin)) throw denied(); }
  catch { throw denied(); }
}
function readDescriptor(root: string) {
  assertOriginalMcpBrokerDirectory(directory(root));
  const bytes = originalMcpPrivateBytes(descriptorPath(root), 16_384);
  const value = JSON.parse(bytes.toString()) as Json;
  const stat = lstatSync(root, { bigint: true });
  if (value.schema !== "pkm.compatibility-gateway-owner/v1" || value.root !== root
    || value.device !== String(stat.dev) || value.inode !== String(stat.ino)
    || value.custodySha256 !== hash(originalMcpPrivateBytes(pending(root), 4096))
    || !loopback(value.origin) || !uuid(value.serviceId) || !hex(value.token)
    || !uuid(value.originalGeneration) || !hex(value.originalBuild) || !hex(value.bundledBuild))
    throw denied();
  processHeld(value.process);
  return { value, bytes };
}

/** An existing marker is never reclaimed. Only its live authenticated owner may admit a peer. */
type HostHandler = (route: string, input: Json, signal?: AbortSignal) => Promise<unknown>;
type Reservation = { endpoint: Awaited<ReturnType<typeof privateServer>>;
  attach(handler: HostHandler, abandoned: (route: string, input: Json) => void): void };
type NativeReservation = { memberId: string; callback: Awaited<ReturnType<typeof peerCallback>> };

export async function prepareCompatibilityGatewayAdmission(root: string, acquire: () => Promise<Custody>,
  ownerBinding?: () => Json) {
  if (!existsSync(pending(root))) {
    try {
      const pins = ownerBinding?.();
      const custody = await acquire();
      let reservation: Reservation | undefined;
      try {
        if (ownerBinding) {
          let handler: HostHandler | undefined, abandoned: ((route: string, input: Json) => void) | undefined;
          const endpoint = await privateServer(async (route, input, signal) => {
            custody.assertHeld();
            if (route === "/host/probe") return { available: true };
            // Reservation is already authenticated, but no work can enter until
            // the native owner finishes binding its exact Original connections.
            const deadline = Date.now() + 30_000;
            while (!handler) {
              if (Date.now() >= deadline) throw denied();
              await new Promise(resolve => setTimeout(resolve, 25));
              custody.assertHeld();
            }
            return handler(route, input, signal);
          }, (route, input) => abandoned?.(route, input));
          reservation = { endpoint, attach(value, lost) { handler = value; abandoned = lost; } };
          await publishDescriptor(root, pins!, custody, endpoint);
        }
      } catch (error) {
        await reservation?.endpoint.close();
        await custody.release(false);
        throw error;
      }
      return { kind: "owner" as const, custody, reservation, assertHeld: () => custody.assertHeld(),
        async release(clean: boolean) {
          await reservation?.endpoint.close();
          if (clean && reservation) { custody.assertHeld(); await unlink(descriptorPath(root)); }
          await custody.release(clean);
        } };
    } catch (error) {
      if (!existsSync(pending(root))) throw error;
      // A competing managed window can still be publishing its rendezvous.
      for (let count = 0; count < 40 && !existsSync(descriptorPath(root)); count++)
        await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  let descriptor: ReturnType<typeof readDescriptor>;
  try { descriptor = readDescriptor(root); } catch { throw denied(); }
  const assertHeld = () => {
    try { if (!readDescriptor(root).bytes.equals(descriptor.bytes)) throw denied(); } catch { throw denied(); }
  };
  await request(descriptor.value, "/host/probe", {});
  return { kind: "peer" as const, descriptor: descriptor.value, assertHeld, async release(_clean: boolean) {} };
}
export type CompatibilityGatewayAdmission = Awaited<ReturnType<typeof prepareCompatibilityGatewayAdmission>> | {
  kind: "peer"; descriptor: Json; nativeReservation: NativeReservation;
  assertHeld(): void; release(clean: boolean): Promise<void>;
};

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 2_000_000) throw denied();
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString());
  if (!value || typeof value !== "object" || Array.isArray(value)) throw denied();
  return value as Json;
}
export class CompatibilityPrivateResponseError extends Error {
  constructor(readonly status: number, readonly route: string, detail: string) {
    super(`Private owner request ${route} returned HTTP ${status}: ${detail}. No result was inferred or replayed.`);
    this.name = "CompatibilityPrivateResponseError";
  }
}

async function request(endpoint: Json, route: string, input: Json) {
  if (!loopback(endpoint.origin) || !hex(endpoint.token) || !uuid(endpoint.serviceId)) throw denied();
  let res: Response;
  try {
    res = await fetch(endpoint.origin + route, { method: "POST",
      headers: { authorization: `Bearer ${endpoint.token}`, "x-pkm-service-id": endpoint.serviceId,
        // Do not reuse idle sockets whose deadline may expire while an admitted host is stalled.
        "content-type": "application/json", connection: "close" }, body: JSON.stringify(input), signal: AbortSignal.timeout(90_000),
      redirect: "error" });
  } catch (error) {
    if (error instanceof Error && error.cause instanceof Error)
      throw new Error(`Private owner request ${route} failed: ${error.cause.message}`, { cause: error });
    throw error;
  }
  const text = await res.text();
  if (text.length > 2_000_000) throw denied();
  let result: Json;
  try { result = JSON.parse(text); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new CompatibilityPrivateResponseError(res.status, route,
      text.trim() ? "invalid JSON response" : "empty JSON response");
  }
  if (!result || typeof result !== "object" || Array.isArray(result))
    throw new CompatibilityPrivateResponseError(res.status, route, "expected a JSON object response");
  if (!res.ok) throw new CompatibilityPrivateResponseError(res.status, route,
    typeof result.detail === "string" ? result.detail : "Owner or peer unavailable; no replay");
  return result;
}
export { request as requestCompatibilityOwner };

async function privateServer(handler: HostHandler,
  abandoned?: (route: string, input: Json) => void) {
  const serviceId = randomUUID(), token = randomBytes(32).toString("hex");
  const authorization = Buffer.from(`Bearer ${token}`);
  let origin = "";
  const server = createServer(async (req, res) => {
    const reply = (code: number, value: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(value));
    };
    try {
      const supplied = Buffer.from(req.headers.authorization ?? "");
      if (req.method !== "POST" || req.headers.host !== new URL(origin).host || req.headers.origin !== undefined
        || req.headers["x-pkm-service-id"] !== serviceId || req.headers["content-type"] !== "application/json"
        || supplied.length !== authorization.length || !timingSafeEqual(supplied, authorization))
        return reply(403, { error: "Private admitted hosts only." });
      const input = await body(req), route = req.url ?? "";
      const controller = new AbortController();
      let terminal = false;
      const disconnected = () => {
        if (!terminal) {
          console.error("Private admitted request disconnected before its result:", {
            route, requestComplete: req.complete, listening: server.listening,
          });
          controller.abort();
          abandoned?.(route, input);
        }
      };
      res.once("close", disconnected);
      try {
        const result = await handler(route, input, controller.signal);
        terminal = true;
        reply(200, result);
      } finally { terminal = true; res.off("close", disconnected); }
    } catch (error) {
      reply(409, { error: "Owner or peer unavailable; no replay.",
        detail: error instanceof Error ? error.message : "The private owner request failed." });
    }
  });
  server.headersTimeout = 5_000;
  server.requestTimeout = 10_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, serviceId, token, async close() {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  } };
}
async function publishDescriptor(root: string, pins: Json, custody: Custody,
  endpoint: Awaited<ReturnType<typeof privateServer>>) {
  const stat = lstatSync(root, { bigint: true });
  const descriptor = JSON.stringify({ schema: "pkm.compatibility-gateway-owner/v1", root,
    device: String(stat.dev), inode: String(stat.ino), custodySha256: hash(originalMcpPrivateBytes(pending(root))),
    process: originalMcpBrokerProcessPin(), ...pins,
    origin: endpoint.origin, serviceId: endpoint.serviceId, token: endpoint.token });
  custody.assertHeld();
  const file = await open(descriptorPath(root), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await file.writeFile(descriptor); await file.sync(); } finally { await file.close(); }
  const dir = await open(directory(root), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await dir.sync(); } finally { await dir.close(); }
}
function binding(input: unknown, bundled: VerifiedCompatibilityGateway) {
  const config = compatibilityMcpConfiguration.parse(input);
  return { originalGeneration: config.legacy.generation, originalBuild: config.legacy.runtimeBuild,
    bundledBuild: bundled.runtimeBuild };
}

/** All peers retain distinct Original connections, while dispatch selection has one linearization point. */
export async function startOrJoinCompatibilityGateway(input: unknown, bundled: VerifiedCompatibilityGateway,
  host: CompatibilityGatewayHost, admission: CompatibilityGatewayAdmission,
  initialTarget?: CompatibilityRuntimeTarget,
  service?: { headless: true; lifetime?: "participants" | "owner"; onIdle(): void; onFailure?(error: unknown): void }) {
  const config = compatibilityMcpConfiguration.parse(input);
  bundled.assertVerified(); host.assertAllowed?.(); admission.assertHeld();
  if (admission.kind === "peer") {
    if (admission.descriptor.originalGeneration !== config.legacy.generation
      || admission.descriptor.originalBuild !== config.legacy.runtimeBuild) throw denied();
    return joinCompatibilityGatewayPeer(config.knowledgeRoot, {
      originalGeneration: admission.descriptor.originalGeneration, originalBuild: admission.descriptor.originalBuild,
      bundledBuild: admission.descriptor.bundledBuild,
    }, host, admission, () => bundled.assertVerified());
  }
  const custody = admission.custody;
  let ownerUncertaintyNotified = false;
  function notifyOwnerUncertain(reason: string) {
    if (ownerUncertaintyNotified) return;
    ownerUncertaintyNotified = true;
    try { host.onOwnerUncertain?.(reason); }
    catch (error) { console.error("Owner uncertainty notification failed; custody remains inhibited.", error); }
  }
  const initial = !initialTarget || initialTarget === "original" ? config.legacy
    : initialTarget === "bundled-v5" ? bundled : initialTarget;
  let selectionFailed = false;
  const selection: CompatibilityGatewaySelection = { active: { generation: initial.generation, runtimeBuild: initial.runtimeBuild }, selectionRevision: randomUUID(),
    switching: false, get failed() { return selectionFailed; },
    set failed(value) {
      selectionFailed = value;
      // Participant authorities can inhibit the shared owner without a management RPC.
      if (value) queueMicrotask(() => notifyOwnerUncertain("Shared runtime owner became uncertain; custody requires explicit recovery."));
    } };
  const payloadHost = bundled.runtimePayloadHost;
  const approvedPayloads = new Map<string, RuntimePayloadDescriptor>();
  const targetKey = (target: RuntimeGenerationIdentity) => `${target.generation}:${target.runtimeBuild}`;
  let journal: ReturnType<typeof openCompatibilityRuntimeSelection>;
  try {
    journal = openCompatibilityRuntimeSelection(config.knowledgeRoot, {
      generation: config.legacy.generation, runtimeBuild: config.legacy.runtimeBuild,
    }, () => { custody.assertHeld(); host.assertAllowed?.(); });
    if (payloadHost) {
      assertCompatibilityRuntimePayloadHost(payloadHost);
      if (bundled.initialPayload) {
        payloadHost.register(bundled.initialPayload);
        await payloadHost.prepare(bundled.initialPayload);
        approvedPayloads.set(targetKey(bundled.initialPayload), payloadHost.describe(bundled.initialPayload)!);
      }
      if (!journal.record && targetKey(initial) !== targetKey(config.legacy) && targetKey(initial) !== targetKey(bundled)) {
        await payloadHost.prepare(initial);
        const descriptor = payloadHost.describe(initial);
        if (!descriptor) throw new Error("Initial selected runtime has no verified artifact pins.");
        approvedPayloads.set(targetKey(initial), descriptor);
      }
    }
    const restored = journal.record;
    if (restored) {
      for (const descriptor of restored.payloads) approvedPayloads.set(targetKey(descriptor), descriptor);
      if (restored.selected.kind === "canonical-business") {
        if (restored.selected.generation !== config.legacy.generation || restored.selected.runtimeBuild !== config.legacy.runtimeBuild)
          throw new Error("Selected canonical runtime is unavailable; no fallback.");
      } else if (restored.selected.kind === "host-runtime") {
        if (restored.selected.generation !== bundled.generation || restored.selected.runtimeBuild !== bundled.runtimeBuild)
          throw new Error("Selected host runtime is unavailable; no fallback.");
        bundled.assertVerified();
      } else {
        const descriptor = approvedPayloads.get(targetKey(restored.selected));
        if (!descriptor || !payloadHost) throw new Error("Selected runtime artifact is unavailable; no fallback.");
        payloadHost.register(descriptor);
        await payloadHost.prepare(descriptor);
      }
      selection.active = { generation: restored.selected.generation, runtimeBuild: restored.selected.runtimeBuild };
    }
    await journal.write({ phase: "active", selected: selectionRecord(), payloads: [...approvedPayloads.values()],
      selectionRevision: selection.selectionRevision });
  } catch (error) {
    notifyOwnerUncertain("Runtime selection restoration failed; acquired owner custody remains inhibited.");
    await admission.release(false);
    throw new Error("Runtime selection restore failed; no canonical or older runtime fallback was started.", { cause: error });
  }
  function selectionRecord(target = selection.active): RuntimeSelectionRecord["selected"] {
    if (!approvedPayloads.has(targetKey(target)) && targetKey(target) !== targetKey(config.legacy)
      && targetKey(target) !== targetKey(bundled)) throw new Error("Selected runtime has no approved artifact pins.");
    return { generation: target.generation, runtimeBuild: target.runtimeBuild,
      kind: approvedPayloads.has(targetKey(target)) ? "payload"
        : target.generation === config.legacy.generation && target.runtimeBuild === config.legacy.runtimeBuild
          ? "canonical-business" : "host-runtime" };
  }
  async function persist(phase: RuntimeSelectionRecord["phase"], target = selection.active, revision = selection.selectionRevision) {
    try {
      await journal.write({ phase, selected: selectionRecord(target), payloads: [...approvedPayloads.values()], selectionRevision: revision });
    } catch (error) {
      failSelection(`Runtime selection ${phase} journal publication failed; custody requires explicit recovery.`, error);
      throw error;
    }
  }
  let failure: Error | undefined;
  function failSelection(context: string, cause?: unknown) {
    selection.failed = true;
    notifyOwnerUncertain(context);
    if (!failure) {
      failure = new Error(context, { cause });
      console.error("Compatibility selection failed closed:", failure);
    }
    return failure;
  }
  function assertOwnerHeld() {
    try { custody.assertHeld(); host.assertAllowed?.(); }
    catch (error) {
      failSelection("Owner custody or lifecycle binding verification failed; explicit recovery is required.", error);
      throw error;
    }
  }
  type Member = { id: string; authority: Authority; host: CompatibilityGatewayHost; process: ReturnType<typeof originalMcpBrokerProcessPin>;
    callback?: Json; checked: number; busy: boolean; leaving: boolean; staleReported?: boolean; probing?: Promise<void>;
    retiring?: Promise<void>; unpublished?: boolean };
  const members = new Map<string, Member>();
  const preparedTargets = new Map<string, RuntimeGenerationIdentity>();
  const reservations = new Map<string, { process: Member["process"]; callback: Json; busy: boolean }>();
  const participants = new Map<string, string>();
  const activities = new Map<string, string>();
  let evidenceQueue = Promise.resolve();
  function serializeEvidence(task: () => Promise<void>) {
    const result = evidenceQueue.then(task);
    evidenceQueue = result.catch(error => { failSelection("Custody evidence update failed.", error); });
    return result;
  }
  async function participant(id: string, process: Member["process"]) {
    await serializeEvidence(async () => {
      if (!participants.has(id))
        participants.set(id, await custody.beginRecoveryEvidence("participant", `peer:${id}`, process));
    });
  }
  async function activity(id: string, busy: boolean) {
    await serializeEvidence(async () => {
      const existing = activities.get(id);
      if (busy && !existing) activities.set(id, await custody.beginRecoveryEvidence("operation", `peer-background:${id}`));
      if (!busy && existing) { await custody.completeRecoveryEvidence(existing); activities.delete(id); }
    });
  }
  async function departed(id: string, retirement?: ExternalParticipantRetirement) {
    await serializeEvidence(async () => {
      if (activities.has(id)) throw new Error("Participant background work requires manual recovery.");
      const evidence = participants.get(id);
      if (evidence) { await custody.completeRecoveryEvidence(evidence, retirement); participants.delete(id); }
    });
  }
  let joining = false, closing = false, managementBusy = false;
  let pendingAdmissions = 0;
  let admissionQueue = Promise.resolve();
  const assertMember = (member: Member, refreshing = false) => {
    if (member.leaving) throw new CompatibilityParticipantFreshnessError("Participant is retiring; no new call dispatched.");
    try {
      custody.assertHeld();
      host.assertAllowed?.();
      member.host.assertAllowed?.();
    } catch (error) {
      throw new Error(denied().message, {
        cause: failSelection(`Participant ${member.id} (PID ${member.process.pid}) authorization check failed.`, error),
      });
    }
    try { processHeld(member.process); }
    catch (error) {
      if (member.host.externalPeer)
        throw new ExternalParticipantUnavailable("External MCP participant process is unavailable.", { cause: error });
      throw new Error(denied().message, {
        cause: failSelection(`Participant ${member.id} (PID ${member.process.pid}) authorization check failed.`, error),
      });
    }
    if (!refreshing && member.callback && Date.now() - member.checked > 5_000) {
      if (!member.staleReported) {
        console.warn(`Compatibility participant ${member.id} (PID ${member.process.pid}) freshness expired; no call dispatched until a verified probe.`);
        member.staleReported = true;
      }
      throw new CompatibilityParticipantFreshnessError("STALE_PARTICIPANT: Host freshness expired; wait for a verified probe. No call dispatched.");
    }
  };
  async function add(id: string, memberHost: CompatibilityGatewayHost,
    process: Member["process"], callback?: Json, readOnly = false, unpublished = false) {
    const member = { id, host: memberHost, process, callback, checked: Date.now(), busy: false, leaving: false,
      unpublished } as Member;
    let published = false;
    const authority = await startCompatibilityGatewayAuthority({ ...config, writable: readOnly ? false : config.writable }, bundled, {
      ...memberHost, assertAllowed: () => {
        // Until relay credentials are published, this backend belongs only to its authenticated owner.
        if (member.unpublished) assertOwnerHeld();
        else assertMember(member, !published);
      },
      observeBusinessWork: host.observeBusinessWork, onBusinessUncertain: host.onBusinessUncertain,
      ...(memberHost.externalPeer ? { externalPeer: { ...memberHost.externalPeer, memberId: id, process } } : {}),
      hasActiveChatWork: () => member.callback ? member.busy : !!memberHost.hasActiveChatWork?.(),
      acquireCustody: async () => ({ launchGrant: custody.launchGrant,
        beginRecoveryEvidence: custody.beginRecoveryEvidence, completeRecoveryEvidence: custody.completeRecoveryEvidence,
        assertHeld: () => custody.assertHeld(), async release(clean: boolean) {
          if (!clean) failSelection(`Participant ${id} (PID ${process.pid}) authority closed with unresolved custody.`);
        } }),
    }, initial, selection);
    member.authority = authority;
    if (unpublished) { published = true; return member; }
    try { await prepareMember(member); }
    catch (error) {
      await authority.close();
      throw error;
    }
    published = true;
    members.set(id, member);
    return member;
  }
  async function prepareMember(member: Member) {
    for (const target of preparedTargets.values()) {
      try { await member.authority.prepareGeneration(target); }
      catch (error) { if (targetKey(target) === targetKey(selection.active)) throw error; }
    }
    await probe(member);
  }
  async function cancelUnpublishedExternal(id: string, process: Member["process"], member?: Member) {
    if (selection.failed || selection.switching || activities.has(id)
      || member && (!member.unpublished || member.busy || members.has(id))) throw denied();
    if (member) {
      const work = member.authority.inspectRetirementWork();
      if (work.inFlight || work.uncertain || work.switching || work.stopping || !work.originalHealthy) throw denied();
      await member.authority.close();
      if (selection.failed) throw denied();
    }
    await departed(id, {
      schema: "pkm.compatibility-external-retirement/v1", participantId: id, process,
      reason: "external-join-failed-before-relay-publication", relayPublished: false,
      backendDrainConfirmed: true, processDrainInferred: false, automaticReplay: false,
    });
    console.warn(`External MCP participant ${id} (PID ${process.pid}) join failed before relay publication; its owned backend drain and cancelled admission were audited. No request was replayed.`);
  }
  function probe(member: Member): Promise<void> {
    return member.probing ??= refreshMember(member).finally(() => { delete member.probing; });
  }
  async function refreshMember(member: Member) {
    assertMember(member, true);
    if (member.callback) {
      let observed: Json;
      try {
        observed = await request(member.callback, "/peer/probe", {});
      } catch (error) {
        if (member.leaving) return;
        if (!(error instanceof CompatibilityPrivateResponseError)
          || error.status !== 408 || error.route !== "/peer/probe") throw error;
        assertMember(member, true);
        member.checked = 0;
        if (!member.staleReported) {
          console.warn(`Compatibility participant ${member.id} (PID ${member.process.pid}) probe returned HTTP 408; no call dispatched until a verified probe.`);
          member.staleReported = true;
        }
        throw new CompatibilityParticipantFreshnessError(
          "STALE_PARTICIPANT: Host probe timed out; wait for a verified probe. No call dispatched.", { cause: error });
      }
      if (member.leaving) return;
      if (observed.allowed !== true || typeof observed.busy !== "boolean") throw denied();
      assertMember(member, true);
      member.busy = observed.busy;
      member.checked = Date.now();
      member.staleReported = false;
    } else member.busy = !!member.host.hasActiveChatWork?.();
    await activity(member.id, member.busy);
  }
  async function probeAll() {
    const entries = [...members.values()].filter(member => !member.leaving);
    const outcomes = await Promise.allSettled(entries.map(probe));
    const stillPresent = (index: number) =>
      members.get(entries[index]!.id) === entries[index] && !entries[index]!.leaving;
    let failedIndex = outcomes.findIndex((outcome, index) => outcome.status === "rejected"
      && !(outcome.reason instanceof CompatibilityParticipantFreshnessError) && stillPresent(index));
    if (failedIndex < 0) failedIndex = outcomes.findIndex((outcome, index) =>
      outcome.status === "rejected" && stillPresent(index));
    const failed = outcomes[failedIndex];
    if (failed?.status === "rejected") {
      const member = entries[failedIndex]!;
      if (failed.reason instanceof CompatibilityParticipantFreshnessError) throw failed.reason;
      if (await retireExitedExternal(member)) return probeAll();
      if (!stillPresent(failedIndex)) return probeAll();
      throw new Error(denied().message, {
        cause: failSelection(`Participant ${member.id} (PID ${member.process.pid}) probe failed.`, failed.reason),
      });
    }
    for (const [id, reservation] of reservations) {
      try {
        processHeld(reservation.process);
        const observed = await request(reservation.callback, "/peer/probe", {});
        if (observed.allowed !== true || typeof observed.busy !== "boolean") throw denied();
        reservation.busy = observed.busy;
        await activity(id, reservation.busy);
      } catch (error) {
        if (reservations.get(id) === reservation) {
          failSelection(`Reserved participant ${id} (PID ${reservation.process.pid}) probe failed.`, error);
          throw denied();
        }
      }
    }
  }
  async function retireExitedExternal(member: Member): Promise<boolean> {
    if (!member.host.externalPeer || members.get(member.id) !== member || member.leaving
      || selection.failed || selection.switching || managementBusy || joining || closing
      || member.busy || activities.has(member.id) || host.hasActiveChatWork?.()) return false;
    if (await inspectRecoveryProcessState(member.process) !== "dead") return false;
    if (members.get(member.id) !== member || member.leaving) return false;
    const work = member.authority.inspectRetirementWork();
    if (work.inFlight || work.uncertain || work.switching || work.stopping || !work.originalHealthy
      || member.busy || activities.has(member.id) || selection.failed || selection.switching
      || managementBusy || joining || closing || host.hasActiveChatWork?.()) return false;
    member.leaving = true;
    member.retiring = (async () => {
      await member.authority.close();
      for (const [id, entry] of browsers) if (entry.member === member) {
        await entry.bound.close(); browsers.delete(id);
      }
      await departed(member.id, {
        schema: "pkm.compatibility-external-retirement/v1", participantId: member.id, process: member.process,
        reason: "external-process-exited-with-no-outstanding-work", backendDrainConfirmed: true,
        processDrainInferred: false, automaticReplay: false,
      });
      members.delete(member.id);
      console.warn(`External MCP participant ${member.id} (PID ${member.process.pid}) exited; its idle backend was drained and its abnormal departure was audited. No request was replayed.`);
    })();
    try { await member.retiring; }
    catch (error) {
      failSelection(`Participant ${member.id} owned retirement did not prove idle backend drain.`, error);
      throw error;
    }
    return true;
  }
  function status(member: Member) {
    assertMember(member);
    const all = [...members.values()].filter(entry => !entry.leaving).map(entry => entry.authority.status());
    const local = member.authority.status();
    return { ...local, availablePayloads: [...new Map([...local.availablePayloads, ...[...approvedPayloads.values()]
      .map(({ extensionPath: _, packageSha256: _package, payloadBuild: _build, payloadVersion: _version, ...identity }) => identity)]
      .map(candidate => [targetKey(candidate), candidate])).values()],
      inFlight: all.reduce((sum, item) => sum + item.inFlight, 0),
      missingRelays: [...new Set(all.flatMap(item => item.missingRelays))],
      uncertain: selection.failed || all.some(item => item.uncertain),
      backgroundActive: Number([...members.values()].some(item => item.busy || item.leaving)
        || [...reservations.values()].some(item => item.busy) || !!service && !!host.hasActiveChatWork?.()),
      members: members.size };
  }
  async function prepareGeneration(member: Member, target: RuntimeGenerationIdentity) {
    if (managementBusy || joining || closing || pendingAdmissions || selection.failed) throw denied();
    managementBusy = true;
    try {
      await probeAll();
      const current = status(member);
      if (current.phase !== "accepting" || current.inFlight || current.uncertain || current.backgroundActive)
        throw denied();
      const restored = approvedPayloads.get(targetKey(target));
      if (restored && !payloadHost?.describe(target)) payloadHost?.register(restored);
      const results = await Promise.allSettled([...members.values()].map(entry => entry.authority.prepareGeneration(target)));
      for (const result of results) if (result.status === "rejected") throw result.reason;
      preparedTargets.set(`${target.generation}:${target.runtimeBuild}`, { ...target });
      const descriptor = payloadHost?.describe(target);
      if (descriptor) approvedPayloads.set(targetKey(target), descriptor);
      await persist("active");
      return { prepared: true };
    } finally { managementBusy = false; }
  }
  async function registerRuntimePayload(member: Member, input: unknown) {
    if (member.host.relayRoles?.length === 1 || !payloadHost) throw denied();
    const descriptor = runtimePayloadDescriptorSchema.parse(input);
    assertMember(member);
    if (managementBusy || joining || closing || pendingAdmissions || selection.failed) throw denied();
    const current = status(member);
    if (current.phase !== "accepting" || current.inFlight || current.uncertain || current.backgroundActive) throw denied();
    payloadHost.register(descriptor);
    return prepareGeneration(member, descriptor);
  }
  async function approve(member: Member, expected: CompatibilitySwitchExpectation, target: CompatibilityRuntimeTarget,
    switchId?: string) {
    if (managementBusy || joining || closing || pendingAdmissions) throw denied();
    const identity = member.authority.resolveRuntimeTarget(target);
    managementBusy = true;
    const assertIdle = () => {
      const snapshot = status(member);
      if (selection.failed || snapshot.phase !== "accepting" || snapshot.inFlight || snapshot.uncertain
        || snapshot.backgroundActive || snapshot.missingRelays.length || !member.authority.matchesExpectation(expected)
        || identity.generation === selection.active.generation && identity.runtimeBuild === selection.active.runtimeBuild)
        throw new Error("Outstanding work or selection changed; no switch applied.");
    };
    try {
      await probeAll(); assertIdle();
      const prepared = await Promise.allSettled([...members.values()].map(entry => entry.authority.prepareGeneration(identity)));
      for (const result of prepared) if (result.status === "rejected") throw result.reason;
      await probeAll(); assertIdle();
      const review = { from: { ...selection.active }, to: identity, runtimeBuild: identity.runtimeBuild };
      for (const entry of members.values()) {
        if (entry.host.relayRoles?.length === 1) continue;
        const confirmed = entry.callback ? (await request(entry.callback, "/peer/confirm", { review })).confirmed
          : await entry.host.confirm(review);
        if (confirmed !== true) return { applied: false };
      }
      for (const entry of reservations.values())
        if ((await request(entry.callback, "/peer/confirm", { review })).confirmed !== true) return { applied: false };
      await probeAll(); assertIdle();
      selection.switching = true;
      // Deliver this real, correlated phase before synchronous verification can hide it from status polling.
      if (member.callback) {
        if (!switchId || (await request(member.callback, "/peer/switch-progress", {
          switchId, expected, status: status(member),
        })).observed !== true) throw denied();
      }
      const verified = await Promise.allSettled([...members.values()].map(entry => entry.authority.verifyHandoff(target)));
      for (const result of verified) if (result.status === "rejected") throw result.reason;
      await probeAll();
      if (selection.failed || [...reservations.values()].some(entry => entry.busy) || [...members.values()].some(entry => entry.busy
        || entry.authority.status().inFlight || entry.authority.status().uncertain
        || entry.authority.status().missingRelays.length)) throw denied();
      const revision = randomUUID();
      await persist("switching", identity, revision);
      selection.active = { ...identity };
      selection.selectionRevision = revision;
      await persist("active");
      return { applied: true };
    } finally { selection.switching = false; managementBusy = false; }
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  let endpoint: Awaited<ReturnType<typeof privateServer>> | undefined;
  let owner: Member | undefined;
  try { owner = service ? undefined : await add(randomUUID(), host, originalMcpBrokerProcessPin()); }
  catch (error) {
    notifyOwnerUncertain("Owner participant preparation failed after selection admission; custody remains inhibited.");
    await admission.release(false); throw error;
  }
  const browsers = new Map<string, { member: Member; bound: ReturnType<Authority["bindBrowserReads"]> }>();
  const response = (member: Member) => ({ memberId: member.id, status: status(member),
    relayIdentity: member.authority.relayIdentity,
    relays: Object.fromEntries((member.host.relayRoles ?? ["workbench", "chat"] as const)
      .map(role => [role, member.authority.relay(role)])) });
  try {
    const handle: HostHandler = async (route, args, signal) => {
      assertOwnerHeld();
      if (selection.failed || closing) throw denied();
      if (route === "/host/probe") return { available: true };
      if (route === "/host/reserve") {
        if (!service || joining || managementBusy || members.size + reservations.size >= 32
          || !uuid(args.memberId) || members.has(args.memberId) || reservations.has(args.memberId)
          || !isDeepStrictEqual(args.binding, binding(input, bundled)) || !loopback(args.callback?.origin)
          || !hex(args.callback?.token) || !uuid(args.callback?.serviceId)) throw denied();
        processHeld(args.process);
        const observed = await request(args.callback, "/peer/probe", {});
        if (observed.allowed !== true) throw denied();
        await participant(args.memberId, args.process);
        reservations.set(args.memberId, { process: args.process, callback: args.callback, busy: observed.busy === true });
        await activity(args.memberId, observed.busy === true);
        return { reserved: true };
      }
      if (route === "/host/unreserve") {
        const reservation = reservations.get(args.memberId);
        if (!reservation) throw denied();
        processHeld(reservation.process);
        const observed = await request(reservation.callback, "/peer/probe", {});
        if (observed.allowed !== true || observed.busy !== false) throw denied();
        await activity(args.memberId, false);
        await departed(args.memberId);
        reservations.delete(args.memberId);
        const last = !!service && service.lifetime !== "owner" && !members.size && !reservations.size;
        return { last };
      }
      if (route === "/host/join") {
        if (joining || managementBusy || members.size >= 16 || !uuid(args.memberId)
          || members.has(args.memberId) || !isDeepStrictEqual(args.binding, binding(input, bundled))
          || !loopback(args.callback?.origin) || !hex(args.callback?.token) || !uuid(args.callback?.serviceId)) throw denied();
        joining = true;
        let admitted = false, cancellable = false, member: Member | undefined;
        let stopWatchingAbort: (() => void) | undefined;
        try {
          processHeld(args.process);
          const reservation = reservations.get(args.memberId);
          if (reservation && (!isDeepStrictEqual(reservation.process, args.process)
            || !isDeepStrictEqual(reservation.callback, args.callback))) throw denied();
          const observed = await request(args.callback, "/peer/probe", {});
          if (observed.allowed !== true) throw denied();
          const external = args.externalPeer !== undefined || args.readOnly === true;
          cancellable = external && !reservation && observed.busy === false;
          if (args.externalPeer !== undefined && (!args.externalPeer || typeof args.externalPeer !== "object"
            || Object.keys(args.externalPeer).join() !== "writable" || typeof args.externalPeer.writable !== "boolean"))
            throw denied();
          const externalWritable = args.externalPeer?.writable === true;
          if (externalWritable && !config.writable)
            return { error: "READ_ONLY_OWNER", detail: "The managed owner is read-only; writable external admission was refused." };
          const memberHost: CompatibilityGatewayHost = { ...host, workbenchAttribution: args.workbenchAttribution,
            chatAttribution: args.chatAttribution, assertAllowed() {},
            ...(external ? { relayRoles: ["workbench"] as const, externalPeer: { writable: externalWritable } } : {}),
            async confirm() { return false; } };
          if (external) {
            if (!isDeepStrictEqual(args.workbenchAttribution,
              { schema: "pkm.mcp.attribution/v1", source: "standalone", scope: "unknown" })) throw denied();
          } else for (const attribution of [args.workbenchAttribution, args.chatAttribution])
            if (attribution?.extensionHostPid !== args.process.pid || typeof attribution?.hostId !== "string"
              || !attribution.hostId || typeof attribution?.editorSessionId !== "string" || !attribution.editorSessionId) throw denied();
          if (external && !reservation) {
            signal?.throwIfAborted();
            if (!cancellable && signal) {
              const abandon = () => {
                failSelection("Private management response disconnected during admitted /host/join; no result was inferred or replayed.");
              };
              signal.addEventListener("abort", abandon, { once: true });
              stopWatchingAbort = () => signal.removeEventListener("abort", abandon);
            }
          }
          await participant(args.memberId, args.process);
          admitted = true;
          if (cancellable) signal?.throwIfAborted();
          member = await add(args.memberId, memberHost, args.process, args.callback,
            external && !externalWritable, cancellable);
          if (cancellable) await prepareMember(member);
          await probe(member);
          if (cancellable) signal?.throwIfAborted();
          const ready = response(member);
          if (cancellable) { member.unpublished = false; members.set(member.id, member); }
          reservations.delete(args.memberId);
          return ready;
        } catch (error) {
          if (admitted) {
            try {
              if (!cancellable) throw error;
              await cancelUnpublishedExternal(args.memberId, args.process, member);
            } catch (cleanupError) {
              failSelection(`Participant ${args.memberId} join failed without proven unpublished backend drain.`, cleanupError);
            }
          }
          throw error;
        } finally { stopWatchingAbort?.(); joining = false; }
      }
      const member = members.get(args.memberId);
      if (!member || member === owner) throw denied();
      assertMember(member);
      if (route === "/host/status") { await probeAll(); return { status: status(member) }; }
      if (route === "/host/prepare") {
        if (member.host.relayRoles?.length === 1) throw denied();
        return prepareGeneration(member, args.target);
      }
      if (route === "/host/register-runtime") {
        if (member.host.relayRoles?.length === 1 || !uuid(args.registrationId)) throw denied();
        const approved = await request(member.callback!, "/peer/runtime-registration", {
          registrationId: args.registrationId, descriptor: args.descriptor,
        });
        if (approved.approved !== true) throw denied();
        return registerRuntimePayload(member, args.descriptor);
      }
      if (route === "/host/switch") {
        if (member.host.relayRoles?.length === 1 || !uuid(args.switchId)) throw denied();
        return approve(member, args.expected, args.target, args.switchId);
      }
      if (route === "/host/browser-bind") {
        const id = randomUUID(), bound = member.authority.bindBrowserReads();
        browsers.set(id, { member, bound });
        return { id, generation: bound.generation };
      }
      if (route.startsWith("/host/browser-")) {
        const entry = browsers.get(args.id);
        if (!entry || entry.member !== member) throw denied();
        if (route === "/host/browser-read") return { value: await entry.bound.read(args.input) };
        if (route === "/host/browser-check") { entry.bound.assertCurrent(); return {}; }
        if (route === "/host/browser-close") { await entry.bound.close(); browsers.delete(args.id); return {}; }
      }
      if (route === "/host/leave") {
        while (managementBusy || joining) {
          await new Promise(resolve => setTimeout(resolve, 10));
          custody.assertHeld();
          if (selection.failed || closing) throw denied();
        }
        joining = true;
        try {
          await member.authority.close();
          await probe(member);
          if (member.busy) throw denied();
          await departed(member.id);
          member.leaving = true;
          for (const [id, entry] of browsers) if (entry.member === member) {
            await entry.bound.close(); browsers.delete(id);
          }
          members.delete(member.id);
          const last = !!service && service.lifetime !== "owner" && !members.size && !reservations.size;
          return { last };
        } catch (error) {
          failSelection(`Participant ${member.id} (PID ${member.process.pid}) departure failed.`, error);
          throw error;
        }
        finally { joining = false; }
      }
      throw denied();
    };
    const perform: HostHandler = async (route, args, signal) => {
      const tracked = ["/host/reserve", "/host/unreserve", "/host/join", "/host/leave",
        "/host/switch", "/host/prepare", "/host/register-runtime", "/host/browser-read"].includes(route);
      const evidence = tracked ? await custody.beginRecoveryEvidence("operation", route) : undefined;
      try {
        const result = await handle(route, args, signal);
        if (evidence && !selection.failed) await custody.completeRecoveryEvidence(evidence);
        if (service && ["/host/unreserve", "/host/leave"].includes(route)
          && !members.size && !reservations.size && !selection.failed)
          setImmediate(() => service.onIdle());
        return result;
      } catch (error) {
        if (selection.failed) failSelection(`Private management operation ${route} failed.`, error);
        // A terminal refusal (stale browser binding, busy switch, invalid join)
        // is not transport loss. Sticky participant/Original failures stay pending.
        if (evidence && !selection.failed) await custody.completeRecoveryEvidence(evidence);
        throw error;
      }
    };
    async function retireExternal(member: Member) {
      assertMember(member);
      const idle = () => {
        if (member.leaving || member.busy || activities.has(member.id) || closing || selection.failed) return false;
        const status = member.authority.status();
        return !status.inFlight && !status.uncertain
          && status.originalConnections.every(connection => !connection.health.inFlight && !connection.health.uncertainCalls);
      };
      if (!idle()) throw denied();
      const evidence = await custody.beginRecoveryEvidence("operation", "/host/leave");
      assertMember(member);
      if (!idle()) { await custody.completeRecoveryEvidence(evidence); throw denied(); }
      member.leaving = true;
      // SDK clients may kill their stdio process before a slow owned backend drains.
      // The manager retains custody and the departure receipt until that drain is proven.
      member.retiring = (async () => {
        await member.authority.close();
        for (const [id, entry] of browsers) if (entry.member === member) {
          await entry.bound.close(); browsers.delete(id);
        }
        await departed(member.id);
        await custody.completeRecoveryEvidence(evidence);
        members.delete(member.id);
        if (service && !members.size && !reservations.size && !selection.failed)
          setImmediate(() => service.onIdle());
      })().catch(error => {
        const failed = failSelection(`Participant ${member.id} owned departure did not drain.`, error);
        service?.onFailure?.(failed);
      });
      return { last: false, departing: true, completed: false, automaticReplay: false };
    }
    const handler: HostHandler = (route, args, signal) => {
      const member = members.get(args.memberId);
      if (route === "/host/leave" && member?.host.externalPeer && !managementBusy && !selection.switching)
        return retireExternal(member);
      if (!["/host/reserve", "/host/unreserve", "/host/join", "/host/leave"].includes(route))
        return perform(route, args, signal);
      if (closing || selection.failed || pendingAdmissions >= 32
        || managementBusy && ["/host/reserve", "/host/join"].includes(route))
        return Promise.reject(denied());
      pendingAdmissions++;
      const result = admissionQueue.then(() => perform(route, args, signal)).finally(() => { pendingAdmissions--; });
      // Queue each admission once; terminal refusals must not poison the next admission.
      admissionQueue = result.then(() => {}, () => {});
      return result;
    };
    const abandoned = (route: string, args: Json) => {
      if (route === "/host/join" && (args.externalPeer !== undefined || args.readOnly === true)
        && !reservations.has(args.memberId)) return;
      if (["/host/join", "/host/leave", "/host/switch", "/host/prepare", "/host/register-runtime", "/host/browser-read"].includes(route))
        failSelection(`Private management response disconnected during ${route}; no result was inferred or replayed.`);
    };
    if (admission.reservation) {
      const descriptor = readDescriptor(config.knowledgeRoot).value;
      if (!isDeepStrictEqual(binding(input, bundled), { originalGeneration: descriptor.originalGeneration,
        originalBuild: descriptor.originalBuild, bundledBuild: descriptor.bundledBuild })) throw denied();
      endpoint = admission.reservation.endpoint;
      admission.reservation.attach(handler, abandoned);
    } else {
      endpoint = await privateServer(handler, abandoned);
      await publishDescriptor(config.knowledgeRoot, { ...binding(input, bundled), ...(service ? { independentService: true } : {}) }, custody, endpoint);
    }
    timer = setInterval(() => {
      if (!closing) void probeAll().then(() => {
        if (selection.failed) service?.onFailure?.(failure ?? new Error("Compatibility selection failed closed."));
      }).catch(error => {
        if (!(error instanceof CompatibilityParticipantFreshnessError) || selection.failed)
          service?.onFailure?.(error);
      });
    }, 1_000);
    timer.unref();
  } catch (error) {
    notifyOwnerUncertain("Owner endpoint publication or startup cleanup failed; custody remains inhibited.");
    await endpoint?.close();
    await owner?.authority.close().catch(() => {});
    await custody.release(false);
    throw error;
  }
  async function closeManager() {
      if (!selection.failed && (joining || managementBusy || pendingAdmissions
        || (service ? members.size > 0 || reservations.size > 0 : members.size !== 1)))
        throw new Error("Peers remain admitted; owner custody is retained.");
      if (!selection.failed) {
        await probeAll();
        if ([...members.values()].some(member => member.busy) || [...reservations.values()].some(reservation => reservation.busy)
          || !!service && !!host.hasActiveChatWork?.())
          throw new Error("Background work remains admitted; owner custody is retained.");
      }
      closing = true; clearInterval(timer);
      while (joining || managementBusy || pendingAdmissions) await new Promise(resolve => setTimeout(resolve, 10));
      let released = false;
      try {
        const outcomes = await Promise.allSettled([
          ...[...members.values()].map(member => member.retiring ?? member.authority.close()), endpoint!.close(),
        ]);
        const failures = outcomes.flatMap(item => item.status === "rejected" ? [item.reason] : []);
        if (!selection.failed && failures.length === 0) await probeAll();
        const clean = !selection.failed && failures.length === 0
          && ![...members.values()].some(member => member.busy) && ![...reservations.values()].some(reservation => reservation.busy)
          && (!service || !host.hasActiveChatWork?.());
        if (clean) { await persist("clean"); custody.assertHeld(); await unlink(descriptorPath(config.knowledgeRoot)); }
        if (!clean) failSelection("Owner shutdown did not prove a clean drain; custody requires explicit recovery.");
        await custody.release(clean); released = true;
        if (!clean) throw new AggregateError(failures, "Original custody requires explicit recovery; no result was inferred or replayed.");
      } catch (error) {
        failSelection("Owner shutdown publication or cleanup failed; custody requires explicit recovery.", error);
        if (!released) await custody.release(false);
        throw error;
      }
  }
  return {
    ...(owner?.authority),
    bindBrowserReads() { if (!owner) throw denied(); return owner.authority.bindBrowserReads(); },
    async status() { if (!owner) throw denied(); await probeAll(); return status(owner); },
    async serviceStatus() {
      if (!service) throw denied();
      assertOwnerHeld();
      await probeAll();
      const all = [...members.values()].filter(member => !member.leaving).map(member => member.authority.status());
      return { ownerKind: "service" as const, ...selection.active, selectionRevision: selection.selectionRevision,
        phase: selection.failed ? "failed" as const : selection.switching ? "draining" as const : "accepting" as const,
        members: members.size, inFlight: all.reduce((sum, item) => sum + item.inFlight, 0),
        uncertain: selection.failed || all.some(item => item.uncertain),
        backgroundActive: Number(!!host.hasActiveChatWork?.() || [...members.values()].some(member => member.busy || member.leaving)
          || [...reservations.values()].some(reservation => reservation.busy)),
        missingRelays: [...new Set(all.flatMap(item => item.missingRelays))] };
    },
    async prepareGeneration(target: RuntimeGenerationIdentity) {
      if (!owner) throw denied();
      return prepareGeneration(owner, target);
    },
    async registerRuntimePayload(descriptor: RuntimePayloadDescriptor) {
      if (!owner) throw denied();
      return registerRuntimePayload(owner, descriptor);
    },
    async approveSwitch(expected: CompatibilitySwitchExpectation, target: CompatibilityRuntimeTarget, onDraining?: () => void) {
      if (!owner) throw denied();
      const result = approve(owner, expected, target);
      const progress = setInterval(() => { if (selection.switching) onDraining?.(); }, 20);
      try { return await result; } finally { clearInterval(progress); }
    },
    close: closeManager,
    isIdle() { return !selection.failed && !closing && !members.size && !reservations.size
      && !joining && !managementBusy && !pendingAdmissions && (!service || !host.hasActiveChatWork?.()); },
    failClosed() { failSelection("Owner explicitly failed closed; custody requires explicit recovery."); return closeManager(); },
  };
}

async function peerCallback(descriptor: Json, host: CompatibilityGatewayHost, assertHeld: () => void,
  disposed: () => boolean) {
  const registrations = new Map<string, RuntimePayloadDescriptor>();
  const progress = new Map<string, { expected: CompatibilitySwitchExpectation; observed: boolean;
    deliver(status: Json): Promise<void> }>();
  const endpoint = await privateServer(async (route, args) => {
    if (disposed()) throw denied();
    assertHeld();
    if (route === "/peer/probe") return { allowed: true, busy: !!host.hasActiveChatWork?.() };
    if (route === "/peer/runtime-registration") {
      if (host.relayRoles?.length === 1 || !registrations.has(args.registrationId)
        || !isDeepStrictEqual(registrations.get(args.registrationId), args.descriptor)) throw denied();
      return { approved: true };
    }
    if (route === "/peer/confirm") {
      const { review } = args;
      if (!review || !uuid(review.from?.generation) || !hex(review.from?.runtimeBuild)
        || !uuid(review.to?.generation) || !hex(review.to?.runtimeBuild)
        || isDeepStrictEqual(review.from, review.to) || review.runtimeBuild !== review.to.runtimeBuild) throw denied();
      return { confirmed: await host.confirm(review) };
    }
    if (route === "/peer/switch-progress") {
      const pending = progress.get(args.switchId);
      if (!pending || !isDeepStrictEqual(pending.expected, args.expected)
        || args.status?.phase !== "draining"
        || args.status.selectionRevision !== pending.expected.selectionRevision
        || ("mode" in pending.expected
          ? args.status.runtimeBuild !== (pending.expected.mode === "original" ? descriptor.originalBuild : descriptor.bundledBuild)
          : args.status.generation !== pending.expected.generation || args.status.runtimeBuild !== pending.expected.runtimeBuild))
        throw denied();
      if (!pending.observed) {
        pending.observed = true;
        await pending.deliver({ ...args.status, authorityPid: descriptor.process.pid });
      }
      return { observed: true };
    }
    throw denied();
  });
  return { ...endpoint, watchRuntimeRegistration(id: string, descriptor: RuntimePayloadDescriptor) {
    if (host.relayRoles?.length === 1 || registrations.has(id)) throw denied();
    registrations.set(id, structuredClone(descriptor));
    return () => { registrations.delete(id); };
  }, watchSwitch(switchId: string, expected: CompatibilitySwitchExpectation,
    deliver: (status: Json) => Promise<void>) {
    if (progress.has(switchId)) throw denied();
    progress.set(switchId, { expected, observed: false, deliver });
    return () => { progress.delete(switchId); };
  } };
}
async function settleIdle(descriptor: Json, response: Json) {
  if (response.last !== true) return;
  const deadline = performance.now() + 30_000;
  while (existsSync(pending(descriptor.root))) {
    processHeld(descriptor.process);
    if (performance.now() >= deadline) throw denied();
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

/** Reserve a window's lifecycle without launching any Original adapter. */
export async function reserveCompatibilityGatewayPeer(root: string, expectedBinding: Json, host: CompatibilityGatewayHost) {
  const admitted = await prepareCompatibilityGatewayAdmission(root, async () => { throw denied(); });
  if (admitted.kind !== "peer" || admitted.descriptor.independentService !== true) throw denied();
  const descriptor = admitted.descriptor;
  if (!isDeepStrictEqual(expectedBinding, { originalGeneration: descriptor.originalGeneration,
    originalBuild: descriptor.originalBuild, bundledBuild: descriptor.bundledBuild })) throw denied();
  const assertHeld = () => { admitted.assertHeld(); host.assertAllowed?.(); };
  let disposed = false;
  const callback = await peerCallback(descriptor, host, assertHeld, () => disposed);
  const memberId = randomUUID();
  try {
    await request(descriptor, "/host/reserve", { memberId, binding: expectedBinding,
      process: originalMcpBrokerProcessPin(), callback: { origin: callback.origin, serviceId: callback.serviceId, token: callback.token } });
  } catch (error) { await callback.close(); throw error; }
  return { kind: "peer" as const, descriptor, nativeReservation: { memberId, callback }, assertHeld,
    async release(_clean: boolean) {
      try { assertHeld(); await settleIdle(descriptor, await request(descriptor, "/host/unreserve", { memberId })); }
      finally { disposed = true; await callback.close(); }
    } };
}
export async function reserveCurrentCompatibilityGatewayPeer(root: string,
  business: RuntimeGenerationIdentity, host: CompatibilityGatewayHost) {
  const snapshot = readDescriptor(root);
  if (snapshot.value.originalGeneration !== business.generation || snapshot.value.originalBuild !== business.runtimeBuild) throw denied();
  const assertCurrent = () => {
    if (!readDescriptor(root).bytes.equals(snapshot.bytes)) throw denied();
    host.assertAllowed?.();
  };
  assertCurrent();
  return reserveCompatibilityGatewayPeer(root, { originalGeneration: business.generation, originalBuild: business.runtimeBuild,
    bundledBuild: snapshot.value.bundledBuild }, { ...host, assertAllowed: assertCurrent });
}

/** Host-only join. Never publish these management credentials to tools, Webviews or browsers. */
export async function joinCompatibilityGatewayPeer(root: string, expectedBinding: Json, host: CompatibilityGatewayHost,
  admission?: CompatibilityGatewayAdmission, assertVerified: () => void = () => {}) {
  if (!admission && (!existsSync(pending(root)) || !existsSync(descriptorPath(root))))
    throw new Error("COMPATIBILITY_OWNER_UNAVAILABLE: No authenticated managed owner rendezvous is available. Start the admitted native PKM owner; no cold fallback was started.");
  const admitted = admission ?? await prepareCompatibilityGatewayAdmission(root, async () => { throw denied(); });
  if (admitted.kind !== "peer") throw denied();
  const descriptor = admitted.descriptor;
  if (!isDeepStrictEqual(expectedBinding, { originalGeneration: descriptor.originalGeneration,
    originalBuild: descriptor.originalBuild, bundledBuild: descriptor.bundledBuild })) throw denied();
  const assertHeld = () => { admitted.assertHeld(); assertVerified(); host.assertAllowed?.(); };
  assertHeld();
  let disposed = false;
  const reservation = "nativeReservation" in admitted ? admitted.nativeReservation : undefined;
  const callback = reservation?.callback ?? await peerCallback(descriptor, host, assertHeld, () => disposed);
  const memberId = reservation?.memberId ?? randomUUID();
  const rpc = (route: string, args: Json = {}) => { assertHeld(); return request(descriptor, route, { ...args, memberId }); };
  let joined: Json;
  try {
    joined = await rpc("/host/join", { binding: expectedBinding, process: originalMcpBrokerProcessPin(),
      callback: { origin: callback.origin, serviceId: callback.serviceId, token: callback.token },
      workbenchAttribution: host.workbenchAttribution, chatAttribution: host.chatAttribution,
      ...(host.externalPeer ? { externalPeer: { writable: host.externalPeer.writable } }
        : host.relayRoles?.length === 1 ? { readOnly: true } : {}) });
    if (joined.error === "READ_ONLY_OWNER") throw new Error(joined.detail);
  } catch (error) { if (!reservation) await callback.close(); throw error; }
  return {
    relayIdentity: joined.relayIdentity as Authority["relayIdentity"],
    relay(role: "workbench" | "chat") { assertHeld(); if (disposed || !joined.relays[role]) throw denied(); return joined.relays[role]; },
    async status() { return { ...(await rpc("/host/status")).status, authorityPid: descriptor.process.pid } as ReturnType<Authority["status"]> & { authorityPid: number }; },
    async prepareGeneration(target: RuntimeGenerationIdentity) {
      return rpc("/host/prepare", { target });
    },
    async registerRuntimePayload(descriptor: RuntimePayloadDescriptor) {
      if (host.relayRoles?.length === 1) throw denied();
      const registrationId = randomUUID();
      const stop = callback.watchRuntimeRegistration(registrationId, descriptor);
      try { return await rpc("/host/register-runtime", { registrationId, descriptor }); }
      finally { stop(); }
    },
    async approveSwitch(expected: CompatibilitySwitchExpectation, target: CompatibilityRuntimeTarget,
      onDraining?: (status: Json) => void | Promise<void>) {
      const switchId = randomUUID();
      const stop = callback.watchSwitch(switchId, expected, async status => { await onDraining?.(status); });
      try { return await rpc("/host/switch", { expected, target, switchId }) as { applied: boolean }; }
      finally { stop(); }
    },
    async bindBrowserReads() {
      const bound = await rpc("/host/browser-bind");
      return { generation: bound.generation as string,
        assertCurrent: () => assertHeld(),
        async read(input: Json) { return (await rpc("/host/browser-read", { id: bound.id, input })).value; },
        async close() { await rpc("/host/browser-close", { id: bound.id }); } };
    },
    async close() {
      if (disposed) return;
      try { await settleIdle(descriptor, await rpc("/host/leave")); } finally { disposed = true; await callback.close(); }
    },
  };
}

/** Resolve only the authenticated live owner; absence never acquires cold custody. */
export async function joinCurrentCompatibilityGatewayPeer(root: string, host: CompatibilityGatewayHost) {
  const snapshot = readDescriptor(root);
  const assertCurrent = () => {
    if (!readDescriptor(root).bytes.equals(snapshot.bytes)) throw denied();
    host.assertAllowed?.();
  };
  assertCurrent();
  const admitted: CompatibilityGatewayAdmission = { kind: "peer", descriptor: snapshot.value,
    assertHeld: assertCurrent, async release(_clean: boolean) {} };
  return joinCompatibilityGatewayPeer(root, {
    originalGeneration: snapshot.value.originalGeneration,
    originalBuild: snapshot.value.originalBuild, bundledBuild: snapshot.value.bundledBuild,
  }, host, admitted, assertCurrent);
}
export function inspectCurrentCompatibilityGatewayOwner(root: string): { serviceId: string } {
  return { serviceId: readDescriptor(root).value.serviceId };
}
