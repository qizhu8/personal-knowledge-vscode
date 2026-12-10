import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { fork, execFileSync } from "node:child_process";
import { createHash, X509Certificate, randomUUID } from "node:crypto";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(new URL("./fixtures/portal-execution-host.mjs", import.meta.url));
async function setup(t) {
  const root = await mkdtemp(path.join(process.cwd(), ".portal-execution-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configs = [];
  for (const id of ["host-a", "host-b"]) {
    const directory = path.join(root, id);
    await mkdir(directory);
    await writeFile(path.join(directory, "selected.txt"), id);
    const key = path.join(directory, "identity.key"), cert = path.join(directory, "identity.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", `/CN=${id}`, "-keyout", key, "-out", cert], { stdio: "ignore" });
    const certificateSha256 = createHash("sha256").update(new X509Certificate(await readFile(cert)).raw).digest("hex");
    configs.push({ id, root: directory, key, cert, certificateSha256 });
  }
  const children = configs.map((config, index) => {
    const child = fork(fixture, { stdio: ["ignore", "ignore", "pipe", "ipc"], env: {
      PATH: process.env.PATH, HOME: config.root, PKM_PORTAL_TEST_HOST: config.id,
      ...(process.env.PKM_PORTAL_EXECUTION_MODULE ? { PKM_PORTAL_EXECUTION_MODULE: process.env.PKM_PORTAL_EXECUTION_MODULE } : {}),
      ...(process.env.PKM_PORTAL_BUILTIN_MODULE ? { PKM_PORTAL_BUILTIN_MODULE: process.env.PKM_PORTAL_BUILTIN_MODULE } : {}),
    } });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    const pending = new Map();
    child.on("message", message => {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id); clearTimeout(request.timer);
      if (message.error) request.reject(Object.assign(new Error(message.error.message), message.error));
      else request.resolve(message.result);
    });
    child.on("exit", () => {
      for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error(stderr)); }
      pending.clear();
    });
    const request = (method, input) => new Promise((resolve, reject) => {
      const id = randomUUID(), timer = setTimeout(() => {
        pending.delete(id); reject(new Error(`Host ${index} ${method} timed out: ${stderr}`));
      }, 20000);
      pending.set(id, { resolve, reject, timer }); child.send({ id, method, input });
    });
    t.after(async () => {
      if (child.exitCode !== null) return;
      const exit = once(child, "exit");
      try { await request("close"); } catch { child.kill("SIGTERM"); }
      await exit;
    });
    const remote = configs[1 - index];
    return { ...config, child, request, boot: request("boot", { ...config,
      peer: { backendId: remote.id, accountId: `account-${remote.id}`, certificateSha256: remote.certificateSha256 } }) };
  });
  await Promise.all(children.map(async child => { child.port = (await child.boot).port; }));
  return { a: children[0], b: children[1] };
}
const args = (name, arguments_, requestId) => ({ name, arguments: arguments_, ...(requestId ? { requestId } : {}) });
const receipt = result => JSON.parse(result.content);

test("ordinary canonical reads, edits, saves and processes use selected isolated TLS host and exact context receipts", async t => {
  const { a, b } = await setup(t);
  assert.notEqual(a.child.pid, b.child.pid);
  const context = await a.request("select", { port: b.port });
  assert.deepEqual({ ...context, epoch: undefined }, {
    schema: "pkm.portal.execution-context/v1", backendId: b.id, machineId: `machine-${b.id}`,
    accountId: `account-${b.id}`, root: b.root, cwd: b.root, environmentId: `environment-${b.id}`,
    sessionId: `session-${b.id}`, authorityId: `authority-${b.id}`, authorityRevision: 1, epoch: undefined,
  });
  assert((await a.request("catalog")).some(tool => tool.name === "read_file"));
  const read = receipt(await a.request("execute", args("read_file", { path: "selected.txt" })));
  assert.deepEqual(read.context, context);
  assert.equal(JSON.parse(read.content).content, b.id);
  const edit = receipt(await a.request("execute", args("replace_text", {
    path: "selected.txt", oldText: b.id, newText: "edited on selected host",
  })));
  await a.request("execute", args("save_file", { path: "selected.txt", expectedHash: JSON.parse(edit.content).afterHash }));
  assert.equal(await readFile(path.join(b.root, "selected.txt"), "utf8"), "edited on selected host");
  assert.equal(await readFile(path.join(a.root, "selected.txt"), "utf8"), a.id);
  const command = receipt(await a.request("execute", args("run_process", { program: process.execPath,
    arguments: ["-e", "console.log(JSON.stringify({cwd:process.cwd(),home:process.env.HOME,excluded:process.env.PKM_PORTAL_TEST_HOST,pid:process.pid}));require('fs').writeFileSync('executed.txt','once')"],
    timeoutSeconds: 5 })));
  const output = JSON.parse(JSON.parse(command.content).stdout);
  assert.equal(output.cwd, b.root);
  assert.equal(output.home, b.root);
  assert.equal(output.excluded, undefined, "receiver's original environment filtering is preserved");
  assert.notEqual(output.pid, a.child.pid);
  assert.equal(await readFile(path.join(b.root, "executed.txt"), "utf8"), "once");
  await assert.rejects(readFile(path.join(a.root, "executed.txt")), { code: "ENOENT" });
  const wrapped = JSON.parse(await a.request("wrapped", args("read_file", { path: "selected.txt" })));
  assert.equal(JSON.parse(wrapped.content).content, "edited on selected host");
  assert.equal((await a.request("counts")).localCalls, 0);
  assert.equal((await b.request("counts")).permissions, 3);
  await assert.rejects(a.request("execute", args("start_debugging", {})), { code: "PORTAL_TOOL_UNAVAILABLE" });
  await assert.rejects(a.request("wrongOwner"), { code: "PORTAL_TARGET_UNAVAILABLE" });
  // Independent reverse selection uses A's own account, environment and Root.
  await b.request("select", { port: a.port });
  const reverse = receipt(await b.request("execute", args("read_file", { path: "selected.txt" })));
  assert.equal(JSON.parse(reverse.content).content, a.id);
  assert.equal(reverse.context.accountId, "account-host-a");
});

test("pairing/catalog do not grant execution or data sharing; replay, owner fencing and disconnect cannot run locally", async t => {
  const { a, b } = await setup(t);
  await a.request("select", { port: b.port });
  await a.request("disclosure", { allowed: false });
  await assert.rejects(a.request("execute", args("read_file", { path: "selected.txt" })), { code: "PORTAL_DISCLOSURE_DENIED" });
  assert.equal((await b.request("counts")).executions, 0);
  await a.request("disclosure", { allowed: true });
  await b.request("deny", { value: true });
  await assert.rejects(a.request("execute", args("read_file", { path: "selected.txt" })), { code: "PORTAL_AUTHORITY_DENIED" });
  assert.equal((await b.request("counts")).executions, 0);
  await b.request("deny", { value: false });
  const id = randomUUID();
  await a.request("execute", args("run_process", { program: process.execPath,
    arguments: ["-e", "require('fs').appendFileSync('once.txt','1')"], timeoutSeconds: 5 }, id));
  await assert.rejects(a.request("execute", args("run_process", { program: process.execPath,
    arguments: ["-e", "require('fs').appendFileSync('once.txt','1')"], timeoutSeconds: 5 }, id)),
  { code: "PORTAL_TARGET_UNAVAILABLE" });
  assert.equal(await readFile(path.join(b.root, "once.txt"), "utf8"), "1");
  await b.request("fence");
  await assert.rejects(a.request("execute", args("read_file", { path: "selected.txt" })), { code: "PORTAL_TARGET_UNAVAILABLE" });
  await a.request("disconnect");
  await assert.rejects(a.request("execute", args("read_file", { path: "selected.txt" })), { code: "PORTAL_TARGET_UNAVAILABLE" });
  await assert.rejects(a.request("wrapped", args("read_file", { path: "selected.txt" })), { code: "PORTAL_TARGET_UNAVAILABLE" });
  assert.equal((await a.request("counts")).localCalls, 0);
  // Explicit local selection invalidates the old turn's catalog/executor fence.
  await a.request("local");
  await assert.rejects(a.request("execute", args("read_file", { path: "selected.txt" })), { code: "PORTAL_TARGET_UNAVAILABLE" });
  assert.equal((await a.request("counts")).localCalls, 0);
});

test("selection requires the exact receiver-issued account/Root/environment/authority context", async t => {
  for (const patch of [{ accountId: "wrong-account" }, { root: "/unselected-root" }, { environmentId: "other-env" }, { authorityRevision: 2 }]) {
    const { a, b } = await setup(t);
    await assert.rejects(a.request("select", { port: b.port, patch }), { code: "PORTAL_TARGET_UNAVAILABLE" });
    assert.equal((await b.request("counts")).executions, 0);
  }
});

test("connection loss during execution stays unknown, requires fresh selection, and never resends the original request", async t => {
  const { a, b } = await setup(t);
  const original = await a.request("select", { port: b.port });
  const id = randomUUID();
  const command = args("run_process", { program: process.execPath, timeoutSeconds: 15,
    arguments: ["-e", "require('fs').appendFileSync('started.txt','1');setTimeout(()=>require('fs').writeFileSync('late.txt','must-not-run'),10000)"] }, id);
  const executing = a.request("execute", command);
  const outcome = assert.rejects(executing, { code: "PORTAL_OUTCOME_UNKNOWN", effect: "unknown" });
  const deadline = Date.now() + 5000;
  while (true) {
    try { await readFile(path.join(b.root, "started.txt")); break; }
    catch (error) { if (error.code !== "ENOENT" || Date.now() > deadline) throw error; }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await b.request("disconnect");
  await outcome;
  await assert.rejects(a.request("execute", args("read_file", { path: "selected.txt" })), { code: "PORTAL_TARGET_UNAVAILABLE" });
  const fresh = await a.request("select", { port: b.port });
  assert.notEqual(fresh.epoch, original.epoch);
  await assert.rejects(a.request("execute", command), { code: "PORTAL_TARGET_UNAVAILABLE" });
  assert.equal(await readFile(path.join(b.root, "started.txt"), "utf8"), "1");
  assert.equal((await a.request("counts")).localCalls, 0);
  await assert.rejects(readFile(path.join(b.root, "late.txt")), { code: "ENOENT" });
});

test("native certificate-to-backend pin mismatch rejects the target without reaching an executor", async t => {
  const { a, b } = await setup(t);
  await assert.rejects(a.request("select", { port: b.port, wrongPin: true }), { code: "PORTAL_PEER_AUTHENTICATION_FAILED" });
  assert.equal((await a.request("counts")).localCalls, 0);
  assert.equal((await b.request("counts")).executions, 0);
});

const developmentTask = () => ({
  sourceRoot: "/reviewed/source-root", projectId: "project", workItemId: "task",
  attemptId: randomUUID(), chatId: "controller-turn", agentId: "manager",
  specificationDigest: "a".repeat(64), inputDigest: "b".repeat(64), executionContextDigest: "c".repeat(64),
});
async function awaitObservedStart(host) {
  const deadline = Date.now() + 5000;
  while (true) {
    try { await readFile(path.join(host.root, "observed-started.txt")); return; }
    catch (error) { if (error.code !== "ENOENT" || Date.now() > deadline) throw error; }
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test("observed TLS execution retains real receiver custody after caller cancellation and transport timeout", async t => {
  for (const cancel of ["caller", "timeout"]) {
    const { a, b } = await setup(t);
    const context = await a.request("select", { port: b.port, ...(cancel === "timeout" ? { timeoutMs: 200 } : {}) });
    const task = developmentTask(), requestId = randomUUID();
    await a.request("observedStart", { developmentTask: task, requestId });
    await awaitObservedStart(b);
    if (cancel === "caller") await a.request("observedCancel");
    const publicResult = await a.request("observedPublic");
    assert.equal(publicResult.effect, "unknown");
    assert.equal((await a.request("counts")).activity, 1);
    assert.equal((await a.request("counts")).observedSettled, false);
    await assert.rejects(readFile(path.join(b.root, "observed-result.txt")), { code: "ENOENT" });
    await b.request("observedRelease");
    const actual = await a.request("observedSettlement");
    assert.equal(actual.status, "complete");
    assert.deepEqual(actual.receipt.context, context);
    assert.deepEqual(actual.receipt.developmentTask, task);
    assert.equal(actual.receipt.requestId, requestId);
    assert.equal(actual.receipt.argumentsDigest, createHash("sha256").update("{}").digest("hex"));
    assert.equal(actual.receipt.settlement.outcome, "complete");
    assert.equal(await readFile(path.join(b.root, "observed-result.txt"), "utf8"), "actually-finished");
    assert.equal((await a.request("counts")).activity, 0);
    await a.request("observedStart", { developmentTask: task, requestId });
    assert.equal((await a.request("observedPublic")).code, "PORTAL_TARGET_UNAVAILABLE");
    assert.equal((await b.request("counts")).executions, 1, "The original request is never replayed.");
  }
});

test("observed connection loss remains quarantined even when the receiver finishes, and legacy producers cannot attest", async t => {
  const { a, b } = await setup(t);
  await a.request("select", { port: b.port });
  const task = developmentTask();
  await a.request("observedStart", { developmentTask: task, requestId: randomUUID(), name: "read_file" });
  assert.equal((await a.request("observedSettlement")).status, "failed");
  assert.equal((await b.request("counts")).executions, 0, "A catalog is not raw-settlement authority.");
  await a.request("observedStart", { developmentTask: task, requestId: randomUUID() });
  await awaitObservedStart(b);
  await a.request("disconnect");
  assert.equal((await a.request("observedSettlement")).status, "unknown");
  assert.equal((await a.request("counts")).activity, 1);
  await b.request("observedRelease");
  assert.equal((await a.request("observedSettlement")).status, "unknown", "Disconnected receivers cannot mint a trusted late receipt.");
  assert.equal((await a.request("counts")).localCalls, 0);
});

test("observed cancellation before producer entry returns a terminal no-effects receipt, not a forever-admitted claim", async t => {
  const { a, b } = await setup(t);
  await a.request("select", { port: b.port });
  await b.request("holdAuthorization");
  await a.request("observedStart", { developmentTask: developmentTask(), requestId: randomUUID() });
  const untilCount = async name => {
    const deadline = Date.now() + 5000;
    while (!(await b.request("counts"))[name]) {
      if (Date.now() > deadline) throw new Error("Receiver authorization did not reach its explicit barrier.");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  await untilCount("authorizationEntered");
  await a.request("observedCancel");
  await untilCount("authorizationCancelled");
  assert.equal((await a.request("observedPublic")).effect, "unknown");
  assert.equal((await a.request("counts")).observedSettled, false);
  await b.request("releaseAuthorization");
  const actual = await a.request("observedSettlement");
  assert.equal(actual.status, "complete");
  assert.equal(actual.receipt.settlement.outcome, "failed");
  assert.match(actual.receipt.settlement.evidence.join(), /producer was not started/);
  assert.equal((await b.request("counts")).executions, 0);
  assert.equal((await a.request("counts")).activity, 0);
});
