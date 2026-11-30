import { connect, createServer, type Socket } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createNextMcpOwnerBroker } from "./next-mcp-owner-broker";

type Broker = Awaited<ReturnType<typeof createNextMcpOwnerBroker>>;

/** Separate supervised stdio sessions for native discovery and agent clients. */
export async function createMcpClientPool(createClient: () => Promise<Broker>) {
  const name = `pkm-next-${randomBytes(24).toString("hex")}`, token = randomBytes(32).toString("hex");
  const clients = new Set<Broker>(), sockets = new Set<Socket>(), attaching = new Set<Promise<void>>();
  let state: "accepting" | "draining" | "stopped" | "unknown" = "accepting", busy = false;
  const server = createServer(socket => {
    if (state !== "accepting" || sockets.size >= 32) { socket.destroy(); return; }
    sockets.add(socket); socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    socket.setTimeout(5000, () => socket.destroy());
    let handshake = Buffer.alloc(0);
    const accept = (data: Buffer) => {
      handshake = Buffer.concat([handshake, data]);
      const end = handshake.indexOf(10);
      if (end < 0 && handshake.length <= 128) return;
      if (end < 0 || end > 128 || state !== "accepting") { socket.destroy(); return; }
      const offered = handshake.subarray(0, end), expected = Buffer.from(token);
      if (offered.length !== expected.length || !timingSafeEqual(offered, expected)) { socket.destroy(); return; }
      socket.pause(); socket.removeListener("data", accept);
      for (const client of clients) if (client.status().state === "stopped") { clients.delete(client); client.dispose(); }
      if (clients.size + attaching.size >= 32) { socket.destroy(); return; }
      const task = attach(socket, handshake.subarray(end + 1)).catch(error => {
        console.error(`PKM MCP client attachment failed: ${error instanceof Error ? error.message : "unknown failure"}`);
        socket.destroy();
      }).finally(() => attaching.delete(task));
      attaching.add(task);
    };
    socket.on("data", accept);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(`\0${name}`, () => { server.removeListener("error", reject); resolve(); });
  });
  server.on("error", () => { state = "unknown"; server.close(); });
  const closeListener = () => { if (server.listening) server.close(); };
  async function attach(socket: Socket, remainder: Buffer) {
    const broker = await createClient();
    clients.add(broker);
    if (state !== "accepting" || socket.destroyed) {
      await broker.retire(async () => true); return;
    }
    const env = broker.definitionEnvironment(), backend = connect(`\0${env.PKM_NEXT_MCP_BROKER}`);
    backend.on("error", () => socket.destroy());
    let response = Buffer.alloc(0);
    await new Promise<void>((resolve, reject) => {
      const failed = () => { cleanup(); reject(new Error("Owned MCP transport handshake failed.")); };
      const timer = setTimeout(failed, 5000);
      const cleanup = () => {
        clearTimeout(timer); backend.removeListener("data", receive); backend.removeListener("close", failed);
      };
      const receive = (chunk: Buffer) => {
        response = Buffer.concat([response, chunk]);
        const end = response.indexOf(10);
        if (end < 0 && response.length <= 16) return;
        if (end !== 2 || response.subarray(0, end).toString() !== "OK") { failed(); return; }
        cleanup(); backend.pause(); response = response.subarray(end + 1); resolve();
      };
      backend.once("connect", () => backend.write(`${env.PKM_NEXT_MCP_BROKER_TOKEN}\n`));
      backend.on("data", receive); backend.once("close", failed);
      socket.once("close", () => backend.destroy());
    }).catch(async error => {
      backend.destroy();
      if (broker.status().connection === null) await broker.retire(async () => true);
      throw error;
    });
    socket.setTimeout(0);
    backend.once("close", () => socket.end());
    if (socket.destroyed) { backend.destroy(); return; }
    socket.write("OK\n");
    if (response.length) socket.write(response);
    if (remainder.length) backend.write(remainder);
    socket.pipe(backend); backend.pipe(socket);
    backend.resume(); socket.resume();
  }
  const reconcile = () => {
    if ([...clients].some(client => client.status().state === "unknown")) state = "unknown";
  };
  async function retire(approve: (signal: AbortSignal) => Promise<boolean>, timeoutMs = 30000) {
    reconcile();
    if (busy || state !== "accepting") throw new Error("The MCP client pool cannot start another transition.");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error("Invalid pool drain timeout.");
    busy = true;
    try {
      const signal = AbortSignal.timeout(timeoutMs);
      if (!await approve(signal)) return { state: "declined" as const, cutoverAuthorized: false as const };
      if (signal.aborted) throw new Error("MCP pool transition approval expired.");
      state = "draining"; closeListener();
      await Promise.all([...attaching]);
      const outcomes = await Promise.allSettled([...clients].map(async client => {
        if (client.status().state === "stopped") return;
        const result = await client.retire(async () => !signal.aborted, timeoutMs);
        if (result.state !== "drained-and-stopped") throw new Error("An owned MCP client did not confirm drained exit.");
      }));
      if (outcomes.some(result => result.status === "rejected")) {
        state = "unknown";
        throw Object.assign(new Error("MCP client pool shutdown is unconfirmed; no replacement was started."),
          { errors: outcomes.flatMap(result => result.status === "rejected" ? [result.reason] : []) });
      }
      state = "stopped";
      for (const socket of sockets) socket.end();
      return { state: "drained-and-stopped" as const, cutoverAuthorized: false as const };
    } finally { busy = false; }
  }
  return {
    definitionEnvironment(): Record<string, string> {
      reconcile();
      if (state !== "accepting") throw new Error("MCP client pool admission is closed.");
      return { ELECTRON_RUN_AS_NODE: "1", PKM_NEXT_MCP_BROKER: name, PKM_NEXT_MCP_BROKER_TOKEN: token };
    },
    status() {
      reconcile();
      const connections = [...clients].map(client => client.status().connection).filter(connection => connection !== null);
      return { state, connection: connections.find(connection => connection.state === "accepting")
        ?? connections.find(connection => connection.state !== "stopped") ?? null,
        clients: connections.filter(connection => connection.state !== "stopped").length,
        cutoverAuthorized: false as const };
    },
    async checkVersion(signal: AbortSignal) {
      reconcile();
      if (state !== "accepting") throw new Error("MCP client pool admission is closed.");
      const client = [...clients].find(candidate => candidate.status().state === "accepting"
        && candidate.status().connection?.initialized);
      if (!client) throw new Error("No initialized MCP client is available.");
      return client.checkVersion(signal);
    },
    retire,
    dispose() {
      if (state !== "stopped") state = "unknown";
      closeListener();
      for (const client of clients) client.dispose();
      for (const socket of sockets) socket.destroy();
    },
  };
}
