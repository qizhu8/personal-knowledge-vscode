const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { readStoredGitHubSyncCredentials, GitHubSyncCredentialError, GitHubSyncCredentialCache } = require("../dist/sync/github-sync-credentials");
const { GitHubSyncScheduler, githubSyncFailureDetails, isGitHubSyncAuthenticationFailure,
  isGitHubSyncCredentialRetryFailure, isGitHubSyncRemoteAuthenticationFailure } = require("../dist/sync/github-sync-scheduler");
const { normalizeGitHubSyncTarget } = require("../dist/sync/github-sync");

const target = normalizeGitHubSyncTarget({ id:"share", name:"CreativeGen Share",
  repository:"https://github.com/example/fixture.git", authentication:{ method:"vscode", expectedLogin:"Fixture" } });
const valid = JSON.stringify({ accountLabel:"fixture", accessToken:"fixture-secret" });
const extension = fs.readFileSync(path.join(__dirname, "../src/extension.ts"), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));

test("credential reads accept matching accounts and bypass secret storage for non-VS Code authentication", async () => {
  assert.deepEqual(await readStoredGitHubSyncCredentials(async () => valid, target), { accessToken:"fixture-secret" });
  assert.equal(await readStoredGitHubSyncCredentials(() => assert.fail("must not read storage"), {
    ...target, authentication:undefined,
  }), undefined);
});

test("periodic sync reuses only a successfully validated in-memory credential when the renderer becomes unavailable", async () => {
  let reads = 0, available = true;
  const cache = new GitHubSyncCredentialCache(async () => {
    reads++;
    if (!available) return new Promise(() => {});
    return valid;
  }, 5);
  try {
    const first = await cache.read(target);
    available = false;
    for (let index = 0; index < 4; index++) assert.deepEqual(await cache.read(target), first);
    assert.equal(reads, 1, "scheduled attempts must not require a live SecretStorage channel after successful preparation");
    cache.invalidate(target.id);
    await assert.rejects(cache.read(target), {code:"CREDENTIAL_READ_TIMEOUT"});
    assert.equal(reads, 2, "invalidated credentials cannot be used as a fallback");
    available = true;
    assert.deepEqual(await cache.read(target), {accessToken:"fixture-secret"});
    assert.equal(reads, 3, "a channel failure does not poison later attempts");
  } finally { cache.dispose(); }
});

test("concurrent credential reads share a request and revoked in-flight or late reads never populate the cache", async () => {
  let reads = 0, complete;
  const cache = new GitHubSyncCredentialCache(() => {
    reads++;
    return new Promise(resolve => { complete = resolve; });
  }, 10);
  try {
    const first = cache.read(target), concurrent = cache.read(target);
    assert.equal(first, concurrent);
    await settle();
    assert.equal(reads, 1);
    cache.invalidate(target.id);
    complete(valid);
    await assert.rejects(first, {code:"CREDENTIAL_READ_CANCELED"});
    const timedOut = cache.read(target);
    await assert.rejects(timedOut, {code:"CREDENTIAL_READ_TIMEOUT"});
    complete(valid);
    await settle();
    const fresh = cache.read(target);
    await settle();
    assert.equal(reads, 3, "a late result never becomes an authorized cached credential");
    complete(valid);
    assert.deepEqual(await fresh, {accessToken:"fixture-secret"});
    cache.dispose();
    await assert.rejects(cache.read(target), {code:"CREDENTIAL_READ_CANCELED"});
  } finally { cache.dispose(); }
});

test("cache isolates target/account changes and does not retain missing or invalid credentials", async () => {
  let raw = valid, reads = 0;
  const cache = new GitHubSyncCredentialCache(async () => { reads++; return raw; });
  try {
    await cache.read(target);
    await cache.read({...target, id:"another-target"});
    assert.equal(reads, 2);
    const otherAccount = {...target, authentication:{...target.authentication, expectedLogin:"another"}};
    await assert.rejects(cache.read(otherAccount), {code:"CREDENTIAL_ACCOUNT_MISMATCH"});
    raw = undefined;
    await assert.rejects(cache.read(target), {code:"CREDENTIAL_MISSING"});
    raw = "{}";
    await assert.rejects(cache.read(target), {code:"CREDENTIAL_INVALID"});
    raw = valid;
    assert.deepEqual(await cache.read(target), {accessToken:"fixture-secret"});
    cache.invalidate("another-target");
    assert.deepEqual(await cache.read(target), {accessToken:"fixture-secret"});
    assert.equal(reads, 6, "invalidating another target does not evict this target");
    await cache.read({...target, authentication:{method:"git"}});
    await cache.read(target);
    assert.equal(reads, 7, "changing away from VS Code authentication forgets the old cached credential");
  } finally { cache.dispose(); }
});

test("Host cache is invalidated on SecretStorage changes, GitHub session changes and extension disposal", async () => {
  const start = extension.indexOf("async function readGitHubSyncCredentials(");
  const end = extension.indexOf("\nasync function connectGitHubSyncVscodeAccount", start);
  let onSecret, onSession, reads = 0;
  const subscriptions = [];
  const context = { subscriptions, secrets:{ get:async () => { reads++; return valid; },
    onDidChange:listener => { onSecret = listener; return {dispose() {}}; } } };
  const sandbox = { GitHubSyncCredentialCache, GITHUB_SYNC_SECRET_PREFIX:"fixture.",
    githubSyncSecretKey:id => `fixture.${id}`,
    vscode:{authentication:{onDidChangeSessions:listener => { onSession = listener; return {dispose() {}}; }}} };
  vm.createContext(sandbox);
  vm.runInContext(ts.transpileModule(extension.slice(start, end), {
    compilerOptions:{target:ts.ScriptTarget.ES2020},
  }).outputText, sandbox);
  await sandbox.readGitHubSyncCredentials(context, target);
  await sandbox.readGitHubSyncCredentials(context, target);
  assert.equal(reads, 1);
  onSecret({key:"unrelated"}); onSession({provider:{id:"other"}});
  await sandbox.readGitHubSyncCredentials(context, target);
  assert.equal(reads, 1);
  onSecret({key:"fixture.share"});
  await sandbox.readGitHubSyncCredentials(context, target);
  assert.equal(reads, 2);
  onSession({provider:{id:"github"}});
  await sandbox.readGitHubSyncCredentials(context, target);
  assert.equal(reads, 3);
  for (const subscription of subscriptions) subscription.dispose();
  await assert.rejects(sandbox.readGitHubSyncCredentials(context, target), {code:"CREDENTIAL_READ_CANCELED"});
});

test("default credential deadline is exactly 10 seconds and releases the waiting operation", async t => {
  t.mock.timers.enable({ apis:["setTimeout"] });
  let finished = false;
  const read = readStoredGitHubSyncCredentials(() => new Promise(() => {}), target);
  const rejection = assert.rejects(read, error => {
    finished = true;
    assert.equal(error.code, "CREDENTIAL_READ_TIMEOUT");
    assert.equal(error.phase, "authenticating");
    assert.match(error.message, /executing VS Code host.*credential channel.*GitHub was not contacted/);
    assert.match(error.message, /See Sync status to check whether an automatic retry is scheduled/);
    assert.doesNotMatch(error.message, /Reload this window/);
    return true;
  });
  t.mock.timers.tick(9_999);
  await Promise.resolve();
  assert.equal(finished, false);
  t.mock.timers.tick(1);
  await rejection;
});

test("a late secret result cannot resume Sync and late failures are handled", async () => {
  for (const rejected of [false, true]) {
    let resolveRead, rejectRead, syncs = 0;
    const read = readStoredGitHubSyncCredentials(() => new Promise((resolve, reject) => {
      resolveRead = resolve; rejectRead = reject;
    }), target, 5).then(() => { syncs++; });
    await assert.rejects(read, { code:"CREDENTIAL_READ_TIMEOUT" });
    if (rejected) rejectRead(new Error("late storage failure"));
    else resolveRead(valid);
    await settle();
    assert.equal(syncs, 0);
  }
});

test("cancellation and storage failure have distinct stable codes and never echo secret/error payloads", async () => {
  for (const error of [Object.assign(new Error("Canceled"), { name:"Canceled" }), new Error("Canceled"),
    Object.assign(new Error("stop"), { name:"CancellationError" })]) {
    await assert.rejects(readStoredGitHubSyncCredentials(async () => { throw error; }, target), {
      code:"CREDENTIAL_READ_CANCELED", phase:"authenticating",
    });
  }
  await assert.rejects(readStoredGitHubSyncCredentials(() => { throw new Error("fixture-secret"); }, target), error => {
    assert.equal(error.code, "CREDENTIAL_READ_FAILED");
    assert(!error.message.includes("fixture-secret"));
    return true;
  });
});

test("missing, malformed and wrong-account credentials stop before any Git work", async () => {
  for (const [raw, code] of [[undefined,"CREDENTIAL_MISSING"], ["{fixture-secret","CREDENTIAL_INVALID"],
    ["null","CREDENTIAL_INVALID"], ["{}","CREDENTIAL_INVALID"],
    [JSON.stringify({ accessToken:"fixture-secret", accountLabel:3 }),"CREDENTIAL_INVALID"],
    [JSON.stringify({ accessToken:"fixture-secret", accountLabel:"another" }),"CREDENTIAL_ACCOUNT_MISMATCH"]]) {
    await assert.rejects(readStoredGitHubSyncCredentials(async () => raw, target), error => {
      assert.equal(error.code, code);
      assert(!error.message.includes("fixture-secret"));
      return true;
    });
  }
});

test("scheduler and persisted target normalization preserve failure code, phase and retry count across reload", async () => {
  let calls = 0;
  const scheduler = new GitHubSyncScheduler({ execute:async () => {
    calls++;
    throw new GitHubSyncCredentialError("CREDENTIAL_READ_CANCELED", "Reload this window, then retry Sync.");
  } });
  const automatic = { id:"share", enabled:false, intervalMinutes:5, syncOnChange:false };
  try {
    scheduler.configure([automatic]);
    assert(scheduler.request("share", "manual"));
    for (let i=0; i<10 && scheduler.snapshot().share.status !== "error"; i++) await settle();
    const state = scheduler.snapshot().share;
    assert.equal(state.status, "error");
    assert.equal(state.lastErrorCode, "CREDENTIAL_READ_CANCELED");
    assert.equal(state.lastErrorPhase, "authenticating");
    assert.equal(calls, 1);
    assert.equal(automatic.enabled, false, "manual failure must not enable Auto or automatically retry");
    const persisted = normalizeGitHubSyncTarget({ ...target, lastFailure:{ ...automatic.lastFailure, attempts:3 } });
    assert.equal(persisted.lastFailure.errorCode, state.lastErrorCode);
    assert.equal(persisted.lastFailure.phase, state.lastErrorPhase);
    assert.equal(persisted.lastFailure.attempts, 3);
    const unsafe = normalizeGitHubSyncTarget({ ...target, lastFailure:{ ...automatic.lastFailure, retryable:false } });
    assert.equal(unsafe.lastFailure.retryable, false, "an unsafe-to-retry decision survives target normalization");
    assert.equal(isGitHubSyncAuthenticationFailure(unsafe.lastFailure), false);
    scheduler.configure([{ ...automatic, lastFailure:persisted.lastFailure }]);
    assert.equal(scheduler.snapshot().share.lastErrorCode, state.lastErrorCode);
    assert.equal(scheduler.snapshot().share.lastErrorPhase, state.lastErrorPhase);
  } finally { scheduler.dispose(); }
});

test("account-state rendering isolates credential failures and returns other targets instead of hanging or exposing tokens", async () => {
  const start = extension.indexOf("  const connected: Record<string, boolean> = {};");
  const end = extension.indexOf("  targets = readGitHubSyncTargets(context);", start);
  assert(start > 0 && end > start);
  const warnings = [];
  const sandbox = { targets:[target, { ...target, id:"healthy" }], context:{},
    readGitHubSyncCredentials:(_context, t) => readStoredGitHubSyncCredentials(
      () => t.id === "healthy" ? Promise.resolve(valid) : new Promise(() => {}), t, 5),
    githubSyncFailureDetails, log:{ warn:message => warnings.push(message) } };
  vm.createContext(sandbox);
  vm.runInContext(ts.transpileModule(`async function run() {
    ${extension.slice(start, end)}
    return { connected, credentialErrors };
  }`, { compilerOptions:{ target:ts.ScriptTarget.ES2020 } }).outputText, sandbox);
  const state = await sandbox.run();
  assert.equal(state.connected.healthy, true);
  assert.equal(state.connected.share, undefined, "failed access is not reported as proven disconnected");
  assert.equal(state.credentialErrors.share.errorCode, "CREDENTIAL_READ_TIMEOUT");
  assert.equal(warnings.length, 1);
  assert(!JSON.stringify(state).includes("fixture-secret"));
});

test("saving a target does not launch reauthentication when VS Code credential storage is unresponsive", async () => {
  const start = extension.indexOf("async function authorizeGitHubSyncTarget(");
  const end = extension.indexOf("\nfunction updateGitHubSyncBackgroundTask", start);
  let reconnects = 0;
  const error = new GitHubSyncCredentialError("CREDENTIAL_READ_TIMEOUT", "Reload then retry");
  const sandbox = { GitHubSyncCredentialError, readGitHubSyncCredentials:async () => { throw error; },
    probeGitHubSyncVscodeAuthentication:() => assert.fail("no GitHub probe"),
    connectGitHubSyncVscodeAccount:async () => { reconnects++; } };
  vm.createContext(sandbox);
  vm.runInContext(ts.transpileModule(extension.slice(start, end), {
    compilerOptions:{ target:ts.ScriptTarget.ES2020 },
  }).outputText, sandbox);
  await assert.rejects(sandbox.authorizeGitHubSyncTarget({}, target), { code:"CREDENTIAL_READ_TIMEOUT" });
  assert.equal(reconnects, 0);
});

function hostExecutionFixture(readCredentials) {
  const start = extension.indexOf("      execute: (targetId, reason) => {");
  const end = extension.indexOf("\n      onState:", start);
  assert(start > 0 && end > start);
  const phases = [], events = [], errors = [], invalidations = [], saved = { ...target };
  class UnrelatedError extends Error {}
  const sandbox = {
    Error, context:{}, randomUUID:() => "fixture-trace",
    observeHostWriter: (_kind, work) => work(),
    beginScopedSyncRefresh: () => () => {},
    isSkillsOnlyGitHubSync: () => false,
    withGitHubSyncTargetLock:async (_context, _id, run) => run(),
    withGitHubSyncApplyLock:async (_context, run) => run(),
    githubSyncTargetById:() => saved,
    githubSyncForceUpdateAudit:new Map(), panels:{ instances:new Map() },
    githubSyncScheduler:{ report:(_id, phase) => phases.push(phase), snapshot:() => ({}),
      acknowledgeExecutionErrors:async () => {} },
    githubSyncDiagnostics:{ record:(event, fields) => events.push({ event, ...fields }) },
    readGitHubSyncCredentials:readCredentials,
    githubSyncCredentialCache:() => ({invalidate:targetId => invalidations.push(targetId)}),
    githubSyncFailureDetails, isGitHubSyncAuthenticationFailure, isGitHubSyncCredentialRetryFailure, isGitHubSyncRemoteAuthenticationFailure,
    mutateGitHubSyncTargets:async (_context, _owner, mutation) => mutation([saved]),
    GitHubSyncContentRepairError:UnrelatedError, GitHubSyncExtensionCompatibilityError:UnrelatedError,
    GitHubSyncConflictError:UnrelatedError, PkmServiceRecoveryPersistenceError:UnrelatedError,
    GitHubSyncDeferredError:UnrelatedError,
    log:{ error:message => errors.push(message) },
  };
  vm.createContext(sandbox);
  vm.runInContext(ts.transpileModule(`const options = { ${extension.slice(start, end)} };
    globalThis.execute = options.execute;`, {
    compilerOptions:{ target:ts.ScriptTarget.ES2020 },
  }).outputText, sandbox);
  return {sandbox, phases, events, errors, invalidations, saved};
}

test("actual Host execution persists and logs an authentication timeout without entering Fetch or Push", async () => {
  const {sandbox, phases, events, errors, invalidations, saved} = hostExecutionFixture(
    () => readStoredGitHubSyncCredentials(() => new Promise(() => {}), target, 5));
  await assert.rejects(sandbox.execute("share", "manual"), { code:"CREDENTIAL_READ_TIMEOUT" });
  assert.deepEqual(phases, ["waiting-for-lock", "authenticating"]);
  assert.equal(saved.lastFailure.errorCode, "CREDENTIAL_READ_TIMEOUT");
  assert.equal(saved.lastFailure.phase, "authenticating");
  const failure = events.find(event => event.event === "github_sync.failed");
  assert.equal(failure.errorCode, "CREDENTIAL_READ_TIMEOUT");
  assert.equal(failure.phase, "authenticating");
  assert.match(failure.error, /executing VS Code host.*GitHub was not contacted/);
  assert.equal(errors.length, 1);
  assert.deepEqual(invalidations, []);
});

test("actual Host forgets cached credentials on remote authentication rejection, not on unrelated network failures", async () => {
  for (const [message, invalidated] of [["fatal: Authentication failed for fixture repository", true], ["Could not resolve host: github.com", false]]) {
    const {sandbox, invalidations, phases} = hostExecutionFixture(async () => ({accessToken:"fixture-secret"}));
    Object.assign(sandbox, {
      invalidateSharedContentCatalog() {},
      buildGitHubSyncCatalog:async () => ({}),
      githubSyncFingerprintInWorker:async () => ({localChangeFingerprint:"fixture"}),
      GITHUB_SYNC_CONTENT_TYPES:[],
      getStorePath:() => "unused",
      githubSyncStateDirectory:() => "unused",
      path,
    });
    sandbox.githubSyncScheduler.sync = async () => { throw new Error(message); };
    await assert.rejects(sandbox.execute("share", "interval"), {message});
    assert.deepEqual(invalidations, invalidated ? ["share"] : []);
    assert.deepEqual(phases, ["waiting-for-lock", "authenticating", "fetch"]);
  }
  const {sandbox, invalidations} = hostExecutionFixture(async () => {
    throw Object.assign(new Error("Connection reset during credential access"), {code:"ECONNRESET", phase:"authenticating"});
  });
  await assert.rejects(sandbox.execute("share", "interval"), {code:"ECONNRESET"});
  assert.deepEqual(invalidations, [], "the phase alone must not evict cached credentials after a network change");
});
