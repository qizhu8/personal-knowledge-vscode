const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const Module = require("node:module");
const esbuild = require("esbuild");

const filename = path.resolve(__dirname, "../src/runtime/.account-sdk-host-tests.cjs");
const compiled = esbuild.buildSync({ entryPoints: [path.resolve(__dirname, "../src/runtime/account-sdk-host.ts")],
  bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent" }).outputFiles[0].text;
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(compiled, filename);
const { withReviewedAccountSdkHost } = loaded.exports;

function fixture(factory) {
  let live = true;
  const nativeHost = { lm: {} }, toolHost = { lm: { tools: [] } };
  const binding = { root: path.resolve(__dirname), workspacePaths: [path.resolve(__dirname)],
    assertCurrent() { if (!live) throw new Error("Root retired"); } };
  const base = { toolsAvailable: true, native(capability) {
    return capability === "native tools" ? toolHost : nativeHost;
  } };
  return { binding, nativeHost, toolHost, client: withReviewedAccountSdkHost(base, factory, binding),
    retire() { live = false; } };
}

test("SDK bridge is a scoped private accessor; unavailable SDK review never disables ordinary native tools/models", () => {
  let lookups = 0;
  const f = fixture(binding => {
    lookups++;
    assert.equal(binding.root, f.binding.root);
    assert(Object.isFrozen(binding.workspacePaths));
    return undefined;
  });
  assert.equal(f.client.native("native tools"), f.toolHost);
  assert.equal(lookups, 0);
  assert.equal(f.client.native("native model discovery"), f.nativeHost);
  assert.equal(lookups, 1);
});

test("SDK model host pins the reviewed runtime and authentication function without ambient discovery", async () => {
  const calls = [], authentication = { async getSession(...args) {
    assert.equal(this, authentication);
    calls.push(args);
    return { accessToken: "synthetic-owned-session" };
  } }, env = { appRoot: path.resolve(__dirname, "reviewed-sdk-runtime") };
  const f = fixture(() => ({ assertCurrent() {}, host: { authentication, env } }));
  const host = f.client.native("native model discovery"), captured = env.appRoot;
  env.appRoot = "/different-unreviewed-runtime";
  authentication.getSession = async () => { throw new Error("Substituted authentication function must not run"); };
  assert.equal(host.env.appRoot, captured);
  assert.deepEqual(await host.authentication.getSession("github", ["user:email"], { createIfNone: true }),
    { accessToken: "synthetic-owned-session" });
  assert.deepEqual(calls, [["github", ["user:email"], { createIfNone: true }]]);
});

test("SDK late authentication cannot cross a reviewed client/account/grant generation change", async () => {
  let generation = 1, release, entered;
  const pending = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const f = fixture(() => {
    const captured = generation;
    return { assertCurrent() { if (captured !== generation) throw new Error("SDK review generation revoked"); },
      host: { env: { appRoot: path.resolve(__dirname) }, authentication: { async getSession() {
        entered(); await pending; return { accessToken: `synthetic-generation-${captured}` };
      } } } };
  });
  const old = f.client.native("native model discovery"), request = old.authentication.getSession("github", [], {});
  await started;
  generation++;
  release();
  await assert.rejects(request, /generation revoked/);
  assert.throws(() => old.env.appRoot, /generation revoked/);
  const current = f.client.native("native model inference");
  assert.deepEqual(await current.authentication.getSession("github", [], {}), { accessToken: "synthetic-generation-2" });
});

test("SDK authentication and environment access reject a retired Root before invoking the producer", async () => {
  let calls = 0;
  const f = fixture(() => ({ assertCurrent() {}, host: {
    env: { appRoot: path.resolve(__dirname) },
    authentication: { async getSession() { calls++; return undefined; } },
  } }));
  const host = f.client.native("native model discovery");
  const authentication = host.authentication;
  f.retire();
  await assert.rejects(authentication.getSession("github", [], {}), /Root retired/);
  assert.throws(() => host.env, /Root retired/);
  assert.equal(calls, 0);
});
