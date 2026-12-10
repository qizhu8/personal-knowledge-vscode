"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { execFileSync, spawnSync } = require("node:child_process");
const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
const { prepareStableMcpLauncher } = require(path.join(dist, "mcp/stable-mcp-launcher"));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-stable-entry-"));
  fs.chmodSync(base, 0o700);
  const originalHome = process.env.HOME;
  process.env.HOME = base;
  t.after(() => {
    if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
    fs.rmSync(base, { recursive: true, force: true });
  });
  const root = path.join(base, "knowledge");
  fs.mkdirSync(root, { mode: 0o700 });
  const extension = (version, marker) => {
    const directory = path.join(base, `extension-${version}`);
    fs.mkdirSync(directory, { mode: 0o700 });
    const write = (name, bytes) => {
      const filename = path.join(directory, name);
      fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
      fs.writeFileSync(filename, bytes, { mode: 0o600 });
    };
    write("package.json", JSON.stringify({ version }));
    write("dist/stable-mcp-entry.cjs", fs.readFileSync(path.join(dist, "stable-mcp-entry.cjs")));
    const files = {};
    for (const name of ["server/package.json", "server/package-lock.json",
      "server/dist/managed-client-child.js", "server/dist/cli.js", "server/dist/legacy-import-cli.js",
      "server/dist/legacy-import.js", "server/dist/migration-preflight.js", "server/dist/rename-no-replace.js",
      "server/dist/file-mtime.js", "server/dist/storage-worker.js", "server/compat/legacy-compact-mcp.py",
      "server/node_modules/zod/package.json", "resources/note_inventory.py", "check.cjs",
      "server/dist/runtime-mcp-cli.js"]) {
      const bytes = name === "server/package.json" ? JSON.stringify({ version, type: "module" })
        : name === "server/package-lock.json" ? JSON.stringify({ packages: { "": { version } } })
          : name === "server/dist/runtime-mcp-cli.js"
            ? `export async function runRuntimeMcpCli(argv){process.stdout.write(JSON.stringify({marker:${JSON.stringify(marker)},argv}));}\n`
            : "{}";
      files[name] = hash(bytes);
      write(`next-runtime/${name}`, bytes);
    }
    write("next-runtime/manifest.json", JSON.stringify({
      schema: "pkm.next-payload/v1", extensionVersion: version, serverVersion: version, node: ">=22.18.0",
      entry: "server/dist/managed-client-child.js", files, buildId: hash(JSON.stringify(files)),
    }));
    return directory;
  };
  return { base, root, extension, options: extensionPath => ({ root, extensionPath, executable: process.execPath, writable: true }) };
}

test("the frozen MCP client command follows reviewed runtime versions without retaining extension paths or altering its launcher", {
  skip: process.platform !== "linux",
}, async t => {
  const f = fixture(t);
  const first = f.extension("5.1.0", "first"), second = f.extension("5.2.0", "second");
  const a = await prepareStableMcpLauncher(f.options(first));
  const frozen = fs.readFileSync(a.args[0]);
  const invoke = () => JSON.parse(execFileSync(process.execPath, a.args, { encoding: "utf8" }));
  assert.equal(invoke().marker, "first");
  fs.rmSync(first, { recursive: true, force: true });
  assert.equal(invoke().marker, "first", "Installer GC must not remove the currently published MCP runtime.");
  const b = await prepareStableMcpLauncher(f.options(second));
  assert.deepEqual(b.args, a.args);
  assert.equal(b.command, a.command);
  assert.equal(b.launcherReused, true);
  assert(!JSON.stringify(a.args).includes(first));
  assert.deepEqual(fs.readFileSync(a.args[0]), frozen);
  assert.deepEqual(invoke(), { marker: "second", argv: ["--root", f.root, "--writable"] });
  const original = path.join(f.base, "prior-root");
  fs.renameSync(f.root, original);
  fs.mkdirSync(f.root, { mode: 0o700 });
  const changed = spawnSync(process.execPath, a.args, { encoding: "utf8" });
  assert.notEqual(changed.status, 0);
  assert.equal(changed.stdout, "");
  assert.match(changed.stderr, /Root identity changed/);
});

test("unreviewed launcher or payload changes refuse startup/publication without an old-version fallback", {
  skip: process.platform !== "linux",
}, async t => {
  const f = fixture(t), extension = f.extension("5.1.0", "must-not-run");
  const launch = await prepareStableMcpLauncher(f.options(extension));
  const binding = path.join(path.dirname(launch.args[0]), "current.json"), before = fs.readFileSync(binding);
  const retained = JSON.parse(before);
  const payload = path.join(retained.extensionPath, "next-runtime/server/dist/runtime-mcp-cli.js");
  fs.appendFileSync(payload, "// altered payload\n");
  const tampered = spawnSync(process.execPath, launch.args, { encoding: "utf8" });
  assert.notEqual(tampered.status, 0);
  assert.equal(tampered.stdout, "");
  assert.match(tampered.stderr, /digest mismatch/);
  await assert.rejects(prepareStableMcpLauncher(f.options(extension)), /digest mismatch/);
  assert.deepEqual(fs.readFileSync(binding), before);
  const next = f.extension("5.2.0", "reviewed-next");
  fs.appendFileSync(launch.args[0], "// unreviewed launcher change\n");
  await assert.rejects(prepareStableMcpLauncher(f.options(next)), /launcher changed/);
  assert.deepEqual(fs.readFileSync(binding), before);
});

test("the account module guard admits only explicitly verified runtime bytes and rejects later changes", {
  skip: process.platform !== "linux",
}, async t => {
  const f = fixture(t), extension = f.extension("5.1.0", "runtime-module");
  const launch = await prepareStableMcpLauncher(f.options(extension));
  const binding = JSON.parse(fs.readFileSync(path.join(path.dirname(launch.args[0]), "current.json")));
  const primary = path.join(f.base, "primary");
  fs.mkdirSync(primary, { mode: 0o700 });
  const result = spawnSync(process.execPath, ["-e", `
    const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
    const { installAccountApplicationPayloadGuard } = require(process.argv[1]);
    const primary = process.argv[2], runtime = process.argv[3];
    const target = path.join(runtime, "next-runtime/server/package.json");
    const guard = installAccountApplicationPayloadGuard({
      schema:"pkm.account-application-payload/v1", sourceRoot:primary, build:"fixture",
      roots:[], files:{}, directories:{}
    });
    assert.throws(() => require(target), /outside the reviewed immutable payload/);
    guard.authorizeVerifiedRuntime(runtime);
    assert.equal(require(target).version, "5.1.0");
    delete require.cache[require.resolve(target)];
    fs.appendFileSync(target, "\\n");
    assert.throws(() => require(target), /outside the reviewed immutable payload/);
    assert.throws(() => guard.authorizeVerifiedRuntime(runtime), /digest mismatch/);
    process.stdout.write("verified");
  `, path.join(dist, "runtime/account-application-payload.js"), primary, binding.extensionPath],
  { encoding: "utf8", env: { ...process.env, NODE_PATH: process.env.NODE_PATH || "" } });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "verified");
});

test("runtime preflight rejects an unsafe installed controller before issuing any native profile", {
  skip: process.platform !== "linux",
}, async t => {
  const f = fixture(t);
  const extension = path.join(f.base, "unsafe-controller");
  const plugin = path.join(extension, "dist/chat-runtime-plugin");
  fs.mkdirSync(path.join(plugin, "ui"), { recursive: true, mode: 0o700 });
  fs.chmodSync(plugin, 0o775);
  const directory = path.join(f.base, "application");
  fs.mkdirSync(directory, { mode: 0o700 });
  const { writeAccountApplicationJson } = require(path.join(dist, "runtime/account-application-state"));
  const { provisionManagedWriterSession, discoverManagedProfiles } = require(path.join(dist, "runtime/managed-writer-session"));
  const { startAccountApplicationHost } = require(path.join(dist, "runtime/account-application-host"));
  const sessionId = randomUUID(), root = fs.lstatSync(f.root, { bigint: true });
  provisionManagedWriterSession(f.root, sessionId);
  writeAccountApplicationJson(path.join(directory, "binding.json"), {
    schema: "pkm.account-application/v1", root: f.root, rootIdentity: `${root.dev}:${root.ino}`,
    sessionId, workspacePaths: [f.root], reviewedAt: new Date().toISOString(),
  });
  writeAccountApplicationJson(path.join(directory, "configuration.json"), {});
  const stages = [];
  await assert.rejects(startAccountApplicationHost(directory, extension, () => {}, undefined,
    { startupStage: stage => stages.push(stage) }), /owner-controlled regular artifacts/);
  assert.equal(stages.at(-1), "runtime-preflight");
  assert(!stages.includes("profile-registration"));
  assert.deepEqual(discoverManagedProfiles(f.root, sessionId), []);
});
