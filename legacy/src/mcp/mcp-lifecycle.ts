import * as fs from "fs";
import * as path from "path";
import { createHash, randomUUID } from "crypto";
import { withCrossProcessLock } from "../runtime/cross-process-lock";
import { normalizeManagedMcpAttribution } from "./mcp-attribution";

export const MCP_LIFECYCLE_SCHEMA = "pkm.mcp.lifecycle/v1";
const runtimeDirectories = ["dist", "resources", "modules/pkm-memory-engine/src"] as const;
export interface ManagedMcpManifest {
  schema: typeof MCP_LIFECYCLE_SCHEMA;
  generation: string;
  managedRoot: string;
  version: string;
  components: Record<string, string>;
  extensionVersion: string;
  runtimeBuild: string;
  node: string;
  enabledFeatureDomains: string[];
  runtimeMaintenance?: string;
  files: Record<string, string>;
  compatibility?: { protocol: string; components: Record<string, string> };
}

async function copyTree(source: string, destination: string): Promise<void> {
  await fs.promises.mkdir(destination, { recursive: true });
  for (const entry of await fs.promises.readdir(source, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error(`Managed MCP runtime cannot contain symlinks: ${entry.name}`);
    if (entry.isDirectory()) {
      if (!["__pycache__", ".git"].includes(entry.name)) await copyTree(path.join(source, entry.name), path.join(destination, entry.name));
    } else if (/\.(js|json|py|template)$/.test(entry.name)) {
      await fs.promises.copyFile(path.join(source, entry.name), path.join(destination, entry.name), fs.constants.COPYFILE_EXCL);
    }
  }
}

async function fileHashes(directory: string, prefix = ""): Promise<Record<string, string>> {
  const hashes: Record<string, string> = {};
  const entries = await fs.promises.readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(hashes, await fileHashes(path.join(directory, entry.name), relative));
    else if (entry.isFile()) hashes[relative] = createHash("sha256").update(await fs.promises.readFile(path.join(directory, entry.name))).digest("hex");
    else throw new Error(`Unsupported managed MCP generation entry: ${relative}`);
  }
  return hashes;
}

function buildDigest(files: Record<string, string>): string {
  const digest = createHash("sha256");
  Object.keys(files).sort().forEach(name => digest.update(name).update("\0").update(files[name]).update("\0"));
  return digest.digest("hex");
}

let bundledBuildCache: { key: string; digest: string } | undefined;
export function bundledMcpBuildIdentity(extensionRoot: string): string {
  const files: string[] = ["package.json"];
  const collect = (directory: string): void => {
    for (const entry of fs.readdirSync(path.join(extensionRoot, directory), { withFileTypes: true })) {
      const relative = `${directory}/${entry.name}`;
      if (entry.isSymbolicLink()) throw new Error(`Managed MCP build cannot contain symlinks: ${relative}`);
      if (entry.isDirectory() && !["__pycache__", ".git"].includes(entry.name)) collect(relative);
      else if (entry.isFile() && /\.(js|json|py|template)$/.test(entry.name)) files.push(relative);
    }
  };
  for (const directory of runtimeDirectories) collect(directory);
  files.sort();
  const key = extensionRoot + "\0" + files.map(name => {
    const stat = fs.statSync(path.join(extensionRoot, name));
    return `${name}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  }).join("\0");
  if (bundledBuildCache?.key === key) return bundledBuildCache.digest;
  const hashes = Object.fromEntries(files.map(name => [
    name, createHash("sha256").update(fs.readFileSync(path.join(extensionRoot, name))).digest("hex"),
  ]));
  const digest = buildDigest(hashes);
  bundledBuildCache = { key, digest };
  return digest;
}

export function readManagedMcpManifest(directory: string): ManagedMcpManifest | undefined {
  try {
    const baseline = JSON.parse(fs.readFileSync(path.join(directory, "active-generation.json"), "utf8"));
    const latestPath = path.join(directory, "latest-generation.json");
    const active = fs.existsSync(latestPath) ? JSON.parse(fs.readFileSync(latestPath, "utf8")) : baseline;
    if (active.schema !== MCP_LIFECYCLE_SCHEMA || baseline.schema !== MCP_LIFECYCLE_SCHEMA
      || !/^[a-f0-9-]{36}$/.test(baseline.generation)
      || baseline.generation !== active.generation && baseline.compatibilityBaseline !== true) return undefined;
    return readManagedMcpGeneration(directory, active.generation);
  } catch { return undefined; }
}

export function readManagedMcpGeneration(directory: string, generation: string): ManagedMcpManifest | undefined {
  try {
    if (!/^[a-f0-9-]{36}$/.test(generation)) return undefined;
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, "generations", generation, "manifest.json"), "utf8"));
    if (manifest.schema !== MCP_LIFECYCLE_SCHEMA || manifest.generation !== generation
      || path.resolve(manifest.managedRoot) !== path.resolve(directory)
      || typeof manifest.version !== "string" || typeof manifest.extensionVersion !== "string"
      || typeof manifest.node !== "string" || !/^[a-f0-9]{64}$/.test(manifest.runtimeBuild)
      || !manifest.components || ["knowledge", "chat", "recipes", "agent_sessions"].some(key => typeof manifest.components[key] !== "string")
      || !Array.isArray(manifest.enabledFeatureDomains)
      || manifest.enabledFeatureDomains.some((domain: unknown) => !["knowledge", "automation", "skillRouter"].includes(String(domain)))
      || !manifest.files || Object.values(manifest.files).some(value => typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))) return undefined;
    if (manifest.compatibility !== undefined && (!manifest.compatibility
      || typeof manifest.compatibility.protocol !== "string"
      || !manifest.compatibility.components || typeof manifest.compatibility.components !== "object"
      || Array.isArray(manifest.compatibility.components)
      || Object.entries(manifest.components).some(([name, version]) =>
        typeof version !== "string" || manifest.compatibility.components[name] !== version.split(".")[0]))) return undefined;
    return manifest;
  } catch { return undefined; }
}

export function managedMcpApiCompatible(previous: ManagedMcpManifest, next: ManagedMcpManifest): boolean {
  const contract = (manifest: ManagedMcpManifest) => manifest.compatibility || {
    protocol: "pkm.mcp.api/1",
    components: Object.fromEntries(Object.entries(manifest.components).map(([name, version]) => [name, version.split(".")[0]])),
  };
  const before = contract(previous), after = contract(next);
  return before.protocol === "pkm.mcp.api/1" && before.protocol === after.protocol
    && Object.keys(before.components).length > 0
    && Object.entries(before.components).every(([name, major]) => /^\d+$/.test(major) && after.components[name] === major)
    && previous.enabledFeatureDomains.every(domain => next.enabledFeatureDomains.includes(domain));
}

/** Publish only a complete generation. The caller holds the cross-window generation lock. */
export async function stageManagedMcpGeneration(
  directory: string, extensionRoot: string,
  versions: { version: string; components: Record<string, string>; runtimeMaintenance?: string },
  generate: (generationDirectory: string) => void | Promise<void>,
): Promise<ManagedMcpManifest> {
  const generation = randomUUID();
  const target = path.join(directory, "generations", generation);
  await fs.promises.mkdir(target, { recursive: true });
  try {
    const runtime = path.join(target, "runtime");
    for (const directory of runtimeDirectories) {
      await copyTree(path.join(extensionRoot, directory), path.join(runtime, directory));
    }
    await fs.promises.copyFile(path.join(extensionRoot, "package.json"), path.join(runtime, "package.json"));
    await generate(target);
    const manifest: ManagedMcpManifest = {
      schema: MCP_LIFECYCLE_SCHEMA, generation, managedRoot: path.resolve(directory), ...versions,
      extensionVersion: JSON.parse(fs.readFileSync(path.join(runtime, "package.json"), "utf8")).version,
      runtimeBuild: buildDigest(await fileHashes(runtime)),
      node: "current-vscode-extension-host",
      enabledFeatureDomains: fs.existsSync(path.join(target, "feature-domains.json"))
        ? JSON.parse(fs.readFileSync(path.join(target, "feature-domains.json"), "utf8")).enabled : [],
      compatibility: {
        protocol: "pkm.mcp.api/1",
        components: Object.fromEntries(Object.entries(versions.components).map(([name, version]) => {
          const match = /^(\d+)\.\d+\.\d+$/.exec(version);
          if (!match) throw new Error(`Invalid MCP component API version: ${name}`);
          return [name, match[1]];
        })),
      },
      files: await fileHashes(target),
    };
    await fs.promises.writeFile(path.join(target, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return manifest;
  } catch (error) {
    await fs.promises.rm(target, { recursive: true, force: true });
    throw error;
  }
}

export function publishManagedMcpGeneration(directory: string, manifest: ManagedMcpManifest): void {
  const baselinePath = path.join(directory, "active-generation.json");
  const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, "utf8")) : undefined;
  const predecessor = baseline && readManagedMcpGeneration(directory, baseline.generation);
  const retainBaseline = predecessor && managedMcpApiCompatible(predecessor, manifest);
  const temporary = path.join(directory, `.active-${randomUUID()}.json`);
  try {
    fs.writeFileSync(temporary, JSON.stringify({ schema:MCP_LIFECYCLE_SCHEMA,
      generation:retainBaseline ? predecessor.generation : manifest.generation,
      ...(retainBaseline ? { compatibilityBaseline:true } : {}) }) + "\n", { flag:"wx", mode:0o600 });
    fs.renameSync(temporary, baselinePath);
    fs.writeFileSync(temporary, JSON.stringify({ schema:MCP_LIFECYCLE_SCHEMA, generation:manifest.generation }) + "\n", { flag:"wx", mode:0o600 });
    fs.renameSync(temporary, path.join(directory, "latest-generation.json"));
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}

export function withManagedMcpGenerationLock<T>(directory: string, operation: () => Promise<T>): Promise<T> {
  fs.mkdirSync(directory, { recursive: true });
  return withCrossProcessLock(path.join(directory, ".generation-lock"), "Managed MCP generation", 2_000, operation);
}

export function managedMcpLifecycleStatus(directory: string, now = Date.now()): {
  configuredGeneration: string; generation: string; connectionState: "unverified"; state: "unverified"; reason: string; action: string; instances: any[];
} {
  const manifest = readManagedMcpManifest(directory);
  const instances: any[] = [];
  const registry = path.join(directory, "instances");
  if (fs.existsSync(registry)) for (const name of fs.readdirSync(registry).filter(name => /^[a-f0-9]{32}\.json$/.test(name))) {
    try {
      const filename = path.join(registry, name);
      const stat = fs.lstatSync(filename);
      if (!stat.isFile() || stat.size > 256_000) continue;
      const record = JSON.parse(fs.readFileSync(filename, "utf8"));
      if (record.schema !== MCP_LIFECYCLE_SCHEMA) continue;
      const attribution = normalizeManagedMcpAttribution(record.attribution);
      const age = now - record.heartbeatAt * 1000;
      const fresh = typeof record.heartbeatAt === "number" && age >= 0 && age < 3_000;
      instances.push({ ...record, attribution, observedState: fresh ? record.phase : "unknown", heartbeatFresh: fresh,
        completionVerified: fresh && ["drained", "retired"].includes(record.phase)
          && record.inFlight === 0 && record.uncertainCalls === 0 && !record.controlError });
    } catch { instances.push({ instanceId: name.slice(0, -5), observedState: "unknown", completionVerified: false }); }
  }
  return {
    configuredGeneration: manifest?.generation || "", generation: manifest?.generation || "",
    connectionState: "unverified", state: "unverified",
    reason: manifest
      ? "Managed runtime prepared; actual client connection not yet verified. Reconnect and complete the same-client version/build/generation/capability handshake."
      : "Managed runtime generation is not prepared. Legacy client drain state is unknown; explicit reconnect/action required.",
    action: "Reconnect the actual client and verify version, schemas, generation and tools. Legacy/uninstrumented or stale instances have unknown drain state; never replay uncertain writes.",
    instances,
  };
}

export function managedMcpLauncher(manifest: ManagedMcpManifest, knowledgeRoot = ""): string {
  return `#!/usr/bin/env python3
"""Stable PKM managed launcher. A running process never reloads its generation."""
SERVER_VERSION = ${JSON.stringify(manifest.version)}
KNOWLEDGE_SCHEMA_VERSION = ${JSON.stringify(manifest.components.knowledge)}
CHAT_SCHEMA_VERSION = ${JSON.stringify(manifest.components.chat)}
RECIPE_SCHEMA_VERSION = ${JSON.stringify(manifest.components.recipes)}
AGENT_SESSION_SCHEMA_VERSION = ${JSON.stringify(manifest.components.agent_sessions)}
KNOWLEDGE_ROOT = ${JSON.stringify(knowledgeRoot)}
import hashlib, json, os, pathlib, re, runpy, shutil, stat, subprocess, sys, uuid
root = pathlib.Path(__file__).resolve().parent
launch_grant = os.environ.pop("PKM_COMPATIBILITY_LAUNCH_GRANT", "")
if sys.platform.startswith("linux") and KNOWLEDGE_ROOT:
    import fcntl
    knowledge = pathlib.Path(KNOWLEDGE_ROOT)
    if not knowledge.is_absolute() or knowledge.resolve(strict=True) != knowledge:
        raise SystemExit("PKM compatibility admission requires a canonical Knowledge Root.")
    root_info = knowledge.lstat()
    if root_info.st_uid != os.getuid() or root_info.st_mode & 0o022:
        raise SystemExit("PKM compatibility admission requires an owner-owned Knowledge Root without group/other writes.")
    custody = knowledge
    for component in (".pkm", "state", "compatibility-gateway"):
        custody = custody / component
        custody.mkdir(mode=0o700, exist_ok=True)
        info = custody.lstat()
        forbidden = 0o077 if component == "compatibility-gateway" else (0o022 if root_info.st_mode & 0o077 else 0)
        if (not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode)
                or info.st_uid != os.getuid() or info.st_mode & forbidden):
            raise SystemExit("PKM compatibility custody directory is unsafe.")
    custody_fd = os.open(custody / "owner.guard", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    info = os.fstat(custody_fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077 or info.st_nlink != 1:
        raise SystemExit("PKM compatibility custody guard is unsafe.")
    marker = custody / "owner-pending.json"
    try:
        fcntl.flock(custody_fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except BlockingIOError:
        info = marker.lstat()
        if (not stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != os.getuid()
                or info.st_mode & 0o077 or info.st_nlink != 1 or info.st_size > 4096):
            raise SystemExit("PKM compatibility owner marker is unsafe.")
        owner = json.loads(marker.read_text(encoding="utf-8"))
        identity = knowledge.stat()
        if (owner.get("schema") != "pkm.compatibility-gateway-custody/v1"
                or owner.get("root") != str(knowledge) or owner.get("device") != str(identity.st_dev)
                or owner.get("inode") != str(identity.st_ino) or not re.fullmatch("[a-f0-9]{64}", launch_grant)
                or hashlib.sha256(launch_grant.encode()).hexdigest() != owner.get("launchGrantSha256")):
            raise SystemExit("PKM Original launcher is inhibited by live compatibility custody. PKM_STABLE_ENTRY_REQUIRED: Use this account's reviewed stable pkm entry, not this direct launcher. Run PKM: Start PKM MCP for native discovery. Existing agent conversations must replace only their pkm configuration through the supported host MCP controls, preserving Root, access scope and tool selection, then verify check_version and a read through their original tools. Stop retrying this launcher. Do not copy private tokens, edit synchronized plugin snapshots, clear owner files, or start a second owner.")
    else:
        if os.path.lexists(marker) or launch_grant:
            raise SystemExit("PKM compatibility custody requires explicit recovery; no Original fallback was started.")
        for pending in custody.glob("original-pending-*.json"):
            info = pending.lstat()
            if (not stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != os.getuid()
                    or info.st_mode & 0o077 or info.st_nlink != 1 or info.st_size > 4096):
                raise SystemExit("PKM Original drain evidence is unsafe; explicit recovery required.")
            record = json.loads(pending.read_text(encoding="utf-8"))
            try:
                running = pathlib.Path("/proc") / str(int(record["pid"])) / "stat"
                current = running.read_text().rsplit(")", 1)[1].split()[19]
            except (FileNotFoundError, KeyError, ValueError):
                raise SystemExit("PKM Original writer has an unknown outcome; explicit recovery required.")
            if current != record.get("processStart"):
                raise SystemExit("PKM Original writer has an unknown outcome; explicit recovery required.")
if (root / "runtime-maintenance.json").exists():
    raise SystemExit("PKM runtime maintenance is action-required; wait for repair to finish before reconnecting.")
baseline = json.loads((root / "active-generation.json").read_text(encoding="utf-8"))
latest = root / "latest-generation.json"
active = json.loads(latest.read_text(encoding="utf-8")) if latest.exists() else baseline
if baseline.get("schema") != "pkm.mcp.lifecycle/v1" or not re.fullmatch(r"[a-f0-9-]{36}", str(baseline.get("generation", ""))):
    raise SystemExit("PKM managed compatibility baseline is invalid.")
if baseline["generation"] != active.get("generation") and baseline.get("compatibilityBaseline") is not True:
    raise SystemExit("PKM managed API transition is incomplete; no tool was invoked.")
generation = active.get("generation", "")
if active.get("schema") != "pkm.mcp.lifecycle/v1" or not re.fullmatch(r"[a-f0-9-]{36}", generation):
    raise SystemExit("Invalid PKM managed generation; repair and reconnect.")
directory = root / "generations" / generation
manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
if manifest.get("runtimeMaintenance") and pathlib.Path(manifest["runtimeMaintenance"]).exists():
    raise SystemExit("Shared PKM Python runtime is under maintenance; reconnect after repair.")
if manifest.get("schema") != active["schema"] or manifest.get("generation") != generation or pathlib.Path(manifest["managedRoot"]).resolve() != root:
    raise SystemExit("PKM managed generation ownership mismatch.")
for name, digest in manifest["files"].items():
    target = directory / name
    if target.is_symlink() or not target.resolve().is_relative_to(directory.resolve()) or hashlib.sha256(target.read_bytes()).hexdigest() != digest:
        raise SystemExit("PKM managed runtime integrity mismatch: " + name)
sys.dont_write_bytecode = True
sys.path.insert(0, str(directory))
if sys.platform.startswith("linux") and KNOWLEDGE_ROOT:
    from root_writer_fence import legacy_writer
    with legacy_writer(KNOWLEDGE_ROOT):
        pending_launch = None
        if not launch_grant:
            pending_launch = custody / ("original-pending-" + str(uuid.uuid4()) + ".json")
            record = {"pid": os.getpid(),
                      "processStart": pathlib.Path("/proc/self/stat").read_text().rsplit(")", 1)[1].split()[19]}
            with os.fdopen(os.open(pending_launch, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), "w") as output:
                json.dump(record, output)
                output.flush()
                os.fsync(output.fileno())
            sync_fd = os.open(custody, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(sync_fd)
            finally:
                os.close(sync_fd)
        state = pathlib.Path(KNOWLEDGE_ROOT) / ".pkm" / "state"
        sessions = (state / "managed-writer-session", state / "managed-writer-session-compatible")
        registration = None
        if "PKM_MANAGED_WRITER_SESSION" in os.environ or any(os.path.lexists(session) for session in sessions):
            helper = directory / "runtime" / "dist" / "runtime" / "managed-writer-session.js"
            if "runtime/dist/runtime/managed-writer-session.js" not in manifest["files"]:
                raise RuntimeError("Managed MCP session helper is not part of this verified generation.")
            node = os.environ.get("PKM_NODE_EXECUTABLE") or shutil.which("node")
            if not node:
                raise RuntimeError("Managed MCP session requires the configured Node runtime.")
            launch_id = os.environ.get("PKM_MANAGED_WRITER_LAUNCH_ID") or str(uuid.uuid4())
            bridge = """const m=require(process.argv[1]),root=process.argv[2],action=process.argv[3];
if(action==="begin") console.log(JSON.stringify(process.env.PKM_MANAGED_WRITER_SESSION === undefined ?
 m.beginUnboundManagedMcpLaunch(root,process.argv[4]) : m.beginManagedWriterOperation(root,"mcp-server",process.argv[4])));
else m.completeManagedWriterOperation(root,JSON.parse(process.argv[4]));"""
            def managed_session(action, value=""):
                result = subprocess.run([node, "-e", bridge, str(helper), KNOWLEDGE_ROOT, action, value],
                                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=30,
                                        env=dict(os.environ, ELECTRON_RUN_AS_NODE="1"))
                if result.returncode:
                    raise RuntimeError("Managed MCP session operation failed: " + result.stderr)
                return result
            registration = json.loads(managed_session("begin", launch_id).stdout)
            os.environ["PKM_MANAGED_WRITER_SESSION"] = registration["sessionId"]
        runtime = runpy.run_path(str(directory / "server.py"), run_name="__main__")
        if registration is not None or pending_launch is not None:
            lifecycle = runtime.get("_MCP_LIFECYCLE")
            status = (lifecycle.quiesce() if callable(getattr(lifecycle, "quiesce", None))
                      else lifecycle.status() if lifecycle else {})
            if (status.get("phase") not in ("drained", "retired") or status.get("acceptingNewCalls") is not False
                    or status.get("inFlight") != 0 or status.get("uncertainCalls") != 0 or status.get("controlError")):
                raise RuntimeError("Managed MCP exit is not a verified drain; its operation remains unknown.")
            if registration is not None:
                managed_session("complete", json.dumps(registration))
            if pending_launch is not None:
                pending_launch.unlink()
                sync_fd = os.open(custody, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                try:
                    os.fsync(sync_fd)
                finally:
                    os.close(sync_fd)
else:
    runpy.run_path(str(directory / "server.py"), run_name="__main__")
`;
}

export interface ManagedMcpHandshake {
  state: "ready" | "reconnect-required" | "incompatible";
  reason: string;
  generation?: string;
}

/** Evidence must come from the actual connected client, never generated source/process discovery. */
export function verifyManagedMcpHandshake(
  expected: ManagedMcpManifest | undefined, version: any, lifecycle: any, tools: readonly string[], discovered: readonly unknown[] = [],
): ManagedMcpHandshake {
  if (!expected || !lifecycle || lifecycle.schema !== MCP_LIFECYCLE_SCHEMA) {
    return { state: "reconnect-required", reason: "This connection has no verified managed lifecycle. Reconnect explicitly; old uninstrumented calls cannot be safely drained." };
  }
  if (version?.version !== expected.version || lifecycle.generation !== expected.generation
    || lifecycle.runtimeBuild !== expected.runtimeBuild
    || lifecycle.phase !== "accepting" || !lifecycle.acceptingNewCalls
    || lifecycle.version !== expected.version
    || Object.entries(expected.components).some(([key, value]) => version.components?.[key] !== value || lifecycle.components?.[key] !== value)) {
    return { state: "incompatible", reason: "Connected runtime/version/schema/generation differs from the active managed runtime. Do not replay uncertain writes." };
  }
  const required = ["check_version", "mcp_lifecycle_status", "mcp_lifecycle_quiesce"];
  const domains = expected.enabledFeatureDomains;
  if (!Array.isArray(version.enabled_feature_domains)
    || [...version.enabled_feature_domains].sort().join(",") !== [...domains].sort().join(",")) {
    return { state: "incompatible", reason: "Connected feature domains differ from the managed generation." };
  }
  if (domains.includes("knowledge")) required.push("add_skill", "update_skill", "delete_skill", "knowledge_file_trash");
  if (domains.includes("automation")) required.push("chat_capabilities", "chat_join", "chat_standby", "chat_post");
  const contracts = discovered.filter((value): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value));
  const revisions = new Set(contracts.map(contract => contract.revision));
  const discoveredLeaf = (name: string) => tools.includes("capabilities_describe") && revisions.size === 1 && contracts.some(contract => {
    const schema = contract.inputSchema, legacy = contract.lifecycle;
    return contract.id === `mcp.tool.${name}` && contract.version === 1
      && typeof contract.revision === "string" && /^[a-f0-9]{64}$/.test(contract.revision)
      && schema && typeof schema === "object" && "type" in schema && schema.type === "object"
      && legacy && typeof legacy === "object" && "legacyAlias" in legacy && legacy.legacyAlias === name;
  });
  if (!Array.isArray(version.capabilities) || !version.capabilities.includes("managed-lifecycle-v1")
    || required.some(name => !tools.includes(name) && (["check_version", "mcp_lifecycle_status", "mcp_lifecycle_quiesce"].includes(name) || !discoveredLeaf(name)))) {
    return { state: "incompatible", reason: "Successor is missing required lifecycle tools or verified Skill/Chat contracts." };
  }
  return { state: "ready", reason: "Actual connected runtime verified; no prior calls were replayed.", generation: expected.generation };
}

export async function handshakeManagedMcpConnection(
  directory: string, invoke: (tool: string, arguments_: Record<string, unknown>) => Promise<any>, tools: readonly string[], timeoutMs = 10_000,
): Promise<ManagedMcpHandshake> {
  const expected = readManagedMcpManifest(directory);
  if (!expected) return verifyManagedMcpHandshake(undefined, undefined, undefined, tools);
  try {
    const [version, lifecycle] = await boundedLifecycleRead(
      Promise.all([invoke("check_version", {}), invoke("mcp_lifecycle_status", {})]), timeoutMs);
    const actual = typeof lifecycle?.generation === "string" ? readManagedMcpGeneration(directory, lifecycle.generation) : undefined;
    const required: string[] = [];
    if (actual?.enabledFeatureDomains.includes("knowledge")) required.push("add_skill", "update_skill", "delete_skill", "knowledge_file_trash");
    if (actual?.enabledFeatureDomains.includes("automation")) required.push("chat_capabilities", "chat_join", "chat_standby", "chat_post");
    const missing = tools.includes("capabilities_describe") ? required.filter(name => !tools.includes(name)) : [];
    const discovered = await boundedLifecycleRead(Promise.all(missing.map(name =>
      invoke("capabilities_describe", { operation:`mcp.tool.${name}` }))), timeoutMs);
    const currentLifecycle = missing.length ? await boundedLifecycleRead(invoke("mcp_lifecycle_status", {}), timeoutMs) : lifecycle;
    const result = verifyManagedMcpHandshake(actual, version, currentLifecycle, tools, discovered);
    if (actual && !managedMcpApiCompatible(actual, expected)) {
      return { state:"incompatible", reason:"The connected MCP API or enabled feature domains are not compatible with the configured runtime." };
    }
    if (readManagedMcpManifest(directory)?.generation !== expected.generation) {
      return { state: "incompatible", reason: "Managed generation changed during successor handshake. Reconnect explicitly; do not replay writes." };
    }
    return result;
  } catch {
    return { state: "reconnect-required", reason: "Actual connected runtime did not complete version/capability lifecycle verification. No prior call was replayed." };
  }
}

export async function boundedLifecycleRead<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Lifecycle observation timed out")), Math.max(1, timeoutMs));
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

export async function waitForManagedMcpDrain(
  invoke: (tool: string, arguments_: Record<string, never>) => Promise<any>, timeoutMs = 30_000, pollMs = 100,
): Promise<{ state: "drained" | "action-required"; reason: string; runtime?: any }> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let runtime: any;
  try {
    do {
      runtime = await boundedLifecycleRead(invoke("mcp_lifecycle_status", {}), deadline - Date.now());
      if (runtime?.schema !== MCP_LIFECYCLE_SCHEMA || typeof runtime.generation !== "string"
        || !runtime.generation || runtime.acceptingNewCalls || !["draining", "drained", "action-required"].includes(runtime.phase)) {
        return { state: "action-required", reason: "Old connection has no verified admission fence. Legacy instances require explicit client reconnect; drain is unknown.", runtime };
      }
      if (runtime.phase === "drained" && runtime.inFlight === 0 && runtime.uncertainCalls === 0) {
        return { state: "drained", reason: "Actual instrumented calls completed; caller may close its owned connection and verify a successor.", runtime };
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise(resolve => setTimeout(resolve, Math.min(Math.max(1, pollMs), remaining)));
    } while (Date.now() < deadline);
  } catch { /* An unavailable transport is unknown, never a drain receipt. */ }
  return { state: "action-required", reason: "Drain observation expired or connection was lost. Review uncertain writes; no call was replayed and no process was terminated.", runtime };
}
