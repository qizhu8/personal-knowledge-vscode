import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compatibilityMcpConfiguration, connectCompatibilityMcp } from "./compatibility-mcp.js";
import { acquireCompatibilityGatewayCustody, type LegacySharedFence } from "./compatibility-gateway-custody.js";
import { createNativePublicFacade } from "./native-public-mcp.js";
import { directModuleTools } from "./native-public-mcp-module-tools.js";
import { backendVersion } from "./public-identity.js";
import { assertOriginalMcpBrokerDirectory } from "./original-mcp-relay.js";
import { originalMcpPrivateBytes } from "./original-mcp-root-custody.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { assertCompatibilityRuntimePayload, assertCompatibilityRuntimePayloadHost,
  type CompatibilityRuntimePayloadHost, type RuntimeGenerationIdentity } from "./compatibility-runtime-generations.js";

type Json = Record<string, unknown>;
type ToolResult = Awaited<ReturnType<ReturnType<typeof createNativePublicFacade>["invoke"]>>;
const object = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const uuid = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const control = new Set(["check_version", "mcp_lifecycle_status", "mcp_lifecycle_quiesce"]);

export class CompatibilityParticipantFreshnessError extends Error {}

/**
 * Host-verified executable gateway, not a new Original writer. Selection is
 * owned by the admitted host; management credentials never reach tool relays.
 */
export interface VerifiedCompatibilityGateway {
  readonly generation: string;
  readonly runtimeBuild: string;
  readonly managedRoot: string;
  readonly createFacade: typeof createNativePublicFacade;
  readonly runtimePayloadHost?: CompatibilityRuntimePayloadHost;
  readonly initialPayload?: import("./compatibility-runtime-generations.js").RuntimePayloadDescriptor;
  assertVerified(): void;
}

async function body(req: IncomingMessage) {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > 2_000_000) throw new Error("Relay request too large.");
    chunks.push(chunk);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString());
  if (!object(value)) throw new Error("Expected a JSON object.");
  return value;
}

export interface CompatibilityGatewayHost {
  relayRoles?: readonly ("workbench" | "chat")[];
  externalPeer?: { writable: boolean; memberId?: string;
    process?: { pid: number; startTimeTicks: string; bootId: string } };
  acquireLegacyFence(root: string): LegacySharedFence;
  acquireCustody?(root: string): ReturnType<typeof acquireCompatibilityGatewayCustody>;
  workbenchAttribution: Readonly<Json>;
  chatAttribution: Readonly<Json>;
  assertAllowed?(): void;
  hasActiveChatWork?(): boolean;
  observeBusinessWork?<T>(work: () => Promise<T>): Promise<T>;
  onBusinessUncertain?(reason: string): void;
  onOwnerUncertain?(reason: string): void;
  confirm(review: { from: RuntimeGenerationIdentity; to: RuntimeGenerationIdentity; runtimeBuild: string }): Promise<boolean>;
}

/** Historical API input only; active state and outputs always use exact runtime identities. */
export type CompatibilityDispatchMode = "original" | "bundled-v5";
export type CompatibilityRuntimeTarget = RuntimeGenerationIdentity | CompatibilityDispatchMode;
export type CompatibilitySwitchExpectation = ({ mode: CompatibilityDispatchMode } | RuntimeGenerationIdentity) & { selectionRevision: string };
export interface CompatibilityGatewaySelection {
  active: RuntimeGenerationIdentity;
  selectionRevision: string;
  switching: boolean;
  failed: boolean;
}
export type CompatibilityGatewayAuthority = Awaited<ReturnType<typeof startCompatibilityGatewayAuthority>>;

export async function startCompatibilityGatewayAuthority(input: unknown, bundled: VerifiedCompatibilityGateway,
  host: CompatibilityGatewayHost, initialTarget: CompatibilityRuntimeTarget = bundled,
  shared?: CompatibilityGatewaySelection) {
  const config = compatibilityMcpConfiguration.parse(input);
  if (config.legacy.compatibleUpdates || config.gateway.generation !== bundled.generation
    || config.gateway.runtimeBuild !== bundled.runtimeBuild || config.managedRoot !== bundled.managedRoot
    || !uuid(bundled.generation) || !digest(bundled.runtimeBuild) || bundled.generation === config.legacy.generation)
    throw new Error("Exact canonical business backend and host runtime bindings are required.");
  bundled.assertVerified();
  type Role = "workbench" | "chat";
  const roles = host.relayRoles ?? ["workbench", "chat"] as const;
  if (!roles.includes("workbench") || new Set(roles).size !== roles.length
    || roles.some(role => !["workbench", "chat"].includes(role))) throw new Error("Invalid relay roles.");
  const attributions = { workbench: structuredClone(host.workbenchAttribution), chat: structuredClone(host.chatAttribution) };
  const readOnlyCli = !config.writable && roles.length === 1 && attributions.workbench.source === "standalone"
    && attributions.workbench.scope === "unknown";
  const external = !!shared && roles.length === 1 && host.externalPeer?.writable === config.writable
    && attributions.workbench.source === "standalone" && attributions.workbench.scope === "unknown";
  if (!readOnlyCli && !external && (attributions.workbench.source !== "vscode-provider" || attributions.workbench.scope !== "shared-host")
    || roles.includes("chat") && (attributions.chat.source !== "pkm-chat"
      || !["shared-host", "chat"].includes(String(attributions.chat.scope))))
    throw new Error("Distinct exact Original launch attribution is required.");
  host.assertAllowed?.();
  const custody = await (host.acquireCustody?.(config.knowledgeRoot)
    ?? acquireCompatibilityGatewayCustody(config.knowledgeRoot, root => host.acquireLegacyFence(root)));
  const originals = new Map<Role, Awaited<ReturnType<typeof connectCompatibilityMcp>>>();
  const original = (role: Role) => originals.get(role)!;
  type BusinessReceipt = { dispatched: boolean; uncertainReported: boolean };
  const businessContext = new AsyncLocalStorage<BusinessReceipt>();
  const invokeBackend = (role: Role): ReturnType<typeof original>["backend"]["invoke"] =>
    ((...args: Parameters<ReturnType<typeof original>["backend"]["invoke"]>) => {
      const receipt = businessContext.getStore();
      if (receipt) receipt.dispatched = true;
      return original(role).backend.invoke(...args);
    });
  function reportBusinessUncertain(receipt: BusinessReceipt, reason: string) {
    if (!receipt.dispatched || receipt.uncertainReported) return;
    receipt.uncertainReported = true;
    try { host.onBusinessUncertain?.(reason); }
    catch { uncertain = true; if (shared) shared.failed = true; }
  }
  type Session = { id: string; role: Role; accepting: boolean; inFlight: number; acknowledgedRevision?: string };
  const sessions = new Map<string, Session>();
  type Facade = ReturnType<typeof createNativePublicFacade>;
  const facades = new Map<Role, Facade>();
  const bundledVersions = new Map<Role, string>();
  const catalogHashes = new Map<Role, string>();
  const shortcuts = new Map<Role, ReturnType<typeof directModuleTools>>();
  type Candidate = RuntimeGenerationIdentity & { version: string; storageVersion: "original/v1"; catalogVersion: 1;
    facades?: Map<Role, Facade>; verify(): void };
  const candidates = new Map<string, Candidate>();
  const key = (identity: RuntimeGenerationIdentity) => `${identity.generation}:${identity.runtimeBuild}`;
  const resolve = (target: CompatibilityRuntimeTarget): RuntimeGenerationIdentity =>
    target === "original" ? config.legacy : target === "bundled-v5" ? bundled : target;
  const initialIdentity = resolve(initialTarget);
  if (!initialIdentity || !uuid(initialIdentity.generation) || !digest(initialIdentity.runtimeBuild))
    throw new Error("Exact initial runtime generation and build required.");
  const lookup = (target: CompatibilityRuntimeTarget) => {
    const identity = resolve(target);
    const candidate = candidates.get(key(identity));
    if (!candidate) throw new Error("Runtime generation has not been prepared and verified.");
    return candidate;
  };
  const serviceId = randomUUID(), tokens = Object.fromEntries(roles
    .map(role => [role, randomBytes(32).toString("hex")])) as Record<Role, string>;
  const relayIdentity = Object.freeze({ generation: serviceId, runtimeBuild: createHash("sha256")
    .update(JSON.stringify(["pkm.compatibility-relay/v1", bundled.runtimeBuild, config.legacy.runtimeBuild])).digest("hex") });
  let accepting = true, switching = false, inFlight = 0, stopping = false, closed = false, uncertain = false;
  const selection = shared ?? { active: { generation: initialIdentity.generation, runtimeBuild: initialIdentity.runtimeBuild },
    selectionRevision: randomUUID(), switching: false, failed: false };
  const active = () => lookup(selection.active);
  const isOriginal = () => selection.active.generation === config.legacy.generation
    && selection.active.runtimeBuild === config.legacy.runtimeBuild;
  const currentFacade = (role: Role) => (active().facades ?? facades).get(role)!;
  const dispatchGeneration = (role: Role) => ({
    selectionRevision: selection.selectionRevision,
    generation: selection.active.generation,
    runtimeBuild: selection.active.runtimeBuild,
    catalogSha256: catalogHashes.get(role)!,
  });
  const originalUncertain = () => Math.max(0, ...[...originals.values()].map(item => item.identity.health.uncertainCalls));
  const originalInFlight = () => [...originals.values()].reduce((total, item) => total + item.identity.health.inFlight, 0);

  async function prepare() {
    for (const role of roles) {
      const upstream = original(role);
      const options = {
        manifest: { schema: "pkm.mcp.lifecycle/v1", managedRoot: bundled.managedRoot,
          generation: bundled.generation, runtimeBuild: bundled.runtimeBuild, version: backendVersion,
          components: upstream.originalVersion.components, enabledFeatureDomains: [] },
        adapterCatalog: upstream.catalog, adapterIdentity: upstream.identity, writable: config.writable,
        catalogProfile: "original-full" as const, profile: "compact", toolSurface: "hybrid" as const, serverName: "pkm" as const,
        closeBackend: async () => {},
      };
      const facade = bundled.createFacade({ invoke: invokeBackend(role), close: async () => {} }, options);
      facades.set(role, facade);
      catalogHashes.set(role, createHash("sha256").update(JSON.stringify(facade.definitions)).digest("hex"));
      await verifyBundled(role);
      const current = role === "chat" ? facades.get("workbench") : undefined;
      if (current && (!isDeepStrictEqual(facade.definitions, current.definitions) || facade.instructions !== current.instructions))
        throw new Error("Gateway tool contracts differ.");
      const enabled = new Set(upstream.catalog.contracts.filter(item => config.writable || item.readOnly).map(item => item.id));
      shortcuts.set(role, directModuleTools(upstream.catalog.contracts, enabled, config.writable));
    }
    candidates.set(key(config.legacy), { generation: config.legacy.generation, runtimeBuild: config.legacy.runtimeBuild,
      version: String(original("workbench").originalVersion.version), storageVersion: "original/v1", catalogVersion: 1, verify() {} });
    candidates.set(key(bundled), { generation: bundled.generation, runtimeBuild: bundled.runtimeBuild,
      version: bundledVersions.get("workbench")!, storageVersion: "original/v1", catalogVersion: 1,
      facades, verify: () => bundled.assertVerified() });
  }
  let preparingGeneration = false;
  async function prepareGeneration(target: RuntimeGenerationIdentity) {
    if (!target || !uuid(target.generation) || !digest(target.runtimeBuild))
      throw new Error("Exact runtime generation and build required.");
    if (candidates.has(key(target))) { lookup(target).verify(); return; }
    if (!available() || switching || selection.switching || stopping || preparingGeneration || inFlight || originalInFlight()
      || host.hasActiveChatWork?.()) throw new Error("Outstanding work blocks runtime preparation.");
    const factory = bundled.runtimePayloadHost;
    if (!factory) throw new Error("No host-owned runtime payload inventory is configured.");
    assertCompatibilityRuntimePayloadHost(factory);
    preparingGeneration = true;
    const staged = new Map<Role, Facade>();
    try {
      const payload = await factory.prepare(target);
      assertCompatibilityRuntimePayload(payload);
      payload.assertVerified();
      assertOriginalMcpBrokerDirectory(bundled.managedRoot);
      const managedRoot = join(bundled.managedRoot, `runtime-${payload.generation}-${payload.runtimeBuild}`);
      try { await mkdir(managedRoot, { mode: 0o700 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      assertOriginalMcpBrokerDirectory(managedRoot);
      const control = JSON.stringify({ schema: "pkm.mcp.lifecycle/v1", generation: payload.generation });
      const controlPath = join(managedRoot, "active-generation.json");
      try { await writeFile(controlPath, control, { mode: 0o600, flag: "wx" }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      if (originalMcpPrivateBytes(controlPath).toString() !== control) throw new Error("Runtime candidate control changed.");
      for (const role of roles) {
        const upstream = original(role);
        const facade = payload.createFacade({ invoke: invokeBackend(role), close: async () => {} }, {
          manifest: { schema: "pkm.mcp.lifecycle/v1", managedRoot,
            generation: payload.generation, runtimeBuild: payload.runtimeBuild, version: payload.version,
            components: upstream.originalVersion.components, enabledFeatureDomains: [] },
          adapterCatalog: upstream.catalog, adapterIdentity: upstream.identity, writable: config.writable,
          catalogProfile: "original-full", profile: "compact", toolSurface: "hybrid", serverName: "pkm",
          closeBackend: async () => {},
        });
        staged.set(role, facade);
        if (!isDeepStrictEqual(facade.definitions, facades.get(role)!.definitions)
          || facade.instructions !== facades.get(role)!.instructions)
          throw new Error("Runtime candidate changes the connected MCP catalog contract.");
        await verifyCandidate(role, { ...payload, facades: staged, verify: () => payload.assertVerified() });
      }
      payload.assertVerified();
      if (!available() || stopping || inFlight || originalInFlight() || host.hasActiveChatWork?.())
        throw new Error("Runtime preparation lost its idle admission.");
      candidates.set(key(payload), { ...target, version: payload.version, catalogVersion: 1,
        storageVersion: "original/v1", facades: staged, verify: () => payload.assertVerified() });
    } catch (error) {
      await Promise.allSettled([...staged.values()].map(facade => facade.close()));
      throw error;
    } finally { preparingGeneration = false; }
  }
  async function verifyCandidate(role: Role, candidate: Candidate) {
    candidate.verify();
    await original(role).observeVersion({}, true);
    if (!candidate.facades) return;
    const observed = version(await candidate.facades.get(role)!.invoke("check_version", {}));
    const { backend, runtime } = observed;
    if (!object(backend) || backend.storageEngine !== "original" || backend.storageMigrated !== false
      || backend.runtimeBuild !== config.legacy.runtimeBuild || backend.generation !== config.legacy.generation
      || backend.catalogRevision !== original(role).identity.catalogRevision
      || !object(runtime) || runtime.generation !== candidate.generation || runtime.runtimeBuild !== candidate.runtimeBuild
      || runtime.phase !== "accepting" || runtime.controlError || observed.version !== candidate.version)
      throw new Error("Runtime candidate did not verify its exact authority, version and storage contract.");
    candidate.verify();
  }
  async function verifyBundled(role: Role) {
    const observed = version(await facades.get(role)!.invoke("check_version", {}));
    const { backend, runtime } = observed;
    if (!object(backend) || backend.storageEngine !== "original" || backend.storageMigrated !== false
      || backend.runtimeBuild !== config.legacy.runtimeBuild || backend.generation !== config.legacy.generation
      || backend.catalogRevision !== original(role).identity.catalogRevision
      || !object(runtime) || runtime.generation !== bundled.generation || runtime.runtimeBuild !== bundled.runtimeBuild
      || runtime.phase !== "accepting" || runtime.controlError || typeof observed.version !== "string" || !observed.version)
      throw new Error("Gateway did not report the pinned Original authority and exact live generation.");
    bundledVersions.set(role, observed.version);
  }
  function version(result: Awaited<ReturnType<ReturnType<typeof createNativePublicFacade>["invoke"]>>) {
    const value = result.structuredContent ?? JSON.parse(result.content.filter(part => part.type === "text").map(part => part.text).join(""));
    if (result.isError || !object(value)) throw new Error("Unverified gateway version observation.");
    return value;
  }
  let availabilityError: unknown;
  function available() {
    availabilityError = undefined;
    try { host.assertAllowed?.(); custody.assertHeld(); } catch (error) {
      availabilityError = error;
      if (error instanceof CompatibilityParticipantFreshnessError) return false;
      accepting = false;
    }
    return accepting && !selection.failed && !uncertain && !closed && originals.size === roles.length
      && [...originals.values()].every(item => item.identity.health.phase === "accepting") && !originalUncertain();
  }
  const localStatus = (session: Session) => {
    const ready = available();
    const awaitingFreshness = availabilityError instanceof CompatibilityParticipantFreshnessError
      && accepting && !selection.failed && !uncertain && !closed && !stopping
      && originals.size === roles.length
      && [...originals.values()].every(item => item.identity.health.phase === "accepting") && !originalUncertain();
    return {
    schema: "pkm.mcp.lifecycle/v1", ...relayIdentity,
    instanceId: session.id, acceptingNewCalls: session.accepting && ready && !switching && !selection.switching && !stopping,
    phase: !ready ? "action-required" : session.accepting
      ? switching || selection.switching || stopping ? "draining" : "accepting" : session.inFlight ? "draining" : "drained",
    inFlight: session.inFlight, uncertainCalls: Math.max(Number(uncertain), originalUncertain()),
    dispatchGeneration: dispatchGeneration(session.role),
    acknowledged: session.acknowledgedRevision === selection.selectionRevision,
    ...(awaitingFreshness ? { admissionRefusal: {
      code: "STALE_PARTICIPANT", effect: "not-committed", retryable: true,
    } } : {}),
    controlError: "", automaticReplay: false,
    ...(host.externalPeer ? { participant: { source: "external", writable: config.writable,
      memberId: host.externalPeer.memberId, process: host.externalPeer.process,
      verifiedBy: "authenticated-owner-rendezvous" } } : {}),
    };
  };
  const toolResult = (value: Json): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value });
  const refused = (message: string): ToolResult => ({ content: [{ type: "text", text: message }], isError: true });

  async function invokeOriginal(role: Role, name: string, args: Json) {
    const upstream = original(role);
    const shortcut = shortcuts.get(role)!.find(item => item.tool.name === name);
    if (shortcut) return invokeBackend(role)("original_mcp_public", {
      tool: shortcut.operationId.slice("mcp.tool.".length), arguments: args,
    });
    if (name === "capability_read" || name === "capability_call") {
      const read = name === "capability_read";
      if (typeof args.operation !== "string" || args.version !== 1 || !object(args.arguments)
        || Object.keys(args).some(key => !["operation", "version", "arguments", "worker_token"].includes(key)))
        return refused("INVALID_ARGUMENT: Pin version 1 and provide object arguments.");
      if (!read && !config.writable) return refused("ACCESS_DENIED: This route is read-only.");
      if (args.operation.startsWith("mcp.tool.")) {
        const leaf = upstream.catalog.contracts.find(item => item.id === args.operation);
        if (!leaf || leaf.readOnly !== read) return refused("ACCESS_DENIED: Unknown operation or wrong read/write entry.");
        const fields = { ...args.arguments };
        if (args.worker_token != null) {
          if (!object(leaf.inputSchema.properties) || !("worker_token" in leaf.inputSchema.properties) || "worker_token" in fields)
            return refused("INVALID_ARGUMENT: Invalid worker token argument.");
          fields.worker_token = args.worker_token;
        }
        return invokeBackend(role)("original_mcp_public", { tool: leaf.transportName, arguments: fields });
      }
      const { worker_token, ...input } = args;
      const raw = await invokeBackend(role)(read ? "legacy_capability_read" : "legacy_capability_call",
        { action: read ? "read" : "call", args: input, workerToken: worker_token });
      if (raw.isError) return raw;
      return toolResult(version(raw));
    }
    // Keep paginated discovery revision, visible tool schema and inventory stable for already-connected clients.
    if (["capabilities_list", "capabilities_search", "capabilities_describe", "capabilities_inventory"].includes(name))
      return facades.get(role)!.invoke(name, args);
    return refused("NOT_AVAILABLE: Tool is not exposed here.");
  }

  async function invoke(session: Session, name: string, args: Json, requestedGeneration?: unknown,
    receipt: BusinessReceipt = { dispatched: false, uncertainReported: false }) {
    if (name === "mcp_lifecycle_quiesce") session.accepting = false;
    if (name === "mcp_lifecycle_status" || name === "mcp_lifecycle_quiesce") return toolResult(localStatus(session));
    if (!available() || switching || selection.switching || stopping || !session.accepting)
      return refused("BUSY: Gateway unavailable or draining; no call dispatched. No request was replayed.");
    const current = () => session.acknowledgedRevision === selection.selectionRevision
      && isDeepStrictEqual(requestedGeneration, dispatchGeneration(session.role));
    if (!current())
      return refused("STALE_GENERATION: Confirm the current MCP generation and catalog before dispatch. No call was replayed.");
    // Admission evidence must reach stable storage before any adapter dispatch.
    session.inFlight++; inFlight++;
    let evidence: string | undefined;
    let completed = false;
    try {
      evidence = await custody.beginRecoveryEvidence?.("operation", `relay:${session.role}:${name}`);
      if (!available() || switching || selection.switching || stopping || !session.accepting || !current()) {
        completed = true;
        return refused("BUSY: Gateway unavailable or draining; no call dispatched. No request was replayed.");
      }
      if (name === "check_version") {
        const observed = isOriginal() ? await original(session.role).observeVersion(args)
          : version(await currentFacade(session.role).invoke(name, args));
        const upstream = original(session.role).originalVersion.runtime as Json;
        const result = toolResult({ ...observed, dispatchSelection: { ...selection.active },
          routeRuntime: { ...localStatus(session), inFlight: session.inFlight - 1 },
          originalConnection: { instanceId: upstream.instanceId, attribution: upstream.attribution } });
        completed = true;
        return result;
      }
      const dispatch = async () => {
        if (!available() || switching || selection.switching || stopping || !session.accepting || !current())
          return refused("BUSY: Gateway unavailable or draining; no call dispatched. No request was replayed.");
        return isOriginal() ? invokeOriginal(session.role, name, args) : currentFacade(session.role).invoke(name, args);
      };
      const result = await businessContext.run(receipt, () =>
        host.observeBusinessWork ? host.observeBusinessWork(dispatch) : dispatch());
      completed = true;
      return result;
    }
    catch {
      // Validation can throw before dispatch. Original owns the dispatch receipt:
      // its accepting/settled channel distinguishes refusal from unknown effects.
      uncertain ||= originalUncertain() > 0 || !evidence && !!custody.beginRecoveryEvidence;
      if (originalUncertain() > 0) reportBusinessUncertain(receipt, "An admitted Root operation has an UNKNOWN backend outcome.");
      completed = !uncertain && [...originals.values()].every(item => item.identity.health.phase === "accepting");
      if (uncertain && shared) shared.failed = true;
      return refused("Gateway call failed. Do not retry an uncertain effect.");
    } finally {
      try {
        if (evidence && completed && !uncertain && !originalUncertain())
          await custody.completeRecoveryEvidence(evidence);
      } catch {
        uncertain = true;
        reportBusinessUncertain(receipt, "An admitted Root operation's outcome receipt was not durable.");
        if (shared) shared.failed = true;
        throw new Error("Recovery receipt was not durable; no outcome may be inferred or replayed.");
      } finally { session.inFlight--; inFlight--; }
    }
  }

  let origin = "";
  const authorization = Object.fromEntries(roles.map(role => [role, Buffer.from(`Bearer ${tokens[role]}`)])) as Record<Role, Buffer>;
  const server = createServer(async (req, res) => {
    function reply(code: number, value: Json) {
      res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(value));
    }
    try {
      const supplied = Buffer.from(req.headers.authorization ?? "");
      const role = roles.find(role => supplied.length === authorization[role].length && timingSafeEqual(supplied, authorization[role]));
      if (req.method !== "POST" || req.headers.host !== new URL(origin).host || req.headers.origin !== undefined
        || req.headers["x-pkm-service-id"] !== serviceId || !role || req.headers["content-type"] !== "application/json")
        return reply(403, { error: "Private relay only." });
      const input = await body(req);
      if (!uuid(input.clientId)) return reply(400, { error: "Expected exact relay session." });
      if (req.url === "/shared/enroll") {
        if (!available() || switching || selection.switching || stopping || sessions.has(input.clientId) || sessions.size >= 64)
          return reply(409, { error: "Cannot enroll relay." });
        inFlight++;
        try {
          await verifyCandidate(role, active());
        } finally { inFlight--; }
        if (!available() || switching || selection.switching || stopping || sessions.has(input.clientId) || sessions.size >= 64)
          return reply(409, { error: "Cannot enroll relay." });
        sessions.set(input.clientId, { id: input.clientId, role, accepting: true, inFlight: 0 });
        return reply(200, { instructions: facades.get(role)!.instructions, dispatchGeneration: dispatchGeneration(role) });
      }
      const session = sessions.get(input.clientId);
      if (!session || session.role !== role) return reply(409, { error: "Unknown relay session." });
      if (req.url === "/shared/leave") {
        session.accepting = false;
        sessions.delete(input.clientId);
        if (session.inFlight) { uncertain = true; if (shared) shared.failed = true; }
        return reply(200, {});
      }
      if (req.url === "/shared/tools")
        return reply(200, { tools: facades.get(role)!.definitions, dispatchGeneration: dispatchGeneration(role) });
      if (req.url === "/shared/ack") {
        if (!available() || switching || selection.switching || stopping || !session.accepting
          || !isDeepStrictEqual(input.dispatchGeneration, dispatchGeneration(role)))
          return reply(409, { error: "Current exact MCP generation and catalog acknowledgment required.", effect: "not-committed" });
        session.acknowledgedRevision = selection.selectionRevision;
        return reply(200, { dispatchGeneration: dispatchGeneration(role), acknowledged: true });
      }
      if (req.url === "/shared/call" && typeof input.name === "string" && object(input.arguments)) {
        if (!["mcp_lifecycle_status", "mcp_lifecycle_quiesce"].includes(input.name)
          && (session.acknowledgedRevision !== selection.selectionRevision
            || !isDeepStrictEqual(input.dispatchGeneration, dispatchGeneration(role))))
          return reply(409, { error: "STALE_GENERATION: Refresh and acknowledge the current MCP generation; no call dispatched.",
            effect: "not-committed" });
        let terminal = false;
        const receipt: BusinessReceipt = { dispatched: false, uncertainReported: false };
        const disconnected = () => {
          if (!terminal && !control.has(input.name as string)) {
            uncertain = true; if (shared) shared.failed = true;
            reportBusinessUncertain(receipt, "An admitted Root operation disconnected before its outcome was delivered.");
          }
        };
        res.once("close", disconnected);
        const result = await invoke(session, input.name, input.arguments, input.dispatchGeneration, receipt);
        terminal = true;
        res.off("close", disconnected);
        return reply(200, { result, dispatchGeneration: dispatchGeneration(role) });
      }
      return reply(404, { error: "Unknown relay route." });
    } catch { if (!res.headersSent) reply(400, { error: "Relay request failed; no replay." }); }
  });
  server.headersTimeout = 5_000;
  server.requestTimeout = 10_000;
  try {
    for (const role of roles) {
      custody.assertHeld();
      const adapter = await connectCompatibilityMcp(config, { attribution: attributions[role], custodyGrant: custody.launchGrant });
      originals.set(role, adapter);
      adapter.onFailure(() => { accepting = false; if (shared) shared.failed = true; });
      if (!isDeepStrictEqual((adapter.originalVersion.runtime as Json).attribution, attributions[role]))
        throw new Error("Actual Original launch attribution does not match the host-owned client role.");
    }
    await prepare();
    if (!candidates.has(key(selection.active))) await prepareGeneration(selection.active);
    await new Promise<void>((ready, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); ready(); });
    });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  } catch (error) {
    const outcomes = await Promise.allSettled([...facades.values(), ...originals.values()].map(item => item.close()));
    await custody.release(false);
    const failures = outcomes.flatMap(item => item.status === "rejected" ? [item.reason] : []);
    if (failures.length) throw new AggregateError([error, ...failures]);
    throw error;
  }

  const missingRelays = () => roles.filter(role =>
    ![...sessions.values()].some(session => session.role === role && session.accepting));
  const expectedIdentity = (expected: CompatibilitySwitchExpectation) => resolve("mode" in expected ? expected.mode : expected);
  function assertSwitchable(expected: CompatibilitySwitchExpectation, target: CompatibilityRuntimeTarget) {
    const candidate = lookup(target);
    if (!available() || switching || selection.switching || stopping || preparingGeneration || inFlight || originalInFlight() || host.hasActiveChatWork?.()
      || key(selection.active) !== key(expectedIdentity(expected)) || selection.selectionRevision !== expected.selectionRevision
      || key(selection.active) === key(candidate))
      throw new Error("Gateway selection changed or outstanding work blocks switching; no switch applied.");
    if (missingRelays().length) throw new Error("Both native PKM relays must verify their live backend before switching.");
  }
  async function approveSwitch(expected: CompatibilitySwitchExpectation, target: CompatibilityRuntimeTarget, onDraining?: () => void) {
    expected = { ...expected };
    assertSwitchable(expected, target);
    const candidate = lookup(target);
    if (!await host.confirm({ from: { ...selection.active },
      to: { generation: candidate.generation, runtimeBuild: candidate.runtimeBuild }, runtimeBuild: candidate.runtimeBuild }))
      return { applied: false, status: status() };
    assertSwitchable(expected, target);
    switching = true;
    try {
      onDraining?.();
      const results = await Promise.allSettled(roles.map(role => verifyCandidate(role, candidate)));
      for (const result of results) if (result.status === "rejected") throw result.reason;
      if (!available() || stopping || inFlight || originalInFlight() || host.hasActiveChatWork?.() || missingRelays().length)
        throw new Error("Gateway no longer accepts handoff.");
      // Linearization point: both existing relays resolve the same active reference.
      selection.active = { generation: candidate.generation, runtimeBuild: candidate.runtimeBuild };
      selection.selectionRevision = randomUUID();
    } finally { switching = false; }
    return { applied: true, status: status() };
  }
  function status() {
    const current = active();
    return { version: current.version,
      generation: current.generation, runtimeBuild: current.runtimeBuild, selectionRevision: selection.selectionRevision,
      candidates: [...candidates.values()].map(({ generation, runtimeBuild, version, catalogVersion, storageVersion }) =>
        ({ generation, runtimeBuild, version, catalogVersion, storageVersion })),
      availablePayloads: bundled.runtimePayloadHost?.candidates ?? [],
      inFlight, missingRelays: missingRelays(),
      phase: !available() ? "action-required" : switching || selection.switching || stopping ? "draining" : "accepting",
      uncertain: uncertain || originalUncertain() > 0, automaticReplay: false,
      clients: [...sessions.values()].map(session => ({
        clientId: session.id, role: session.role, inFlight: session.inFlight,
        phase: !session.accepting ? "drained" : session.acknowledgedRevision === selection.selectionRevision
          ? "acknowledged" : "quarantined",
        acknowledgedRevision: session.acknowledgedRevision ?? null,
      })),
      originalBuild: config.legacy.runtimeBuild, storageEngine: "original", storageMigrated: false,
      originalConnections: roles.map(role => ({ role, supervisorPid: original(role).adapterPid,
        runtime: original(role).originalVersion.runtime, health: original(role).identity.health })) };
  }
  let closing: Promise<void> | undefined;
  return {
    prepareGeneration,
    resolveRuntimeTarget(target: CompatibilityRuntimeTarget) {
      const candidate = lookup(target);
      return { generation: candidate.generation, runtimeBuild: candidate.runtimeBuild };
    },
    matchesExpectation(expected: CompatibilitySwitchExpectation) {
      return key(selection.active) === key(expectedIdentity(expected)) && selection.selectionRevision === expected.selectionRevision;
    },
    async verifyHandoff(target: CompatibilityRuntimeTarget) {
      if (!shared || !selection.switching || !available() || stopping || inFlight || originalInFlight()
        || host.hasActiveChatWork?.() || missingRelays().length) throw new Error("Gateway no longer accepts handoff.");
      for (const role of roles) await verifyCandidate(role, lookup(target));
      if (!available() || stopping || inFlight || originalInFlight()) throw new Error("Gateway no longer accepts handoff.");
    },
    bindBrowserReads() {
      const operations = new Set(["list_notes", "search_notes", "get_note", "api_chat_capabilities",
        "api_chat_list", "api_chat_get", "api_chat_request_get"].map(name => `mcp.tool.${name}`));
      const revision = selection.selectionRevision;
      const generation = status().generation;
      const session: Session = { id: randomUUID(), role: "workbench", accepting: true, inFlight: 0,
        acknowledgedRevision: revision };
      const assertCurrent = () => {
        if (!session.accepting || !available() || switching || selection.switching || stopping || revision !== selection.selectionRevision)
          throw new Error("The browser gateway binding is no longer current.");
      };
      assertCurrent();
      return {
        generation, assertCurrent,
        async read(input: { operation: string; version: number; arguments: Json }) {
          assertCurrent();
          const contract = original(session.role).catalog.contracts.find(entry => entry.id === input.operation);
          if (input.version !== 1 || !operations.has(input.operation) || !contract?.readOnly)
            throw new Error("The operation is not in the browser read grant.");
          const result = await invoke(session, "capability_read", {
            operation: input.operation, version: 1, arguments: input.arguments,
          }, dispatchGeneration(session.role));
          assertCurrent();
          if (result.isError) throw new Error(result.content.filter(item => item.type === "text")
            .map(item => item.text).join("\n") || "The browser gateway read failed.");
          if (result.structuredContent !== undefined) return result.structuredContent;
          if (input.operation === "mcp.tool.search_notes" && result.content.length === 0) return [];
          const block = result.content[0];
          if (result.content.length !== 1 || block?.type !== "text" || block.text.length > 2_000_000)
            throw new Error("The browser gateway returned an unsupported read result.");
          return JSON.parse(block.text) as unknown;
        },
        async close() { session.accepting = false; },
      };
    },
    // Not a management credential; never expose to Webviews, settings, or browsers.
    relay(role: Role) {
      if (!roles.includes(role) || stopping || closed) throw new Error("Unknown or closed compatibility relay.");
      return { origin, serviceId, token: tokens[role] };
    },
    relayIdentity, approveSwitch, status,
    inspectRetirementWork() {
      return { inFlight: inFlight + originalInFlight(), uncertain: uncertain || originalUncertain() > 0,
        switching: switching || preparingGeneration || selection.switching, stopping: stopping || closed,
        originalHealthy: originals.size === roles.length
          && [...originals.values()].every(item => item.identity.health.phase === "accepting") };
    },
    close() {
      stopping = true;
      return closing ??= (async () => {
        const deadline = performance.now() + 30_000;
        while (switching || inFlight || originalInFlight()) {
          if (performance.now() >= deadline) {
            accepting = false;
            throw new Error("Gateway drain was not confirmed; Original custody requires explicit recovery.");
          }
          await delay(25);
        }
        accepting = false; closed = true;
        const outcomes = await Promise.allSettled([
          new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
          ...[...new Set([...candidates.values()].flatMap(candidate => [...candidate.facades?.values() ?? []]))]
            .map(facade => facade.close()),
          ...[...originals.values()].map(item => item.close()),
        ]);
        const failures = outcomes.flatMap(item => item.status === "rejected" ? [item.reason] : []);
        await custody.release(!uncertain && !originalUncertain() && failures.length === 0);
        if (failures.length || uncertain || originalUncertain())
          throw new AggregateError(failures, "Original custody requires explicit recovery; no result was inferred or replayed.");
      })();
    },
  };
}
