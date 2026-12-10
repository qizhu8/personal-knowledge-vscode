"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { randomUUID } = require("node:crypto");
const ts = require("typescript");
const { test } = require("node:test");

test("Settings reads and managed peer definitions never start or acquire backend custody", async () => {
  const base = fs.mkdtempSync(path.join(__dirname, ".pkm-bundled-discovery-"));
  const root = path.join(base, "knowledge"), managed = path.join(root, "mcp-server");
  const extensionPath = path.join(base, "extension"), payload = path.join(extensionPath, "next-runtime");
  const storage = path.join(base, "control");
  for (const directory of [managed, path.join(extensionPath, "resources"), path.join(extensionPath, "dist/runtime"),
    path.join(payload, "server/dist"), storage])
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const filename of [path.join(managed, "server.py"), path.join(extensionPath, "resources/next_mcp_subreaper.py"),
    path.join(payload, "server/dist/compatibility-mcp-cli.js"),
    path.join(extensionPath, "dist/runtime/next-payload-verifier.js"),
    path.join(extensionPath, "dist/runtime/linux-root-writer-fence.js"),
    path.join(payload, "server/dist/compatibility-gateway-relay.js")]) fs.writeFileSync(filename, "", { mode: 0o600 });
  const original = { generation: randomUUID(), runtimeBuild: "1".repeat(64), version: "2.19.0", components: {} };
  let allowed = 0, backendAttempts = 0, startup = { pending: false };
  const source = fs.readFileSync(path.join(__dirname, "../src/mcp/bundled-compatibility-route.ts"), "utf8");
  assert(source.includes('new Function("url", "return import(url)")'));
  let explicitLaunchAllowed = false, inProcessArguments, payloadHostVerifier;
  let missingRelays = ["chat"], recoveries = 0, chatBusy = false, unavailable = false, uncertain = false, closes = 0;
  const authority = {
    relayIdentity: { generation: randomUUID(), runtimeBuild: "3".repeat(64) },
    relay: role => ({ origin: "http://127.0.0.1:12345", serviceId: randomUUID(),
      token: role === "workbench" ? "verified-workbench-test-grant" : "verified-chat-test-grant" }),
    async status() { if (unavailable) throw new Error("owner unavailable"); return { mode:"original", selectionRevision:randomUUID(), generation:original.generation,
      runtimeBuild:original.runtimeBuild, version:original.version, phase:"accepting", inFlight:0, uncertain,
      missingRelays, members:2, candidates:[] }; },
    async close() { closes++; },
    async serviceStatus() { return { ownerKind: "service", members: 0, inFlight: 0, backgroundActive: 0 }; },
    isIdle() { return true; },
    async failClosed() {},
  };
  const exports = {};
  const forbidden = () => { backendAttempts++; throw Error("Metadata must not start/acquire a backend"); };
  vm.runInNewContext(ts.transpileModule(source.replace('new Function("url", "return import(url)")', "mockImportFactory()")
    .replace('require.resolve("../runtime/next-payload-verifier")',
      JSON.stringify(path.join(extensionPath, "dist/runtime/next-payload-verifier.js"))), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, {
    exports, process, Buffer,
    mockImportFactory: () => async url => {
      if (!explicitLaunchAllowed) return forbidden();
      if (url.endsWith("/compatibility-gateway-coordination.js")) return {
        reserveCompatibilityGatewayPeer: async () => ({ kind: "peer", assertHeld() {}, async release() {} }),
        reserveCurrentCompatibilityGatewayPeer: async () => ({ kind: "peer", assertHeld() {}, async release() {} }),
        prepareCompatibilityGatewayAdmission: async (_root, acquire) => {
          await acquire();
          return { kind: "owner", assertHeld() {}, async release() {} };
        },
        startOrJoinCompatibilityGateway: async (...args) => { inProcessArguments = args; return authority; },
      };
      if (url.endsWith("/native-public-mcp.js")) return { createNativePublicFacade: forbidden };
      if (url.endsWith("/public-identity.js")) return { backendVersion: "3.1.0" };
      if (url.endsWith("/compatibility-runtime-generations.js")) return {
        createCompatibilityRuntimePayloadHost: verifier => { payloadHostVerifier = verifier; return {}; },
      };
      if (url.endsWith("/compatibility-gateway-custody.js")) return {
        async acquireCompatibilityGatewayCustody(root, acquireFence) { acquireFence(root).release(); return {}; },
      };
      throw Error("Unexpected payload import");
    },
    require(name) {
      if (name === "./mcp-lifecycle") return { MCP_LIFECYCLE_SCHEMA: "pkm.mcp.lifecycle/v1", readManagedMcpManifest: () => original };
      if (name === "../runtime/next-payload-verifier") return { verifyNextPayload: () => ({
        root: payload, buildId: "2".repeat(64), version: "0.1.0",
      }) };
      if (name === "../runtime/linux-root-writer-fence") return {
        acquireLinuxRootWriterFence() {
          if (!explicitLaunchAllowed) return forbidden();
          return { assertHeld() {}, release() {} };
        },
        assertLinuxRootStillLegacyWritable() { if (!explicitLaunchAllowed) return forbidden(); },
      };
      if (name === "./stable-mcp-launcher") return {
        async retainVerifiedMcpRuntime() { return { extensionPath, packageSha256: "4".repeat(64), payloadBuild: "2".repeat(64) }; },
      };
      if (name === "./mcp-attribution") return {
        MCP_ATTRIBUTION_ENV: "PKM_MCP_LAUNCH_ATTRIBUTION",
        managedMcpAttributionEnv: (_env, source) => {
          if (!explicitLaunchAllowed) return forbidden();
          return { PKM_MCP_LAUNCH_ATTRIBUTION: JSON.stringify({ source }) };
        },
      };
      if (name === "../runtime/pkm-service") return { withPkmServiceNativeAdmission: forbidden };
      if (name === "../runtime/account-backend") return { launchAccountBackendChild: forbidden };
      return require(name);
    },
  });
  const route = exports.createBundledCompatibilityRoute({
    extensionPath, storage, root: () => root, managed: () => managed, python: () => "/verified/python",
    startupStatus: () => startup,
    assertAllowed() { allowed++; }, live: {
      assertAdmittedRoot() {}, hasActiveChatWork: () => chatBusy, confirm: forbidden,
      async recoverRelays(roles) { assert.deepEqual([...roles], ["chat"]); recoveries++; missingRelays = []; },
    },
  });
  try {
    const responses = [];
    await route.handleSettings({ command: "mcpBackendSwitchRead", requestId: 1 }, response => responses.push(response));
    assert.equal(responses[0].data.error, "notAdmitted");
    assert.equal(allowed, 0, "pre-start Settings reads must not even construct a selection");
    assert.deepEqual(fs.readdirSync(storage), []);
    assert.throws(() => route.describeLaunch(), /no incomplete relay definition was published/);
    const cli = await route.managedPeerDefinition();
    assert.equal(cli.args.at(-1), "--writable");
    assert.equal(cli.args[1], root);
    assert.equal(cli.args[2], original.generation);
    assert.equal(cli.args[3], original.runtimeBuild);
    assert.equal(fs.existsSync(path.join(root, ".pkm")), false, "metadata cannot reserve Original custody");
    await route.handleSettings({ command: "mcpBackendSwitchRead", requestId: 2 }, response => responses.push(response));
    assert.equal(responses[1].data.error, "notAdmitted");
    startup = { pending: true };
    await route.handleSettings({ command: "mcpBackendSwitchRead", requestId: 3 }, response => responses.push(response));
    assert.equal(responses[2].data.error, "preparing");
    startup = { pending: false, error: "runtime preparation failed" };
    await route.handleSettings({ command: "mcpBackendSwitchRead", requestId: 4 }, response => responses.push(response));
    assert.equal(responses[3].data.error, "loadingFailed");
    assert.equal(responses[3].data.detail, "runtime preparation failed");
    assert.equal(route.status().phase, "pending");
    assert.equal(backendAttempts, 0);
    explicitLaunchAllowed = true;
    startup = { pending: false };
    const custodyDirectory = path.join(root, ".pkm/state/compatibility-gateway");
    fs.mkdirSync(custodyDirectory, { recursive: true, mode: 0o700 });
    for (const name of ["owner-pending.json", "owner-live.json"]) fs.writeFileSync(path.join(custodyDirectory, name), "{}");
    await route.launch("chat");
    assert.throws(() => route.describeLaunch(), /no incomplete relay definition was published/,
      "Chat-only startup must not publish its grant as a Workbench launch");
    const launched = await route.launch("workbench");
    const inherited = route.describeLaunch();
    assert.equal(inherited.env.PKM_SHARED_TOKEN, "verified-workbench-test-grant",
      "an agent inheriting the ready native definition needs the verified relay grant");
    assert.deepEqual(inherited.env, launched.env);
    await route.handleSettings({ command:"mcpBackendSwitchRead", requestId:5 }, response => responses.push(response));
    assert.deepEqual([...responses.at(-1).data.missingRelays], ["chat"]);
    assert.equal(responses.at(-1).data.error, "relayUnverified");
    assert.equal(responses.at(-1).data.participants, 2);
    assert.equal(recoveries, 0, "Reading status must never recover or start a connection");
    await route.handleSettings({ command:"mcpBackendSwitchApply", requestId:6 }, response => responses.push(response));
    assert.equal(recoveries, 0, "Switching must not silently recover missing participants");
    chatBusy = true;
    await route.handleSettings({ command:"mcpBackendSwitchConnect", requestId:8 }, response => responses.push(response));
    assert.equal(recoveries, 0, "Even explicit connection recovery must not disturb active Chat work");
    assert.match(responses.at(-1).data.detail, /active or uncertain work/);
    chatBusy = false;
    await route.handleSettings({ command:"mcpBackendSwitchConnect", requestId:7 }, response => responses.push(response));
    assert.equal(recoveries, 1);
    assert.deepEqual([...responses.at(-1).data.missingRelays], []);
    assert.equal(responses.at(-1).data.error, undefined);
    assert.equal(await route.observeConnection(), true);
    missingRelays = ["workbench"];
    assert.equal(await route.observeConnection(), false, "a missing Workbench connection requests the existing native startup path");
    missingRelays = [];
    uncertain = true;
    await assert.rejects(() => route.observeConnection(), /uncertain work/);
    uncertain = false;
    unavailable = true;
    await assert.rejects(() => route.observeConnection(), /owner unavailable/);
    assert.equal(closes, 0, "an owner with retained custody is never replaced automatically");
    fs.unlinkSync(path.join(custodyDirectory, "owner-pending.json"));
    fs.unlinkSync(path.join(custodyDirectory, "owner-live.json"));
    assert.equal(await route.observeConnection(), false, "a clean owner release allows guarded native restart");
    assert.equal(closes, 1);
    assert.throws(() => route.describeLaunch(), /no incomplete relay definition was published/,
      "a retired owner grant must not survive recovery");
    assert.equal(backendAttempts, 0, "enumerating the ready definition must not launch or acquire custody again");
    const readOnlyNative = exports.createBundledCompatibilityRoute({
      extensionPath, storage, writable: false, root: () => root, managed: () => managed,
      python: () => "/verified/python", assertAllowed() {},
      live: { assertAdmittedRoot() {}, hasActiveChatWork: () => false, confirm: forbidden },
    });
    try { assert.equal((await readOnlyNative.managedPeerDefinition()).args.at(-1), "--read-only"); }
    finally { await readOnlyNative.dispose(); }
    const readOnly = exports.createBundledCompatibilityRoute({
      extensionPath, storage, writable: false, root: () => root, managed: () => managed,
      python: () => "/verified/python", assertAllowed() {},
    });
    try {
      assert.equal(readOnly.describeLaunch().config.writable, false);
      let authorized = 0;
      const ownerUncertainty = () => {};
      const owner = await readOnly.prepareInProcessOwner({
        assertAllowed() {}, authorizeVerifiedPayload() { authorized++; },
        onOwnerUncertain: ownerUncertainty,
      });
      assert.equal(authorized, 1, "The private account import capability runs only after payload verification.");
      assert.equal(inProcessArguments[0].writable, false);
      assert.equal(inProcessArguments[3].kind, "owner");
      assert.equal(inProcessArguments[5].headless, true);
      assert.equal(inProcessArguments[5].lifetime, "owner");
      assert.equal(inProcessArguments[2].onOwnerUncertain, ownerUncertainty);
      assert.equal(payloadHostVerifier.path, path.join(extensionPath, "dist/runtime/next-payload-verifier.js"),
        "Same-process ownership must reuse the reviewed native verifier, not authorize a control-directory executable copy.");
      await assert.rejects(inProcessArguments[2].confirm(), /cannot grant interactive/);
      assert.equal((await owner.status()).ownerKind, "service");
      assert.equal(owner.isIdle(), true);
      assert.equal(owner.relay, undefined, "A service owner must not expose fictional UI relay participation.");
      assert.equal(owner.approveSwitch, undefined, "Only genuine native peers can select a generation.");
    } finally { await readOnly.dispose(); }
  } finally {
    await route.dispose();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
