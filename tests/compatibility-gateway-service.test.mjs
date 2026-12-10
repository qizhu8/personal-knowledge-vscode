import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { compatibilityMcpFixture as fixture, compatibilityMcpValue as value } from "./compatibility-mcp-fixture.mjs";
import { inspectCompatibilityGatewayRecovery, recoverCompatibilityGateway } from "../dist/compatibility-gateway-recovery.js";
import { backendVersion } from "../dist/public-identity.js";
import { stageRuntimePayload } from "./compatibility-runtime-fixture.mjs";

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const run = promisify(execFile);
const recoveryCli = async (...args) => JSON.parse((await run(process.execPath,
  [new URL("../dist/compatibility-gateway-recovery-cli.js", import.meta.url).pathname, ...args],
  { timeout: 15_000 })).stdout);

async function windows(t) {
  const f = await fixture(t);
  const config = JSON.parse(await readFile(f.target.args[0], "utf8"));
  const { extensionPath: extension } = await stageRuntimePayload(f.base, "extension", backendVersion, {
    fullRuntime: true, extensionVersion: "5.0.41",
  });
  await mkdir(join(extension, "dist/runtime"), { recursive: true, mode: 0o700 });
  await mkdir(join(extension, "resources"), { mode: 0o700 });
  await writeFile(join(extension, "resources/next_mcp_subreaper.py"), await readFile(config.supervisor.path), { mode: 0o600 });
  await writeFile(join(extension, "dist/runtime/linux-root-writer-fence.js"),
    await readFile(new URL("../legacy/dist/runtime/linux-root-writer-fence.js", import.meta.url)), { mode: 0o600 });
  const verifier = join(extension, "dist/runtime/next-payload-verifier.js");
  await writeFile(verifier, await readFile(new URL("../legacy/dist/runtime/next-payload-verifier.js", import.meta.url)), { mode: 0o600 });
  const workerFile = join(f.base, "window.cjs");
  await writeFile(workerFile, `
const fs=require("node:fs"),path=require("node:path"),Module=require("node:module"),{randomUUID}=require("node:crypto");
const {createBundledCompatibilityRoute}=require(${JSON.stringify(new URL("../legacy/dist/mcp/bundled-compatibility-route.js", import.meta.url).pathname)});
require(${JSON.stringify(new URL("../legacy/dist/mcp/mcp-attribution.js", import.meta.url).pathname)}).configureManagedMcpAttribution({
hostId:randomUUID(),editorSessionId:randomUUID(),hostSlotId:randomUUID(),extensionHostPid:process.pid});
const root=${JSON.stringify(f.root)}, identity=fs.statSync(root);
const current=()=>{const s=fs.statSync(root);if(fs.realpathSync(root)!==root||s.dev!==identity.dev||s.ino!==identity.ino)throw Error("Root changed");};
const route=createBundledCompatibilityRoute({extensionPath:${JSON.stringify(extension)},
storage:path.join(${JSON.stringify(f.base)},"control-"+process.argv[2]),root:()=>root,
managed:()=>${JSON.stringify(f.managed)},python:()=>${JSON.stringify(config.python)},assertAllowed:current,
live:{assertAdmittedRoot:current,hasActiveChatWork:()=>false,confirm:async()=>true}});
let requestId=0, progress=[];
process.on("message",async input=>{
try{
let result;
if(input.command==="launch"){const launch=await route.launch(input.role);result={command:launch.command,args:launch.args,env:launch.env};}
if(input.command==="status"){const responses=[];await route.handleSettings({command:"mcpBackendSwitchRead",requestId:++requestId},m=>responses.push(m.data));result=responses.at(-1);}
if(input.command==="progress")result=progress;
if(input.command==="switch"){const s=input.snapshot,responses=[];await route.handleSettings({command:"mcpBackendSwitchApply",requestId:++requestId,serviceId:s.serviceId,
activeGeneration:s.active.generation,selectionRevision:s.selectionRevision,generation:input.target.generation,runtimeBuild:input.target.runtimeBuild},
m=>{responses.push(m.data);if(m.data.progress)progress.push(m.data.active.phase);});result=responses.at(-1);}
if(input.command==="metadata")result=await route.managedPeerDefinition();
if(input.command==="close")await route.dispose();
process.send({id:input.id,result});
}catch(error){process.send({id:input.id,error:input.command+": "+error.message});}
finally{if(input.command==="close")process.disconnect();}
});
route.prepareCustody().then(()=>process.send({ready:true,pid:process.pid}),error=>{
process.send({startupError:error.message});process.disconnect();});
`);
  const workers = [], clients = [];
  const backend = join(f.base, "test-account-backend");
  f.retainCleanup(async () => {
    await Promise.allSettled(clients.map(item => item.client.close()));
    for (const worker of workers) if (worker.child.connected) {
      await worker.rpc("close").catch(() => {});
      if (worker.child.connected) worker.child.disconnect();
    }
    const endpoint = join(backend, "endpoint.json");
    if (existsSync(endpoint)) {
      const { pid } = JSON.parse(await readFile(endpoint, "utf8"));
      try { process.kill(pid, "SIGTERM"); }
      catch (error) { if (error.code !== "ESRCH") throw error; }
    }
  });
  async function open(name) {
    const child = fork(workerFile, [name], { stdio: ["ignore", "ignore", "pipe", "ipc"],
      env: { ...process.env, HOME: join(f.base, "home"), PKM_SERVICE_TEST_BACKEND_DIRECTORY: backend,
        PKM_SERVICE_TEST_EXTENSION_ROOT: new URL("../legacy", import.meta.url).pathname } });
    const pending = new Map();
    let diagnostic = "";
    child.stderr.on("data", bytes => { diagnostic += bytes; });
    const exited = new Promise(resolve => child.once("exit", resolve));
    child.once("disconnect", () => {
      for (const entry of pending.values()) entry.reject(Error("Window disconnected"));
      pending.clear();
    });
    const rpc = (command, fields = {}) => new Promise((resolve, reject) => {
      if (!child.connected) { reject(Error("Window disconnected")); return; }
      const id = randomUUID(), timeout = setTimeout(() => { pending.delete(id); reject(Error(`Window request timed out: ${command}`)); }, 60_000);
      pending.set(id, { resolve: result => { clearTimeout(timeout); resolve(result); },
        reject: error => { clearTimeout(timeout); reject(error); } });
      child.send({ id, command, ...fields });
    });
    const worker = { child, rpc, exited };
    workers.push(worker);
    await new Promise((resolve, reject) => {
      child.on("message", message => {
        if (message.ready) resolve();
        else if (message.startupError) {
          const directory = join(f.base, "control-" + name);
          const logs = readdirSync(directory, { recursive: true }).filter(entry => entry.endsWith("service.log"))
            .map(entry => readFileSync(join(directory, entry), "utf8"));
          reject(Error(message.startupError + "\n" + diagnostic + logs.join("\n")));
        }
        else {
          const entry = pending.get(message.id); pending.delete(message.id);
          message.error ? entry?.reject(Error(message.error + "\n" + diagnostic)) : entry?.resolve(message.result);
        }
      });
      child.once("error", reject);
      child.once("exit", () => reject(Error("Window exited during startup\n" + diagnostic)));
    });
    return worker;
  }
  async function connect(worker, role) {
    const launch = await worker.rpc("launch", { role });
    const transport = new StdioClientTransport({ ...launch, stderr: "pipe" });
    const client = new Client({ name: role, version: "1" });
    let diagnostic = "";
    transport.stderr?.on("data", bytes => { diagnostic = (diagnostic + bytes).slice(-6000); });
    const item = { client, transport }; clients.push(item);
    try { await client.connect(transport); }
    catch (error) { throw new Error(`${error.message}\n${diagnostic}`, { cause: error }); }
    return item;
  }
  const call = (item, name, args = {}) => item.client.callTool({ name, arguments: args }, undefined, { timeout: 30_000 });
  const descriptor = () => readFile(join(f.root, ".pkm/state/compatibility-gateway/owner-live.json"), "utf8").then(JSON.parse);
  return { ...f, config, open, connect, call, descriptor, clients, workers };
}

test("three simultaneous cold native windows admit once and retain distinct live Original connections", { timeout: 180_000 }, async t => {
  const f = await windows(t);
  const workers = await Promise.all(["cold-first", "cold-second", "cold-third"].map(name => f.open(name)));
  const daemon = await f.descriptor();
  const connections = await Promise.all(workers.map(async worker => ({
    worker, clients: await Promise.all(["workbench", "chat"].map(role => f.connect(worker, role))),
  })));
  const versions = await Promise.all(connections.flatMap(({ worker, clients }) =>
    clients.map(async item => {
      const version = value(await f.call(item, "check_version"));
      assert.equal(version.originalConnection.attribution.extensionHostPid, worker.child.pid);
      assert.equal(version.dispatchSelection.runtimeBuild, f.config.legacy.runtimeBuild);
      return version;
    })));
  assert.equal(new Set(versions.map(version => version.originalConnection.instanceId)).size, 6);
  for (const worker of workers) {
    const status = await worker.rpc("status");
    assert.equal(status.active.phase, "accepting");
    assert.equal(status.active.uncertain, 0);
  }
  assert.equal((await f.descriptor()).process.pid, daemon.process.pid);
  await Promise.all(connections.flatMap(({ clients }) => clients.map(item => item.client.close())));
  // Keep the final owner drain separate from the overlapping peer departures.
  await Promise.all(workers.slice(0, 2).map(async worker => { await worker.rpc("close"); await worker.exited; }));
  await workers[2].rpc("close"); await workers[2].exited;
  assert.equal(existsSync(join(f.root, ".pkm/state/compatibility-gateway/owner-pending.json")), false);
});

test("normal initiating-window close and Reload preserve the independent authority, peer work and selection", { timeout: 180_000 }, async t => {
  const f = await windows(t);
  const first = await f.open("first");
  assert.equal((await first.rpc("status")).error, "notAdmitted");
  const initialInstances = existsSync(join(f.managed, "instances")) ? await readdir(join(f.managed, "instances")) : [];
  assert.equal(initialInstances.filter(name => name.endsWith(".json")).length, 0, "reservation/discovery must not launch Original");
  const daemon = await f.descriptor();
  assert.equal(daemon.independentService, true);
  assert.notEqual(daemon.process.pid, first.child.pid);
  const originalClients = await Promise.all(["workbench", "chat"].map(role => f.connect(first, role)));
  const peer = await f.open("peer");
  const peerClients = await Promise.all(["workbench", "chat"].map(role => f.connect(peer, role)));
  const before = await Promise.all(peerClients.map(item => f.call(item, "check_version").then(value)));
  assert.equal(before[0].originalConnection.attribution.extensionHostPid, peer.child.pid);
  const busyPid = before[0].runtime.pid;
  process.kill(busyPid, "SIGSTOP");
  const reading = f.call(peerClients[0], "note_read", { slug: "Entry" });
  try {
    for (let i = 0; i < 200 && !(await peer.rpc("status")).active.inFlight; i++) await pause(10);
    assert.equal((await peer.rpc("status")).active.inFlight, 1);
    await first.rpc("close");
    await first.exited;
    assert.equal((await f.descriptor()).process.pid, daemon.process.pid);
    assert.equal((await peer.rpc("status")).active.inFlight, 1, "departing window cannot drop another peer's work ledger");
  } finally { process.kill(busyPid, "SIGCONT"); }
  await Promise.all(originalClients.map(item => item.client.close()));
  assert.match(JSON.stringify(await reading), /Original business content/);
  for (let i = 0; i < peerClients.length; i++) {
    const after = value(await f.call(peerClients[i], "check_version"));
    assert.deepEqual(after.originalConnection, before[i].originalConnection);
    assert.equal(after.routeRuntime.instanceId, before[i].routeRuntime.instanceId);
    assert.equal(after.dispatchSelection.runtimeBuild, f.config.legacy.runtimeBuild);
  }
  const snapshot = await peer.rpc("status");
  const switched = await peer.rpc("switch", { snapshot, target: snapshot.candidates.find(item => item.runtimeBuild === daemon.bundledBuild) });
  assert((await peer.rpc("progress")).includes("draining"),
    "the correlated real drain event survives a fast handoff and is delivered before its terminal result");
  assert.equal(switched.outcome, "completed");
  for (const item of peerClients) assert.equal(value(await f.call(item, "check_version")).dispatchSelection.runtimeBuild, daemon.bundledBuild);
  const reloaded = await f.open("reloaded");
  assert.equal((await reloaded.rpc("status")).error, "notAdmitted");
  const reloadedClients = await Promise.all(["workbench", "chat"].map(role => f.connect(reloaded, role)));
  for (const item of reloadedClients) assert.equal(value(await f.call(item, "check_version")).dispatchSelection.runtimeBuild, daemon.bundledBuild);
  assert.equal((await f.descriptor()).process.pid, daemon.process.pid);
  const joining = await f.open("joining");
  const enrollment = Promise.all(["workbench", "chat"].map(role => f.connect(joining, role)));
  await pause(100);
  await Promise.all(reloadedClients.map(item => item.client.close()));
  await reloaded.rpc("close"); await reloaded.exited;
  const joiningClients = await enrollment;
  for (const item of joiningClients) assert.equal(value(await f.call(item, "check_version")).dispatchSelection.runtimeBuild, daemon.bundledBuild);
  await Promise.all(joiningClients.map(item => item.client.close()));
  await joining.rpc("close"); await joining.exited;
  const v5 = await peer.rpc("status");
  assert.equal((await peer.rpc("switch", { snapshot: v5, target: v5.candidates.find(item => item.runtimeBuild === daemon.originalBuild) })).outcome, "completed");
  assert.match(JSON.stringify(await f.call(peerClients[0], "note_read", { slug: "Entry" })), /Original business content/);
  await Promise.all(peerClients.map(item => item.client.close()));
  await peer.rpc("close"); await peer.exited;
  assert.equal(existsSync(join(f.root, ".pkm/state/compatibility-gateway/owner-pending.json")), false,
    "only the independent owner's confirmed final drain releases its durable custody marker");
});

test("a crashed independent authority is never replaced or replayed by a native window", { timeout: 90_000 }, async t => {
  const f = await windows(t);
  const first = await f.open("crash");
  const clients = await Promise.all(["workbench", "chat"].map(role => f.connect(first, role)));
  const daemon = await f.descriptor();
  process.kill(daemon.process.pid, "SIGKILL"); // This test's own independently launched authority.
  for (let i = 0; i < 200; i++) {
    const result = await first.rpc("status");
    if (result.error === "loadingFailed") break;
    await pause(10);
  }
  assert.equal((await first.rpc("status")).error, "loadingFailed");
  await assert.rejects(f.open("must-not-take-over"), /requires recovery/);
  assert.equal(JSON.parse(await readFile(join(f.root, ".pkm/state/compatibility-gateway/owner-live.json"))).process.pid, daemon.process.pid);
  assert(existsSync(join(f.root, ".pkm/state/compatibility-gateway/owner-pending.json")));
  const denied = await f.call(clients[0], "note_modify", { slug: "Entry", content: "Must not replay" }).catch(() => ({ isError: true }));
  assert.equal(denied.isError, true);
  assert.match(await readFile(join(f.root, "notes/Entry.md"), "utf8"), /Original business content/);
});

test("custody-only crash recovery preserves the separate UNKNOWN runtime journal and never defaults the selection", { timeout: 180_000 }, async t => {
  const f = await windows(t);
  const first = await f.open("manual-crash");
  const clients = await Promise.all(["workbench", "chat"].map(role => f.connect(first, role)));
  assert.match(JSON.stringify(await f.call(clients[0], "note_read", { slug: "Entry" })), /Original business content/);
  const daemon = await f.descriptor();
  process.kill(daemon.process.pid, "SIGKILL");
  let live;
  for (let i = 0; i < 200; i++) {
    live = await inspectCompatibilityGatewayRecovery(f.root);
    if (live.processes[0].state === "dead") break;
    await pause(25);
  }
  assert.equal(live.processes[0].state, "dead");
  assert.equal(live.recoverable, false, "still-live native peer must be explicitly closed");
  assert(live.reasons.some(reason => /peer:.*live/.test(reason)));
  await assert.rejects(recoverCompatibilityGateway(f.root, live.reviewSha256), /live/);
  await Promise.all(clients.map(item => item.client.close()));
  await first.rpc("close").catch(() => {});
  await first.exited;
  const review = await recoveryCli("inspect", f.root);
  assert.equal(review.recoverable, true, JSON.stringify(review.reasons));
  const recovered = await recoveryCli("recover", f.root, "--confirm", review.reviewSha256);
  assert.equal(JSON.parse(await readFile(join(recovered.archive, "owner-live.json"))).process.pid, daemon.process.pid);
  assert.equal(JSON.parse(await readFile(join(recovered.archive, "owner-pending.json"))).owner, review.owner);
  const journal = join(f.root, ".pkm/state/compatibility-gateway/runtime-selection.json");
  const selection = await readFile(journal, "utf8");
  assert.equal(JSON.parse(selection).phase, "active");
  const instances = await readdir(join(f.managed, "instances"));
  await assert.rejects(f.open("manual-restarted"), /Runtime selection restore failed|requires recovery/);
  assert.equal(await readFile(journal, "utf8"), selection, "Custody recovery is not authority to relabel an UNKNOWN selection clean.");
  assert.deepEqual(await readdir(join(f.managed, "instances")), instances, "No canonical fallback adapter was launched.");
  t.diagnostic(JSON.stringify({ manualRecovery: "inspect->confirmed-custody-recovery->selection-review-required", markerArchived: true,
    descriptorArchived: true, automaticFallback: false,
    automaticReplay: recovered.automaticReplay }));
});

test("crashing with an admitted Original write retains an unresolved operation and refuses manual recovery", { timeout: 90_000 }, async t => {
  const f = await windows(t);
  const first = await f.open("uncertain-crash");
  const clients = await Promise.all(["workbench", "chat"].map(role => f.connect(first, role)));
  const original = value(await f.call(clients[0], "check_version"));
  const daemon = await f.descriptor(), runtimePid = original.runtime.pid;
  process.kill(runtimePid, "SIGSTOP");
  const writing = f.call(clients[0], "note_modify", { slug: "Entry", content: "Unknown crash write outcome" })
    .catch(() => ({ isError: true }));
  try {
    for (let i = 0; i < 200 && !(await first.rpc("status")).active?.inFlight; i++) await pause(10);
    assert.equal((await first.rpc("status")).active.inFlight, 1);
    process.kill(daemon.process.pid, "SIGKILL");
  } finally {
    try { process.kill(runtimePid, "SIGCONT"); } catch (error) { if (error.code !== "ESRCH") throw error; }
  }
  assert.equal((await writing).isError, true);
  await Promise.all(clients.map(item => item.client.close()));
  await first.rpc("close").catch(() => {}); await first.exited;
  const review = await recoveryCli("inspect", f.root);
  assert.equal(review.recoverable, false);
  assert(review.unresolved.some(item => item.label === "relay:workbench:note_modify"));
  await assert.rejects(recoveryCli("recover", f.root, "--confirm", review.reviewSha256), /Unresolved operation.*note_modify/);
  for (const item of review.unresolved) await readFile(item.evidence);
  assert(existsSync(join(f.root, ".pkm/state/compatibility-gateway/owner-pending.json")));
});
