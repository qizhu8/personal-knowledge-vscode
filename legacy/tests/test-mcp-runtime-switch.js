"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");

if (process.argv[2] === "--mcp-fixture") {
  const [root, version, runtimeBuild] = process.argv.slice(3);
  const readline = require("node:readline");
  const instanceId = randomUUID().replaceAll("-", ""), generation = randomUUID();
  let accepting = true, active = 0;
  const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  const wrap = value => ({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value });
  const status = () => ({ schema: "pkm.mcp.lifecycle/v1", generation, instanceId, runtimeBuild,
    phase: accepting ? "accepting" : active ? "draining" : "drained", acceptingNewCalls: accepting,
    inFlight: active, uncertainCalls: 0, controlError: "" });
  readline.createInterface({ input: process.stdin }).on("line", line => {
    const request = JSON.parse(line);
    if (request.id === undefined) return;
    if (request.method === "initialize") return reply(request.id, {
      protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fixture", version },
    });
    if (request.method === "tools/list") return reply(request.id, {
      tools: ["check_version", "mcp_lifecycle_status", "mcp_lifecycle_quiesce", "note_write"].map(name => ({
        name, description: `Synthetic ${name} for isolated transport verification.`, inputSchema: { type: "object" },
      })),
    });
    const name = request.params?.name;
    if (name === "check_version") return reply(request.id, wrap({ name: "pkm", version, runtime: status() }));
    if (name === "mcp_lifecycle_quiesce") { accepting = false; return reply(request.id, wrap(status())); }
    if (name === "mcp_lifecycle_status") return reply(request.id, wrap(status()));
    if (name === "note_write" && accepting) {
      active++;
      fs.writeFileSync(path.join(root, "write-entered"), version);
      return setTimeout(() => {
        fs.appendFileSync(path.join(root, "committed"), version + "\n");
        active--;
        reply(request.id, wrap({ written: true }));
      }, request.params.arguments.delay || 0);
    }
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "closed" } }) + "\n");
  });
} else {
  const { test } = require("node:test");
  const assert = require("node:assert/strict");
  const { execFileSync } = require("node:child_process");
  const esbuild = require("esbuild");
  const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
  const hash = data => createHash("sha256").update(data).digest("hex");
  const pin = filename => ({ path: fs.realpathSync(filename), sha256: hash(fs.readFileSync(filename)) });
  const repo = path.resolve(__dirname, "..");
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(fn) {
    for (let i = 0; i < 400; i++) { if (fn()) return; await pause(10); }
    throw new Error("Fixture timeout.");
  }
  async function fixture(t, options = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-hot-switch-"));
    const root = path.join(directory, "root"), extensionPath = path.join(directory, "extension");
    const commands = new Map(), state = new Map(), clients = [], answers = [];
    let startAttempts = 0;
    fs.mkdirSync(root, { mode: 0o700 });
    fs.mkdirSync(path.join(extensionPath, "resources"), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(extensionPath, "dist/runtime"), { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(repo, "resources/next_mcp_subreaper.py"), path.join(extensionPath, "resources/next_mcp_subreaper.py"));
    esbuild.buildSync({ entryPoints: [path.join(repo, "src/runtime/next-mcp-stdio-bridge.ts")],
      bundle: true, platform: "node", outfile: path.join(extensionPath, "dist/runtime/next-mcp-stdio-bridge.js"), logLevel: "silent" });
    const python = fs.realpathSync(execFileSync("python3", ["-c", "import sys;print(sys.executable)"], { encoding: "utf8" }).trim());
    const entry = fs.realpathSync(__filename), node = fs.realpathSync(process.execPath);
    const shim = path.join(directory, "legacy.py");
    fs.writeFileSync(shim, `import os\nos.execv(${JSON.stringify(node)}, ${JSON.stringify([node, entry, "--mcp-fixture", root, "2.19.0", "a".repeat(64)])})\n`);
    const targetPath = path.join(directory, "target.json");
    const target = { schema: "pkm.mcp-runtime-target/v1", knowledgeRoot: root, command: pin(node), entry: pin(entry),
      args: ["--mcp-fixture", root, "0.1.0", "b".repeat(64)], cwd: root, expectedVersion: "0.1.0", runtimeBuild: "b".repeat(64) };
    fs.writeFileSync(targetPath, JSON.stringify(target), { mode: 0o600 });
    const vscode = {
      workspace: { isTrusted: true },
      EventEmitter: class {
        constructor() { this.listeners = []; this.event = fn => { this.listeners.push(fn); return { dispose() {} }; }; }
        fire() { this.listeners.forEach(fn => fn()); }
        dispose() {}
      },
      window: {
        showWarningMessage: async () => answers.shift(),
        showErrorMessage() {}, showInformationMessage() {},
      },
      commands: {
        registerCommand(name, fn) { commands.set(name, fn); return { dispose() {} }; },
        async executeCommand(name) {
          if (commands.has(name)) return commands.get(name)();
          if (name === "workbench.mcp.stopServer") { await client?.close(); client = undefined; }
          else if (name === "workbench.mcp.startServer") {
            if (++startAttempts <= (options.missingDefinitions || 0)) return;
            if (client) return;
            if (options.deferredNativeStart) {
              if (!pendingStart) {
                pendingStart = pause(50).then(connect).finally(() => { pendingStart = undefined; });
                pendingStart.catch(() => {});
              }
            } else await connect();
          }
          else throw new Error(`Unexpected command ${name}`);
        },
      },
    };
    const stub = path.join(directory, "vscode.cjs");
    fs.writeFileSync(stub, "module.exports=globalThis.__pkmHotSwitchApi;");
    globalThis.__pkmHotSwitchApi = vscode;
    const compiled = path.join(directory, "switch.cjs");
    await esbuild.build({
      entryPoints: [path.join(repo, "src/mcp/mcp-runtime-switch.ts")], bundle: true, platform: "node",
      outfile: compiled, logLevel: "silent",
      plugins: [{ name: "vscode-fixture", setup(build) { build.onResolve({ filter: /^vscode$/ }, () => ({ path: stub })); } }],
    });
    const { createMcpRuntimeSwitch } = require(compiled);
    delete globalThis.__pkmHotSwitchApi;
    const context = { extensionPath, subscriptions: [], globalState: {
      get: key => state.get(key), update: async (key, value) => { state.set(key, value); },
    } };
    const provider = createMcpRuntimeSwitch(context, {
      root: () => root, assertCurrent() {}, cwd: { scheme: "vscode-remote", path: root },
      legacyLaunch: () => ({ command: python, args: ["-B", shim], cwd: root, env: {}, version: "2.19.0" }),
      createDefinition: (label, command, args, env, version) => ({ label, command, args, env, version }),
    });
    let client, pendingStart;
    async function connect() {
      const definition = (await provider.provideMcpServerDefinitions())[0];
      await provider.resolveMcpServerDefinition(definition);
      assert.equal(definition.cwd.scheme, "vscode-remote");
      client = new Client({ name: "hot-switch-fixture", version: "1" }, { capabilities: { roots: { listChanged: true } } });
      clients.push(client);
      await client.connect(new StdioClientTransport({ command: definition.command, args: definition.args, env: {
        ...process.env, ...definition.env,
      }, stderr: "pipe" }));
      if (!options.directFirstCall) await client.listTools();
    }
    t.after(async () => {
      if (pendingStart) await pendingStart;
      await provider.close();
      provider.dispose();
      for (const connection of clients) await connection.close();
      for (const disposable of context.subscriptions) disposable.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    });
    return { directory, root, target, targetPath, commands, answers, state, connect, provider, client: () => client };
  }

  test("native MCP switches only after an in-flight write completes, verifies v5, and explicitly switches back", {
    skip: process.platform !== "linux", timeout: 20000,
  }, async t => {
    const f = await fixture(t, { deferredNativeStart: true });
    await f.connect();
    const original = (await f.provider.provideMcpServerDefinitions())[0];
    const write = f.client().callTool({ name: "note_write", arguments: { delay: 250 } });
    await until(() => fs.existsSync(path.join(f.root, "write-entered")));
    f.answers.push("Drain and switch");
    const switching = f.commands.get("personalKnowledge.switchMcpRuntime")(f.targetPath);
    await pause(50);
    assert(!fs.existsSync(path.join(f.root, "committed")), "Switch must not interrupt the admitted write.");
    assert.notEqual((await write).isError, true);
    const result = await switching;
    assert.equal(result.connectionVerified, true);
    assert.equal(result.runtime.version, "0.1.0");
    const chatLaunch = f.provider.chatLaunch();
    assert.equal(chatLaunch.gateway.runtimeBuild, f.target.runtimeBuild);
    chatLaunch.gateway.assertCurrent();
    await assert.rejects(f.provider.resolveMcpServerDefinition(original), /stale|changed/);
    await f.client().callTool({ name: "note_write", arguments: {} });
    f.answers.push("Drain and pause");
    const paused = await f.commands.get("personalKnowledge.pauseMcpRuntime")();
    assert.equal(paused.transport.state, "stopped");
    assert.equal(paused.paused, true);
    f.answers.push("Drain and switch");
    const back = await f.commands.get("personalKnowledge.restoreManagedMcpRuntime")();
    assert.equal(back.runtime.version, "2.19.0");
    assert.throws(() => chatLaunch.gateway.assertCurrent(), /selection changed/);
    assert.equal(f.provider.chatLaunch(), undefined);
    assert.equal(fs.readFileSync(path.join(f.root, "committed"), "utf8"), "2.19.0\n0.1.0\n");
  });

  test("wrong v5 identity blocks business calls and never silently falls back", {
    skip: process.platform !== "linux", timeout: 20000,
  }, async t => {
    const f = await fixture(t);
    await f.connect();
    f.target.runtimeBuild = "c".repeat(64);
    fs.writeFileSync(f.targetPath, JSON.stringify(f.target));
    f.answers.push("Drain and switch");
    await assert.rejects(f.commands.get("personalKnowledge.switchMcpRuntime")(f.targetPath), /version\/build/);
    await assert.rejects(f.client().callTool({ name: "note_write", arguments: {} }), /identity was not verified|Verify the selected/);
    assert.equal(fs.existsSync(path.join(f.root, "committed")), false);
    assert.equal((await f.commands.get("personalKnowledge.mcpRuntimeStatus")()).selected, "v5");
  });

  test("unreviewed or modified runtime targets cannot drain the active server", {
    skip: process.platform !== "linux", timeout: 20000,
  }, async t => {
    const f = await fixture(t);
    await f.connect();
    fs.chmodSync(f.targetPath, 0o644);
    await assert.rejects(f.commands.get("personalKnowledge.switchMcpRuntime")(f.targetPath), /owner-only/);
    const status = await f.commands.get("personalKnowledge.mcpRuntimeStatus")();
    assert.equal(status.transport.state, "accepting");
    assert.equal(status.selected, "legacy");
  });

  test("native and agent clients independently verify, use and drain the selected runtime without EPIPE", {
    skip: process.platform !== "linux", timeout: 20000,
  }, async t => {
    const f = await fixture(t, { directFirstCall: true });
    await f.connect();
    f.answers.push("Drain and switch");
    await f.commands.get("personalKnowledge.switchMcpRuntime")(f.targetPath);
    const native = f.client();
    await f.connect();
    const agent = f.client();
    assert.notEqual(agent, native);
    const identity = result => result.structuredContent;
    const [a, b] = await Promise.all([native, agent].map(connection =>
      connection.callTool({ name: "check_version", arguments: {} }).then(identity)));
    assert.equal(a.version, "0.1.0"); assert.equal(b.version, "0.1.0");
    assert.notEqual(a.runtime.instanceId, b.runtime.instanceId);
    assert.notEqual((await agent.callTool({ name: "note_write", arguments: {} })).isError, true,
      "The second client obtains its own exact runtime verification before its first business call.");
    await f.commands.get("personalKnowledge.verifyMcpRuntime")();
    await agent.close();
    await native.callTool({ name: "note_write", arguments: {} });
    f.answers.push("Drain and switch");
    const returned = await f.commands.get("personalKnowledge.restoreManagedMcpRuntime")();
    assert.equal(returned.runtime.version, "2.19.0");
    assert.equal(fs.readFileSync(path.join(f.root, "committed"), "utf8"), "0.1.0\n0.1.0\n");
  });

  test("switching drains concurrent clients with overlapping JSON-RPC IDs before publishing any successor", {
    skip: process.platform !== "linux", timeout: 20000,
  }, async t => {
    const f = await fixture(t);
    await f.connect();
    f.answers.push("Drain and switch");
    await f.commands.get("personalKnowledge.switchMcpRuntime")(f.targetPath);
    const native = f.client();
    await f.connect();
    const agent = f.client();
    const writing = Promise.all([native, agent].map(connection =>
      connection.callTool({ name: "note_write", arguments: { delay: 250 } })));
    await until(() => fs.existsSync(path.join(f.root, "write-entered")));
    f.answers.push("Drain and switch");
    const switching = f.commands.get("personalKnowledge.restoreManagedMcpRuntime")();
    await pause(50);
    assert(!fs.existsSync(path.join(f.root, "committed")));
    assert((await writing).every(result => !result.isError));
    assert.equal((await switching).runtime.version, "2.19.0");
    assert.equal(fs.readFileSync(path.join(f.root, "committed"), "utf8"), "0.1.0\n0.1.0\n");
  });

  test("normal roots-change notifications and disposal retain the exact child until clean drain completes", {
    skip: process.platform !== "linux", timeout: 20000,
  }, async t => {
    const f = await fixture(t);
    await f.connect();
    await f.client().notification({ method: "notifications/roots/list_changed" });
    const verified = await f.commands.get("personalKnowledge.verifyMcpRuntime")();
    assert.equal(verified.runtime.version, "2.19.0");
    f.provider.dispose();
    await f.provider.close();
    await assert.rejects(f.provider.provideMcpServerDefinitions(), /closing|unavailable/);
  });

  test("start after reload waits for native definition publication instead of claiming an empty start succeeded", {
    skip: process.platform !== "linux", timeout: 20000,
  }, async t => {
    const f = await fixture(t, { missingDefinitions: 3 });
    const report = await f.provider.start();
    assert.equal(report.connectionVerified, true);
    assert.equal(report.runtime.version, "2.19.0");
    const checks = await Promise.all([
      f.commands.get("personalKnowledge.verifyMcpRuntime")(),
      f.commands.get("personalKnowledge.verifyMcpRuntime")(),
    ]);
    assert(checks.every(check => check.connectionVerified && check.runtime.version === "2.19.0"));
  });

  test("a target changed during confirmation leaves the original connection accepting", {
    skip: process.platform !== "linux", timeout: 20000,
  }, async t => {
    const f = await fixture(t);
    await f.connect();
    let confirm;
    f.answers.push(new Promise(resolve => { confirm = resolve; }));
    const switching = f.commands.get("personalKnowledge.switchMcpRuntime")(f.targetPath);
    const refused = assert.rejects(switching, /target changed/);
    await until(() => f.answers.length === 0);
    fs.appendFileSync(f.targetPath, "\n");
    confirm("Drain and switch");
    await refused;
    assert.equal((await f.commands.get("personalKnowledge.mcpRuntimeStatus")()).transport.state, "accepting");
  });

  test("an owned provider with no client can switch without inventing a drain receipt", {
    skip: process.platform !== "linux", timeout: 20000,
  }, async t => {
    const f = await fixture(t);
    f.answers.push("Drain and switch");
    const result = await f.commands.get("personalKnowledge.switchMcpRuntime")(f.targetPath);
    assert.equal(result.connectionVerified, true);
    assert.equal(result.runtime.version, "0.1.0");
    assert.equal(fs.existsSync(path.join(f.root, "committed")), false);
  });
}
