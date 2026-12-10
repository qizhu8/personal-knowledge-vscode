import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile, chmod, unlink, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { publishRelayRendezvous, readRelayRendezvous } from "../dist/shared-relay-rendezvous.js";
import { SharedRelayConnection } from "../dist/shared-relay-connection.js";

const hash = value => createHash("sha256").update(value).digest("hex");
const value = result => result.structuredContent ?? JSON.parse(result.content[0].text);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
test("missing relay admission fails with safe recovery instructions and no credential disclosure", () => {
  for (const missing of ["all", "origin", "serviceId", "token"]) {
    const env = { ...process.env, PKM_SHARED_ORIGIN: "http://127.0.0.1:1",
      PKM_SHARED_SERVICE_ID: "synthetic-service", PKM_SHARED_TOKEN: "SYNTHETIC_PRIVATE_RELAY_TOKEN" };
    for (const name of ["PKM_RELAY_RENDEZVOUS", "PKM_RELAY_SCOPE"]) delete env[name];
    for (const [field, variable] of Object.entries({
      origin: "PKM_SHARED_ORIGIN", serviceId: "PKM_SHARED_SERVICE_ID", token: "PKM_SHARED_TOKEN",
    })) if (missing === "all" || missing === field) delete env[variable];
    const result = spawnSync(process.execPath, [resolve("dist/compatibility-gateway-relay.js")], {
      env, encoding: "utf8", timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "", "Startup errors must not corrupt the MCP protocol on stdout.");
    for (const instruction of ["Verified host relay launch required.", "PKM: Start PKM MCP",
      "Developer: Reload Window", "reconnect this MCP server", "start a new agent session",
      "PKM: Register Copilot CLI MCP (User)", "check_version", "stop retrying",
      "Do not invent or copy private tokens, edit lock/owner files, or bypass verification."])
      assert(result.stderr.includes(instruction), `Missing recovery instruction: ${instruction}`);
    assert(!result.stderr.includes("SYNTHETIC_PRIVATE_RELAY_TOKEN"));
  }
});

async function until(observe) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const result = await observe();
    if (result) return result;
    await wait(50);
  }
  assert.fail("Actual relay connection did not reach the required state.");
}
async function fixture(t) {
  const base = await mkdtemp(resolve("tests/.relay-reconnect-"));
  const root = join(base, "root"), directory = join(base, "connections");
  await mkdir(root, { mode: 0o700 }); await mkdir(directory, { mode: 0o700 });
  const identity = await stat(root);
  const scope = { accountId: hash("test-account"), targetId: hash("test-target"), knowledgeRoot: root,
    rootIdentity: `${identity.dev}:${identity.ino}`, slotId: hash("test-window"),
    authorizationId: hash("same-authorized-permissions"), role: "workbench", writable: true };
  const services = [], clients = [];
  t.after(async () => {
    for (const client of clients) await client.close().catch(() => {});
    for (const service of services) await service.close();
    await rm(base, { recursive: true, force: true });
  });
  async function service(label, changedCatalog = false) {
    const serviceId = randomUUID(), token = hash(randomUUID()), sessions = new Set(), calls = [];
    const tools = [{ name: "write", inputSchema: { type: "object" } },
      { name: "read", inputSchema: { type: "object" } }, { name: "mcp_lifecycle_status", inputSchema: { type: "object" } },
      { name: "mcp_lifecycle_quiesce", inputSchema: { type: "object" } }];
    if (changedCatalog) tools.push({ name: "new-unapproved-tool", inputSchema: { type: "object" } });
    const dispatchGeneration = { selectionRevision: randomUUID(), generation: randomUUID(),
      runtimeBuild: hash(label), catalogSha256: hash(JSON.stringify(tools)) };
    const acknowledged = new Set();
    let hold, held, effects = 0, closed = false, enrollmentBusy = false, healthPhase = "accepting", admissionRefusal;
    const enrollments = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      const send = (status, result) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(result)); };
      if (req.headers.authorization !== `Bearer ${token}` || req.headers["x-pkm-service-id"] !== serviceId)
        return send(403, { error: "Unauthorized", effect: "not-committed" });
      if (req.url === "/shared/enroll") {
        enrollments.push(Date.now());
        if (enrollmentBusy) return send(409, { error: "Starting", effect: "not-committed" });
        if (sessions.has(input.clientId)) return send(409, { error: "Already enrolled" });
        sessions.add(input.clientId); return send(200, { instructions: "Test relay", dispatchGeneration });
      }
      if (!sessions.has(input.clientId)) return send(409, { error: "Unknown session" });
      if (req.url === "/shared/leave") {
        sessions.delete(input.clientId); acknowledged.delete(input.clientId); return send(200, {});
      }
      if (req.url === "/shared/tools") return send(200, { tools, dispatchGeneration });
      if (req.url === "/shared/ack") {
        if (!isDeepStrictEqual(input.dispatchGeneration, dispatchGeneration))
          return send(409, { error: "Exact observed generation required.", effect: "not-committed" });
        acknowledged.add(input.clientId);
        return send(200, { acknowledged: true, dispatchGeneration });
      }
      if (req.url !== "/shared/call") return send(404, { error: "Not found", effect: "not-committed" });
      if (!input.name.startsWith("mcp_lifecycle_")
        && (!acknowledged.has(input.clientId) || !isDeepStrictEqual(input.dispatchGeneration, dispatchGeneration)))
        return send(409, { error: "Generation is not acknowledged.", effect: "not-committed" });
      calls.push({ name: input.name, arguments: input.arguments, clientId: input.clientId });
      if (input.arguments?.refuse) return send(403, { error: "Revoked", effect: "not-committed" });
      if (input.arguments?.scopeDenied) return send(409, { error: "Operation outside enrolled scope.", effect: "not-committed" });
      if (input.name === "write") {
        effects++;
        if (input.arguments.loseResponse) { res.socket.destroy(); return; }
      }
      if (input.arguments?.hold) {
        held = true;
        await new Promise(resolve => { hold = resolve; });
      }
      const result = input.name.startsWith("mcp_lifecycle_")
        ? { schema: "pkm.mcp.lifecycle/v1", phase: healthPhase, acceptingNewCalls: healthPhase === "accepting",
          inFlight: 0, uncertainCalls: 0, ...(admissionRefusal ? { admissionRefusal } : {}) }
        : { label, effects };
      if (input.name.startsWith("mcp_lifecycle_")) healthPhase = "accepting";
      send(200, { result: { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result }, dispatchGeneration });
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const binding = { origin: `http://127.0.0.1:${server.address().port}`, serviceId, token };
    const result = { binding, calls, enrollments, set enrollmentBusy(value) { enrollmentBusy = value; },
      set healthPhase(value) { healthPhase = value; },
      set admissionRefusal(value) { admissionRefusal = value; },
      get effects() { return effects; }, get held() { return held; }, release: () => hold?.(),
      async close() { if (!closed) { closed = true; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } } };
    services.push(result); return result;
  }
  async function connect(binding, publication) {
    const client = new Client({ name: "unchanged-user-session", version: "1" });
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [resolve("dist/compatibility-gateway-relay.js")], stderr: "pipe",
      env: { PKM_SHARED_ORIGIN: binding.origin, PKM_SHARED_SERVICE_ID: binding.serviceId, PKM_SHARED_TOKEN: binding.token,
        PKM_RELAY_RENDEZVOUS: publication.filename, PKM_RELAY_SCOPE: JSON.stringify(scope) } });
    let diagnostic = "";
    transport.stderr?.on("data", bytes => { diagnostic = (diagnostic + bytes).slice(-6000); });
    clients.push(client);
    try { await client.connect(transport); }
    catch (error) { throw new Error(`${error.message}\n${diagnostic}`, { cause: error }); }
    return { client, transport, status: async () => value(await client.callTool({ name: "mcp_connection_status", arguments: {} })) };
  }
  return { base, root, directory, scope, service, connect, retain: connection => clients.push(connection) };
}

test("unchanged real stdio MCP session reconnects to a new authenticated service without a business replay", async t => {
  const f = await fixture(t), first = await f.service("first");
  const publication = publishRelayRendezvous(f.directory, f.scope, first.binding);
  const { client, transport, status } = await f.connect(first.binding, publication);
  const pid = transport.pid;
  assert((await client.listTools()).tools.some(tool => tool.name === "mcp_connection_status"));
  assert.equal(value(await client.callTool({ name: "write", arguments: { payload: "private-original" } })).effects, 1);
  await first.close();
  await until(async () => (await status()).phase === "disconnected");
  const second = await f.service("second");
  publishRelayRendezvous(f.directory, f.scope, second.binding);
  const health = await until(async () => { const s = await status(); return s.phase === "connected" && s.reconnects === 1 && s; });
  assert.equal(transport.pid, pid);
  assert.equal(health.serviceId, second.binding.serviceId);
  assert.equal(health.uncertainCalls, 0);
  assert.equal(health.automaticReplay, false);
  assert.equal(value(await client.callTool({ name: "read", arguments: {} })).label, "second");
  assert.equal(first.effects, 1); assert.equal(second.effects, 0);
  assert.equal(readRelayRendezvous(publication.filename, f.scope).binding.serviceId, second.binding.serviceId);
  publication.revoke();
  assert.equal(readRelayRendezvous(publication.filename, f.scope).binding.serviceId, second.binding.serviceId,
    "Old host disposal must not revoke its successor.");
  const log = await readFile(health.diagnostics, "utf8");
  assert(log.includes("connection.reconnected")); assert(log.includes("request.started"));
  assert(!log.includes(first.binding.token)); assert(!log.includes("private-original"));
});

test("six recovered outages on the same publication each receive a fresh bounded retry budget", async t => {
  const f = await fixture(t), service = await f.service("same-publication");
  const publication = publishRelayRendezvous(f.directory, f.scope, service.binding);
  const connection = new SharedRelayConnection(service.binding, { filename:publication.filename, scope:f.scope }, 50);
  await connection.start(); f.retain(connection);
  for (let cycle = 1; cycle <= 6; cycle++) {
    service.healthPhase = "draining";
    await until(() => connection.snapshot().phase === "connected" && connection.snapshot().reconnects === cycle);
    assert.equal(connection.snapshot().uncertainCalls, 0);
    assert.equal(connection.snapshot().automaticReplay, false);
  }
  assert.equal(service.enrollments.length, 7);
  assert.equal(service.effects, 0);
});

test("verified temporary participant freshness refusal does not discard or re-enroll the live relay", async t => {
  const f = await fixture(t), service = await f.service("freshness-pending");
  const publication = publishRelayRendezvous(f.directory, f.scope, service.binding);
  const connection = new SharedRelayConnection(service.binding, { filename: publication.filename, scope: f.scope }, 50);
  await connection.start(); f.retain(connection);
  service.admissionRefusal = { code: "STALE_PARTICIPANT", effect: "not-committed", retryable: true };
  service.healthPhase = "action-required";
  await until(() => connection.snapshot().service.phase === "action-required");
  assert.equal(connection.snapshot().phase, "connected");
  assert.equal(connection.snapshot().reconnects, 0);
  assert.equal(service.enrollments.length, 1);
  await until(() => connection.snapshot().service.phase === "accepting");
  assert.equal(connection.snapshot().uncertainCalls, 0);
  assert.equal(service.effects, 0);
  service.admissionRefusal = { code: "STALE_PARTICIPANT", effect: "not-committed", retryable: false };
  service.healthPhase = "action-required";
  await until(() => connection.snapshot().reconnects === 1);
});
test("an explicit non-committed business refusal preserves the actual MCP session for subsequent authorized work", async t => {
  const f = await fixture(t), service = await f.service("same-service");
  const publication = publishRelayRendezvous(f.directory, f.scope, service.binding);
  const { client, transport, status } = await f.connect(service.binding, publication);
  const pid = transport.pid;
  await assert.rejects(client.callTool({ name: "write", arguments: { scopeDenied: true } }), /outside enrolled scope/);
  const observed = await status();
  assert.equal(observed.phase, "connected");
  assert.equal(observed.uncertainCalls, 0);
  assert.equal(observed.reconnects, 0);
  assert.equal(service.effects, 0);
  assert.equal(value(await client.callTool({ name: "write", arguments: {} })).effects, 1);
  assert.equal(transport.pid, pid);
  assert.equal(service.enrollments.length, 1);
});

test("explicit generation ACK cannot substitute a cached ticket for the actually submitted ticket", async t => {
  const f = await fixture(t), service = await f.service("exact-ack");
  const connection = new SharedRelayConnection(service.binding);
  await connection.start(); f.retain(connection);
  const observed = connection.snapshot().dispatchGeneration;
  await assert.rejects(connection.request("/shared/ack", {
    dispatchGeneration: { ...observed, selectionRevision: randomUUID() },
  }), /Exact observed generation required/);
  assert.equal(connection.snapshot().phase, "connected");
  assert.equal(connection.snapshot().uncertainCalls, 0);
  assert.equal(service.effects, 0);
  const ack = await connection.request("/shared/ack", { dispatchGeneration: observed });
  assert.equal(ack.acknowledged, true);
});

test("lost effect response produces a durable uncertain receipt, never replays and survives a new relay process", async t => {
  const f = await fixture(t), first = await f.service("first");
  const p = publishRelayRendezvous(f.directory, f.scope, first.binding);
  const { client, status } = await f.connect(first.binding, p);
  await assert.rejects(client.callTool({ name: "write", arguments: { loseResponse: true, payload: "secret-evidence" } }),
    /outcome unknown.*No replay/);
  assert.equal(first.effects, 1);
  assert.equal((await status()).uncertainCalls, 1);
  const second = await f.service("second");
  publishRelayRendezvous(f.directory, f.scope, second.binding);
  const health = await until(async () => { const s = await status(); return s.phase === "connected" && s.serviceId === second.binding.serviceId && s; });
  assert.equal(health.uncertainCalls, 1); assert.equal(second.effects, 0);
  const receipts = (await readdir(join(f.directory, "diagnostics", p.filename.split("/").at(-1).slice(0, -5))))
    .filter(name => name.startsWith("uncertain-"));
  assert.equal(receipts.length, 1);
  assert(!JSON.stringify(health.uncertainReceipts).includes("secret-evidence"));
  await client.close();
  const resumed = await f.connect(second.binding, p);
  assert.equal((await resumed.status()).uncertainCalls, 1);
  assert.equal(second.effects, 0);
});

test("role, authority, root, protocol, private modes and symlinks fail closed before new enrollment", async t => {
  const f = await fixture(t), first = await f.service("first");
  const p = publishRelayRendezvous(f.directory, f.scope, first.binding);
  const connection = new SharedRelayConnection(first.binding, { filename: p.filename, scope: f.scope }, 50);
  await connection.start(); f.retain(connection);
  const original = await readFile(p.filename, "utf8");
  for (const change of [v => { v.scope.role = "chat"; }, v => { v.scope.authorizationId = hash("widened"); },
    v => { v.scope.rootIdentity = "0:0"; }, v => { v.protocol = "incompatible"; }]) {
    const v = JSON.parse(original); change(v); await writeFile(p.filename, JSON.stringify(v));
    await until(() => connection.snapshot().phase === "blocked");
    await assert.rejects(connection.request("/shared/call", { name: "write", arguments: {} }), /connection blocked/);
    assert.equal(first.effects, 0); await writeFile(p.filename, original);
    await until(() => connection.snapshot().phase === "connected");
  }
  await chmod(p.filename, 0o660);
  await until(() => connection.snapshot().phase === "blocked");
  await chmod(p.filename, 0o600); await until(() => connection.snapshot().phase === "connected");
  const alias = join(f.base, "aliased-record.json");
  await writeFile(alias, original, { mode: 0o600 }); await unlink(p.filename); await symlink(alias, p.filename);
  await until(() => connection.snapshot().phase === "blocked");
  assert.equal(first.effects, 0);
});

test("active requests remain on their original service and explicit quiescence never reconnects", async t => {
  const f = await fixture(t), first = await f.service("first"), second = await f.service("second");
  const p = publishRelayRendezvous(f.directory, f.scope, first.binding);
  const connection = new SharedRelayConnection(first.binding, { filename: p.filename, scope: f.scope }, 50);
  await connection.start(); f.retain(connection);
  const active = connection.request("/shared/call", { name: "read", arguments: { hold: true } });
  await until(() => first.held);
  publishRelayRendezvous(f.directory, f.scope, second.binding);
  await wait(150);
  assert.equal(connection.snapshot().serviceId, first.binding.serviceId);
  first.release();
  assert.equal((await active).result.structuredContent.label, "first");
  await until(() => connection.snapshot().serviceId === second.binding.serviceId);
  await connection.request("/shared/call", { name: "mcp_lifecycle_quiesce", arguments: {} });
  publishRelayRendezvous(f.directory, f.scope, first.binding);
  await wait(150);
  assert.equal(connection.snapshot().serviceId, second.binding.serviceId);
  assert.equal(connection.snapshot().quiesced, true);
  await assert.rejects(connection.request("/shared/call", { name: "write", arguments: {} }), /quiesced/);
  assert.equal(first.effects + second.effects, 0);
});

test("a changed tool catalog cannot be adopted by an existing MCP session", async t => {
  const f = await fixture(t), first = await f.service("first"), changed = await f.service("changed", true);
  const p = publishRelayRendezvous(f.directory, f.scope, first.binding);
  const connection = new SharedRelayConnection(first.binding, { filename: p.filename, scope: f.scope }, 50);
  await connection.start(); f.retain(connection);
  publishRelayRendezvous(f.directory, f.scope, changed.binding);
  await until(() => connection.snapshot().error.includes("catalog changed"));
  await assert.rejects(connection.request("/shared/call", { name: "write", arguments: {} }), /connection blocked/);
  assert.equal(connection.snapshot().serviceId, first.binding.serviceId);
  assert.equal(changed.effects, 0);
  await wait(200);
  assert.equal(changed.enrollments.length, 1, "An incompatible catalog must not produce a re-enrollment loop.");
});

test("known credential refusal blocks reconnection without inventing an uncertain write", async t => {
  const f = await fixture(t), first = await f.service("first");
  const p = publishRelayRendezvous(f.directory, f.scope, first.binding);
  const connection = new SharedRelayConnection(first.binding, { filename: p.filename, scope: f.scope }, 50);
  await connection.start(); f.retain(connection);
  await assert.rejects(connection.request("/shared/call", { name: "write", arguments: { refuse: true } }), /Revoked/);
  await wait(200);
  assert.equal(connection.snapshot().phase, "blocked");
  assert.equal(connection.snapshot().uncertainCalls, 0);
  assert.equal(first.enrollments.length, 1);
  assert.equal(first.effects, 0);
});

test("busy successor gets exactly five exponentially spaced enrollment attempts, then explicit blocked status",
  { timeout: 60000 }, async t => {
    const f = await fixture(t), first = await f.service("first"), busy = await f.service("busy");
    const p = publishRelayRendezvous(f.directory, f.scope, first.binding);
    const connection = new SharedRelayConnection(first.binding, { filename: p.filename, scope: f.scope }, 50);
    await connection.start(); f.retain(connection);
    busy.enrollmentBusy = true;
    publishRelayRendezvous(f.directory, f.scope, busy.binding);
    const deadline = Date.now() + 45000;
    while (connection.snapshot().phase !== "blocked" && Date.now() < deadline) await wait(100);
    assert.equal(connection.snapshot().phase, "blocked");
    assert.equal(busy.enrollments.length, 5);
    for (let index = 1; index < 5; index++)
      assert(busy.enrollments[index] - busy.enrollments[index - 1] >= 1000 * 2 ** index,
        "Attempts must follow actual exponential backoff, not tight polling.");
    await wait(200); assert.equal(busy.enrollments.length, 5);
    assert.equal(busy.effects, 0);
  });
