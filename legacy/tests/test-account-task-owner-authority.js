const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { randomUUID } = require("node:crypto");
const esbuild = require("esbuild");

const filename = path.resolve(__dirname, "../src/runtime/.task-owner-authority-tests.cjs");
const compiled = esbuild.buildSync({ stdin: { contents: [
  'export {createAccountTaskOwnerAuthority} from "./account-task-owner-authority";',
  'export {HostWriterAdmission} from "./host-writer-admission";',
].join("\n"), resolveDir: path.dirname(filename), sourcefile: filename, loader: "ts" },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external", logLevel: "silent" }).outputFiles[0].text;
const loaded = new Module(filename, module);
loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(compiled, filename);
const { createAccountTaskOwnerAuthority, HostWriterAdmission } = loaded.exports;

function fixture(t) {
  const directory = path.resolve(__dirname, `.account-task-owner-${randomUUID()}`);
  const owner = path.join(directory, "owner"), root = path.join(directory, "root");
  fs.mkdirSync(owner, { recursive: true, mode: 0o700 }); fs.mkdirSync(root, { mode: 0o700 });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const admission = new HostWriterAdmission(root, () => root);
  let retired = false, bound = true, payload = true;
  const observe = createAccountTaskOwnerAuthority({ directory: owner, root, admission, isRetired: () => retired,
    assertBinding() { if (!bound) throw new Error("Exact session/workspace grant changed"); },
    assertPayload() { if (!payload) throw new Error("Exact reviewed payload changed"); } });
  return { owner, root, admission, observe, retire() { retired = true; },
    changeBinding() { bound = false; }, changePayload() { payload = false; } };
}

test("exact owner can observe/persist terminal task state under uncertainty without receiving business admission", t => {
  const f = fixture(t);
  f.admission.assertCurrentRoot(f.root);
  f.admission.markUncertain("Actual receiver receipt was lost");
  assert.throws(() => f.admission.assertCurrentRoot(f.root), /current and accepting/);
  assert.doesNotThrow(f.observe);
  assert.throws(() => f.admission.assertCurrentRoot(f.root), /current and accepting/);
  f.retire();
  assert.throws(f.observe, /owner was retired/);
});

for (const mutation of ["changeBinding", "changePayload"]) {
  test(`uncertain terminal authority still rejects ${mutation}`, t => {
    const f = fixture(t);
    f.admission.markUncertain("Original custody remains unknown");
    f[mutation]();
    assert.throws(f.observe, /changed/);
  });
}

test("terminal authority rejects a replaced Root and a changed owner-directory mode", t => {
  const f = fixture(t);
  f.admission.markUncertain("Original custody remains unknown");
  fs.renameSync(f.root, f.root + "-old"); fs.mkdirSync(f.root, { mode: 0o700 });
  assert.throws(f.observe, /identity or permissions changed/);
  const g = fixture(t);
  fs.chmodSync(g.owner, 0o750);
  assert.throws(g.observe, /identity or permissions changed/);
});

test("even failed physical drain revokes the exact owner's terminal bookkeeping capability", async t => {
  const f = fixture(t);
  f.admission.markUncertain("Original custody remains unknown");
  await assert.rejects(f.admission.drain(), /unknown/);
  assert.throws(f.observe, /owner was retired/);
});
