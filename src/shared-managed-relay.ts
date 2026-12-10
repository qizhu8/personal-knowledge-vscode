import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { SharedManagedResponseError, type SharedManagedBinding, type SharedDispatchGeneration } from "./shared-managed-client.js";
import { SharedRelayConnection } from "./shared-relay-connection.js";
import type { RelayScope } from "./shared-relay-rendezvous.js";
import { publicName, backendVersion } from "./public-identity.js";

/** Stable front door: existing MCP sessions survive a manager-owned compatible backend handoff. */
export async function startSharedManagedRelay(binding: SharedManagedBinding, serverName = publicName,
  reconnect?: { filename: string; scope: RelayScope }, afterRelayClose?: () => Promise<void>) {
  const connection = new SharedRelayConnection(binding, reconnect);
  let enrollment;
  try { enrollment = await connection.start(); }
  catch (error) {
    await connection.close().catch(cleanupError => console.error("PKM MCP enrollment cleanup failed:", cleanupError));
    throw error;
  }
  const server = new Server({ name: serverName, version: backendVersion },
    { capabilities: { tools: {} }, ...(serverName === "pkm" && typeof enrollment.instructions === "string"
      ? { instructions: enrollment.instructions } : {}) });
  let ticket: SharedDispatchGeneration | undefined;
  let refreshing: Promise<any> | undefined;
  const refresh = () => refreshing ??= (async () => {
    const catalog = await connection.request("/shared/tools", { enrollAck: true });
    const observed = catalog.dispatchGeneration as SharedDispatchGeneration;
    const { createHash } = await import("node:crypto");
    if (!Array.isArray(catalog.tools) || !observed
      || createHash("sha256").update(JSON.stringify(catalog.tools)).digest("hex") !== observed.catalogSha256)
      throw new Error("Invalid actual shared manager catalog; no ACK or dispatch.");
    const ack = await connection.request("/shared/ack", { dispatchGeneration: observed });
    if (ack.acknowledged !== true || JSON.stringify(ack.dispatchGeneration) !== JSON.stringify(observed))
      throw new Error("Shared manager selection changed before ACK; no dispatch.");
    ticket = observed;
    return catalog;
  })().finally(() => { refreshing = undefined; });
  // ACK comes from actual discovery, never from a remembered boot or failed request.
  try { await refresh(); }
  catch (error) { await connection.close(); throw error; }
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const result = await refresh();
    return { tools: [...result.tools, { name: "mcp_connection_status",
      description: "Report this actual MCP session's connection, reconnection and unknown-effect receipts. No backend call or replay.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false } }] };
  });
  server.setRequestHandler(CallToolRequestSchema, async request => {
    if (request.params.name === "mcp_connection_status") return connection.statusResult();
    try {
      const result = await connection.request("/shared/call", {
        name: request.params.name, arguments: request.params.arguments ?? {}, dispatchGeneration: ticket, enrollAck: true,
      });
      return result.result as CallToolResult;
    } catch (error) {
      if (!(error instanceof SharedManagedResponseError) || error.response.code !== "STALE_GENERATION"
        || error.response.effect !== "not-committed") throw error;
      // Refresh exact schemas for a later explicit call, never resend this failed request.
      let refreshError: string | undefined;
      try { await refresh(); await server.sendToolListChanged(); }
      catch (failure) { refreshError = String(failure); }
      const refusal = { ...error.response, automaticReplay: false, ...(refreshError ? { refreshError } : {}) };
      return { isError: true, content: [{ type: "text", text: JSON.stringify(refusal) }] };
    }
  });
  const end = () => { void server.close().catch(error => console.error("PKM MCP stdio close failed:", error)); };
  server.onclose = () => {
    process.stdin.removeListener("end", end);
    // The participant authority must outlive its relay's departure request.
    void connection.close().then(afterRelayClose).catch(error => {
      console.error("PKM MCP relay close failed:", error);
      process.exitCode = 1;
    });
  };
  try { await server.connect(new StdioServerTransport()); }
  catch (error) {
    await connection.close().catch(cleanupError => console.error("PKM MCP relay startup cleanup failed:", cleanupError));
    throw error;
  }
  process.stdin.once("end", end);
  return Object.assign(server, { connectionStatus: () => connection.snapshot() });
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("/shared-managed-relay.js")) {
  const { PKM_SHARED_ORIGIN: origin, PKM_SHARED_SERVICE_ID: serviceId, PKM_SHARED_TOKEN: token } = process.env;
  delete process.env.PKM_SHARED_TOKEN;
  if (!origin || !serviceId || !token) throw new Error("Explicit shared service enrollment required.");
  await startSharedManagedRelay({ origin, serviceId, token });
}
