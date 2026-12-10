"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const ts = require("typescript");
const { pythonExecutable } = require("./framework/catalog.cjs");
const { testPython } = require("./dev-paths");

// Source-only qualification: never rebuild or mutate the shared installed dist.
require.extensions[".ts"] = (module, filename) => module._compile(ts.transpileModule(
  fs.readFileSync(filename, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, filename);
const { createAccountSystemApplications, assertReviewedAccountPython } = require("../src/runtime/account-system-applications.ts");
const { createAccountSystemSupervisor } = require("../src/runtime/account-system-supervisor.ts");
const { HostWriterAdmission } = require("../src/runtime/host-writer-admission.ts");

function fixture(t) {
  const base = path.resolve(__dirname, `.account-system-${randomUUID()}`);
  const root = path.join(base, "root"), directory = path.join(base, "account");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fs.mkdirSync(directory, { mode: 0o700 });
  const admission = new HostWriterAdmission(root, () => root);
  const options = { root, directory, sessionId: randomUUID(), admission,
    extensionPath: path.resolve(__dirname, ".."), assertCurrent() {} };
  const app = createAccountSystemApplications(options);
  t.after(() => { app.dispose(); fs.rmSync(base, { recursive: true, force: true }); });
  const configured = process.env.PKM_TEST_PYTHON || process.env.PYTHON || (fs.existsSync(testPython) ? testPython : pythonExecutable());
  const selected = spawnSync(configured, ["-B", "-c", "import sys;print(sys.executable)"], { encoding: "utf8" });
  if (selected.status !== 0) throw new Error(`Configured qualification Python is unavailable: ${selected.error || selected.stderr}`);
  let python = selected.stdout.trim();
  if (fs.statSync(python).mode & 0o022) {
    // A private fixture binary preserves the installed standard library/dependencies
    // without relaxing production supervisor executable protection.
    const home = path.join(base, "python-home"), bin = path.join(home, "bin");
    fs.mkdirSync(bin, { recursive: true, mode: 0o700 });
    const sourceHome = path.dirname(path.dirname(python));
    fs.symlinkSync(path.join(sourceHome, "lib"), path.join(home, "lib"), "dir");
    if (fs.existsSync(path.join(sourceHome, "pyvenv.cfg")))
      fs.copyFileSync(path.join(sourceHome, "pyvenv.cfg"), path.join(home, "pyvenv.cfg"));
    const target = path.join(bin, "python");
    fs.copyFileSync(python, target); fs.chmodSync(target, 0o700); python = target;
  }
  return { app, options, python, root, directory, admission };
}

test("reviewed Python hashes unchanged bytes once but revalidates same-size changes with preserved mtime and changed review hashes", t => {
  const base = path.resolve(__dirname, `.account-python-pin-${randomUUID()}`);
  fs.mkdirSync(base, { mode: 0o700 });
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const program = path.join(base, "python"), content = "reviewed-python";
  fs.writeFileSync(program, content);
  fs.utimesSync(program, 1700000000, 1700000000);
  const review = { program, sha256: require("node:crypto").createHash("sha256").update(content).digest("hex") };
  const read = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, "readFileSync", function(filename, ...args) {
    if (filename === program) reads++;
    return read.call(this, filename, ...args);
  });
  for (let i = 0; i < 10; i++) assert.equal(assertReviewedAccountPython(review), program);
  assert.equal(reads, 1, "Polling must not repeatedly hash the entire Python executable.");
  assert.throws(() => assertReviewedAccountPython({ ...review, sha256: "0".repeat(64) }), /Review an exact Python/);
  fs.writeFileSync(program, "modified-python");
  fs.utimesSync(program, 1700000000, 1700000000);
  assert.throws(() => assertReviewedAccountPython(review), /Review an exact Python/);
  assert.equal(reads, 2, "Same-size writes with restored mtime must invalidate the verified digest.");
});

test("exact independent runtime review cannot be replaced by JSON booleans, cancellation or changed bytes", {
  skip: process.platform !== "linux",
}, async t => {
  const { app, python, directory } = fixture(t);
  await assert.rejects(app.api("configure-python", { program: python, reviewed: true }), /independent exact-request review/);
  assert.equal((await app.review("configure-python", { program: python }, async inspection => {
    assert.equal(inspection.executable.program, python);
    assert.match(inspection.digest, /^[a-f0-9]{64}$/);
    return false;
  })).cancelled, true);
  assert.throws(() => app.python(), /Review an exact Python/);
  const result = await app.review("configure-python", { program: python }, async () => true);
  assert.match(result.version, /^Python 3\./);
  assert.equal(app.python(), python);
  assert(fs.existsSync(path.join(directory, "system-runtime.json")));
  const copy = path.join(directory, "python-copy");
  fs.copyFileSync(python, copy); fs.chmodSync(copy, 0o700);
  await assert.rejects(app.review("configure-python", { program: copy }, async () => {
    fs.appendFileSync(copy, "changed"); return true;
  }), /executable changed/);
  assert.equal(app.python(), python, "A stale review never replaces prior reviewed runtime.");
});

test("canonical Action workspace, qualification, exact-revision trust and pure invocation use supervised real engine", {
  timeout: 60000, skip: process.platform !== "linux",
}, async t => {
  const { app, python, root } = fixture(t);
  await app.review("configure-python", { program: python }, async () => true);
  await app.review("action", { method: "workspace", params: { root } }, async () => true);
  const catalog = await app.action("catalog", {});
  const constant = catalog.actions.find(item => item.action_id === "core.cast.integer-to-string");
  assert(constant, "Use a real canonical built-in, not a fake engine response.");
  const params = { action_id: constant.action_id, content_hash: constant.content_hash };
  await assert.rejects(app.api("action", { method: "call", params, reviewed: true }), /trust authority/);
  const validated = await app.review("action", { method: "validate", params }, async inspection => {
    assert.equal(inspection.snapshot.content_hash, constant.content_hash);
    assert(inspection.snapshot.snapshot_hash); return true;
  });
  assert.equal(validated.state, "succeeded");
  const result = await app.review("action", { method: "call", params: {
    ...params, inputs: { value: 42 }, key: randomUUID(),
  } }, async () => true);
  assert(result.run_id);
  const run = await app.action("run", { run_id: result.run_id });
  assert.equal(run.state, "succeeded", JSON.stringify(run));
  assert.equal(run.output.value, "42");
  let projectState = await app.api("project-state");
  const projectReplies = await app.api("project-request", { command: "projectCreate", name: "Run Composition",
    expectedStoreVersion: projectState.storeVersion });
  const projectId = projectReplies.find(reply => reply.command === "projectResult").data.entityId;
  projectState = await app.api("project-state");
  await app.api("project-request", { command: "projectLink", projectId, kind: "action-run", id: run.run_id,
    expectedStoreVersion: projectState.storeVersion });
  projectState = await app.api("project-state");
  assert(projectState.cockpits[projectId].items.some(item => item.sourceId === run.run_id));
  const opened = await app.api("project-request", { command: "projectOpenSource", projectId, id: run.run_id,
    expectedStoreVersion: projectState.storeVersion });
  assert.equal(opened[0].runId, run.run_id, "The canonical cockpit opens the same actual account Action Run.");
  const revoked = await app.review("action", { method: "review_host_trust", params: { ...params, grant: false } }, async () => true);
  assert.equal(revoked.granted, false);
  const status = await app.action("host_trust_review", params);
  assert.equal(status.granted, false);
  await assert.rejects(app.review("action", { method: "call", params: {
    ...params, content_hash: "0".repeat(64), inputs: { value: 42 }, key: randomUUID(),
  } }, async () => true), /changed/);
});

test("effectful canonical Actions require exact input/key consent and return actual managed artifacts", {
  timeout: 60000, skip: process.platform !== "linux",
}, async t => {
  const { app, python, root } = fixture(t);
  await app.review("configure-python", { program: python }, async () => true);
  await app.review("action", { method: "workspace", params: { root } }, async () => true);
  const definition = await app.action("definition_get", { action_id: "core.artifact.write" });
  const params = { action_id: definition.action_id, content_hash: definition.content_hash };
  await app.review("action", { method: "validate", params }, async () => true);
  const call = { ...params, inputs: { text: "EXACT_ACCOUNT_EFFECT" }, key: randomUUID() };
  const cancelled = await app.review("action", { method: "call", params: call }, async inspection => {
    assert.equal(inspection.invocationReview.invocation.inputs.text, "EXACT_ACCOUNT_EFFECT");
    assert.equal(inspection.invocationReview.invocation.key, call.key);
    return false;
  });
  assert.equal(cancelled.cancelled, true);
  await assert.rejects(app.review("action", { method: "call", params: { ...call, validation: true } }, async () => true),
    /cannot override validation/);
  const run = await app.review("action", { method: "call", params: call }, async () => true);
  assert.equal(run.state, "succeeded", JSON.stringify(run));
  assert.match(run.output.artifact_id, /^artifact_[a-f0-9]{32}$/);
  assert.equal(app.isBusy, false);
  await app.drain();
  assert.equal(fs.existsSync(path.join(root, ".pkm/state/actions/host-authority.json")), false);
});

test("canonical environment refresh preserves venv interpreter identity and physical deletion uses exact directory review", {
  timeout: 60000, skip: process.platform !== "linux",
}, async t => {
  const { app, python, directory } = fixture(t);
  await app.review("configure-python", { program: python }, async () => true);
  const parent = path.join(directory, "venvs"); fs.mkdirSync(parent);
  const created = await app.review("environment-create", { input: {
    manager: "venv", name: "exact-owner-env", parentDir: parent, baseInterpreter: python,
  } }, async () => true);
  assert.equal(created.ok, true);
  const entry = created.env;
  assert(fs.existsSync(path.join(entry.path, "pyvenv.cfg")));
  const packages = await app.review("environment-refresh", { id: entry.id }, async inspection => {
    assert.equal(inspection.executable.program, entry.python, "Do not replace a venv launcher with its base interpreter.");
    return true;
  });
  assert(packages.packages.some(item => item.name === "pip"));
  assert.equal((await app.api("environment-packages", { id: entry.id })).cached, true);
  const metadata = await app.review("environment-refresh", { id: entry.id, kind: "metadata" }, async () => true);
  assert.match(metadata.version.version, /^3\./);
  assert(metadata.size.bytes > 0);
  const before = fs.readFileSync(path.join(directory, "environments/registry.json"));
  await assert.rejects(app.review("environment-delete", { id: entry.id, removeFiles: true }, async () => {
    fs.renameSync(entry.path, `${entry.path}-moved`); fs.mkdirSync(entry.path); return true;
  }), /environment.*changed|directory/i);
  assert.deepEqual(fs.readFileSync(path.join(directory, "environments/registry.json")), before);
  fs.rmdirSync(entry.path); fs.renameSync(`${entry.path}-moved`, entry.path);
  const removed = await app.review("environment-delete", { id: entry.id, removeFiles: true }, async () => true);
  assert.equal(removed.filesRemoved, true);
  assert.equal(fs.existsSync(entry.path), false);
});

test("canonical Project/Recipe stores present real state and reject stale displayed versions", async t => {
  const { app, root } = fixture(t);
  fs.mkdirSync(path.join(root, "notes/Owner"), { recursive: true });
  fs.writeFileSync(path.join(root, "notes/Owner/reference.md"), "---\ntitle: Actual reference\n---\nReal canonical note body.\n");
  const first = await app.api("project-state");
  assert(first.referenceCatalog.notes.some(item => item.id === "Owner/reference"));
  let replies = await app.api("project-request", { command: "recipeCreate", scope: "global", name: "Account Recipe",
    category: "Owner", expectedStoreVersion: first.storeVersion });
  const recipe = replies.find(reply => reply.command === "projectResult");
  assert(recipe.data.entityId);
  assert(replies.find(reply => reply.command === "projectState").data.recipes.some(value => value.name === "Account Recipe"));
  await assert.rejects(app.api("project-request", { command: "recipeCreate", scope: "global", name: "Stale",
    expectedStoreVersion: first.storeVersion }), /store changed/);
  const current = await app.api("project-state");
  replies = await app.api("project-request", { command: "projectCreate", name: "Account Project",
    expectedStoreVersion: current.storeVersion });
  assert(replies.find(reply => reply.command === "projectState").data.projects.some(value => value.name === "Account Project"));
});

test("reviewed canonical Recipe executes one real command, fences stale review and never replays", {
  timeout: 60000, skip: process.platform !== "linux",
}, async t => {
  const { app, python, root, options } = fixture(t);
  await app.review("configure-python", { program: python }, async () => true);
  let state = await app.api("project-state");
  await app.api("project-request", { command: "recipeCreate", scope: "global", name: "Reviewed Command",
    expectedStoreVersion: state.storeVersion });
  state = await app.api("project-state");
  let recipe = state.recipes.find(value => value.name === "Reviewed Command");
  const output = path.join(root, "reviewed-recipe-output");
  const definition = { schema: "pkm.workflow.definition/v1", spec: { inputs: {}, outputs: {},
    nodes: [{ nodeId: "write", kind: "pkm.step.command/v1", config: {
      program: python, args: ["-c", `from pathlib import Path;Path(${JSON.stringify(output)}).write_text('RECIPE_OK');print('ACTUAL_RECIPE_RESULT')`],
      cwd: root, timeoutSeconds: 10,
    }, dependsOn: [] }], completion: { requiredNodes: ["write"] } } };
  await app.api("project-request", { command: "recipeUpdate", recipeId: recipe.recipeId,
    expectedRecipeRevision: recipe.revision, expectedStoreVersion: state.storeVersion,
    name: recipe.name, definition });
  state = await app.api("project-state"); recipe = state.recipes.find(value => value.recipeId === recipe.recipeId);
  const start = { recipe_id: recipe.recipeId, command_id: randomUUID(), inputs_json: "{}",
    expected_revision: recipe.revision, expected_digest: recipe.executableDigest, autonomous: false };
  await assert.rejects(app.api("recipe", { method: "recipe_run_start", params: start, reviewed: true }), /human review/);
  const cancelled = await app.review("recipe", { method: "recipe_run_start", params: start }, async inspection => {
    assert.equal(app.isBusy, true);
    await assert.rejects(app.drain(), /review or execution/);
    assert.equal(inspection.plans[0].spec.program, python);
    assert.equal(inspection.source.recipeId, recipe.recipeId);
    return false;
  });
  assert.equal(cancelled.cancelled, true); assert.equal(fs.existsSync(output), false);
  const begun = await app.review("recipe", { method: "recipe_run_start", params: start }, async () => true);
  const runId = begun.persistedRun.runId;
  assert.equal(begun.accountSessionId, options.sessionId);
  assert((await app.api("recipe-runs")).some(run => run.runId === runId));
  assert.equal(fs.existsSync(output), false, "Canonical lazy start does not execute the command.");
  await assert.rejects(app.review("recipe", { method: "recipe_run_start", params: start }, async () => true), /no command was replayed/);
  const runPath = path.join(root, ".pkm/state/recipe-runs", `${runId}.json`);
  const before = fs.readFileSync(runPath);
  await assert.rejects(app.review("recipe", { method: "recipe_run_next", params: {
    run_id: runId, command_id: randomUUID(),
  } }, async () => {
    const changed = JSON.parse(before); changed.version++; fs.writeFileSync(runPath, JSON.stringify(changed)); return true;
  }), /changed after review/);
  assert.equal(fs.existsSync(output), false); fs.writeFileSync(runPath, before);
  const executed = await app.review("recipe", { method: "recipe_run_next", params: {
    run_id: runId, command_id: randomUUID(),
  } }, async () => true);
  assert.equal(executed.execution_ok, true, JSON.stringify(executed));
  assert.match(executed.workerResults.write.stdout, /ACTUAL_RECIPE_RESULT/);
  assert.equal(fs.readFileSync(output, "utf8"), "RECIPE_OK");
  const final = await app.review("recipe", { method: "recipe_run_get", params: { run_id: runId } }, async () => true);
  assert.equal(final.persistedRun.status, "completed", JSON.stringify(final));
  assert.equal(app.isBusy, false); await app.drain();
});

test("Recipe account controls never execute while rendering or refreshing and pin the saved source at explicit start", () => {
  const source = fs.readFileSync(path.resolve(__dirname, "../src/webview/panel/15-projects.js"), "utf8");
  const requests = [], modals = [];
  const context = vm.createContext({ projectSnapshot: null, finishAction() {}, state: { tab: "notes" },
    renderGlobalRecipes() {}, ask: (command, params) => requests.push({ command, params }),
    pkModal: options => modals.push(options), crypto: { randomUUID }, showViewActionError: assert.fail,
    esc: value => String(value).replaceAll("<", "&lt;") });
  vm.runInContext(source.slice(source.indexOf("let accountRecipeRuns ="), source.indexOf("function globalRecipeEditor")), context);
  const recipe = { recipeId: "recipe_ui", revision: 3, executableDigest: "a".repeat(64),
    definition: { spec: { nodes: [{ kind: "pkm.step.command/v1" }] } } };
  context.recipe = recipe;
  assert.equal(vm.runInContext("accountRecipeExecutionPanel(recipe)", context), "");
  context.projectSnapshot = { availability: { recipeExecution: "reviewed-canonical-account-session-command-script-human-gate" },
    recipes: [recipe] };
  assert.match(vm.runInContext("accountRecipeExecutionPanel(recipe)", context), /Run saved revision/);
  vm.runInContext("accountRecipeExecutionPanel(recipe)", context);
  assert.deepEqual(requests.map(request => request.command), ["accountRecipeRuns"]);
  vm.runInContext("accountRecipeStart('recipe_ui')", context);
  assert.equal(requests.length, 1, "Opening the input dialog is not authority to execute.");
  modals[0].onOk('{"name":"actual-input"}');
  assert.equal(requests[1].command, "accountRecipeExecute");
  assert.equal(requests[1].params.method, "recipe_run_start");
  assert.equal(requests[1].params.params.expected_revision, 3);
  assert.equal(requests[1].params.params.expected_digest, recipe.executableDigest);
  assert.equal(requests[1].params.params.autonomous, false);
  assert.equal(requests[1].params.params.inputs_json, '{"name":"actual-input"}');
});

test("canonical human challenge gates a real registered-environment Script with actual failure output", {
  timeout: 60000, skip: process.platform !== "linux",
}, async t => {
  const { app, python, root } = fixture(t);
  await app.review("configure-python", { program: python }, async () => true);
  const environment = await app.review("environment-create", {
    input: { manager: "venv", name: "recipe-script", parentDir: root },
  }, async () => true);
  const registered = environment.environments.find(item => item.name === "recipe-script");
  let state = await app.api("project-state");
  await app.api("project-request", { command: "recipeCreate", scope: "global", name: "Gated Script",
    expectedStoreVersion: state.storeVersion });
  state = await app.api("project-state");
  let recipe = state.recipes.find(value => value.name === "Gated Script");
  const marker = path.join(root, "gated-script-marker");
  await app.api("project-request", { command: "recipeUpdate", recipeId: recipe.recipeId,
    expectedRecipeRevision: recipe.revision, expectedStoreVersion: state.storeVersion, name: recipe.name,
    definition: { schema: "pkm.workflow.definition/v1", spec: { inputs: {}, outputs: {}, nodes: [
      { nodeId: "approve", kind: "pkm.gate.human/v1", config: { prompt: "Run this exact Script?", inputKind: "approval" }, dependsOn: [] },
      { nodeId: "script", kind: "pkm.step.script/v1", config: { runtime: "python", environmentId: registered.id,
        script: `import pathlib,sys\npathlib.Path(${JSON.stringify(marker)}).write_text(sys.prefix)\nprint('REAL_SCRIPT_FAILURE')\nraise SystemExit(7)`,
        cwd: root, timeoutSeconds: 10,
      }, dependsOn: [{ from: "approve", accept: ["approved"], required: true }] },
    ], completion: { requiredNodes: ["script"] } } } });
  state = await app.api("project-state"); recipe = state.recipes.find(value => value.recipeId === recipe.recipeId);
  const started = await app.review("recipe", { method: "recipe_run_start", params: {
    recipe_id: recipe.recipeId, command_id: randomUUID(), expected_revision: recipe.revision,
    expected_digest: recipe.executableDigest,
  } }, async () => true);
  const runId = started.persistedRun.runId;
  const waiting = await app.review("recipe", { method: "recipe_run_next", params: {
    run_id: runId, command_id: randomUUID(),
  } }, async () => true);
  assert.equal(waiting.next_action.kind, "request_user_input");
  assert.equal(fs.existsSync(marker), false);
  const submitted = await app.review("recipe", { method: "recipe_run_submit_input", params: {
    run_id: runId, node_id: "approve", challenge_id: waiting.next_action.challenge_id,
    response_json: '{"approved":true}', command_id: randomUUID(),
  } }, async inspection => {
    assert.equal(inspection.plans[0].spec.program, registered.python);
    assert.match(inspection.plans[0].script, /REAL_SCRIPT_FAILURE/); return true;
  });
  assert.equal(fs.readFileSync(marker, "utf8"), registered.path);
  assert.equal(submitted.execution_ok, false, "A successful transport must not fabricate a successful Script.");
  assert.equal(submitted.workerResults.script.exit_code, 7);
  assert.match(submitted.workerResults.script.stdout, /REAL_SCRIPT_FAILURE/);
  const final = await app.review("recipe", { method: "recipe_run_get", params: { run_id: runId } }, async () => true);
  assert.equal(final.persistedRun.status, "failed");
  assert.equal(app.isBusy, false); await app.drain();
});

test("supervision waits for inherited descendants and unknown timeout blocks admission instead of becoming successful drain", {
  timeout: 20000, skip: process.platform !== "linux",
}, async t => {
  const { options, python, admission, directory } = fixture(t);
  const supervisor = createAccountSystemSupervisor({ ...options, python: () => python,
    environment: () => ({ PATH: "/usr/bin:/bin", HOME: directory, TMPDIR: directory }) });
  t.after(() => supervisor.dispose());
  const started = Date.now();
  await supervisor.execute(python, ["-c", "import subprocess,sys;subprocess.Popen([sys.executable,'-c','import time;time.sleep(.2)'])"]);
  assert(Date.now() - started >= 180);
  await assert.rejects(supervisor.execute(python, ["-c", "import time;time.sleep(10)"], "", 50), /UNKNOWN.*timed out/);
  assert.match(admission.status().detail, /physical drain proof/);
  assert.throws(() => admission.assertCurrentRoot(options.root), /not current/);
  assert.equal(supervisor.isBusy, true);
  await assert.rejects(supervisor.drain(), /unknown/);
});
