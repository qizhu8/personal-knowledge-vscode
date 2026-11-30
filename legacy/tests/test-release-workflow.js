#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const workflow = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "publish-marketplace.yml"), "utf8");
const scripts = require("../package.json").scripts;

assert(workflow.includes("run: npm test -- --profile release --admit-native --admit-external --jobs 1"),
  "Marketplace must execute the supervised release profile, which preserves npm prerequisite hooks");
{
  const steps = scripts["pretest:release"].split(" && ");
  const accounting = steps.indexOf("npm run test:chat-accounting:run");
  assert(accounting > steps.indexOf("npm run build") && accounting >= 0,
    "pretest:release must run accounting against a complete build");
  const boundary = steps.findIndex(step => /verify-version-bump|package-extension/.test(step));
  assert(accounting < boundary, "pretest:release must fail closed on accounting before version/publication or packaging");
  const retrieval = steps.indexOf("npm run test:chat-retrieval:run");
  assert(retrieval > accounting && retrieval < boundary, "pretest:release must require retrieval and checkpoint regressions after accounting and before packaging");
}
{
  // `npm run package` builds once, runs test groups in parallel, and packages only when every group passed.
  assert.equal(scripts.package, "node scripts/run-package-gate.js");
  const gate = fs.readFileSync(path.join(__dirname, "..", "scripts", "run-package-gate.js"), "utf8");
  const { packagePlan } = require("../scripts/run-package-gate");
  const { createCatalog } = require("./framework/catalog.cjs");
  const { needsBuild } = require("./framework/engine.cjs");
  const plan = packagePlan(createCatalog(path.resolve(__dirname, "..")));
  assert(needsBuild(plan), "package must request the shared build before executing groups");
  assert(plan.entries.at(-1).finalizer && plan.entries.at(-1).command.includes("--prebuilt"),
    "package must use the fail-closed finalizer rather than package concurrently with test groups");
  for (const file of ["test-chat-budget-ledger.js", "scripts/run-memory-engine-tests.js", "test-chat-retrieval-integration.js",
    "test-chat-context-contracts.js", "test-chat-work-goal.js", "test-chat-harness-records.js", "test-api-chat.js", "test-chat-activity-browser.js"]) {
    assert(gate.includes(file), `package gate must run mandatory accounting/retrieval evidence ${file}`);
  }
}
for (const file of ["test-chat-retrieval-integration.js", "test-chat-context-contracts.js", "test-chat-work-goal.js",
  "test-chat-harness-records.js", "test-api-chat.js", "test-chat-activity-browser.js"]) {
  assert(scripts["test:chat-retrieval:run"].includes(`tests/${file}`), `mandatory retrieval gate must retain ${file}`);
}
assert(scripts["test:chat-context"].includes("tests/test-chat-retrieval-integration.js"));
assert.equal(scripts["test:chat-accounting:run"],
  "node --test tests/test-chat-budget-ledger.js && node scripts/run-memory-engine-tests.js",
  "the shared mandatory gate must execute Credit ledger and nested Memory accounting without rebuilding bundles");
const memoryRunner = fs.readFileSync(path.join(__dirname, "..", "scripts", "run-memory-engine-tests.js"), "utf8");
for (const required of ['"discover"', '"test-memory-engine-client.js"', '"test-chat-memory-service.js"', '"test-memory-accounting.js"']) {
  assert(memoryRunner.includes(required), `mandatory Memory accounting runner must retain ${required}`);
}

for (const action of ["actions/checkout@v7", "actions/setup-node@v7", "actions/setup-python@v7", "azure/login@v3"]) {
  assert(workflow.includes(`uses: ${action}`), `release workflow must use ${action}`);
}
assert(!workflow.includes("azure/login@v2"), "release workflow must not regress to the Node 20 Azure Login action");
const requirements = fs.readFileSync(path.join(__dirname, "requirements.txt"), "utf8");
const testWorkflow = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "tests.yml"), "utf8");
assert(testWorkflow.includes("run: npm ci --prefix next-server --ignore-scripts --no-audit --no-fund"),
  "CI must restore locked source fixture dependencies before the isolated build");
assert(workflow.includes("python -m pip install -r tests/requirements.txt"), "release must use the shared test environment");
assert(requirements.includes("fastmcp>=2.0.0,<4.0.0"),
  "release validation must exclude incompatible FastMCP major versions");
assert(requirements.includes("playwright>=1.47.0,<2.0.0"),
  "release validation must install the Python Playwright dependency used by browser tests");
assert(workflow.includes("python -m playwright install --with-deps chromium"),
  "release validation must install Chromium and its runner dependencies");
assert(require("../package.json").devDependencies.playwright,
  "npm ci must install Node Playwright for JavaScript browser tests");
assert(workflow.includes("run: npx playwright install --with-deps chromium"),
  "release validation must install the browser matching Node Playwright");
assert(workflow.indexOf("- name: Install Node browser test runtime") < workflow.indexOf("- name: Build and validate"),
  "Node browser setup must precede release validation");
assert(workflow.includes("PKM_BROWSER_CONCURRENCY: 1"),
  "release validation must retain the verified serialized browser plan");
assert(workflow.includes("id: python") && workflow.includes("PKM_TEST_PYTHON: ${{ steps.python.outputs.python-path }}"),
  "release tests must use the configured runner Python, not a developer-only virtualenv");
assert(workflow.includes("PKM_STARTUP_SCENARIO_BUDGET_MS: 20000"),
  "release validation must allow bounded cold-runner startup overhead");
assert(workflow.includes("runs-on: ubuntu-22.04"),
  "the isolated release gate requires the supported Linux namespace environment");
assert(workflow.includes("sudo apt-get install --no-install-recommends -y xvfb")
  && workflow.includes('downloadAndUnzipVSCode({ version: "1.90.0", cachePath: require("./tests/dev-paths").vscodeTestCache })'),
  "native release prerequisites must be prepared outside the private network");
assert(workflow.indexOf("- name: Prepare native test runtime before isolation") < workflow.indexOf("- name: Build and validate"),
  "native cache preparation must precede isolation");
assert.equal((workflow.match(/PKM_VSCODE_TEST_CACHE: \$\{\{ runner\.temp \}\}\/pkm-vscode-test/g) || []).length, 2,
  "preparation and isolated validation must use the same external native cache");

const packageStep = workflow.indexOf("- name: Package VSIX");
const verifyStep = workflow.indexOf("- name: Verify VSIX metadata and boundaries");
const publishStep = workflow.indexOf("- name: Publish with Microsoft Entra ID");
assert(packageStep >= 0 && packageStep < verifyStep && verifyStep < publishStep,
  "release workflow must package and verify the VSIX before publishing");

console.log("Release workflow test: supported action majors and package/verify/publish order OK");