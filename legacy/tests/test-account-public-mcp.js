"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
const { readAccountPublicMcpReview } = require(path.join(dist, "runtime/account-public-mcp-review"));
const { writeAccountApplicationJson } = require(path.join(dist, "runtime/account-application-state"));
const { accountApplicationCli } = require(path.join(dist, "runtime/account-application-cli"));
const stabilityMs = Number(process.env.PKM_TEST_MCP_STABILITY_MS || 15000);
if (!Number.isSafeInteger(stabilityMs) || stabilityMs < 15000 || stabilityMs > 900000)
  throw new Error("PKM_TEST_MCP_STABILITY_MS must be an integer from 15000 to 900000.");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const identity = directory => {
  const stat = fs.lstatSync(directory, { bigint: true });
  return `${stat.dev}:${stat.ino}`;
};

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-public-mcp-review-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "root"), directory = path.join(base, "application");
  const managedRoot = path.join(root, "mcp-server");
  for (const name of [root, directory, managedRoot]) fs.mkdirSync(name, { mode: 0o700 });
  const program = path.join(base, "bin", "python");
  fs.mkdirSync(path.dirname(program));
  fs.writeFileSync(program, "checksum-only fixture; never executed", { mode: 0o700 });
  const python = { program, realpath: program, sha256: hash(fs.readFileSync(program)),
    environmentDigest: "absent", reviewedAt: new Date().toISOString() };
  const binding = { schema: "pkm.account-application/v1", root, rootIdentity: identity(root),
    sessionId: randomUUID(), workspacePaths: [root], reviewedAt: new Date().toISOString() };
  const review = { schema: "pkm.account-public-mcp/v1", root, rootIdentity: identity(root),
    sessionId: binding.sessionId, reviewedAt: new Date().toISOString(), access: "writable",
    managedRoot, managedRootIdentity: identity(managedRoot), python };
  const filename = path.join(directory, "public-mcp-review.json");
  writeAccountApplicationJson(path.join(directory, "system-runtime.json"), { python });
  return { base, root, directory, managedRoot, program, python, binding, review, filename };
}

test("public MCP review pins Root/session, managed runtime and separately reviewed Python without executing it", t => {
  const f = fixture(t);
  assert.equal(readAccountPublicMcpReview(f.directory, f.binding), undefined);
  writeAccountApplicationJson(f.filename, f.review);
  assert.deepEqual(readAccountPublicMcpReview(f.directory, f.binding), f.review);
  assert.throws(() => readAccountPublicMcpReview(f.directory, { ...f.binding, sessionId: randomUUID() }), /Root\/session/);
  writeAccountApplicationJson(path.join(f.directory, "system-runtime.json"),
    { python: { ...f.python, reviewedAt: "2000-01-01T00:00:00.000Z" } });
  assert.throws(() => readAccountPublicMcpReview(f.directory, f.binding), /separately reviewed current/);
  writeAccountApplicationJson(path.join(f.directory, "system-runtime.json"), { python: f.python });
  fs.writeFileSync(path.join(f.base, "pyvenv.cfg"), "changed = true\n");
  assert.throws(() => readAccountPublicMcpReview(f.directory, f.binding), /exact Python runtime/);
  fs.unlinkSync(path.join(f.base, "pyvenv.cfg"));
  fs.renameSync(f.managedRoot, path.join(f.root, "retired-runtime"));
  fs.mkdirSync(f.managedRoot, { mode: 0o700 });
  assert.throws(() => readAccountPublicMcpReview(f.directory, f.binding), /runtime review changed/);
});

test("public MCP review flags cannot mutate or launch through another account command", async t => {
  const f = fixture(t), before = fs.readdirSync(f.directory);
  for (const argv of [["start", "--review-public-mcp"], ["status", "--mcp-access", "writable"],
    ["configure", "--mcp-runtime-directory", f.managedRoot]])
    await assert.rejects(accountApplicationCli([...argv, "--root", f.root], () => assert.fail("No success output")), /only to public-mcp-review/);
  for (const argv of [["public-mcp-prepare", "--mcp-runtime-directory", f.managedRoot],
    ["public-mcp-prepare", "--review-public-mcp"],
    ["public-mcp-prepare", "--review-public-mcp", "--mcp-runtime-directory", f.managedRoot, "--mcp-access", "writable"]])
    await assert.rejects(accountApplicationCli([...argv, "--root", f.root], () => assert.fail("No success output")),
      /Preparation requires/);
  assert.deepEqual(fs.readdirSync(f.directory), before);
  assert.deepEqual(fs.readdirSync(f.root), ["mcp-server"]);
});

test("public MCP probes are observations but startup and each dispatch require locked admission", async () => {
  const filename = path.join(dist, "runtime/account-public-mcp.js");
  let host, locks = 0, observations = 0, runs = 0, dispatched = 0, denyAdmission = false;
  const directory = "/account-public-mcp-observation-fixture", binding = {
    root: "/account-public-mcp-root", sessionId: randomUUID(),
  };
  const dependencies = {
    "../mcp/stable-mcp-launcher": { retainVerifiedMcpRuntime: async () => ({ extensionPath: "/retained" }) },
    "./account-public-mcp-review": {
      readAccountPublicMcpReview: () => ({ access: "writable", managedRoot: "/managed", python: {} }),
      assertAccountPublicMcpTreeDisabled() {},
    },
    "./account-system-applications": { assertReviewedAccountPython() {} },
    "./managed-writer-session": {
      assertManagedProfileHostObservation() { observations++; },
      assertManagedProfileHostAdmission() {
        locks++;
        if (denyAdmission) throw new Error("Profile changed before locked admission");
      },
    },
    "../mcp/bundled-compatibility-route": { createBundledCompatibilityRoute: () => ({
      async retainRuntimePayload() {},
      async assertInProcessOwnerAvailable() {},
      describeLaunch: () => ({ assertCurrent() {} }),
      async prepareInProcessOwner(value) { host = value; return {}; },
    }) },
  };
  const loaded = { exports: {} };
  require("node:vm").runInThisContext(require("node:module").wrap(fs.readFileSync(filename, "utf8")),
    { filename })(loaded.exports, name => dependencies[name] || require(name), loaded, filename, path.dirname(filename));
  const prepared = await loaded.exports.prepareAccountPublicMcp({
    directory, extensionPath: "/installed", binding,
    assertOwnerCurrent() {}, assertBusinessCurrent() {}, hasActiveWork: () => false,
    authorizeVerifiedRuntime() {},
  });
  await prepared.start({
    sessionId: binding.sessionId, profileId: hash(`account-application:${directory}`),
  }, { async run(kind, work) { assert.equal(kind, "mcp"); runs++; return work(); } });
  assert.equal(locks, 1);
  const before = observations;
  for (let index = 0; index < 24; index++) host.assertAllowed();
  assert.equal(observations - before, 24);
  assert.equal(locks, 1);
  await host.observeBusinessWork(async () => { dispatched++; });
  assert.equal(locks, 2);
  assert.equal(dispatched, 1);
  denyAdmission = true;
  await assert.rejects(host.observeBusinessWork(async () => { dispatched++; }), /before locked admission/);
  assert.equal(locks, 3);
  assert.equal(runs, 1);
  assert.equal(dispatched, 1);
});

test("the genuine account owner serves the canonical full MCP through the frozen external entry", {
  timeout: 240000 + stabilityMs, skip: process.platform !== "linux",
}, async t => {
  const base = fs.mkdtempSync(path.join(__dirname, ".test-account-public-mcp-"));
  const source = path.join(base, "installation"), root = path.join(base, "root"), directory = path.join(base, "application");
  const keys = ["HOME", "PKM_SERVICE_TEST_BACKEND_DIRECTORY", "PKM_SERVICE_TEST_EXTENSION_ROOT"];
  const old = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const local = name => require(path.join(source, "dist/runtime", name));
  let account, client, child, mcp, ownerClosed = false;
  const peers = [];
  const until = async check => {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 25)); }
    throw new Error("Full account MCP fixture did not settle.");
  };
  const closeOwner = async () => {
    if (!child?.connected || ownerClosed) return;
    await until(async () => {
      try { await client.accountApplicationRequest(child, "close"); ownerClosed = true; return true; }
      catch (error) {
        if (/Full public MCP has connected peers/.test(error.message)) return false;
        throw error;
      }
    });
  };
  t.after(async () => {
    try {
      for (const peer of peers.splice(0)) await peer.close();
      await mcp?.close();
      await closeOwner();
    } finally {
      try {
        if (child?.connected) child.disconnect();
        child?.unref();
        if (account) {
          const state = await account.inspectAccountBackend();
          for (const entry of state?.roots || [])
            if (entry.root === root && entry.pid && entry.state !== "stopped") process.kill(entry.pid, "SIGTERM");
          await until(async () => {
            const current = await account.inspectAccountBackend();
            return !current || current.roots.every(entry => entry.state === "stopped");
          });
          await account.inspectAccountBackend(true);
          await until(() => !fs.existsSync(path.join(base, "backend/endpoint.json")));
        }
      } finally {
        for (const key of keys) if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
        fs.rmSync(base, { recursive: true, force: true });
      }
    }
  });
  for (const name of [source, root, directory]) fs.mkdirSync(name, { mode: 0o700 });
  fs.cpSync(dist, path.join(source, "dist"), { recursive: true });
  for (const name of ["resources", "modules", "node_modules"])
    fs.symlinkSync(fs.realpathSync(path.join(path.dirname(dist), name)), path.join(source, name), "dir");
  fs.copyFileSync(path.join(path.dirname(dist), "package.json"), path.join(source, "package.json"));
  require("../../scripts/stage-runtime.cjs").stage(path.join(source, "next-runtime"), {
    production: true, browserWebview: true,
  });
  process.env.HOME = base;
  process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(base, "backend");
  process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = source;
  account = local("account-backend");
  client = local("account-application-client");
  const sessionId = randomUUID();
  local("managed-writer-session").provisionManagedWriterSession(root, sessionId);
  const pin = local("account-application-payload").reviewAccountApplicationPayload(directory, source);
  const binding = { schema: "pkm.account-application/v1", root, rootIdentity: identity(root), sessionId,
    workspacePaths: [root], reviewedAt: new Date().toISOString(), payloadBuild: pin.build };
  writeAccountApplicationJson(path.join(directory, "binding.json"), binding);
  writeAccountApplicationJson(path.join(directory, "configuration.json"), {});
  const program = fs.realpathSync(require("node:child_process").execFileSync("python3",
    ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim());
  const python = { program, realpath: program, sha256: hash(fs.readFileSync(program)), reviewedAt: new Date().toISOString() };
  writeAccountApplicationJson(path.join(directory, "system-runtime.json"), { python });
  const managedRoot = path.join(base, "managed");
  fs.mkdirSync(managedRoot, { mode: 0o700 });
  await assert.rejects(local("account-public-mcp-review").reviewAccountPublicMcp(
    directory, source, "writable", managedRoot), /Prepare a genuine managed MCP generation/);
  const cachedPreparation = require(path.join(pin.sourceRoot, "dist/runtime/account-public-mcp-preparation"));
  const prepared = await cachedPreparation.prepareAccountPublicMcpRuntime(directory, pin.sourceRoot, managedRoot);
  assert.equal(prepared.started, false);
  assert.equal(prepared.publicAccessGranted, false);
  assert.equal(prepared.rootSettingsChanged, false);
  assert.equal(fs.existsSync(path.join(directory, "public-mcp-review.json")), false);
  await local("account-public-mcp-review").reviewAccountPublicMcp(directory, source, "writable", managedRoot);
  const custodyDirectory = path.join(root, ".pkm/state/compatibility-gateway");
  fs.mkdirSync(custodyDirectory, { mode: 0o700 });
  const staleMarker = path.join(custodyDirectory, `original-pending-${randomUUID()}.json`);
  const staleBytes = JSON.stringify({ pid: 1, processStart: "fixture-unresolved" });
  fs.writeFileSync(staleMarker, staleBytes, { mode: 0o600 });
  child = await client.connectAccountApplication(directory, source);
  try {
    await assert.rejects(client.accountApplicationRequest(child, "status"),
      /custody requires explicit recovery|Host exited before acknowledgement/);
  } catch (error) {
    t.diagnostic(fs.readFileSync(path.join(directory, "application.log"), "utf8").slice(-3000));
    throw error;
  }
  if (child.connected) child.disconnect();
  child.unref();
  await until(async () => (await account.inspectAccountBackend())?.roots
    .filter(entry => entry.root === root).every(entry => entry.state === "stopped"));
  assert.equal(fs.readFileSync(staleMarker, "utf8"), staleBytes);
  assert.deepEqual(local("managed-writer-session").discoverManagedProfiles(root, sessionId), []);
  assert.equal(fs.existsSync(path.join(directory, "browser-endpoint.json")), false);
  assert.match(fs.readFileSync(path.join(directory, "application.log"), "utf8"),
    /PKM_ACCOUNT_APPLICATION_START_FAILED public-mcp-preflight UNRESOLVED_MCP_CUSTODY/);
  fs.unlinkSync(staleMarker);
  child = await client.connectAccountApplication(directory, source);
  let status;
  try { status = await client.accountApplicationRequest(child, "status"); }
  catch (error) {
    const log = fs.readFileSync(path.join(directory, "application.log"), "utf8");
    throw new Error(`${error.message}\n${log.slice(-6000)}`, { cause: error });
  }
  assert.deepEqual(status.publicMcp, { configured: true, access: "writable" });
  await client.accountApplicationRequest(child, "knowledge", { operation: "note-upsert", arguments: {
    key: "account-mcp-canonical", content: "FULL_ACCOUNT_MCP", expectedDigest: "absent",
  } });
  const launch = await client.accountApplicationRequest(child, "public-mcp-definition");
  assert.equal(launch.enabled, true);
  assert.equal(launch.version, "pkm.stable-entry/v1");
  assert.deepEqual(launch.args.slice(1), ["--root", root, "--writable"]);
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  mcp = new Client({ name: "account-full-qualification", version: "1.0.0" });
  await mcp.connect(new StdioClientTransport({ command: launch.command, args: launch.args,
    env: { ...process.env, ...launch.env }, stderr: "pipe" }));
  fs.rmSync(source, { recursive: true, force: true });
  const tools = await mcp.listTools();
  const { originalPublicMcpContracts } = await import("../../dist/native-public-original-mcp-contracts.js");
  const { directModuleTools } = await import("../../dist/native-public-mcp-module-tools.js");
  const contracts = originalPublicMcpContracts();
  const admittedIds = new Set(contracts.contracts.map(operation => operation.id));
  const facadeTools = [...contracts.wireDefinitions,
    ...directModuleTools(contracts.contracts, admittedIds, true).map(entry => entry.tool)];
  assert.deepEqual(tools.tools.map(tool => tool.name).sort(),
    [...facadeTools.map(tool => tool.name), "mcp_connection_status"].sort());
  for (const name of ["check_version", "capability_read", "capability_call"])
    assert.deepEqual(tools.tools.find(tool => tool.name === name).inputSchema,
      facadeTools.find(tool => tool.name === name).inputSchema);
  const value = response => {
    assert.notEqual(response.isError, true, JSON.stringify(response));
    return response.structuredContent ?? JSON.parse(
      response.content.filter(entry => entry.type === "text").map(entry => entry.text).join(""));
  };
  const call = (name, args = {}) => mcp.callTool({ name, arguments: args });
  value(await call("check_version"));
  const operations = [];
  let revision;
  for (let offset = 0;;) {
    const page = value(await call("capabilities_list", {
      path: "mcp.tool", offset, limit: 10, ...(revision ? { revision } : {}),
    }));
    revision ??= page.revision;
    assert.equal(page.revision, revision);
    assert.equal(page.total, contracts.contracts.length);
    assert.equal(page.offset, offset);
    assert.ok(page.operations.length > 0 && page.operations.length <= 10);
    operations.push(...page.operations);
    if (page.nextOffset === null) break;
    assert.ok(page.nextOffset > offset);
    offset = page.nextOffset;
  }
  assert.equal(new Set(operations.map(operation => operation.id)).size, operations.length);
  assert.deepEqual(operations.map(operation => operation.id).sort(), [...admittedIds].sort());
  const note = value(await call("capability_read", {
    operation: "mcp.tool.get_note", version: 1, arguments: { slug: "account-mcp-canonical" },
  }));
  assert.match(JSON.stringify(note), /FULL_ACCOUNT_MCP/);
  await assert.rejects(client.accountApplicationRequest(child, "close"), /Full public MCP has connected peers/);
  assert.equal((await client.accountApplicationRequest(child, "status")).admission.state, "accepting");
  const added = value(await call("capability_call", {
    operation: "mcp.tool.add_note", version: 1, arguments: {
      title: "Full MCP native admission", slug: "full-mcp-native-admission", content: "REAL_ACCOUNT_MCP_WRITE",
    },
  }));
  assert.equal(added.ok, true);
  assert.equal(typeof added.slug, "string");
  const reread = value(await call("capability_read", {
    operation: "mcp.tool.get_note", version: 1, arguments: { slug: added.slug },
  }));
  assert.match(JSON.stringify(reread), /REAL_ACCOUNT_MCP_WRITE/);
  const written = await client.accountApplicationRequest(child, "knowledge", {
    operation: "note-get", arguments: { key: added.slug },
  });
  assert.match(written.value.content, /REAL_ACCOUNT_MCP_WRITE/);
  for (let index = 0; index < 2; index++) {
    const peer = new Client({ name: `account-stability-peer-${index}`, version: "1.0.0" });
    peers.push(peer);
    await peer.connect(new StdioClientTransport({ command: launch.command, args: launch.args,
      env: { ...process.env, ...launch.env }, stderr: "pipe" }));
  }
  const connected = [mcp, ...peers], services = new Map(), started = Date.now();
  let samples = 0;
  do {
    for (const peer of connected) {
      const observed = value(await peer.callTool({ name: "mcp_connection_status", arguments: {} }));
      assert.equal(observed.phase, "connected", JSON.stringify(observed));
      assert.equal(observed.reconnects, 0, JSON.stringify(observed));
      assert.equal(observed.uncertainCalls, 0, JSON.stringify(observed));
      assert.deepEqual(observed.uncertainReceipts, []);
      assert.equal(observed.automaticReplay, false);
      if (services.has(peer)) assert.equal(observed.serviceId, services.get(peer));
      else services.set(peer, observed.serviceId);
      const reread = value(await peer.callTool({ name: "capability_read", arguments: {
        operation: "mcp.tool.get_note", version: 1, arguments: { slug: added.slug },
      } }));
      assert.match(JSON.stringify(reread), /REAL_ACCOUNT_MCP_WRITE/);
      samples++;
    }
    if (Date.now() - started < stabilityMs) await new Promise(resolve => setTimeout(resolve, 1000));
  } while (Date.now() - started < stabilityMs);
  console.log("MCP_STABILITY_QUALIFICATION", JSON.stringify({
    durationMs: Date.now() - started, peers: connected.length, samples,
    reconnects: 0, uncertainCalls: 0, automaticReplay: false,
  }));
  for (const peer of peers.splice(0)) await peer.close();
  await mcp.close();
  mcp = undefined;
  await closeOwner();
  await until(async () => (await account.inspectAccountBackend())?.roots
    .filter(entry => entry.root === root).every(entry => entry.state === "stopped" && entry.exitCode === 0));
  const cachedReview = require(path.join(pin.sourceRoot, "dist/runtime/account-public-mcp-review"));
  await cachedReview.reviewAccountPublicMcp(directory, pin.sourceRoot, "read-only", managedRoot);
  ownerClosed = false;
  client = require(path.join(pin.sourceRoot, "dist/runtime/account-application-client"));
  account = require(path.join(pin.sourceRoot, "dist/runtime/account-backend"));
  child = await client.connectAccountApplication(directory, pin.sourceRoot);
  const restarted = await client.accountApplicationRequest(child, "status");
  assert.deepEqual(restarted.publicMcp, { configured: true, access: "read-only" });
  const readOnlyLaunch = await client.accountApplicationRequest(child, "public-mcp-definition", {
    root: "/unreviewed/root", access: "writable", command: "/unreviewed/node",
  });
  assert.equal(readOnlyLaunch.enabled, true);
  assert.equal(readOnlyLaunch.version, launch.version);
  assert.deepEqual(readOnlyLaunch.args.slice(1), ["--root", root, "--read-only"]);
  assert.equal(readOnlyLaunch.command, launch.command);
  mcp = new Client({ name: "account-read-only-qualification", version: "1.0.0" });
  await mcp.connect(new StdioClientTransport({ command: readOnlyLaunch.command, args: readOnlyLaunch.args,
    env: { ...process.env, ...readOnlyLaunch.env }, stderr: "pipe" }));
  const denied = await call("capability_call", {
    operation: "mcp.tool.update_note", version: 1, arguments: { slug: added.slug, content: "MUST_NOT_BE_WRITTEN" },
  });
  assert.equal(denied.isError, true);
  assert.equal((await client.accountApplicationRequest(child, "status")).admission.state, "accepting");
  const preserved = value(await call("capability_read", {
    operation: "mcp.tool.get_note", version: 1, arguments: { slug: added.slug },
  }));
  assert.match(JSON.stringify(preserved), /REAL_ACCOUNT_MCP_WRITE/);
  assert.doesNotMatch(JSON.stringify(preserved), /MUST_NOT_BE_WRITTEN/);
});
