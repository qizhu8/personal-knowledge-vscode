import { createHash, randomUUID } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { lstatSync, realpathSync } from "node:fs";
import { inspectCurrentCompatibilityGatewayOwner, joinCurrentCompatibilityGatewayPeer } from "./compatibility-gateway-coordination.js";
import { startSharedManagedRelay } from "./shared-managed-relay.js";
import { publishRelayRendezvous, type RelayScope } from "./shared-relay-rendezvous.js";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Persistent full MCP transport. Discovery joins an authenticated owner; it never creates business custody. */
export async function runRuntimeMcpCli(argv: string[]): Promise<void> {
  if (process.platform !== "linux") throw new Error("Stable runtime MCP admission is currently qualified on Linux only.");
  if (argv.length !== 3 || argv[0] !== "--root" || !["--read-only", "--writable"].includes(argv[2]))
    throw new Error("Usage: pkm-mcp --root CANONICAL_ROOT --read-only|--writable");
  const root = argv[1], writable = argv[2] === "--writable";
  if (realpathSync(root) !== root) throw new Error("A canonical Knowledge Root is required.");
  const rootStat = lstatSync(root);
  const scope: RelayScope = {
    accountId: hash([process.getuid?.(), userInfo().username, homedir()]),
    targetId: hash(root), knowledgeRoot: root, rootIdentity: `${rootStat.dev}:${rootStat.ino}`,
    slotId: hash([process.pid, randomUUID()]),
    authorizationId: hash(["pkm.runtime-mcp/v1", root, writable]), role: "workbench", writable,
  };
  const host = {
    relayRoles: ["workbench"] as const, externalPeer: { writable },
    workbenchAttribution: { schema: "pkm.mcp.attribution/v1", source: "standalone", scope: "unknown" },
    chatAttribution: { schema: "pkm.mcp.attribution/v1", source: "standalone", scope: "unknown" },
    acquireLegacyFence(): never { throw new Error("The stable MCP entry cannot acquire business custody."); },
    async confirm() { return false; },
  };
  const inspectOwner = () => {
    try { return inspectCurrentCompatibilityGatewayOwner(root); }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        throw new Error("No current PKM MCP owner is available. Start PKM MCP from its authorized owner; this transport cannot create business custody.",
          { cause: error });
      throw error;
    }
  };
  const owner = inspectOwner();
  const first = await joinCurrentCompatibilityGatewayPeer(root, host);
  try {
    if (inspectOwner().serviceId !== owner.serviceId)
      throw new Error("Runtime owner changed during initial peer admission; no business call was made.");
  } catch (error) {
    try { await first.close(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "Initial MCP owner verification and participant cleanup failed."); }
    throw error;
  }
  type Peer = typeof first;
  const directory = join(homedir(), ".pkm-platform/mcp-entrypoints",
    createHash("sha256").update(root).digest("hex"), "connections");
  let publication: ReturnType<typeof publishRelayRendezvous>;
  let firstRelay: ReturnType<Peer["relay"]>;
  try {
    firstRelay = first.relay("workbench");
    publication = publishRelayRendezvous(directory, scope, firstRelay);
  }
  catch (error) {
    try { await first.close(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Stable MCP startup and participant cleanup failed."); }
    throw error;
  }
  let active = { peer: first, ownerId: owner.serviceId, relayId: firstRelay.serviceId };
  const retired: { peer: Peer; attempted: boolean }[] = [];
  let closed = false, polling: Promise<void> | undefined, timer: NodeJS.Timeout | undefined;
  let candidateOwner: string | undefined, attempts = 0, nextAttemptAt = 0;
  let lastError = "";
  const report = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (message !== lastError) console.error("PKM runtime owner reconnect:", message);
    lastError = message;
  };
  const closePeers = async () => {
    closed = true;
    clearInterval(timer);
    await polling;
    const errors: unknown[] = [];
    try { publication.revoke(); } catch (error) { errors.push(error); }
    const results = await Promise.allSettled([active.peer, ...retired.map(entry => entry.peer)].map(peer => peer.close()));
    errors.push(...results.flatMap(result => result.status === "rejected" ? [result.reason] : []));
    if (errors.length) throw new AggregateError(errors, "MCP participants have unconfirmed departure; retained owner receipts require review.");
  };
  let server: Awaited<ReturnType<typeof startSharedManagedRelay>>;
  try {
    server = await startSharedManagedRelay(firstRelay, "pkm",
      { filename: publication.filename, scope }, closePeers);
  } catch (error) {
    try { await closePeers(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Stable MCP relay and cleanup failed."); }
    throw error;
  }
  const check = async () => {
    const status = server.connectionStatus();
    if (closed || status.quiesced || status.phase === "closed" || status.inFlight) return;
    if (status.phase === "connected" && status.serviceId === active.relayId) {
      for (const entry of retired) {
        if (entry.attempted) continue;
        entry.attempted = true;
        try { await entry.peer.close(); } catch (error) { report(error); }
      }
    }
    const current = inspectOwner();
    if (current.serviceId === active.ownerId) return;
    if (candidateOwner !== current.serviceId) {
      candidateOwner = current.serviceId; attempts = 0; nextAttemptAt = 0;
    }
    if (attempts >= 5 || Date.now() < nextAttemptAt) return;
    attempts++;
    nextAttemptAt = Date.now() + 1000 * 2 ** attempts;
    const peer = await joinCurrentCompatibilityGatewayPeer(root, host);
    try {
      if (closed || inspectOwner().serviceId !== current.serviceId)
        throw new Error("Runtime owner changed during peer admission; no publication or business call was made.");
      const binding = peer.relay("workbench");
      const successor = publishRelayRendezvous(directory, scope, binding);
      retired.push({ peer: active.peer, attempted: false });
      active = { peer, ownerId: current.serviceId, relayId: binding.serviceId };
      publication = successor;
      lastError = "";
    } catch (error) {
      try { await peer.close(); } catch (cleanup) { throw new AggregateError([error, cleanup], "Runtime peer publication and cleanup failed."); }
      throw error;
    }
  };
  timer = setInterval(() => {
    polling ??= check().catch(report).finally(() => { polling = undefined; });
  }, 2000);
  timer.unref();
  const stop = () => { void server.close().catch(error => { report(error); process.exitCode = 1; }); };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  server.onclose = ((original => () => {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    original?.();
  })(server.onclose));
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/runtime-mcp-cli.js"))
  await runRuntimeMcpCli(process.argv.slice(2));
