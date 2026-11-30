"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createCatalog } = require("./catalog.cjs");
const { selectTests } = require("./profiles.cjs");
const { parseArguments } = require("./run.cjs");
const { encodeFailure, reference } = require("./report.cjs");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-catalog-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  fs.mkdirSync(path.join(root, "tests"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: {
    "test:core": "node --test tests/test-core.js",
  } }));
  fs.writeFileSync(path.join(root, "tests/test-core.js"), 'require("node:test")("core", () => {});');
  fs.writeFileSync(path.join(root, "tests/browser-helper.cjs"), 'module.exports = require("playwright");');
  fs.writeFileSync(path.join(root, "tests/test-browser.js"), 'require("./browser-helper.cjs"); require("node:test")("render", () => {});');
  fs.writeFileSync(path.join(root, "tests/test-windows.js"), 'const vm = require("node:vm"); const assert = require("node:assert/strict"); assert.equal(vm.runInNewContext("process.platform",{process:{platform:"win32"}}),"win32");');
  fs.writeFileSync(path.join(root, "tests/controller.py"), 'raise RuntimeError("inventory must not import fixtures")\n');
  fs.writeFileSync(path.join(root, "tests/test-python.py"), "import unittest\nclass Sample(unittest.TestCase):\n def test_example(self): self.assertEqual(1, 1)\n");
  return root;
}

test("inventory covers every visible source without executing Python; transitive browser dependencies do not turn VM Windows checks into native acceptance", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, "tests/extension.ts"), 'import * as vscode from "vscode"; export function activate() { return vscode.window; }');
  const catalog = createCatalog(root);
  assert.equal(catalog.files, 7);
  assert.equal(catalog.tests, 4);
  assert.equal(catalog.entries.find(entry => entry.id.endsWith("controller.py")).role, "fixture");
  assert.equal(catalog.entries.find(entry => entry.id.endsWith("test-browser.js")).layer, "browser");
  assert.equal(catalog.entries.find(entry => entry.id.endsWith("test-windows.js")).layer, "component");
  const actor = catalog.entries.find(entry => entry.id === "tests/extension.ts");
  assert.equal(actor.language, "typescript");
  assert.equal(actor.role, "host-actor");
  assert.deepEqual(actor.capabilities, ["native"]);
  assert.throws(() => selectTests(catalog, { files: [actor.id] }), /Select a catalogued test/);
  assert.deepEqual(catalog.aliases[0].members, ["tests/test-core.js"]);
  fs.appendFileSync(path.join(root, "tests/test-core.js"), "\n// changed");
  assert.notEqual(createCatalog(root).fingerprint, catalog.fingerprint);
});

test("selectors reject controllers, unknown profiles, empty matches and ambiguous combinations; repeated files run once", t => {
  const catalog = createCatalog(fixture(t));
  assert.equal(selectTests(catalog, { files: ["tests/test-core.js", "tests/test-core.js"] }).entries.length, 1);
  assert.throws(() => selectTests(catalog, { files: ["tests/controller.py"] }), /fixture|controller/);
  assert.throws(() => selectTests(catalog, { profile: "unknown" }), /Unknown profile/);
  assert.throws(() => selectTests(catalog, { domain: "absent" }), /no tests/);
  assert.throws(() => selectTests(catalog, { profile: "ci", files: ["tests/test-core.js"] }), /not both/);
  assert.throws(() => parseArguments(["--jobs", "0"]), /1-4/);
  assert.throws(() => parseArguments(["--timeout", "NaN"]), /1-3600/);
});

test("stale wrapper paths and recursive npm suites fail catalog validation", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { "test:bad": "node tests/test-missing.js" } }));
  assert.throws(() => createCatalog(root), /Stale test path/);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: {
    "test:a": "npm run test:b", "test:b": "npm run test:a",
  } }));
  assert.throws(() => createCatalog(root), /Cyclic/);
});

test("compiled source fixtures stay in CI while explicit historical assets require qualification admission", t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, "tests/test-source.js"),
    'require(process.env.PKM_ENV_AUTHORITY_BUILD + "/runtime/fixture.js");');
  fs.writeFileSync(path.join(root, "tests/test-frozen.js"),
    'require("node:fs").readFileSync(process.env.PKM_TEST_LEGACY_VSIX);');
  const catalog = createCatalog(root), ci = selectTests(catalog, { profile: "ci" });
  assert(ci.entries.some(entry => entry.id === "tests/test-source.js"));
  assert(!ci.entries.some(entry => entry.id === "tests/test-frozen.js"));
  const qualification = selectTests(catalog, { profile: "qualification" });
  assert.deepEqual(qualification.entries.map(entry => entry.id), ["tests/test-frozen.js"]);
  const { prerequisites } = require("./engine.cjs");
  assert.match(prerequisites(qualification.entries[0], root, {}), /--admit-qualification/);
  assert.match(prerequisites(qualification.entries[0], root, { admitQualification: true,
    environment: { PKM_TEST_LEGACY_VSIX: "" } }), /Missing explicit qualification inputs/);
  assert.equal(prerequisites(qualification.entries[0], root, { admitQualification: true,
    environment: { PKM_TEST_LEGACY_VSIX: path.join(root, "old.vsix") } }), null);
});

test("one complete failure report stays within 64 KiB while preserving every failed identity and outcome", () => {
  const results = Array.from({ length: 520 }, (_, index) => ({
    suite: `tests/test-${index}.js`, outcome: "failed", error: "failure",
    stdout: "\0".repeat(4096), stderr: "\x1b".repeat(4096),
  }));
  const encoded = encodeFailure({ selected: results.length, successful: false }, results);
  assert(Buffer.byteLength(encoded) <= 64 * 1024);
  const report = JSON.parse(encoded);
  assert.deepEqual(report.taskReferences, results.map(result => reference(result.suite)));
  assert.equal(report.outcomes, "f".repeat(520));
  assert(report.omittedDetails > 0);
});
