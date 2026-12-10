import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { MCP_LIFECYCLE_SCHEMA, readManagedMcpManifest } from "./mcp-lifecycle";
import { verifyNextPayload } from "../runtime/next-payload-verifier";
import { acquireLinuxRootWriterFence, assertLinuxRootStillLegacyWritable } from "../runtime/linux-root-writer-fence";
import { MCP_ATTRIBUTION_ENV, managedMcpAttributionEnv } from "./mcp-attribution";
import { withPkmServiceNativeAdmission, type PkmServiceBootOptions } from "../runtime/pkm-service";
import { launchAccountBackendChild } from "../runtime/account-backend";

type RuntimeIdentity = { generation: string; runtimeBuild: string };
type RuntimePayload = RuntimeIdentity & {
  extensionPath: string; version: string; catalogVersion: 1; storageVersion: "original/v1";
  packageSha256?: string; payloadBuild?: string; payloadVersion?: string;
};
type Selection = RuntimeIdentity & { selectionRevision: string };
type InProcessServiceOwner = {
  status(): Promise<Selection & { ownerKind: "service"; phase: string; members: number;
    inFlight: number; uncertain: boolean; backgroundActive: number; missingRelays: ("workbench" | "chat")[] }>;
  isIdle(): boolean;
  close(): Promise<void>;
  failClosed(): Promise<void>;
};
type Custody = { kind: "owner" | "peer"; launchGrant?: string; assertHeld(): void; release(clean: boolean): Promise<void> };
type Authority = {
  relayIdentity: { generation: string; runtimeBuild: string };
  relay(role: "workbench" | "chat"): { origin: string; serviceId: string; token: string };
  status(): Promise<Selection & { generation: string; runtimeBuild: string; version: string; phase: string; inFlight: number; uncertain: boolean;
    backgroundActive?: number; authorityPid?: number; members?: number;
    missingRelays: ("workbench" | "chat")[];
    availablePayloads?: Omit<RuntimePayload, "extensionPath">[];
    candidates: (RuntimeIdentity & { version: string })[] }>;
  prepareGeneration(target: RuntimeIdentity): Promise<unknown>;
  registerRuntimePayload(descriptor: RuntimePayload): Promise<unknown>;
  approveSwitch(expected: Selection, target: RuntimeIdentity,
    onDraining?: (status?: Awaited<ReturnType<Authority["status"]>>) => void | Promise<void>): Promise<{ applied: boolean }>;
  bindBrowserReads(): Promise<{
    generation: string; assertCurrent(): void; close(): Promise<void>;
    read(input: { operation: string; version: number; arguments: Record<string, unknown> }): Promise<unknown>;
  }> | {
    generation: string; assertCurrent(): void; close(): Promise<void>;
    read(input: { operation: string; version: number; arguments: Record<string, unknown> }): Promise<unknown>;
  };
  close(): Promise<void>;
};
const importPayload = new Function("url", "return import(url)") as (url: string) => Promise<any>;

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const identity = (stat: fs.Stats) => `${stat.dev}:${stat.ino}`;
function pin(filename: string) {
  const resolved = fs.realpathSync(filename), stat = fs.lstatSync(resolved);
  if (!stat.isFile()) throw new Error("Compatibility runtime entry unavailable.");
  return { path: resolved, sha256: hash(fs.readFileSync(resolved)) };
}
const inside = (parent: string, child: string) => child === parent || child.startsWith(parent + path.sep);
const ownerMarker = (root: string) => path.join(root, ".pkm/state/compatibility-gateway/owner-pending.json");
function hasPendingOwner(root: string) {
  if (!root || !path.isAbsolute(root)) return false;
  try { fs.lstatSync(ownerMarker(root)); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function createBundledCompatibilityRoute(options: {
  extensionPath: string; storage: string; executable?: string; writable?: boolean;
  root(): string; managed(): string; python(): string; assertAllowed(): void;
  startupStatus?(): { pending: boolean; error?: string };
  runtimePayloads?: readonly RuntimePayload[];
  publishCommittedRuntime?(runtime: RuntimeIdentity & { extensionPath: string }): Promise<void>;
  reportRecoveryError?(error: unknown): void;
  service?(): PkmServiceBootOptions;
  connectionScope?(): { accountId: string; targetId: string; knowledgeRoot: string; rootIdentity: string;
    slotId: string; authorizationId: string; writable: boolean };
  live?: { assertAdmittedRoot(): void; hasActiveChatWork(): boolean;
    recoverRelays?(roles: ("workbench" | "chat")[]): Promise<void>;
    confirm(review: { from: RuntimeIdentity; to: RuntimeIdentity; runtimeBuild: string }): Promise<boolean> };
}) {
  let selected: ReturnType<typeof select> | undefined;
  let phase: "pending" | "selected" | "unavailable" = "pending";
  let starting: Promise<Authority> | undefined;
  let workbenchRelay: ReturnType<Authority["relay"]> | undefined;
  let preparing: Promise<Custody> | undefined;
  let preparedRoot: string | undefined;
  let admissionError: unknown;
  let busy = false, disposed = false;
  let publicationError: string | undefined;
  let registrationError: string | undefined;
  const publications = new Map<"workbench" | "chat", {
    filename: string; scope: object; serviceId: string; revoke(): void;
  }>();
  const relayEnvironment = (role: "workbench" | "chat", binding: NonNullable<typeof workbenchRelay>) => {
    const publication = publications.get(role);
    return { PKM_SHARED_ORIGIN: binding.origin, PKM_SHARED_SERVICE_ID: binding.serviceId, PKM_SHARED_TOKEN: binding.token,
      ...(publication ? { PKM_RELAY_RENDEZVOUS: publication.filename, PKM_RELAY_SCOPE: JSON.stringify(publication.scope) } : {}) };
  };
  function acquireLegacyFence(root: string) {
    assertLinuxRootStillLegacyWritable(root);
    let preflight;
    try { preflight = acquireLinuxRootWriterFence(root, "exclusive", 1_000); }
    catch (error) {
      const detail = error instanceof Error ? error.message : "Writer fence unavailable.";
      throw new Error(`Could not verify that cooperating Original writers have drained: ${detail}`);
    }
    try { preflight.assertHeld(); } finally { preflight.release(); }
    return acquireLinuxRootWriterFence(root, "shared", 1_000);
  }
  async function prepareCustody() {
    if (!options.live) return undefined;
    if (disposed) throw new Error("Compatibility gateway disposed.");
    options.live.assertAdmittedRoot();
    const root = options.root();
    if (preparing) {
      if (preparedRoot !== root) throw new Error("Native admission root changed; reload explicitly.");
      const custody = await preparing;
      custody.assertHeld();
      return custody;
    }
    preparedRoot = root;
    admissionError = undefined;
    preparing = (async () => {
      const selection = getSelected();
      await selection.retainRuntime();
      const { reserveCurrentCompatibilityGatewayPeer } = await importPayload(
        pathToFileURL(path.join(selection.payload.root, "server/dist/compatibility-gateway-coordination.js")).href);
      const reserve = () => reserveCurrentCompatibilityGatewayPeer(root, {
        generation: selection.config.legacy.generation, runtimeBuild: selection.config.legacy.runtimeBuild,
      }, {
        workbenchAttribution: {}, chatAttribution: {}, acquireLegacyFence,
        assertAllowed: selection.assertCurrent, hasActiveChatWork: options.live!.hasActiveChatWork,
        confirm: options.live!.confirm,
      }) as Promise<Custody>;
      if (hasPendingOwner(root)) {
        for (let count = 0; count < 40 && !fs.existsSync(path.join(root, ".pkm/state/compatibility-gateway/owner-live.json")); count++)
          await new Promise(resolve => setTimeout(resolve, 50));
        return reserve();
      }
      const boot = async (drain?: () => Promise<void>) => {
        if (hasPendingOwner(root)) return reserve();
        const entry = pin(path.join(selection.payload.root, "server/dist/compatibility-gateway-service-cli.js"));
        const nonce = randomBytes(32).toString("hex");
        const filename = path.join(selection.cwd, `service-${nonce}.json`);
        const bytes = JSON.stringify({ schema: "pkm.compatibility-gateway-service/v1", configuration: selection.config,
          extensionPath: selection.runtimeExtensionPath, payloadBuild: selection.payload.buildId, nonce,
          runtimePayloads: options.runtimePayloads ?? [],
          initialPayload: selection.initialPayload, artifactDirectory: path.dirname(selection.runtimeExtensionPath),
          verifier: selection.verifier, fence: selection.fence });
        fs.writeFileSync(filename, bytes, { mode: 0o600, flag: "wx" });
        const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
        delete env[MCP_ATTRIBUTION_ENV];
        delete env.PKM_COMPATIBILITY_CUSTODY_GRANT;
        delete env.PKM_COMPATIBILITY_LAUNCH_GRANT;
        delete env.PKM_SHARED_TOKEN;
        let child: Awaited<ReturnType<typeof launchAccountBackendChild>>;
        try {
          child = await launchAccountBackendChild({
            root, subsystem: "compatibility", command: selection.command, args: [entry.path, filename, hash(bytes)],
            cwd: selection.cwd, env, log: path.join(selection.cwd, "service.log"),
          });
        } catch (error) {
          if (!(error instanceof Error) || !error.message.includes("ROOT_SERVICE_ALREADY_ADMITTED")) throw error;
          for (let count = 0; count < 40 && !hasPendingOwner(root); count++)
            await new Promise(resolve => setTimeout(resolve, 50));
          if (!hasPendingOwner(root)) throw error;
          for (let count = 0; count < 40 && !fs.existsSync(path.join(root, ".pkm/state/compatibility-gateway/owner-live.json")); count++)
            await new Promise(resolve => setTimeout(resolve, 50));
          return reserve();
        }
        let requested = false;
        try {
          await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => { child.send?.({ command: "abort", nonce }); reject(new Error("Compatibility service admission timed out; no second owner was started.")); }, 90_000);
            child.once("error", reject);
            child.once("exit", () => { clearTimeout(timeout); reject(new Error("Compatibility service admission failed. No fallback was started.")); });
            child.on("message", async input => {
              if (!input || typeof input !== "object" || !("nonce" in input) || input.nonce !== nonce || !("command" in input)) return;
              if (input.command === "drain") {
                if (requested) return;
                requested = true;
                try {
                  await drain?.(); selection.assertCurrent();
                  child.send?.({ command: "drained", nonce });
                } catch { child.send?.({ command: "refused", nonce }); }
              }
              if (input.command === "ready") { clearTimeout(timeout); resolve(); }
              if (input.command === "failed") {
                clearTimeout(timeout);
                reject(new Error("detail" in input ? String(input.detail) : "Compatibility service admission failed."));
              }
            });
          });
          const custody = await reserve();
          await new Promise<void>((resolve, reject) => child.send({ command: "committed", nonce }, error => error ? reject(error) : resolve()));
          child.disconnect(); child.unref();
          return custody;
        } catch (error) {
          if (child.connected) { child.send?.({ command: "abort", nonce }); child.disconnect(); }
          child.unref();
          if (!hasPendingOwner(root) && error instanceof Error && error.message.includes("ROOT_SERVICE_ALREADY_ADMITTED"))
            for (let count = 0; count < 40 && !hasPendingOwner(root); count++)
              await new Promise(resolve => setTimeout(resolve, 50));
          if (hasPendingOwner(root)) {
            for (let count = 0; count < 40 && !fs.existsSync(path.join(root, ".pkm/state/compatibility-gateway/owner-live.json")); count++)
              await new Promise(resolve => setTimeout(resolve, 50));
            return reserve();
          }
          throw error;
        }
      };
      return options.service ? withPkmServiceNativeAdmission(options.service(), boot) : boot();
    })();
    try { return await preparing; }
    catch (error) {
      admissionError = error; phase = "unavailable";
      preparing = undefined; preparedRoot = undefined;
      throw error;
    }
  }
  function select() {
    options.assertAllowed();
    const root = options.root(), managed = options.managed();
    if (options.live) options.live.assertAdmittedRoot();
    const rootId = identity(fs.lstatSync(root));
    if (fs.realpathSync(root) !== root || fs.realpathSync(managed) !== managed)
      throw new Error("Runtime selection requires canonical reviewed MCP-runtime paths.");
    const original = readManagedMcpManifest(managed);
    if (!original) throw new Error("The reviewed managed MCP-runtime generation is unavailable.");
    fs.mkdirSync(options.storage, { recursive: true, mode: 0o700 });
    const storage = fs.realpathSync(options.storage);
    const storageStat = fs.lstatSync(storage);
    if (!storageStat.isDirectory()) throw new Error(`Compatibility control is not a directory: ${storage}`);
    if (storageStat.uid !== process.getuid?.()) throw new Error(`Compatibility control is not owned by the current account: ${storage}`);
    if ((storageStat.mode & 0o022) !== 0) throw new Error(`Compatibility control is group/other writable: ${storage}`);
    if (inside(root, storage) || inside(storage, root))
      throw new Error(`Compatibility control overlaps the Knowledge Root: ${storage}`);
    const payload = verifyNextPayload(options.extensionPath);
    const node = pin(options.executable ?? process.execPath);
    const supervisor = pin(path.join(options.extensionPath, "resources/next_mcp_subreaper.py"));
    let entry = pin(path.join(payload.root, "server/dist/compatibility-mcp-cli.js"));
    const launcher = pin(path.join(managed, "server.py"));
    const python = options.python();
    const runtimeBuild = hash(JSON.stringify({ payload: payload.buildId, entry, node, supervisor,
      upstream: original.runtimeBuild, architecture: "pkm-runtime-generation/canonical-business-v1", serverName: "pkm" }));
    const generation = `${runtimeBuild.slice(0, 8)}-${runtimeBuild.slice(8, 12)}-5${runtimeBuild.slice(13, 16)}-8${runtimeBuild.slice(17, 20)}-${runtimeBuild.slice(20, 32)}`;
    const control = path.join(storage, `compatibility-${generation}-${randomUUID()}`);
    fs.mkdirSync(control, { mode: 0o700 });
    const configPath = path.join(control, "adapter.json");
    const config = JSON.stringify({
      schema: "pkm.compatibility-mcp/v1", knowledgeRoot: root, managedRoot: control,
      node, supervisor, python,
      legacy: { launcher, generation: original.generation, runtimeBuild: original.runtimeBuild,
        version: original.version, components: original.components, compatibleUpdates: false },
      gateway: { generation, runtimeBuild }, serverName: "pkm", writable: options.writable ?? true,
    });
    const active = JSON.stringify({ schema: MCP_LIFECYCLE_SCHEMA, generation });
    let digest = hash(config);
    fs.writeFileSync(configPath, config, { flag: "wx", mode: 0o600 });
    fs.writeFileSync(path.join(control, "active-generation.json"), active, { flag: "wx", mode: 0o600 });
    const assertCurrent = () => {
      options.assertAllowed();
      options.live?.assertAdmittedRoot();
      const current = readManagedMcpManifest(managed);
      if (options.root() !== root || options.managed() !== managed || identity(fs.lstatSync(root)) !== rootId
        || current?.generation !== original.generation || current.runtimeBuild !== original.runtimeBuild
        || hash(fs.readFileSync(configPath)) !== digest || hash(fs.readFileSync(entry.path)) !== entry.sha256
        || fs.readFileSync(path.join(control, "active-generation.json"), "utf8") !== active)
        throw new Error("Bound MCP runtime changed. No alternate runtime fallback; reload and verify explicitly.");
    };
    assertCurrent();
    let retaining: Promise<void> | undefined;
    const result = {
      command: node.path, args: [entry.path, configPath, digest], cwd: control,
      version: payload.version, generation, runtimeBuild, originalBuild: original.runtimeBuild,
      assertCurrent, payload, config: JSON.parse(config), runtimeExtensionPath: options.extensionPath,
      verifier: pin(path.join(options.extensionPath, "dist/runtime/next-payload-verifier.js")),
      fence: pin(path.join(options.extensionPath, "dist/runtime/linux-root-writer-fence.js")),
      initialPayload: undefined as RuntimePayload | undefined,
      async retainRuntime(): Promise<void> {
        await (retaining ??= (async () => {
          assertCurrent();
          const { retainVerifiedMcpRuntime } = await import("./stable-mcp-launcher");
          const retained = await retainVerifiedMcpRuntime({ root, extensionPath: options.extensionPath });
          const copy = (name: string, source: string) => {
            const filename = path.join(control, name);
            fs.writeFileSync(filename, fs.readFileSync(source), { flag: "wx", mode: 0o600 });
            return pin(filename);
          };
          result.verifier = copy("payload-verifier.cjs", result.verifier.path);
          result.fence = copy("writer-fence.cjs", result.fence.path);
          result.config.supervisor = copy("supervisor.py", supervisor.path);
          entry = pin(path.join(retained.extensionPath, "next-runtime/server/dist/compatibility-mcp-cli.js"));
          result.runtimeExtensionPath = retained.extensionPath;
          result.payload = verifyNextPayload(retained.extensionPath);
          const { backendVersion } = await importPayload(pathToFileURL(
            path.join(result.payload.root, "server/dist/public-identity.js")).href);
          result.initialPayload = { generation, runtimeBuild, extensionPath: retained.extensionPath,
            version: backendVersion, catalogVersion: 1, storageVersion: "original/v1",
            packageSha256: retained.packageSha256, payloadBuild: retained.payloadBuild, payloadVersion: result.payload.version };
          const configuration = JSON.stringify(result.config);
          digest = hash(configuration);
          fs.writeFileSync(configPath, configuration, { mode: 0o600 });
          result.args = [entry.path, configPath, digest];
          assertCurrent();
        })());
      },
    };
    return result;
  }
  function getSelected() {
    if (disposed) throw new Error("Compatibility gateway disposed.");
    selected ??= select();
    selected.assertCurrent();
    return selected;
  }
  async function loadVerifiedRuntime(selection: ReturnType<typeof select>, authorizeVerifiedPayload?: (extensionPath: string) => void,
    verifier: ReturnType<typeof pin> = selection.verifier) {
    await selection.retainRuntime();
    selection.assertCurrent();
    if (verifyNextPayload(selection.runtimeExtensionPath).buildId !== selection.payload.buildId)
      throw new Error("Retained runtime payload changed.");
    authorizeVerifiedPayload?.(selection.runtimeExtensionPath);
    const relay = pin(path.join(selection.payload.root, "server/dist/compatibility-gateway-relay.js"));
    const from = (file: string) => importPayload(pathToFileURL(path.join(selection.payload.root, "server/dist", file)).href);
    const [coordination, { createNativePublicFacade }, { createCompatibilityRuntimePayloadHost }, custody] = await Promise.all([
      from("compatibility-gateway-coordination.js"), from("native-public-mcp.js"), from("compatibility-runtime-generations.js"),
      from("compatibility-gateway-custody.js"),
    ]);
    const assertVerified = () => {
      selection.assertCurrent();
      if (verifyNextPayload(selection.runtimeExtensionPath).buildId !== selection.payload.buildId || pin(relay.path).sha256 !== relay.sha256)
        throw new Error("Bundled compatibility payload changed.");
    };
    const gateway = { generation: selection.generation,
      runtimeBuild: selection.runtimeBuild, managedRoot: selection.cwd, createFacade: createNativePublicFacade, assertVerified,
      runtimePayloadHost: createCompatibilityRuntimePayloadHost(
        verifier, options.runtimePayloads ?? [], {
          artifactDirectory: path.dirname(selection.runtimeExtensionPath), authorizeVerifiedPayload,
        }),
      initialPayload: selection.initialPayload };
    return { coordination, custody, gateway };
  }
  async function startAuthority(selection: ReturnType<typeof select>): Promise<Authority> {
    const runtime = await loadVerifiedRuntime(selection);
    const attribution = (source: "vscode-provider" | "pkm-chat") =>
      JSON.parse(managedMcpAttributionEnv({}, source)[MCP_ATTRIBUTION_ENV]);
    const custody = await prepareCustody();
    return runtime.coordination.startOrJoinCompatibilityGateway(selection.config, runtime.gateway,
    { acquireLegacyFence, async acquireCustody(root: string) {
      if (root !== options.root()) throw new Error("Native admission root changed.");
      return prepareCustody();
    }, workbenchAttribution: attribution("vscode-provider"), chatAttribution: attribution("pkm-chat"),
    assertAllowed: selection.assertCurrent, hasActiveChatWork: options.live!.hasActiveChatWork,
    confirm: options.live!.confirm }, custody, selection.config.legacy);
  }
  function assertLaunchAdmission() {
    if (admissionError) {
      // Revalidate a newly available managed owner on an explicit Start retry.
      // Unknown owners still fail the authenticated custody handshake.
      if (options.live) return;
      if (hasPendingOwner(options.root()))
        throw new Error("Compatibility custody belongs to another window or requires recovery. No fallback was started.");
      throw admissionError;
    }
    if (!options.live && !starting && !preparing && hasPendingOwner(options.root()))
      throw new Error("Compatibility custody belongs to another window or requires recovery. No fallback was started.");
  }
  async function publishCommittedRuntime(authority: Authority) {
    if (!options.publishCommittedRuntime) return;
    try {
      const current = await authority.status();
      if (current.phase !== "accepting" || current.uncertain)
        throw new Error("Runtime publication requires a verified accepting owner.");
      const payload = options.runtimePayloads?.find(candidate =>
        candidate.generation === current.generation && candidate.runtimeBuild === current.runtimeBuild);
      await options.publishCommittedRuntime({ generation: current.generation, runtimeBuild: current.runtimeBuild,
        extensionPath: payload?.extensionPath ?? options.extensionPath });
      publicationError = undefined;
    } catch (error) {
      publicationError = error instanceof Error ? error.message : String(error);
    }
  }
  return {
    assertLaunchAdmission,
    prepareCustody,
    async assertInProcessOwnerAvailable() {
      if (options.live || starting || preparing || disposed)
        throw new Error("An in-process owner requires an unused native owner route.");
      options.assertAllowed();
      const selection = getSelected();
      const custody = await importPayload(pathToFileURL(
        path.join(selection.payload.root, "server/dist/compatibility-gateway-custody.js")).href);
      await custody.assertCompatibilityGatewayStartAvailable(options.root());
      selection.assertCurrent();
      options.assertAllowed();
    },
    async retainRuntimePayload() {
      const selection = getSelected();
      await selection.retainRuntime();
      return { descriptor: selection.initialPayload!, verifier: selection.verifier,
        artifactDirectory: path.dirname(selection.runtimeExtensionPath) };
    },
    async prepareInProcessOwner(host: {
      assertAllowed(): void; hasActiveChatWork?(): boolean;
      observeBusinessWork?<T>(work: () => Promise<T>): Promise<T>;
      onBusinessUncertain?(reason: string): void;
      onOwnerUncertain?(reason: string): void;
      authorizeVerifiedPayload?(extensionPath: string): void;
    }): Promise<InProcessServiceOwner> {
      if (options.live || starting || preparing || disposed) throw new Error("An in-process owner requires an unused native owner route.");
      host.assertAllowed(); options.assertAllowed();
      const selection = getSelected();
      const runtime = await loadVerifiedRuntime(selection, host.authorizeVerifiedPayload,
        pin(require.resolve("../runtime/next-payload-verifier")));
      host.assertAllowed(); selection.assertCurrent();
      const admission = await runtime.coordination.prepareCompatibilityGatewayAdmission(options.root(),
        () => runtime.custody.acquireCompatibilityGatewayCustody(options.root(), acquireLegacyFence));
      if (admission.kind !== "owner") throw new Error("A verified owner already exists; no in-process alternate owner was started.");
      const attribution = { schema: "pkm.mcp.attribution/v1", source: "standalone", scope: "unknown" };
      starting = runtime.coordination.startOrJoinCompatibilityGateway(selection.config, runtime.gateway, {
        ...host, acquireLegacyFence, assertAllowed() { selection.assertCurrent(); host.assertAllowed(); },
        workbenchAttribution: attribution, chatAttribution: attribution,
        async confirm() { throw new Error("A service owner cannot grant interactive runtime selection approval."); },
      }, admission, undefined, { headless: true, lifetime: "owner", onIdle() {} });
      const manager = await starting! as any;
      phase = "selected";
      return { status: () => manager.serviceStatus(), close: () => manager.close(),
        isIdle: () => manager.isIdle(), failClosed: () => manager.failClosed() };
    },
    async observeConnection(): Promise<boolean> {
      if (disposed) throw new Error("Compatibility gateway disposed.");
      options.assertAllowed();
      options.live?.assertAdmittedRoot();
      if (!starting) return false;
      const authority = await starting;
      let status: Awaited<ReturnType<Authority["status"]>>;
      try {
        status = await authority.status();
      } catch (error) {
        if (hasPendingOwner(options.root())) throw error;
        // Only a cleanly released owner may be replaced automatically.
        try { await authority.close(); }
        catch (closeError) {
          if (!options.reportRecoveryError) throw closeError;
          options.reportRecoveryError(closeError);
        }
        for (const publication of publications.values()) publication.revoke();
        publications.clear();
        workbenchRelay = undefined;
        starting = undefined;
        preparing = undefined;
        preparedRoot = undefined;
        admissionError = undefined;
        phase = "pending";
        return false;
      }
      if (status.phase !== "accepting" || status.uncertain)
        throw new Error("PKM service is blocked or has uncertain work; review the existing operation before recovery.");
      return !status.missingRelays.includes("workbench");
    },
    describeLaunch() {
      if (options.live && !workbenchRelay)
        throw new Error("PKM MCP is not connected yet. Start PKM MCP after its verified Host admission completes; no incomplete relay definition was published.");
      const selection = getSelected();
      if (!options.live) return { ...selection, liveRelay: false as const, env: {} as Record<string, string> };
      return { ...selection, liveRelay: true as const,
        runtimeBuild: hash(JSON.stringify(["pkm.compatibility-relay/v1", selection.runtimeBuild, selection.config.legacy.runtimeBuild])),
        args: [path.join(selection.payload.root, "server/dist/compatibility-gateway-relay.js")],
        env: workbenchRelay ? relayEnvironment("workbench", workbenchRelay)
          : {} as Record<string, string> };
    },
    async managedPeerDefinition(): Promise<{ command: string; args: string[] }> {
      if (!options.live) throw new Error("Managed CLI peers require the supported native PKM route.");
      const selection = getSelected();
      if (starting) {
        const status = await (await starting).status();
        if (status.phase !== "accepting" || status.uncertain) throw new Error("The native PKM owner is not verified.");
      }
      return { command: selection.command,
        args: [path.join(selection.payload.root, "server/dist/compatibility-gateway-peer-cli.js"),
          selection.config.knowledgeRoot, selection.config.legacy.generation,
          selection.config.legacy.runtimeBuild, selection.runtimeBuild,
          selection.config.writable ? "--writable" : "--read-only"] };
    },
    async bindBrowserReads() {
      if (!options.live) return undefined;
      if (!starting) throw new Error("Start the existing PKM connection before opening PKM Browser.");
      const selection = getSelected();
      const bound = await (await starting).bindBrowserReads();
      return { ...bound, assertCurrent() { selection.assertCurrent(); bound.assertCurrent(); } };
    },
    async launch(role: "workbench" | "chat" = "workbench") {
      try {
        assertLaunchAdmission();
        await prepareCustody();
        const selection = getSelected();
        if (options.live) {
          const authority = await (starting ??= startAuthority(selection));
          selection.assertCurrent();
          if (selection.initialPayload) {
            try { await authority.registerRuntimePayload(selection.initialPayload); registrationError = undefined; }
            catch (error) { registrationError = error instanceof Error ? error.message : String(error); }
          }
          const { origin, serviceId, token } = authority.relay(role);
          if (options.connectionScope && publications.get(role)?.serviceId !== serviceId) {
            const { publishRelayRendezvous } = await importPayload(
              pathToFileURL(path.join(selection.payload.root, "server/dist/shared-relay-rendezvous.js")).href);
            const publication = publishRelayRendezvous(path.join(options.storage, "mcp-connections"),
              { ...options.connectionScope(), role }, { origin, serviceId, token });
            publications.set(role, { ...publication, serviceId });
          }
          if (role === "workbench") workbenchRelay = { origin, serviceId, token };
          await publishCommittedRuntime(authority);
          phase = "selected";
          return {
            ...selection, ...authority.relayIdentity, liveRelay: true as const,
            args: [path.join(selection.payload.root, "server/dist/compatibility-gateway-relay.js")],
            env: relayEnvironment(role, { origin, serviceId, token }),
          };
        }
        phase = "selected";
        return { ...selection, liveRelay: false as const, env: {} as Record<string, string> };
      } catch (error) {
        phase = "unavailable";
        if (starting) {
          try { await starting; } catch { starting = undefined; }
        }
        throw error;
      }
    },
    async handleSettings(message: any, respond: (message: object) => void) {
      if (!["mcpBackendSwitchRead", "mcpBackendSwitchApply", "mcpBackendSwitchConnect"].includes(message?.command)) return false;
      if (!Number.isSafeInteger(message.requestId) || message.requestId < 1) return true;
      const send = (data: object) => respond({ command: "mcpBackendSwitchResult", data: { requestId: message.requestId, ...data } });
      if (busy) { send({ error: "busy" }); return true; }
      busy = true;
      try {
        if (message.command === "mcpBackendSwitchConnect") {
          options.live?.assertAdmittedRoot();
          if (!options.live?.recoverRelays) throw new Error("Connection recovery is unavailable in this Host. Reload the updated extension.");
          const current = starting ? await (await starting).status() : undefined;
          if (options.live.hasActiveChatWork() || current?.inFlight || current?.uncertain || current?.backgroundActive)
            throw new Error("PKM has active or uncertain work. Review it before reconnecting.");
          const roles: ("workbench" | "chat")[] = current?.missingRelays ?? ["workbench", "chat"];
          if (roles.length) await options.live.recoverRelays([...roles]);
        }
        if (!starting) {
          const startup = options.startupStatus?.();
          send(startup?.pending ? { error: "preparing" }
            : startup?.error ? { error: "loadingFailed", detail: startup.error }
            : admissionError ? { error: "loadingFailed",
            detail: admissionError instanceof Error ? admissionError.message : String(admissionError) }
            : { error: !preparing && hasPendingOwner(options.root()) ? "custodyUnavailable" : "notAdmitted" });
          return true;
        }
        const selection = getSelected();
        const authority = await starting;
        selection.assertCurrent();
        const snapshot = async (observed?: Awaited<ReturnType<Authority["status"]>>) => {
          const status = observed ?? await authority.status();
          return { serviceId: authority.relayIdentity.generation, selectionRevision: status.selectionRevision,
            missingRelays: status.missingRelays, participants: status.members ?? 1,
            active: { version: status.version, phase: status.phase, generation: status.generation, runtimeBuild: status.runtimeBuild,
              backendPid: status.authorityPid ?? process.pid, inFlight: status.inFlight, uncertain: Number(status.uncertain),
              backgroundActive: status.backgroundActive ?? Number(options.live!.hasActiveChatWork()), backgroundUncertain: 0 },
            candidates: [...status.candidates.map(item => ({ ...item, compatible: true, prepared: true })),
              ...(status.availablePayloads ?? []).filter(item =>
                !status.candidates.some(candidate => candidate.generation === item.generation && candidate.runtimeBuild === item.runtimeBuild))
                .map(item => ({ ...item, compatible: true, prepared: false }))],
            ...(publicationError ? { publicationError } : {}),
            ...(registrationError ? { registrationError } : {}),
            ...(status.missingRelays.length ? { error: "relayUnverified" } : {}) };
        };
        const current = await snapshot();
        if (message.command !== "mcpBackendSwitchApply") { send(current); return true; }
        if (current.error) { send(current); return true; }
        if (current.active.backgroundActive) { send({ ...current, error: "backgroundWork" }); return true; }
        const target = current.candidates.find(item => item.generation === message.generation && item.runtimeBuild === message.runtimeBuild);
        if (!target || message.serviceId !== current.serviceId || message.activeGeneration !== current.active.generation
          || message.selectionRevision !== current.selectionRevision) { send({ ...current, error: "selectionChanged" }); return true; }
        try {
          if (!target.prepared) await authority.prepareGeneration(target);
          const result = await authority.approveSwitch(
            { generation: current.active.generation, runtimeBuild: current.active.runtimeBuild,
              selectionRevision: current.selectionRevision }, target,
            async observed => { await send({ progress: true, active: (await snapshot(observed)).active }); });
          if (result.applied) await publishCommittedRuntime(authority);
          send({ ...await snapshot(), outcome: result.applied ? "completed" : "cancelled" });
        } catch { send({ ...await snapshot(), error: "refused" }); }
      } catch (error) {
        send({ error: "loadingFailed", detail: error instanceof Error ? error.message : String(error) });
      }
      finally { busy = false; }
      return true;
    },
    async dispose() {
      disposed = true;
      for (const publication of publications.values()) publication.revoke();
      if (starting) await (await starting).close();
      else if (preparing && !admissionError) await (await preparing).release(true);
    },
    status() {
      let blockedByCustody = false;
      try { blockedByCustody = !starting && (!preparing || Boolean(admissionError)) && hasPendingOwner(options.root()); }
      catch { blockedByCustody = true; }
      if (selected) {
        try { selected.assertCurrent(); }
        catch { phase = "unavailable"; }
      }
      return { phase: blockedByCustody ? "unavailable" as const : phase,
        ...(blockedByCustody ? { reason: "custodyUnavailable" as const } : {}),
        selected: selected ? { generation: selected.generation, runtimeBuild: selected.runtimeBuild,
        version: selected.version, originalBuild: selected.originalBuild } : null,
        compatibleCandidates: [], scope: "native-vscode-pkm-and-pkm-chat" as const,
        storageEngine: "original" as const, storageMigrated: false as const, cutoverAuthorized: false as const };
    },
  };
}
