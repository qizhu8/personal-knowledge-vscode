import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { inspectCompatibilityGatewayRecovery as inspect, recoverCompatibilityGateway as recover } from "../dist/compatibility-gateway-recovery.js";
import { originalMcpBrokerProcessPin } from "../dist/original-mcp-relay.js";

const require = createRequire(import.meta.url);
const { acquireLinuxRootWriterFence } = require("../legacy/dist/runtime/linux-root-writer-fence.js");

async function fixture(t, options = {}) {
  const evidence = resolve(".pkm-test-evidence");
  await mkdir(evidence, { mode: 0o700, recursive: true });
  const base = await mkdtemp(join(evidence, "manual-recovery-")), root = join(base, "library");
  await mkdir(root, { mode: 0o700 });
  const worker = join(base, "owner.mjs");
  await writeFile(worker, `
import {acquireCompatibilityGatewayCustody} from ${JSON.stringify(new URL("../dist/compatibility-gateway-custody.js", import.meta.url).href)};
process.on("message",()=>{});
const custody=await acquireCompatibilityGatewayCustody(process.argv[2],${options.admission
    ? 'async root=>{process.send({ready:true});await new Promise(()=>{});}'
    : 'root=>({root,mode:"shared",assertHeld(){},release(){}})'});
${options.operation ? `await custody.beginRecoveryEvidence("operation","test:uncertain-write");` : ""}
${options.peer ? `await custody.beginRecoveryEvidence("participant","test:peer",${JSON.stringify(originalMcpBrokerProcessPin())});` : ""}
process.on("message",async message=>{
  if(message!=="clean")return;
  try{await custody.release(true);process.send({clean:true});}
  catch(error){process.send({error:error.message});}
});
process.send({ready:true});
`);
  const child = fork(worker, [root], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let errors = "";
  child.stderr.on("data", bytes => { errors += bytes; });
  const exited = new Promise(resolve => child.once("exit", resolve));
  const crash = async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await exited; };
  t.after(async () => { await crash(); await rm(base, { recursive: true, force: true }); });
  await new Promise((resolve, reject) => {
    child.once("message", resolve);
    child.once("error", reject);
    child.once("exit", () => reject(Error(errors)));
  });
  const directory = join(root, ".pkm/state/compatibility-gateway");
  const marker = join(directory, "owner-pending.json");
  return { base, root, directory, marker, crash, clean: () => new Promise(resolve => {
    child.once("message", resolve); child.send("clean");
  }) };
}

test("manual recovery refuses a live custody owner and leaves its evidence untouched", async t => {
  const f = await fixture(t);
  const before = await readFile(f.marker);
  const review = await inspect(f.root);
  assert.equal(review.recoverable, false);
  assert.equal(review.processes[0].state, "live");
  await assert.rejects(recover(f.root, review.reviewSha256), /guard.*unavailable|already held/);
  assert.deepEqual(await readFile(f.marker), before);
});

test("dead idle owner recovery archives evidence exactly once under competing confirmations", async t => {
  const f = await fixture(t);
  const before = await readFile(f.marker);
  await f.crash();
  const review = await inspect(f.root);
  assert.equal(review.recoverable, true);
  const results = await Promise.allSettled([recover(f.root, review.reviewSha256), recover(f.root, review.reviewSha256)]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const receipt = results.find(result => result.status === "fulfilled").value;
  assert.deepEqual(await readFile(join(receipt.archive, "owner-pending.json")), before);
  assert.equal(JSON.parse(await readFile(join(receipt.archive, "review.json"))).automaticReplay, false);
  await assert.rejects(readFile(f.marker), { code: "ENOENT" });
});

test("a live peer blocks dead-owner recovery; admitted peer identity is not silently discarded", async t => {
  const f = await fixture(t, { peer: true, operation: true });
  await f.crash();
  const review = await inspect(f.root);
  assert.equal(review.recoverable, false);
  assert(review.reasons.some(reason => /test:peer: live/.test(reason)));
  await assert.rejects(recover(f.root, review.reviewSha256), /test:peer: live/);
  await assert.rejects(recover(f.root, review.reviewSha256, {
    decision: "abandon-without-replay", operationIds: review.unresolved.map(item => item.id), reason: "Explicit test review.",
  }), /test:peer: live/);
  assert.equal((await readdir(f.directory)).some(name => name.startsWith("recovered-")), false);
});

test("uncertain operation survives dead-owner recovery refusal with actionable evidence", async t => {
  const f = await fixture(t, { operation: true });
  await f.crash();
  const review = await inspect(f.root);
  assert.equal(review.recoverable, false);
  assert.equal(review.unresolved.length, 1);
  assert.equal(JSON.parse(await readFile(review.unresolved[0].evidence)).label, "test:uncertain-write");
  await assert.rejects(recover(f.root, review.reviewSha256), /Unresolved operation.*test:uncertain-write/);
  await readFile(f.marker);
  await readFile(review.unresolved[0].evidence);
});

test("explicit UNKNOWN abandonment archives the decision but never invents completion or replays work", async t => {
  const f = await fixture(t, { operation: true });
  await f.crash();
  const before = await readFile(f.marker), review = await inspect(f.root);
  const evidence = await readFile(review.unresolved[0].evidence);
  const names = await readdir(join(f.directory, `evidence-${review.owner}`));
  assert.equal(review.recoverable, false);
  assert.equal(review.abandonableUnknown, true);
  const decision = { decision: "abandon-without-replay", operationIds: review.unresolved.map(item => item.id),
    reason: "Human accepts unknown effects; do not retry or roll back." };
  const result = JSON.parse(await new Promise((resolve, reject) => execFile(process.execPath,
    [new URL("../dist/compatibility-gateway-recovery-cli.js", import.meta.url).pathname,
      "recover", f.root, "--confirm", review.reviewSha256,
      "--abandon-unknown", decision.operationIds.join(","), "--reason", decision.reason],
    { timeout: 15_000 }, (error, stdout, stderr) => error ? reject(Error(stderr || error.message)) : resolve(stdout))));
  const receipt = JSON.parse(await readFile(join(result.archive, "review.json")));
  assert.equal(receipt.recoverable, false, "Original review must not be rewritten as a clean outcome.");
  assert.deepEqual(receipt.unresolved, review.unresolved);
  assert.equal(receipt.unknownResolution.effects, "UNKNOWN");
  assert.equal(receipt.unknownResolution.decision, decision.decision);
  assert.equal(receipt.unknownResolution.reason, decision.reason);
  assert.equal(receipt.unknownResolution.reviewSha256, review.reviewSha256);
  assert.deepEqual(receipt.unknownResolution.operationIds, decision.operationIds);
  assert.equal(result.automaticReplay, false);
  assert.deepEqual(result.abandonedUnknown, review.unresolved);
  assert.deepEqual(await readFile(join(result.archive, "owner-pending.json")), before);
  assert.deepEqual(await readFile(review.unresolved[0].evidence), evidence);
  assert.deepEqual(await readdir(join(f.directory, `evidence-${review.owner}`)), names);
  await assert.rejects(readFile(f.marker), { code: "ENOENT" });
  await assert.rejects(recover(f.root, review.reviewSha256, decision), /ENOENT/);
});

test("UNKNOWN review rejects missing, duplicated, unrelated and stale operation confirmation", async t => {
  const f = await fixture(t, { operation: true });
  await f.crash();
  const before = await readFile(f.marker), review = await inspect(f.root);
  const id = review.unresolved[0].id;
  for (const [operationIds, reason] of [[[], "Reviewed"], [[id, id], "Reviewed"], [[randomUUID()], "Reviewed"], [[id], "   "]]) {
    await assert.rejects(recover(f.root, review.reviewSha256, {
      decision: "abandon-without-replay", operationIds, reason,
    }));
  }
  const decision = { decision: "abandon-without-replay", operationIds: [id], reason: "Reviewed unknown." };
  await assert.rejects(recover(f.root, "0".repeat(64), decision), /review changed/);
  const fence = acquireLinuxRootWriterFence(f.root, "shared", 1_000);
  try { await assert.rejects(recover(f.root, review.reviewSha256, decision), /fence|flock/i); }
  finally { fence.release(); }
  assert.deepEqual(await readFile(f.marker), before);
  assert.equal((await readdir(f.directory)).some(name => name.startsWith("recovered-")), false);
  await mkdir(join(f.root, ".pkm/state/managed-writer-session"), { mode: 0o700 });
  const blocked = await inspect(f.root);
  await assert.rejects(recover(f.root, blocked.reviewSha256, decision), /native writer-session journals/);
  assert.deepEqual(await readFile(f.marker), before);
});

test("UNKNOWN abandonment cannot ignore an independently live operation process", async t => {
  const f = await fixture(t, { operation: true });
  await f.crash();
  const before = await readFile(f.marker), original = await inspect(f.root);
  const event = JSON.parse(await readFile(original.unresolved[0].evidence));
  event.process = originalMcpBrokerProcessPin();
  await writeFile(original.unresolved[0].evidence, JSON.stringify(event), { mode: 0o600 });
  const review = await inspect(f.root);
  assert.equal(review.abandonableUnknown, false);
  await assert.rejects(recover(f.root, review.reviewSha256, {
    decision: "abandon-without-replay", operationIds: [event.id], reason: "Explicit review cannot override live pins.",
  }), /test:uncertain-write: live/);
  assert.deepEqual(await readFile(f.marker), before);
});

test("interrupted UNKNOWN release retains pending admission and a durable decision before retry", async t => {
  const f = await fixture(t, { operation: true });
  await f.crash();
  const before = await readFile(f.marker), review = await inspect(f.root);
  const decision = { decision: "abandon-without-replay", operationIds: review.unresolved.map(item => item.id),
    reason: "Explicit reviewed abandonment." };
  const worker = join(f.base, "interrupted-recovery.mjs");
  await writeFile(worker, `
import fs from "node:fs";
import {syncBuiltinESMExports} from "node:module";
const rename=fs.promises.rename;
fs.promises.rename=async (source,destination)=>{
  if(source.endsWith("/owner-pending.json"))throw Error("Injected pre-release interruption");
  return rename(source,destination);
};
syncBuiltinESMExports();
const {recoverCompatibilityGateway:recover}=await import(${JSON.stringify(new URL("../dist/compatibility-gateway-recovery.js", import.meta.url).href)});
try{await recover(${JSON.stringify(f.root)},${JSON.stringify(review.reviewSha256)},${JSON.stringify(decision)});process.send({unexpectedSuccess:true});}
catch(error){process.send({error:error.message});}
process.disconnect();
`);
  const child = fork(worker, [], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  const exited = new Promise(resolve => child.once("exit", resolve));
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await exited; });
  const outcome = await new Promise((resolve, reject) => {
    child.once("message", resolve); child.once("error", reject);
    child.once("exit", () => reject(Error("Recovery worker exited without a result.")));
  });
  await exited;
  assert.match(outcome.error, /Injected pre-release interruption/);
  assert.deepEqual(await readFile(f.marker), before);
  const archive = (await readdir(f.directory)).find(name => name.startsWith("recovered-"));
  const receipt = JSON.parse(await readFile(join(f.directory, archive, "review.json")));
  assert.equal(receipt.unknownResolution.effects, "UNKNOWN");
  assert.deepEqual(receipt.unknownResolution.operationIds, decision.operationIds);
  assert.equal((await inspect(f.root)).recoverable, false);
  const { acquireColdCompatibilityGatewayCustody } = await import("../dist/compatibility-gateway-custody.js");
  await assert.rejects(acquireColdCompatibilityGatewayCustody(f.root), /explicit recovery/);
  assert.equal((await recover(f.root, review.reviewSha256, decision)).automaticReplay, false);
});

test("even an explicitly requested clean close cannot discard outstanding operation evidence", async t => {
  const f = await fixture(t, { operation: true });
  assert.match((await f.clean()).error, /Pending compatibility operations or participants/);
  await readFile(f.marker);
  await f.crash();
  assert.equal((await inspect(f.root)).unresolved[0].label, "test:uncertain-write");
});

test("lost predecessor admission remains an unresolved operation after the service dies", async t => {
  const f = await fixture(t, { admission: true });
  await f.crash();
  const review = await inspect(f.root);
  assert.equal(review.recoverable, false);
  assert.equal(review.unresolved[0].label, "custody:legacy-writer-admission");
  await assert.rejects(recover(f.root, review.reviewSha256), /legacy-writer-admission/);
});

test("independent native writer sessions and old uninstrumented custody cannot be silently cleared", async t => {
  const f = await fixture(t);
  await f.crash();
  await mkdir(join(f.root, ".pkm/state/managed-writer-session"), { mode: 0o700 });
  const review = await inspect(f.root);
  assert.equal(review.recoverable, false);
  await assert.rejects(recover(f.root, review.reviewSha256), /native writer-session journals/);
  const marker = JSON.parse(await readFile(f.marker));
  delete marker.recoverySchema;
  await writeFile(f.marker, JSON.stringify(marker));
  await assert.rejects(inspect(f.root), /missing\/unsupported process or recovery evidence/);
  assert.equal(JSON.parse(await readFile(f.marker)).owner, marker.owner);
});

for (const state of ["replacement-pid", "unverifiable-boot"]) {
  test(`manual recovery refuses ${state} rather than treating a failed PID probe as death`, async t => {
    const f = await fixture(t, { operation: true });
    await f.crash();
    const marker = JSON.parse(await readFile(f.marker));
    marker.process = originalMcpBrokerProcessPin();
    if (state === "replacement-pid") marker.process.startTimeTicks = String(BigInt(marker.process.startTimeTicks) + 1n);
    else marker.process.bootId = randomUUID();
    await writeFile(f.marker, JSON.stringify(marker));
    const review = await inspect(f.root);
    assert.equal(review.processes[0].state, state);
    await assert.rejects(recover(f.root, review.reviewSha256), new RegExp(state));
    await assert.rejects(recover(f.root, review.reviewSha256, {
      decision: "abandon-without-replay", operationIds: review.unresolved.map(item => item.id), reason: "Explicit test review.",
    }), new RegExp(state));
  });
}

test("review changes and a newly held root writer fence both refuse recovery", { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  await f.crash();
  const review = await inspect(f.root);
  const fence = acquireLinuxRootWriterFence(f.root, "shared", 1_000);
  try { await assert.rejects(recover(f.root, review.reviewSha256), /fence|flock/i); }
  finally { fence.release(); }
  const owner = JSON.parse(await readFile(f.marker)).owner, id = randomUUID();
  await writeFile(join(f.directory, `evidence-${owner}`, `${id}.begin.json`), JSON.stringify({
    schema: "pkm.compatibility-recovery-event/v1", owner, id, category: "operation", label: "arrived-after-inspect",
    process: originalMcpBrokerProcessPin(),
  }), { mode: 0o600 });
  await assert.rejects(recover(f.root, review.reviewSha256), /review changed/);
  assert.equal((await inspect(f.root)).recoverable, false);
});
