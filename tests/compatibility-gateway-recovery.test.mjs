import assert from "node:assert/strict";
import { execFile, fork, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { inspectCompatibilityGatewayRecovery as inspect, recoverCompatibilityGateway as recover } from "../dist/compatibility-gateway-recovery.js";
import { openCompatibilityRuntimeSelection } from "../dist/compatibility-runtime-selection.js";
import { originalMcpBrokerProcessPin } from "../dist/original-mcp-relay.js";
import { createOriginalMcpColdComponentFixture } from "../dist/original-mcp-component-recovery.js";
import { inspectNativeWriterRecovery, archiveNativeWriterSession, archiveNativeWriterSessionComponent,
  inspectArchivedNativeWriterProfile, inspectArchivedNativeWriterProfileComponent } from "../dist/native-writer-recovery.js";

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

async function activeSelection(f, changes = {}) {
  const stat = fs.lstatSync(f.root, { bigint: true });
  const business = { generation: randomUUID(), runtimeBuild: "a".repeat(64) };
  const record = { schema: "pkm.runtime-selection/v1", root: f.root, device: String(stat.dev), inode: String(stat.ino),
    business, phase: "active", selected: { ...business, kind: "canonical-business" },
    payloads: [{ generation: randomUUID(), runtimeBuild: "b".repeat(64), extensionPath: join(f.base, "retained"),
      version: "1.0.0", catalogVersion: 1, storageVersion: "original/v1" }],
    selectionRevision: randomUUID(), ...changes };
  const bytes = Buffer.from(JSON.stringify(record)), filename = join(f.directory, "runtime-selection.json");
  await writeFile(filename, bytes, { mode: 0o600 });
  return { filename, bytes, record, decision: { decision: "resume-exact-published-canonical-selection",
    selectionSha256: createHash("sha256").update(bytes).digest("hex"), business } };
}

test("explicit published selection recovery preserves exact authority and rollback candidates without inventing clean shutdown", async t => {
  const f = await fixture(t), selection = await activeSelection(f);
  await f.crash();
  const review = await inspect(f.root);
  const receipt = await recover(f.root, review.reviewSha256, undefined, selection.decision);
  assert.deepEqual(await readFile(join(receipt.archive, "runtime-selection.previous.json")), selection.bytes);
  const opened = openCompatibilityRuntimeSelection(f.root, selection.record.business, () => {});
  assert.equal(opened.record.phase, "recovered");
  assert.deepEqual(opened.record.selected, selection.record.selected);
  assert.deepEqual(opened.record.payloads, selection.record.payloads);
  assert.equal(opened.record.selectionRevision, selection.record.selectionRevision);
  const auditPath = join(receipt.archive, "review.json"), auditBytes = await readFile(auditPath);
  await writeFile(auditPath, Buffer.concat([auditBytes, Buffer.from(" ")]), { mode: 0o600 });
  assert.throws(() => openCompatibilityRuntimeSelection(f.root, selection.record.business, () => {}), /audit changed/);
  await writeFile(auditPath, auditBytes, { mode: 0o600 });
  await opened.write({ selected: opened.record.selected, payloads: opened.record.payloads,
    selectionRevision: opened.record.selectionRevision, phase: "active" });
  assert.throws(() => openCompatibilityRuntimeSelection(f.root, selection.record.business, () => {}), /explicit recovery/);
});

test("published selection recovery refuses switching, changed identity and stale bytes without releasing custody", async t => {
  for (const mode of ["switching", "host-runtime", "stale", "business"]) await t.test(mode, async t => {
    const f = await fixture(t), selection = await activeSelection(f,
      mode === "switching" ? { phase: "switching" } : {});
    if (mode === "host-runtime") {
      selection.record.selected.kind = "host-runtime";
      selection.bytes = Buffer.from(JSON.stringify(selection.record));
      await writeFile(selection.filename, selection.bytes);
      selection.decision.selectionSha256 = createHash("sha256").update(selection.bytes).digest("hex");
    }
    if (mode === "stale") selection.decision.selectionSha256 = "0".repeat(64);
    if (mode === "business") selection.decision.business = { ...selection.record.business, generation: randomUUID() };
    await f.crash();
    const marker = await readFile(f.marker), review = await inspect(f.root);
    await assert.rejects(recover(f.root, review.reviewSha256, undefined, selection.decision),
      /review changed|interrupted switching/);
    assert.deepEqual(await readFile(f.marker), marker);
    assert.deepEqual(await readFile(selection.filename), selection.bytes);
  });
});

test("published selection recovery cannot reinterpret an explicitly abandoned tool UNKNOWN as settled work", async t => {
  const f = await fixture(t, { operation: true }), selection = await activeSelection(f);
  await f.crash();
  const review = await inspect(f.root);
  await assert.rejects(recover(f.root, review.reviewSha256, {
    decision: "abandon-without-replay", operationIds: review.unresolved.map(item => item.id), reason: "Exact test review.",
  }, selection.decision), /requires settled operation evidence/);
  assert.deepEqual(await readFile(selection.filename), selection.bytes);
});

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

async function nativeFixture(t, live = false, completedAccount = false, abandonedAccount = false) {
  const parent = join(homedir(), ".local/state/pkm-v5-recovery");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const fixture = await createOriginalMcpColdComponentFixture(join(parent, `native-review-${randomUUID()}`));
  const application = join(fixture.directory, "application");
  if (completedAccount || abandonedAccount) await mkdir(application, { mode: 0o700 });
  const profileId = completedAccount || abandonedAccount
    ? createHash("sha256").update(`account-application:${application}`).digest("hex") : "a".repeat(64);
  const worker = join(fixture.directory, "native-owner.cjs");
  await writeFile(worker, `
const {bootstrapCompatibleManagedProfile,closeManagedWriterAdmission,bindManagedProfileHostAdmission,completeManagedProfile}=require(${JSON.stringify(resolve("legacy/dist/runtime/managed-writer-session.js"))});
process.on("message",message=>{if(message==="exit")process.disconnect();});
(async()=>{
const root=process.argv[2],{registration}=bootstrapCompatibleManagedProfile(root,${JSON.stringify(profileId)},true);
${completedAccount ? `
const {HostWriterAdmission}=require(${JSON.stringify(resolve("legacy/dist/runtime/host-writer-admission.js"))});
const admission=new HostWriterAdmission(root,()=>root);
bindManagedProfileHostAdmission(root,registration,admission);
await admission.drain();
completeManagedProfile(root,registration);
bootstrapCompatibleManagedProfile(root,"b".repeat(64),true);
` : ""}
closeManagedWriterAdmission(process.argv[2],registration.sessionId);
process.send({ready:true});
})().catch(error=>{console.error(error);process.exit(1);});
`);
  const child = fork(worker, [fixture.root], { cwd: fixture.directory, stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let errors = "";
  child.stderr.on("data", bytes => { errors += bytes; });
  const exited = new Promise(resolve => child.once("exit", resolve));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await exited;
    await rm(fixture.directory, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => {
    child.once("message", resolve); child.once("error", reject);
    child.once("exit", () => reject(Error(errors || "Native fixture exited before enrollment.")));
  });
  const stop = async () => { child.send("exit"); await exited; };
  if (!live) await stop();
  const review = await inspectNativeWriterRecovery(fixture.root);
  const decision = { decision: "archive-unknown-without-replay", sessionId: review.sessionId,
    operationIds: review.unresolved.map(item => item.operationId), reason: "Explicit component review; effects remain unknown.",
    acknowledgeUnknownEffects: true, acknowledgeNotDrained: true, acknowledgeSeparateCutoverReview: true };
  const directory = join(fixture.root, ".pkm/state", review.namespace);
  return { fixture, review, decision, directory, stop, application, profileId };
}

test("native recovery preserves a long-lived journal and individually reviewed UNKNOWNs through archive readback", {
  timeout: 120000,
}, async t => {
  const f = await nativeFixture(t);
  const operations = join(f.directory, "operations");
  const record = (operationId, phase) => ({ schema: "pkm.managed-writer-session/v1",
    sessionId: f.review.sessionId, operationId, phase, kind: "retrieval-request" });
  for (let index = 0; index < 10001; index++) {
    const id = randomUUID();
    for (const phase of ["pending", "complete"])
      fs.writeFileSync(join(operations, `${id}.${phase}`), JSON.stringify(record(id, phase)), { mode: 0o600 });
  }
  for (let index = 0; index < 278; index++) {
    const id = randomUUID();
    fs.writeFileSync(join(operations, `${id}.pending`), JSON.stringify(record(id, "pending")), { mode: 0o600 });
  }
  const review = await inspectNativeWriterRecovery(f.fixture.root);
  assert.equal(review.unresolved.length, 279);
  assert.equal(review.unattributed.length, 278);
  assert.equal(review.manualProducerReviewEligible, true);
  const decision = { ...f.decision, operationIds: review.unresolved.map(item => item.operationId),
    maintenanceScope: "session-metadata-only", acknowledgeNotRootQuiescent: true,
    unattributedOperations: review.unattributed.map(item => ({ operationId: item.operationId, kind: item.kind,
      acknowledgeProducerIdentityUnavailable: true, reason: "Exact component UNKNOWN accepted without replay." })) };
  await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, review.reviewSha256, {
    ...decision, unattributedOperations: decision.unattributedOperations.slice(1),
  }), /risk review|separate exact operator/);
  const result = await archiveNativeWriterSessionComponent(f.fixture, review.reviewSha256, decision);
  assert.equal((await readdir(join(result.archive, "journal/operations"))).length, 20281);
  const receipt = JSON.parse(await readFile(join(result.archive, "review.json")));
  assert.deepEqual(receipt.unresolved, review.unresolved);
  assert.deepEqual(receipt.decision, decision);
  const archived = await inspectArchivedNativeWriterProfileComponent(f.fixture, result.archive,
    review.reviewSha256, review.sessionId, f.profileId, "session-metadata-only", "abandoned-unknown");
  assert.equal(archived.profileUnknownExplicitlyAbandoned, true);
  assert.equal(archived.originalProfileCompletionRecorded, false);
  assert.equal(archived.effects, "UNKNOWN");
});

test("native recovery refuses live producers, copied fixture authority and unreviewed decisions", async t => {
  const f = await nativeFixture(t, true);
  assert.equal(f.review.archiveEligible, false);
  await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, f.decision), /live/);
  await assert.rejects(archiveNativeWriterSession(f.fixture.root, f.review.reviewSha256, {
    ...f.decision, maintenanceScope: "session-metadata-only", acknowledgeNotRootQuiescent: true,
  }), /live/);
  await f.stop();
  const review = await inspectNativeWriterRecovery(f.fixture.root);
  assert.equal(review.archiveEligible, true);
  await assert.rejects(archiveNativeWriterSessionComponent({ ...f.fixture }, review.reviewSha256, f.decision), /FIXTURE/);
  for (const decision of [
    { ...f.decision, operationIds: [] }, { ...f.decision, operationIds: [randomUUID()] },
    { ...f.decision, operationIds: [...f.decision.operationIds, ...f.decision.operationIds] },
    { ...f.decision, sessionId: randomUUID() }, { ...f.decision, acknowledgeNotDrained: false },
  ]) await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, review.reviewSha256, decision));
  await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, f.decision), /review changed/);
  assert.equal((await readdir(join(f.directory, "operations"))).length, 1);
});

test("original completion clears only that live profile's journal blocker, never another profile or offline inventory", async t => {
  const f = await nativeFixture(t, true, true);
  const completed = f.review.processes.find(item => item.profileId === f.profileId);
  const outstanding = f.review.processes.find(item => item.profileId !== f.profileId);
  assert.equal(completed.state, "live");
  assert.equal(outstanding.state, "live");
  assert.equal(completed.process.pid, outstanding.process.pid);
  assert(!f.review.unresolved.some(item => item.operationId === completed.operationId));
  assert(f.review.unresolved.some(item => item.operationId === outstanding.operationId));
  assert(!f.review.reasons.some(reason => reason.startsWith(`Native profile ${completed.operationId}:`)));
  assert(f.review.reasons.some(reason => reason.startsWith(`Native profile ${outstanding.operationId}: live`)));
  assert.equal(f.review.archiveEligible, false);
  assert.equal(f.review.manualProducerReviewEligible, false);
  assert.equal(f.review.requiresOfflineInventory, true);
  await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, f.decision),
    new RegExp(`Native profile ${outstanding.operationId}: live`));
  await f.stop();
  assert.equal((await inspectNativeWriterRecovery(f.fixture.root)).archiveEligible, true);
});

test("native archival preserves exact UNKNOWN evidence, never completes a writer and commits only once", async t => {
  const f = await nativeFixture(t);
  const snapshots = new Map(await Promise.all(Object.keys(f.review.files).map(async file =>
    [file, await readFile(join(f.directory, file))])));
  const results = await Promise.allSettled([
    archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, f.decision),
    archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, f.decision),
  ]);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  const result = results.find(result => result.status === "fulfilled").value;
  assert.equal(result.effects, "UNKNOWN");
  assert.equal(result.registeredWritersDrained, false);
  assert.equal(result.cutoverAuthorized, false);
  assert.equal(result.automaticReplay, false);
  assert.equal(result.componentOnly, true);
  assert.equal(result.requiresSeparateOwnerReconfiguration, true);
  for (const [file, before] of snapshots) assert.deepEqual(await readFile(join(result.archive, "journal", file)), before);
  assert.equal((await readdir(join(result.archive, "journal/operations"))).some(name => name.endsWith(".complete")), false);
  const receipt = JSON.parse(await readFile(join(result.archive, "review.json")));
  assert.deepEqual(receipt.decision, f.decision);
  assert.deepEqual(receipt.unresolved, f.review.unresolved);
  await assert.rejects(readFile(join(f.directory, "session.json")), { code: "ENOENT" });
});

test("native recovery keeps admission and all evidence after a receipt fsync failure", async t => {
  const f = await nativeFixture(t);
  const original = fs.promises.open;
  fs.promises.open = async (...args) => {
    const file = await original(...args);
    if (String(args[0]).startsWith(f.fixture.root + "/") && String(args[0]).endsWith("/review.json"))
      file.sync = async () => { throw Error("Injected native recovery receipt fsync failure"); };
    return file;
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, f.decision), /Injected.*fsync/);
  } finally { fs.promises.open = original; syncBuiltinESMExports(); }
  assert.deepEqual(await inspectNativeWriterRecovery(f.fixture.root), f.review);
  const result = await archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, f.decision);
  assert.equal(result.effects, "UNKNOWN");
});

test("native recovery refuses unpinned operations, unfamiliar journals and actual competing kernel writers", async t => {
  const f = await nativeFixture(t);
  const fence = acquireLinuxRootWriterFence(f.fixture.root, "shared", 1000);
  try {
    await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, f.decision), /fence|flock/i);
  } finally { fence.release(); }
  const id = randomUUID();
  await writeFile(join(f.directory, "operations", `${id}.pending`), JSON.stringify({
    schema: "pkm.managed-writer-session/v1", sessionId: f.review.sessionId,
    operationId: id, phase: "pending", kind: "retrieval-request",
  }), { mode: 0o600 });
  const blocked = await inspectNativeWriterRecovery(f.fixture.root);
  assert.equal(blocked.archiveEligible, false);
  await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, blocked.reviewSha256, {
    ...f.decision, operationIds: blocked.unresolved.map(item => item.operationId),
  }), /independently pinned producer/);
  await writeFile(join(f.directory, "unknown-format"), "retain", { mode: 0o600 });
  await assert.rejects(inspectNativeWriterRecovery(f.fixture.root), /unfamiliar native journals/);
});

test("native recovery refuses unfenced admission, different PID namespaces and mismatched completions", async t => {
  const f = await nativeFixture(t);
  const marker = join(f.directory, "fenced"), markerBytes = await readFile(marker);
  await rm(marker);
  let review = await inspectNativeWriterRecovery(f.fixture.root);
  assert.equal(review.archiveEligible, false);
  await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, review.reviewSha256, f.decision), /not persistently fenced/);
  await assert.rejects(archiveNativeWriterSession(f.fixture.root, review.reviewSha256, {
    ...f.decision, maintenanceScope: "session-metadata-only", acknowledgeNotRootQuiescent: true,
  }), /not persistently fenced/);
  await writeFile(marker, markerBytes, { mode: 0o600 });
  const id = f.decision.operationIds[0], filename = join(f.directory, "operations", `${id}.pending`);
  const original = JSON.parse(await readFile(filename));
  await writeFile(filename, JSON.stringify({ ...original, process: { ...original.process, pidNamespace: "pid:[0]" } }), { mode: 0o600 });
  review = await inspectNativeWriterRecovery(f.fixture.root);
  assert.equal(review.processes[0].state, "unverifiable-namespace");
  await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, review.reviewSha256, f.decision), /unverifiable-namespace/);
  await writeFile(filename, JSON.stringify(original), { mode: 0o600 });
  await writeFile(join(f.directory, "operations", `${id}.complete`),
    JSON.stringify({ ...original, phase: "complete", profileId: "b".repeat(64) }), { mode: 0o600 });
  await assert.rejects(inspectNativeWriterRecovery(f.fixture.root), /no identical pending producer/);
});

test("native operator CLI inspects read-only and refuses stale confirmations and non-private decisions", async t => {
  const f = await nativeFixture(t);
  const cli = new URL("../dist/native-writer-recovery-cli.js", import.meta.url).pathname;
  const run = args => new Promise((resolve, reject) => execFile(process.execPath, [cli, ...args],
    { timeout: 15000 }, (error, stdout, stderr) => error ? reject(Error(stderr || error.message)) : resolve(stdout)));
  assert.deepEqual(JSON.parse(await run(["inspect", f.fixture.root])), f.review);
  const decision = join(f.fixture.directory, "decision.json");
  await writeFile(decision, JSON.stringify(f.decision), { mode: 0o600 });
  await assert.rejects(run(["archive", f.fixture.root, "--confirm", "0".repeat(64), "--decision", decision]), /review changed/);
  await fs.promises.chmod(decision, 0o644);
  await assert.rejects(run(["archive", f.fixture.root, "--confirm", f.review.reviewSha256, "--decision", decision]));
  assert.deepEqual(await inspectNativeWriterRecovery(f.fixture.root), f.review);
});

test("legacy unpinned work needs its own exact risk review and remains UNKNOWN in the archive", async t => {
  const f = await nativeFixture(t, true);
  const id = randomUUID();
  await writeFile(join(f.directory, "operations", `${id}.pending`), JSON.stringify({
    schema: "pkm.managed-writer-session/v1", sessionId: f.review.sessionId,
    operationId: id, phase: "pending", kind: "retrieval-request",
  }), { mode: 0o600 });
  const entry = { operationId: id, kind: "retrieval-request",
    acknowledgeProducerIdentityUnavailable: true, reason: "Legacy producer identity is unavailable; effects remain unknown." };
  const liveReview = await inspectNativeWriterRecovery(f.fixture.root);
  assert.equal(liveReview.manualProducerReviewEligible, false);
  await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, liveReview.reviewSha256, {
    ...f.decision, operationIds: liveReview.unresolved.map(item => item.operationId), unattributedOperations: [entry],
  }), /live/);
  await f.stop();
  const review = await inspectNativeWriterRecovery(f.fixture.root);
  assert.equal(review.archiveEligible, false);
  assert.equal(review.manualProducerReviewEligible, true);
  const scope = { ...f.decision, operationIds: review.unresolved.map(item => item.operationId) };
  for (const entries of [[], [entry, entry], [{ ...entry, operationId: randomUUID() }],
    [{ ...entry, kind: "retrieval-build" }], [{ ...entry, acknowledgeProducerIdentityUnavailable: false }]]) {
    await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, review.reviewSha256,
      { ...scope, unattributedOperations: entries }));
  }
  const fence = acquireLinuxRootWriterFence(f.fixture.root, "shared", 1000);
  try {
    await assert.rejects(archiveNativeWriterSessionComponent(f.fixture, review.reviewSha256,
      { ...scope, unattributedOperations: [entry] }), /fence|flock/i);
  } finally { fence.release(); }
  const result = await archiveNativeWriterSessionComponent(f.fixture, review.reviewSha256,
    { ...scope, unattributedOperations: [entry] });
  const receipt = JSON.parse(await readFile(join(result.archive, "review.json")));
  assert.equal(receipt.archiveEligible, false);
  assert.deepEqual(receipt.unattributed, review.unattributed);
  assert.deepEqual(receipt.decision.unattributedOperations, [entry]);
  assert.equal(receipt.effects, "UNKNOWN");
  assert.equal(receipt.registeredWritersDrained, false);
  assert.equal(receipt.cutoverAuthorized, false);
  assert.equal((await readdir(join(result.archive, "journal/operations"))).some(name => name.endsWith(".complete")), false);
});

test("archived UNKNOWN account profiles cannot be promoted into original owner completion", async t => {
  const f = await nativeFixture(t);
  const archived = await archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, f.decision);
  await assert.rejects(inspectArchivedNativeWriterProfileComponent(f.fixture, archived.archive,
    f.review.reviewSha256, f.review.sessionId, f.profileId), /no independently recorded completion/);
  await assert.rejects(inspectArchivedNativeWriterProfile(f.fixture.root, archived.archive,
    f.review.reviewSha256, f.review.sessionId, f.profileId), /Component-only/);
});

test("production metadata repair retains UNKNOWN and knowledge while unrelated hosts stay alive; default offline and kernel guards remain", async t => {
  const f = await nativeFixture(t, false, true);
  const note = join(f.fixture.root, "unchanged-note.md");
  await writeFile(note, "Keep knowledge unchanged.\n", { mode: 0o600 });
  const unrelated = spawn(process.execPath, ["-e", "process.stdin.resume()", "--", "--type=extensionHost"],
    { cwd: f.fixture.root, stdio: ["pipe", "ignore", "inherit"] });
  await new Promise((resolve, reject) => { unrelated.once("spawn", resolve); unrelated.once("error", reject); });
  t.after(async () => {
    if (unrelated.exitCode === null && unrelated.signalCode === null) {
      const closed = new Promise(resolve => unrelated.once("exit", resolve));
      unrelated.stdin.end();
      await closed;
    }
  });
  const id = randomUUID();
  await writeFile(join(f.directory, "operations", `${id}.pending`), JSON.stringify({
    schema: "pkm.managed-writer-session/v1", sessionId: f.review.sessionId,
    operationId: id, phase: "pending", kind: "retrieval-request",
  }), { mode: 0o600 });
  const review = await inspectNativeWriterRecovery(f.fixture.root);
  const decision = { ...f.decision, operationIds: review.unresolved.map(item => item.operationId),
    maintenanceScope: "session-metadata-only", acknowledgeNotRootQuiescent: true,
    unattributedOperations: [{ operationId: id, kind: "retrieval-request",
      acknowledgeProducerIdentityUnavailable: true, reason: "Explicit review of this unavailable producer; preserve UNKNOWN without replay." }] };
  await assert.rejects(archiveNativeWriterSession(f.fixture.root, review.reviewSha256, {
    ...decision, maintenanceScope: undefined,
  }), /requires both/);
  await assert.rejects(archiveNativeWriterSession(f.fixture.root, review.reviewSha256, {
    ...decision, acknowledgeNotRootQuiescent: undefined,
  }), /requires both/);
  await assert.rejects(archiveNativeWriterSession(f.fixture.root, review.reviewSha256, {
    ...decision, unattributedOperations: [],
  }), /independently pinned producer/);
  await assert.rejects(archiveNativeWriterSession(f.fixture.root, review.reviewSha256, {
    ...decision, maintenanceScope: undefined, acknowledgeNotRootQuiescent: undefined,
  }), { code: "LEGACY_WRITERS_ACTIVE" });
  const fence = acquireLinuxRootWriterFence(f.fixture.root, "shared", 1000);
  try {
    await assert.rejects(archiveNativeWriterSession(f.fixture.root, review.reviewSha256, decision), /fence|flock/i);
  } finally { fence.release(); }
  await assert.rejects(archiveNativeWriterSession(f.fixture.root, "0".repeat(64), decision), /review changed/);
  const result = await archiveNativeWriterSession(f.fixture.root, review.reviewSha256, decision);
  assert.equal(result.componentOnly, false);
  assert.equal(result.maintenanceScope, "session-metadata-only");
  assert.equal(result.rootQuiescenceEstablished, false);
  assert.equal(result.effects, "UNKNOWN");
  assert.equal(result.cutoverAuthorized, false);
  assert.equal(unrelated.exitCode, null);
  assert.equal(await readFile(note, "utf8"), "Keep knowledge unchanged.\n");
  const receipt = JSON.parse(await readFile(join(result.archive, "review.json")));
  assert.deepEqual(receipt.decision, decision);
  assert.equal(receipt.rootQuiescenceEstablished, false);
  await assert.rejects(inspectArchivedNativeWriterProfile(f.fixture.root, result.archive,
    review.reviewSha256, review.sessionId, f.profileId), /explicit matching/);
  const original = await inspectArchivedNativeWriterProfile(f.fixture.root, result.archive,
    review.reviewSha256, review.sessionId, f.profileId, "session-metadata-only");
  assert.equal(original.originalProfileCompletionRecorded, true);
  assert.equal(original.rootQuiescenceEstablished, false);
});

for (const metadataOnly of [false, true]) test(`explicit component owner rebinding preserves history and requires real old and fresh profile completions (${metadataOnly ? "metadata-only" : "root-offline"})`, async t => {
  const f = await nativeFixture(t, false, true);
  const { writeAccountApplicationJson } = require("../legacy/dist/runtime/account-application-state.js");
  const { reviewAccountNativeSessionRebindComponent: rebind } = require("../legacy/dist/runtime/account-native-session-rebind.js");
  const managed = require("../legacy/dist/runtime/managed-writer-session.js");
  const { HostWriterAdmission } = require("../legacy/dist/runtime/host-writer-admission.js");
  const stat = await fs.promises.lstat(f.fixture.root, { bigint: true });
  const binding = { schema: "pkm.account-application/v1", root: f.fixture.root, rootIdentity: `${stat.dev}:${stat.ino}`,
    sessionId: f.review.sessionId, workspacePaths: [f.fixture.root], reviewedAt: new Date().toISOString() };
  const filename = join(f.application, "binding.json"), history = join(f.application, "application-state.json");
  writeAccountApplicationJson(filename, binding);
  writeAccountApplicationJson(history, { sessionMemory: "Keep original history", pendingUnknown: "Do not replay" });
  writeAccountApplicationJson(join(f.application, "configuration.json"), {});
  const browserPath = join(f.application, "browser-endpoint.json");
  writeAccountApplicationJson(browserPath, { schema: "pkm.account-browser-endpoint/v1",
    rootIdentity: binding.rootIdentity, sessionId: randomUUID(), port: 43210 });
  const browserBytes = await readFile(browserPath);
  const { startAccountApplicationHost } = require("../legacy/dist/runtime/account-application-host.js");
  const stages = [];
  await assert.rejects(startAccountApplicationHost(f.application, resolve("legacy"), () => {}, undefined,
    { startupStage: stage => stages.push(stage) }), /Browser endpoint does not match/);
  assert.equal(stages.at(-1), "browser-endpoint");
  assert(!stages.includes("profile-registration"));
  assert.deepEqual(await inspectNativeWriterRecovery(f.fixture.root), f.review);
  const original = await readFile(filename), originalHistory = await readFile(history);
  const scope = metadataOnly ? "session-metadata-only" : "root-offline";
  const metadataOptions = metadataOnly ? { maintenanceScope: "session-metadata-only", acknowledgeNotRootQuiescent: true } : {};
  const archived = await archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, { ...f.decision, ...metadataOptions });
  if (metadataOnly) await assert.rejects(inspectArchivedNativeWriterProfileComponent(f.fixture, archived.archive,
    f.review.reviewSha256, f.review.sessionId, f.profileId), /explicit matching/);
  const inspected = await inspectArchivedNativeWriterProfileComponent(f.fixture, archived.archive,
    f.review.reviewSha256, f.review.sessionId, f.profileId, scope);
  assert.equal(inspected.originalProfileCompletionRecorded, true);
  assert.equal(inspected.effects, "UNKNOWN");
  assert.equal(inspected.cutoverAuthorized, false);
  const { registration } = managed.bootstrapCompatibleManagedProfile(f.fixture.root, "c".repeat(64), true);
  const options = { archive: archived.archive, reviewSha256: f.review.reviewSha256, sessionId: registration.sessionId, ...metadataOptions };
  const extension = resolve("legacy");
  await assert.rejects(rebind({ ...f.fixture }, f.application, extension, options), /FIXTURE/);
  await assert.rejects(rebind(f.fixture, f.application, extension, { ...options, reviewSha256: "0".repeat(64) }), /mismatched/);
  await assert.rejects(rebind(f.fixture, f.application, extension, options), /original completed profiles/);
  assert.deepEqual(await readFile(filename), original);
  const admission = new HostWriterAdmission(f.fixture.root, () => f.fixture.root);
  managed.bindManagedProfileHostAdmission(f.fixture.root, registration, admission);
  await admission.drain();
  managed.completeManagedProfile(f.fixture.root, registration);
  await assert.rejects(rebind(f.fixture, f.application, extension, { ...options, sessionId: randomUUID() }), /fresh native session changed/);
  const intent = join(f.application, "account-secret-intent.json");
  writeAccountApplicationJson(intent, { unconfirmed: true });
  await assert.rejects(rebind(f.fixture, f.application, extension, options), /secret-provider/);
  assert.deepEqual(await readFile(filename), original);
  await rm(intent);
  const result = await rebind(f.fixture, f.application, extension, options);
  assert.equal(result.rebound, true);
  assert.equal(result.started, false);
  assert.equal(result.automaticReplay, false);
  assert.equal(result.cutoverAuthorized, false);
  assert.equal(result.componentOnly, true);
  assert.equal(result.maintenanceScope, scope);
  assert.equal(JSON.parse(await readFile(filename)).sessionId, registration.sessionId);
  assert.deepEqual(await readFile(history), originalHistory);
  const audit = JSON.parse(await readFile(result.audit));
  assert.equal(audit.previous.sessionId, f.review.sessionId);
  assert.equal(audit.effects, "UNKNOWN");
  assert.equal(audit.registeredWritersDrained, false);
  assert.equal(audit.originalProfileCompletionRecorded, true);
  assert.equal(audit.profileUnknownExplicitlyAbandoned, false);
  assert.deepEqual(await readFile(result.retiredBrowserEndpoint), browserBytes);
  await assert.rejects(readFile(browserPath), { code: "ENOENT" });
  await assert.rejects(rebind(f.fixture, f.application, extension, options), /distinct fresh session/);
});

test("owner UNKNOWN rebinding requires explicit archived dead-profile abandonment and never manufactures completion", async t => {
  const f = await nativeFixture(t, false, false, true);
  const { writeAccountApplicationJson } = require("../legacy/dist/runtime/account-application-state.js");
  const { reviewAccountNativeSessionRebindComponent: rebind } = require("../legacy/dist/runtime/account-native-session-rebind.js");
  const managed = require("../legacy/dist/runtime/managed-writer-session.js");
  const { HostWriterAdmission } = require("../legacy/dist/runtime/host-writer-admission.js");
  const stat = await fs.promises.lstat(f.fixture.root, { bigint: true });
  const filename = join(f.application, "binding.json");
  writeAccountApplicationJson(filename, { schema: "pkm.account-application/v1", root: f.fixture.root,
    rootIdentity: `${stat.dev}:${stat.ino}`, sessionId: f.review.sessionId,
    workspacePaths: [f.fixture.root], reviewedAt: new Date().toISOString() });
  const original = await readFile(filename);
  const metadataOptions = { maintenanceScope: "session-metadata-only", acknowledgeNotRootQuiescent: true };
  const archived = await archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, { ...f.decision, ...metadataOptions });
  await assert.rejects(inspectArchivedNativeWriterProfileComponent(f.fixture, archived.archive,
    f.review.reviewSha256, f.review.sessionId, f.profileId, "session-metadata-only"), /no independently recorded completion/);
  await assert.rejects(inspectArchivedNativeWriterProfileComponent(f.fixture, archived.archive,
    f.review.reviewSha256, f.review.sessionId, f.profileId, "root-offline", "abandoned-unknown"), /explicit session-metadata-only/);
  const inspected = await inspectArchivedNativeWriterProfileComponent(f.fixture, archived.archive,
    f.review.reviewSha256, f.review.sessionId, f.profileId, "session-metadata-only", "abandoned-unknown");
  assert.equal(inspected.originalProfileCompletionRecorded, false);
  assert.equal(inspected.profileUnknownExplicitlyAbandoned, true);
  assert.deepEqual(inspected.abandonedProfilePids, f.review.processes.map(profile => profile.process.pid));
  const { registration } = managed.bootstrapCompatibleManagedProfile(f.fixture.root, "c".repeat(64), true);
  const admission = new HostWriterAdmission(f.fixture.root, () => f.fixture.root);
  managed.bindManagedProfileHostAdmission(f.fixture.root, registration, admission);
  await admission.drain();
  managed.completeManagedProfile(f.fixture.root, registration);
  const options = { archive: archived.archive, reviewSha256: f.review.reviewSha256,
    sessionId: registration.sessionId, ...metadataOptions };
  await assert.rejects(rebind(f.fixture, f.application, resolve("legacy"), options), /no independently recorded completion/);
  assert.deepEqual(await readFile(filename), original);
  const browserPath = join(f.application, "browser-endpoint.json");
  writeAccountApplicationJson(browserPath, null);
  const acknowledged = { ...options, acknowledgeAbandonedOwnerUnknown: true };
  await assert.rejects(rebind(f.fixture, f.application, resolve("legacy"), acknowledged), /Invalid account Browser endpoint/);
  assert.deepEqual(await readFile(filename), original);
  assert.equal(JSON.parse(await readFile(browserPath)), null);
  await rm(browserPath);
  const result = await rebind(f.fixture, f.application, resolve("legacy"), acknowledged);
  assert.equal(result.originalProfileCompletionRecorded, false);
  assert.equal(result.profileUnknownExplicitlyAbandoned, true);
  assert.equal(result.automaticReplay, false);
  assert.equal(result.started, false);
  const audit = JSON.parse(await readFile(result.audit));
  assert.equal(audit.originalProfileCompletionRecorded, false);
  assert.equal(audit.profileUnknownExplicitlyAbandoned, true);
  assert.equal(audit.effects, "UNKNOWN");
  assert.deepEqual(await readdir(join(archived.archive, "journal/operations")),
    f.review.unresolved.map(item => `${item.operationId}.pending`));
});

test("native rebinding cannot inherit an enabled development tree's execution authority", async t => {
  const f = await nativeFixture(t, false, true);
  const { writeAccountApplicationJson } = require("../legacy/dist/runtime/account-application-state.js");
  const { reviewAccountNativeSessionRebindComponent: rebind } = require("../legacy/dist/runtime/account-native-session-rebind.js");
  const { DevelopmentTaskStore } = require("../legacy/dist/chat/development-task-ledger.js");
  const { HostWriterAdmission } = require("../legacy/dist/runtime/host-writer-admission.js");
  const managed = require("../legacy/dist/runtime/managed-writer-session.js");
  const stat = await fs.promises.lstat(f.fixture.root, { bigint: true });
  const filename = join(f.application, "binding.json");
  writeAccountApplicationJson(filename, { schema: "pkm.account-application/v1", root: f.fixture.root,
    rootIdentity: `${stat.dev}:${stat.ino}`, sessionId: f.review.sessionId,
    workspacePaths: [f.fixture.root], reviewedAt: new Date().toISOString() });
  const archived = await archiveNativeWriterSessionComponent(f.fixture, f.review.reviewSha256, f.decision);
  const { registration } = managed.bootstrapCompatibleManagedProfile(f.fixture.root, "c".repeat(64), true);
  const admission = new HostWriterAdmission(f.fixture.root, () => f.fixture.root);
  managed.bindManagedProfileHostAdmission(f.fixture.root, registration, admission);
  await admission.drain();
  managed.completeManagedProfile(f.fixture.root, registration);
  const sourceUnavailable = () => { throw Error("The fixture has no Work Item source operations."); };
  const store = new DevelopmentTaskStore({ directory: f.application, root: f.fixture.root,
    assertCurrent() {}, source: { read: sourceUnavailable, list: sourceUnavailable } });
  store.enable("reviewed-project", 0);
  const before = await readFile(filename), ledgerFile = join(f.application, "development-task-ledger/state.json");
  const beforeLedger = await readFile(ledgerFile);
  await assert.rejects(rebind(f.fixture, f.application, resolve("legacy"), {
    archive: archived.archive, reviewSha256: f.review.reviewSha256, sessionId: registration.sessionId,
  }), /separate execution-ledger migration/);
  assert.deepEqual(await readFile(filename), before);
  assert.deepEqual(await readFile(ledgerFile), beforeLedger);
});

test("account rebind CLI rejects missing review and cross-command options before touching native scope", async t => {
  const f = await nativeFixture(t);
  const cli = resolve("legacy/dist/runtime/account-application-cli.js");
  const cases = [
    [["rebind-native-session", "--root", f.fixture.root], /requires explicit/],
    [["status", "--root", f.fixture.root, "--archive", f.directory], /only to rebind-native-session/],
    [["status", "--root", f.fixture.root, "--session-metadata-only"], /only to rebind-native-session/],
    [["status", "--root", f.fixture.root, "--acknowledge-abandoned-owner-unknown"], /only to rebind-native-session/],
    [["rebind-native-session", "--root", f.fixture.root, "--review-account-host",
      "--archive", f.directory, "--review-sha256", "a".repeat(64), "--session", randomUUID(),
      "--acknowledge-abandoned-owner-unknown"], /requires explicit metadata-only/],
    [["rebind-native-session", "--root", f.fixture.root, "--review-account-host",
      "--archive", f.directory, "--review-sha256", "a".repeat(64), "--session", randomUUID(),
      "--session-metadata-only"], /requires both/],
    [["rebind-native-session", "--root", f.fixture.root, "--review-account-host",
      "--archive", f.directory, "--review-sha256", "a".repeat(64), "--session", randomUUID(),
      "--settings", "unreviewed.json"], /Public settings\/workspace/],
  ];
  for (const [args, message] of cases) {
    const result = await new Promise(resolve => execFile(process.execPath, [cli, ...args],
      { cwd: f.fixture.directory, timeout: 10000 }, (error, stdout, stderr) => resolve({ error, stdout, stderr })));
    assert(result.error);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, message);
  }
  assert.deepEqual(await inspectNativeWriterRecovery(f.fixture.root), f.review);
});
