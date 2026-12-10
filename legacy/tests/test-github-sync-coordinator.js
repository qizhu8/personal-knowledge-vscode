#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { fork } = require("child_process");
const {
  GitHubSyncCoordinator,
  canonicalKnowledgeRoot,
  githubSyncCoordinatorDirectory,
} = require("../dist/sync/github-sync-coordinator.js");

const runtimeRoot = path.join(__dirname, ".runtime-github-sync-coordinator");
const wait = delay => new Promise(resolve => setTimeout(resolve, delay));
const children = [];

function waitFor(messages, predicate, label, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      const value = messages.find(predicate);
      if (value) return resolve(value);
      if (Date.now() >= deadline) return reject(new Error(`Timed out waiting for ${label}; messages=${JSON.stringify(messages)}`));
      setTimeout(poll, 20);
    };
    poll();
  });
}

(async () => {
  fs.rmSync(runtimeRoot, { recursive: true, force: true });
  fs.mkdirSync(runtimeRoot, { recursive: true });
  const knowledgeRoot = path.join(runtimeRoot, "knowledge");
  const stateDirectory = path.join(runtimeRoot, "state");
  fs.mkdirSync(knowledgeRoot);
  const childPath = path.join(__dirname, "fixtures", "github-sync-coordinator-child.js");
  children.push(...[0, 1].map(() => fork(childPath, [stateDirectory, knowledgeRoot, "3.2.2"], { stdio: ["ignore", "ignore", "inherit", "ipc"] })));
  const messages = [];
  for (const child of children) child.on("message", message => messages.push(message));
  await Promise.all(children.map(child => waitFor(messages, message => message.type === "ready" && message.pid === child.pid, `child ${child.pid} ready`)));

  for (const child of children) child.send({ type: "hold" });
  await Promise.all(children.map(child => waitFor(messages, message => message.type === "held" && message.pid === child.pid, `child ${child.pid} hold acknowledgment`)));
  children[0].send({ type: "requests", reasons: ["interval", "manual"] });
  const first = await waitFor(messages, message => message.type === "execute", "initial execution");
  assert.strictEqual(first.reason, "manual", "durable intents coalesce using the documented reason priority");

  const leader = children.find(child => child.pid === first.pid);
  const follower = children.find(child => child.pid !== first.pid);
  follower.send({ type: "configure" });
  await waitFor(messages, message => message.type === "configured" && message.pid === follower.pid, "follower reconfiguration");
  leader.kill();
  await new Promise(resolve => leader.once("exit", resolve));
  const recovered = await waitFor(messages, message =>
    message.type === "execute" && message.pid === follower.pid && message.reason === "manual",
  "stale in-flight claim recovery");
  assert(recovered.fencingToken > first.fencingToken, "stale recovery advances the monotonically increasing fencing token");
  follower.send({ type: "release" });
  await wait(200);
  assert.strictEqual(messages.filter(message => message.type === "execute" && message.reason === "manual").length, 2,
    "a killed in-flight intent is replayed exactly once by the new fenced leader");
  await wait(150);

  follower.send({ type: "hold" });
  follower.send({ type: "request", reason: "change" });
  const active = await waitFor(messages, message => message.type === "execute" && message.reason === "change", "held active run");
  const activeIndex = messages.indexOf(active);
  follower.send({ type: "requests", reasons: ["interval", "manual", "change"] });
  follower.send({ type: "release" });
  const followUp = await waitFor(messages, message =>
    message.type === "execute" && message.reason === "manual" && message.pid === follower.pid && messages.indexOf(message) > activeIndex,
  "coalesced follow-up");
  await wait(150);
  assert.strictEqual(messages.filter(message => message.type === "execute" && message.fencingToken === followUp.fencingToken).length >= 2, true);
  assert.strictEqual(messages.filter(message => message.type === "execute" && message.reason === "manual").length, 3,
    "requests during a run produce one priority-coalesced follow-up");
  follower.send({ type: "dispose" });
  await new Promise(resolve => follower.once("exit", resolve));

  const blockedState = path.join(runtimeRoot, "blocked-state");
  let attempts = 0;
  const incompatible = new GitHubSyncCoordinator({
    stateDirectory: blockedState,
    knowledgeRoot,
    extensionVersion: "3.2.2",
    pollMs: 20,
    leaseMs: 200,
    compatibilityBlock: error => error.block,
    execute: async () => {
      attempts += 1;
      const error = new Error("upgrade");
      error.block = { requiredVersion: "4.0.0", installedVersion: "3.2.2" };
      throw error;
    },
  });
  incompatible.configure([{ id: "primary", enabled: true, intervalMinutes: 60, syncOnChange: false, lastSuccessAt: new Date().toISOString() }]);
  incompatible.request("primary", "configuration");
  while (incompatible.snapshot().primary?.status !== "blocked") await wait(20);
  assert.strictEqual(attempts, 1);
  incompatible.configure([{ id: "primary", enabled: true, intervalMinutes: 60, syncOnChange: false, lastSuccessAt: new Date().toISOString() }]);
  assert.strictEqual(incompatible.snapshot().primary.status, "blocked",
    "reconfiguration from another window preserves blocked state for active targets");
  incompatible.dispose();

  let prereleaseAttempts = 0;
  const prerelease = new GitHubSyncCoordinator({
    stateDirectory: blockedState,
    knowledgeRoot,
    extensionVersion: "4.0.0-pre.1",
    pollMs: 20,
    leaseMs: 200,
    execute: async () => { prereleaseAttempts += 1; },
  });
  prerelease.configure([{ id: "primary", enabled: true, intervalMinutes: 60, syncOnChange: false, lastSuccessAt: new Date().toISOString() }]);
  await wait(150);
  assert.strictEqual(prereleaseAttempts, 0, "a prerelease does not satisfy a stable compatibility requirement");
  assert.strictEqual(prerelease.snapshot().primary.status, "blocked");
  prerelease.dispose();

  let replayedReason;
  const compatible = new GitHubSyncCoordinator({
    stateDirectory: blockedState,
    knowledgeRoot,
    extensionVersion: "4.0.0",
    pollMs: 20,
    leaseMs: 200,
    execute: async (_targetId, reason) => { replayedReason = reason; },
  });
  compatible.configure([{ id: "primary", enabled: true, intervalMinutes: 60, syncOnChange: false, lastSuccessAt: new Date().toISOString() }]);
  const replayDeadline = Date.now() + 3000;
  while (!replayedReason && Date.now() < replayDeadline) await wait(20);
  assert.strictEqual(replayedReason, "configuration", "a compatible activation immediately replays the original blocked reason");
  compatible.dispose();

  const failureState = path.join(runtimeRoot, "failure-state");
  const failing = new GitHubSyncCoordinator({
    stateDirectory: failureState,
    knowledgeRoot,
    extensionVersion: "4.0.0",
    pollMs: 20,
    leaseMs: 200,
    execute: async () => { throw new Error("transient failure"); },
  });
  failing.configure([{ id: "primary", enabled: true, intervalMinutes: 60, syncOnChange: false, lastSuccessAt: new Date().toISOString() }]);
  failing.request("primary", "configuration");
  const failureDeadline = Date.now() + 3000;
  while (failing.snapshot().primary?.status !== "error" && Date.now() < failureDeadline) await wait(20);
  const failedState = JSON.parse(fs.readFileSync(path.join(failureState, "coordinator.json"), "utf8"));
  assert.strictEqual(failedState.claims.primary, undefined,
    "settled failures release their durable claim instead of replaying immediately after takeover");
  assert(failedState.targets.primary.lastFailure.attempts >= 1 && failedState.targets.primary.lastFailure.attempts <= 3);
  failing.dispose();
  let failedReplayReason;
  const failureRecovery = new GitHubSyncCoordinator({
    stateDirectory: failureState,
    knowledgeRoot,
    extensionVersion: "4.0.0",
    pollMs: 20,
    leaseMs: 200,
    execute: async (_targetId, reason) => { failedReplayReason = reason; },
  });
  failureRecovery.configure([{ id: "primary", enabled: true, intervalMinutes: 60, syncOnChange: false,
    lastSuccessAt: new Date(Date.parse(failedState.targets.primary.lastFailure.at) - 60_000).toISOString(),
    lastFailure: failedState.targets.primary.lastFailure }]);
  await wait(150);
  assert.strictEqual(failedReplayReason, undefined,
    "a successor waits for the persisted retry interval instead of replaying a failed claim");
  assert.strictEqual(failureRecovery.snapshot().primary.status, "error");
  failureRecovery.dispose();

  const authState = path.join(runtimeRoot, "auth-state");
  let authRuns = 0;
  const auth = new GitHubSyncCoordinator({
    stateDirectory:authState, knowledgeRoot, extensionVersion:"4.0.0", pollMs:20, leaseMs:200,
    execute:async () => {
      authRuns++;
      throw Object.assign(new Error("VS Code canceled credential access"),
        {code:"CREDENTIAL_READ_CANCELED", phase:"authenticating"});
    },
    onAutoPaused:() => assert.fail("authentication failure must not disable Auto Sync"),
  });
  auth.configure([{id:"primary", enabled:true, intervalMinutes:2, syncOnChange:true}]);
  const authDeadline = Date.now() + 3000;
  while (auth.snapshot().primary?.status !== "error" && Date.now() < authDeadline) await wait(20);
  const authDisk = JSON.parse(fs.readFileSync(path.join(authState, "coordinator.json"), "utf8"));
  assert.equal(authRuns, 1);
  assert.equal(authDisk.targets.primary.enabled, true);
  assert.equal(authDisk.targets.primary.lastFailure.errorCode, "CREDENTIAL_READ_CANCELED");
  assert.equal(Date.parse(auth.snapshot().primary.nextSyncAt) - Date.parse(authDisk.targets.primary.lastFailure.at), 2 * 60_000,
    "local credential channel recovery follows the configured Sync cadence, not remote authentication backoff");
  auth.dispose();
  // Model time elapsed while the previous coordinator was offline.
  const restoredAuthTarget = {...authDisk.targets.primary, lastFailure:{
    ...authDisk.targets.primary.lastFailure, attempts:3, at:new Date(Date.now() - 2 * 60_000 + 800).toISOString(),
  }};
  const authRecovery = new GitHubSyncCoordinator({
    stateDirectory:authState, knowledgeRoot, extensionVersion:"4.0.0", pollMs:20, leaseMs:200,
    execute:async () => { authRuns++; },
    onAutoPaused:() => assert.fail("persisted authentication attempts must not disable Auto Sync"),
  });
  authRecovery.configure([restoredAuthTarget]);
  assert.equal(authRecovery.request("primary", "configuration"), false);
  assert.equal(authRecovery.request("primary", "interval"), true, "authentication retries remain admitted after three failures");
  authRecovery.notifyContentChanged();
  await wait(100);
  assert.equal(authRuns, 1, "takeover and persisted interval requests cannot bypass the remaining authentication delay");
  const authRecoveryDeadline = Date.now() + 3000;
  while ((!authRecovery.snapshot().primary?.lastSuccessAt || authRecovery.snapshot().primary.lastError)
    && Date.now() < authRecoveryDeadline) await wait(20);
  assert.equal(authRuns, 2, "an automatic retry succeeds without requiring a manual request");
  const recoveredAuthDisk = JSON.parse(fs.readFileSync(path.join(authState, "coordinator.json"), "utf8"));
  assert.equal(recoveredAuthDisk.targets.primary.lastFailure, undefined, "successful recovery durably clears authentication backoff");
  assert.equal(recoveredAuthDisk.targets.primary.enabled, true);
  assert.equal(Date.parse(authRecovery.snapshot().primary.nextSyncAt) - Date.parse(authRecovery.snapshot().primary.lastSuccessAt), 2 * 60_000);
  authRecovery.dispose();

  const exhaustedState = path.join(runtimeRoot, "exhausted-state");
  let automaticAttempts = 0;
  const pausedTargets = [];
  const exhausted = new GitHubSyncCoordinator({
    stateDirectory: exhaustedState, knowledgeRoot, extensionVersion: "4.0.0",
    pollMs: 20, leaseMs: 200,
    onAutoPaused: targetId => pausedTargets.push(targetId),
    execute: async targetId => {
      assert.strictEqual(targetId, "primary");
      automaticAttempts += 1;
      throw new Error("network unavailable");
    },
  });
  exhausted.configure([
    { id: "primary", enabled: true, intervalMinutes: 0.001, syncOnChange: true },
    { id: "other", enabled: true, intervalMinutes: 60, syncOnChange: true, lastSuccessAt: new Date().toISOString() },
  ]);
  const exhaustionDeadline = Date.now() + 3000;
  while ((!pausedTargets.length || exhausted.snapshot().primary?.status !== "error") && Date.now() < exhaustionDeadline) await wait(20);
  const exhaustedDisk = JSON.parse(fs.readFileSync(path.join(exhaustedState, "coordinator.json"), "utf8"));
  assert.strictEqual(automaticAttempts, 3, "the coordinator must not double-count scheduler failures");
  assert.deepStrictEqual(pausedTargets, ["primary"], "exhaustion persists one automatic-pause decision");
  assert.strictEqual(exhaustedDisk.targets.primary.enabled, false, "auto-pause is durable across processes");
  assert.strictEqual(exhaustedDisk.targets.primary.lastFailure.attempts, 3);
  assert.strictEqual(exhaustedDisk.targets.other.enabled, true, "other targets remain automatic");
  assert.strictEqual(exhausted.snapshot().primary.lastError, "network unavailable");
  assert.strictEqual(exhausted.request("primary", "interval"), false);
  assert.strictEqual(exhausted.request("primary", "manual"), true, "ordinary manual recovery is accepted after exhaustion");
  exhausted.dispose();

  const rootA = path.join(runtimeRoot, "root-a");
  const rootB = path.join(runtimeRoot, "root-b");
  fs.mkdirSync(rootA);
  fs.mkdirSync(rootB);
  const directoryA = githubSyncCoordinatorDirectory(path.join(runtimeRoot, "global"), rootA);
  const directoryB = githubSyncCoordinatorDirectory(path.join(runtimeRoot, "global"), rootB);
  assert.notStrictEqual(directoryA, directoryB, "different canonical Knowledge Roots use separate coordinator state");
  const independentRuns = [];
  const coordinators = [directoryA, directoryB].map((stateDirectory, index) => {
    const coordinator = new GitHubSyncCoordinator({
      stateDirectory,
      knowledgeRoot: index ? rootB : rootA,
      extensionVersion: "4.0.0",
      pollMs: 20,
      leaseMs: 200,
      execute: async (_targetId, reason, fencingToken) => independentRuns.push([index, reason, fencingToken]),
    });
    coordinator.configure([{ id: "same-target", enabled: true, intervalMinutes: 60, syncOnChange: false, lastSuccessAt: new Date().toISOString() }]);
    coordinator.request("same-target", "manual");
    return coordinator;
  });
  const independentDeadline = Date.now() + 3000;
  while (independentRuns.length < 2 && Date.now() < independentDeadline) await wait(20);
  assert.deepStrictEqual(independentRuns.sort((left, right) => left[0] - right[0]), [
    [0, "manual", 1],
    [1, "manual", 1],
  ], "separate roots elect independent leaders and cannot consume each other's intents");
  for (const coordinator of coordinators) coordinator.dispose();

  const migrationDirectory = path.join(runtimeRoot, "singleton-migration");
  const legacyRuns = [];
  let releaseLegacy;
  const legacy = new GitHubSyncCoordinator({
    stateDirectory: migrationDirectory, knowledgeRoot, extensionVersion: "3.2.19",
    pollMs: 20, leaseMs: 500,
    execute: async (_id, reason) => {
      legacyRuns.push(reason);
      await new Promise(resolve => { releaseLegacy = resolve; });
    },
  });
  const migrationTargets = [{ id: "primary", enabled: false, intervalMinutes: 60, syncOnChange: false }];
  legacy.configure(migrationTargets);
  legacy.request("primary", "manual");
  const migrationDeadline = Date.now() + 5000;
  while (!releaseLegacy && Date.now() < migrationDeadline) await wait(20);
  assert(releaseLegacy, "legacy execution starts before migration");
  const serviceRuns = [];
  const service = new GitHubSyncCoordinator({
    stateDirectory: migrationDirectory, knowledgeRoot, extensionVersion: "3.2.25",
    independentService: true, pollMs: 20, leaseMs: 500,
    execute: async (_id, reason) => { serviceRuns.push(reason); },
  });
  service.configure(migrationTargets);
  await wait(100);
  assert.strictEqual(service.isLeader(), false, "service must not fence a live in-flight legacy operation halfway through");
  releaseLegacy();
  while (!service.isLeader() && Date.now() < migrationDeadline) await wait(20);
  assert(service.isLeader(), "independent service takes ownership after legacy work drains");
  const migrationState = JSON.parse(fs.readFileSync(path.join(migrationDirectory, "coordinator.json"), "utf8"));
  assert.strictEqual(migrationState.leader.independentService, true);
  assert.strictEqual(migrationState.leader.extensionVersion, "3.2.25");
  legacy.request("primary", "manual");
  while (!serviceRuns.length && Date.now() < migrationDeadline) await wait(20);
  assert.deepStrictEqual(serviceRuns, ["manual"], "even a legacy request is consumed by the independent service once migrated");
  assert.deepStrictEqual(legacyRuns, ["manual"], "the old Extension Host does not resume execution after service takeover");
  legacy.dispose();
  assert(service.isLeader(), "disposing a follower cannot release the service's lease");
  service.dispose();

  assert.strictEqual(
    canonicalKnowledgeRoot("/ignored", "win32", () => "C:\\Users\\ME\\Knowledge\\"),
    "c:/users/me/knowledge",
  );
  const { sameKnowledgeRoot } = require("../dist/sync/github-sync-coordinator");
  assert(sameKnowledgeRoot("C:\\Users\\ME\\Knowledge\\", "c:/users/me/knowledge", "win32", value => value));
  assert(!sameKnowledgeRoot("C:\\Users\\ME\\Knowledge", "c:/users/me/other", "win32", value => value));
  assert(!sameKnowledgeRoot("/knowledge/Notes", "/knowledge/notes", "linux", value => value));
  assert(sameKnowledgeRoot("/alias", "/actual", "linux", () => "/actual"));
  assert(sameKnowledgeRoot("C:\\Knowledge", "c:/knowledge/", "win32", () => {
    throw Object.assign(new Error("Missing historical root"), { code: "ENOENT" });
  }));
  assert.throws(() => sameKnowledgeRoot("/a", "/b", "linux", () => {
    throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
  }), /Permission denied/);
  assert.strictEqual(
    canonicalKnowledgeRoot("/ignored", "darwin", () => "/Users/ME/Knowle\u0301dge/"),
    "/Users/ME/Knowl\u00e9dge",
  );
  assert.strictEqual(
    githubSyncCoordinatorDirectory("storage", "/a", "linux", () => "/real/root"),
    githubSyncCoordinatorDirectory("storage", "/b", "linux", () => "/real/root"),
    "symlink aliases resolve to the same coordinator identity",
  );

  const extension = fs.readFileSync(path.join(__dirname, "..", "src", "extension.ts"), "utf8");
  const sync = fs.readFileSync(path.join(__dirname, "..", "src", "sync/github-sync.ts"), "utf8");
  const workflow = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "github-sync-coordinator.yml"), "utf8");
  assert.match(extension, /withGitHubSyncTargetLock\(context, targetId, \(\) => withGitHubSyncApplyLock\(context,/);
  assert.match(extension, /githubSyncCoordinatorStatePath !== coordinatorStatePath[\s\S]*githubSyncScheduler\.dispose\(\)[\s\S]*new PkmServiceClient/,
    "extension configuration reconnects the singleton client when the canonical Knowledge Root changes");
  assert.match(sync, /return applyLocalChanges\(storeRoot, localWrites, localDeletes\.filter\(item => !finalRemote\.has\(item\.file\.path\)\)\)/,
    "the serialized target operation applies local changes without deleting files retained in the final remote catalog");
  for (const os of ["ubuntu-latest", "windows-latest", "macos-latest"]) assert(workflow.includes(os));
  assert.doesNotMatch(workflow, /\b(?:vsce\s+publish|mode:\s*publish|marketplace)\b/i,
    "the coordinator matrix validates native platforms without mutating Marketplace state");

  console.log("GitHub Sync coordinator tests passed");
})().finally(() => {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
  fs.rmSync(runtimeRoot, { recursive: true, force: true });
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
