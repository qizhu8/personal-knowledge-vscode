const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { test } = require("node:test");
const api = require("../dist/runtime/account-backend");
const execute = promisify(execFile);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, label) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(20);
  }
  throw new Error(`Timed out: ${label}`);
}

if (process.argv[2] === "--backend-ipc-task") {
  const root = process.argv[3];
  let committed = false;
  process.on("message", message => {
    if (message.command === "drained") process.send({ command: "ready" });
    if (message.command === "committed") {
      committed = true;
      fs.writeFileSync(path.join(root, "compatibility-accepted"), "accepted");
      process.send({ command: "committed" });
    }
  });
  process.on("disconnect", () => {
    if (!committed) { process.exitCode = 1; return; }
    fs.writeFileSync(path.join(root, "compatibility-detached"), "detached");
    const timer = setInterval(() => {
      if (!fs.existsSync(path.join(root, "compatibility-release"))) return;
      fs.writeFileSync(path.join(root, "compatibility-completed"), "completed");
      clearInterval(timer);
    }, 20);
  });
  process.send({ command: "drain" });
} else if (process.argv[2] === "--backend-task") {
  const root = process.argv[3];
  fs.appendFileSync(path.join(root, "accepted"), "accepted\n");
  const timer = setInterval(() => {
    if (!fs.existsSync(path.join(root, "release"))) return;
    fs.writeFileSync(path.join(root, "completed"), "completed");
    clearInterval(timer);
  }, 20);
} else if (process.argv[2] === "--backend-client") {
  const root = process.argv[3];
  void api.launchAccountBackendChild({
    root, subsystem: "sync", command: fs.realpathSync(process.execPath),
    args: [fs.realpathSync(__filename), "--backend-task", root],
    cwd: root, env: process.env, log: path.join(root, "worker.log"),
  }).then(child => {
    child.on("error", error => { console.error(error.message); process.exitCode = 1; });
    console.log(JSON.stringify({ id: child.backendId, backendPid: child.backendPid, workerPid: child.pid }));
    child.disconnect(); child.unref();
  }, error => { console.error(error.message); process.exitCode = 1; });
} else {
  test("a loaded account client cannot admit work using replaced coordinator bytes", async () => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pkm-account-code-pin-")));
    const oldDirectory = process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
    const oldHost = process.env.PKM_SERVICE_TEST_EXTENSION_ROOT;
    const filename = path.join(base, "account-backend.js");
    try {
      process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(base, "backend");
      process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = path.resolve(__dirname, "..");
      for (const name of ["account-backend", "account-backend-entry", "service-private-state"])
        fs.copyFileSync(require.resolve(`../dist/runtime/${name}`), path.join(base, `${name}.js`));
      const loaded = require(filename);
      fs.appendFileSync(filename, "\n");
      await assert.rejects(loaded.launchAccountBackendChild({
        root: base, subsystem: "sync", command: fs.realpathSync(process.execPath),
        args: [fs.realpathSync(__filename), "--backend-task", base], cwd: base, env: process.env,
        log: path.join(base, "worker.log"),
      }), /coordinator files changed after loading/);
      assert(!fs.existsSync(path.join(base, "backend/endpoint.json")), "changed code must not start another coordinator");
      assert(!fs.existsSync(path.join(base, "accepted")), "changed code must not execute business work");
    } finally {
      delete require.cache[filename];
      if (oldDirectory === undefined) delete process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
      else process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = oldDirectory;
      if (oldHost === undefined) delete process.env.PKM_SERVICE_TEST_EXTENSION_ROOT;
      else process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = oldHost;
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  test("account Backend owns multiple Roots across independent clients, without replay or client-owned shutdown", async t => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pkm-account-backend-")));
    const previousDirectory = process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
    const previousHost = process.env.PKM_SERVICE_TEST_EXTENSION_ROOT;
    process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(base, "backend");
    process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = path.resolve(__dirname, "..");
    const roots = ["a", "b", "c"].map(name => {
      const root = path.join(base, name); fs.mkdirSync(root, { mode: 0o700 }); return root;
    });
    const peers = [];
    const endpointPath = path.join(base, "backend/endpoint.json");
    const launch = async root => {
      const result = await execute(process.execPath, [__filename, "--backend-client", root], {
        env: process.env, timeout: 30_000,
      });
      return JSON.parse(result.stdout.trim());
    };
    t.after(async () => {
      try {
        for (const peer of peers) { if (peer.connected) peer.disconnect(); }
        for (const root of roots) {
          fs.writeFileSync(path.join(root, "release"), "");
          fs.writeFileSync(path.join(root, "compatibility-release"), "");
        }
        await until(async () => {
          const current = await api.inspectAccountBackend();
          return !current || current.roots.every(record => record.state === "stopped");
        }, "owned Root children to finish");
        await api.inspectAccountBackend(true);
        await until(() => !fs.existsSync(endpointPath), "account Backend shutdown acknowledgement");
        fs.rmSync(base, { recursive: true, force: true });
      } finally {
        if (previousDirectory === undefined) delete process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
        else process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = previousDirectory;
        if (previousHost === undefined) delete process.env.PKM_SERVICE_TEST_EXTENSION_ROOT;
        else process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = previousHost;
      }
    });

    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => launch(roots[index % 2])));
    const connected = results.filter(result => result.status === "fulfilled").map(result => result.value);
    assert.equal(connected.length, 2, `same-Root concurrency admits one subsystem process: ${
      results.filter(result => result.status === "rejected").map(result => result.reason.stderr || result.reason.message).join("; ")}`);
    for (const result of results.filter(result => result.status === "rejected"))
      assert.match(String(result.reason.stderr), /ROOT_SERVICE_ALREADY_ADMITTED/);
    assert.equal(connected[0].id, connected[1].id);
    assert.equal(connected[0].backendPid, connected[1].backendPid);
    assert.notEqual(connected[0].workerPid, connected[1].workerPid);
    assert.notEqual(connected[0].backendPid, process.pid);
    for (const root of roots.slice(0, 2)) await until(() => fs.existsSync(path.join(root, "accepted")), "accepted Root work");
    const current = await api.inspectAccountBackend();
    assert.equal(current.roots.length, 2);
    assert(current.roots.every(record => record.state === "running"),
      "closing every original client leaves Backend and accepted work alive");
    await assert.rejects(api.inspectAccountBackend(true), /BUSY/);
    assert.equal(fs.existsSync(path.join(roots[0], "completed")), false);
    fs.writeFileSync(path.join(roots[0], "release"), "");
    await until(() => fs.existsSync(path.join(roots[0], "completed")), "first Root completion after client exit");
    assert.equal(fs.existsSync(path.join(roots[1], "completed")), false, "Root completion cannot switch another target");
    assert.equal(fs.readFileSync(path.join(roots[0], "accepted"), "utf8"), "accepted\n");

    const metadata = JSON.parse(fs.readFileSync(endpointPath, "utf8"));
    const refusal = await new Promise((resolve, reject) => {
      const socket = net.createConnection(metadata.endpoint);
      let bytes = "";
      socket.on("error", reject);
      socket.on("connect", () => socket.write(JSON.stringify({
        type: "stop", protocol: metadata.protocol, build: metadata.build, nonce: "wrong",
      }) + "\n"));
      socket.on("data", chunk => { bytes += chunk; });
      socket.on("end", () => resolve(JSON.parse(bytes)));
    });
    assert.match(refusal.error, /binding changed/);
    assert.equal((await api.inspectAccountBackend()).pid, current.pid);
    const changedCode = path.join(base, "changed-code");
    fs.mkdirSync(changedCode, { mode: 0o700 });
    for (const name of ["account-backend.js", "account-backend-entry.js", "service-private-state.js"])
      fs.copyFileSync(path.join(__dirname, "../dist/runtime", name), path.join(changedCode, name));
    fs.appendFileSync(path.join(changedCode, "account-backend.js"), "\n// Isolated next platform build.\n");
    await assert.rejects(require(path.join(changedCode, "account-backend.js")).launchAccountBackendChild({
      root: roots[2], subsystem: "sync", command: fs.realpathSync(process.execPath),
      args: [fs.realpathSync(__filename), "--backend-task", roots[2]], cwd: roots[2], env: process.env,
      log: path.join(roots[2], "worker.log"),
    }), /ACCOUNT_BACKEND_UPGRADE_REQUIRED/);
    assert.equal(fs.existsSync(path.join(roots[2], "accepted")), false, "a different platform build cannot create a parallel owner");
    const peer = await api.launchAccountBackendChild({
      root: roots[0], subsystem: "compatibility", command: fs.realpathSync(process.execPath),
      args: [fs.realpathSync(__filename), "--backend-ipc-task", roots[0]], cwd: roots[0], env: process.env,
      log: path.join(roots[0], "compatibility.log"),
    });
    peers.push(peer);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Native admission proxy did not settle.")), 10_000);
      peer.on("error", reject);
      peer.on("message", message => {
        if (message.command === "drain") peer.send({ command: "drained" });
        if (message.command === "ready") peer.send({ command: "committed" });
        if (message.command === "committed") { clearTimeout(timeout); resolve(); }
      });
    });
    assert.equal(peer.backendPid, current.pid, "native admission and Sync use the same platform owner");
    peer.disconnect();
    await until(() => fs.existsSync(path.join(roots[0], "compatibility-detached")), "native bridge disconnect after commit");
    assert.equal(fs.existsSync(path.join(roots[0], "compatibility-completed")), false);
    fs.writeFileSync(path.join(roots[0], "compatibility-release"), "");
    await until(() => fs.existsSync(path.join(roots[0], "compatibility-completed")), "native work after bridge detach");
    fs.writeFileSync(path.join(roots[1], "release"), "");
    await until(async () => (await api.inspectAccountBackend()).roots.every(record => record.state === "stopped"), "both Root receipts");
    const moved = path.join(base, "a-original");
    fs.renameSync(roots[0], moved);
    fs.mkdirSync(roots[0], { mode: 0o700 });
    try { await assert.rejects(launch(roots[0]), /ROOT_SERVICE_ALREADY_ADMITTED/); }
    finally { fs.rmdirSync(roots[0]); fs.renameSync(moved, roots[0]); }
    await api.inspectAccountBackend(true);
    await until(() => !fs.existsSync(endpointPath), "first Backend retirement");
    const next = await launch(roots[2]);
    assert.equal(next.id, current.id, "account identity persists across platform restarts");
    assert.notEqual(next.backendPid, current.pid);
    const restored = await api.inspectAccountBackend();
    assert.equal(restored.roots.length, 4);
    assert.equal(restored.roots.filter(record => record.state === "running").length, 1);
    for (const root of roots.slice(0, 2))
      assert.equal(fs.readFileSync(path.join(root, "accepted"), "utf8"), "accepted\n", "restoring receipts never replays work");
  });

  test("a Backend crash retains uncertain Root admission and never replays accepted child work", async t => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pkm-account-crash-")));
    const oldDirectory = process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
    const oldHost = process.env.PKM_SERVICE_TEST_EXTENSION_ROOT;
    process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(base, "backend");
    process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = path.resolve(__dirname, "..");
    const roots = ["a", "b"].map(name => {
      const root = path.join(base, name); fs.mkdirSync(root, { mode: 0o700 }); return root;
    });
    const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === "ESRCH") return false; throw error; } };
    const launch = root => api.launchAccountBackendChild({
      root, subsystem: "sync", command: fs.realpathSync(process.execPath),
      args: [fs.realpathSync(__filename), "--backend-task", root], cwd: root, env: process.env,
      log: path.join(root, "worker.log"),
    });
    const peers = [];
    t.after(async () => {
      try {
        for (const peer of peers) { if (peer.connected) peer.disconnect(); }
        for (const root of roots) fs.writeFileSync(path.join(root, "release"), "");
        for (const root of roots) {
          if (fs.existsSync(path.join(root, "accepted")))
            await until(() => fs.existsSync(path.join(root, "completed")), "synthetic accepted work before fault-fixture cleanup");
        }
        const backend = await api.inspectAccountBackend();
        if (backend) {
          assert(backend.roots.every(record => roots.includes(record.root)));
          if (backend.roots.every(record => record.state === "stopped")) await api.inspectAccountBackend(true);
          else process.kill(backend.pid, "SIGTERM");
          await until(() => !alive(backend.pid), "owned fault-fixture Backend exit");
        }
        fs.rmSync(base, { recursive: true, force: true });
      } finally {
        if (oldDirectory === undefined) delete process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
        else process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = oldDirectory;
        if (oldHost === undefined) delete process.env.PKM_SERVICE_TEST_EXTENSION_ROOT;
        else process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = oldHost;
      }
    });
    const first = await launch(roots[0]); peers.push(first);
    const transportErrors = [];
    first.on("error", error => transportErrors.push(error.message));
    await until(() => fs.existsSync(path.join(roots[0], "accepted")), "accepted work before Backend crash");
    process.kill(first.backendPid, "SIGTERM");
    await until(() => !alive(first.backendPid), "crashed Backend reaping");
    await until(() => transportErrors.length, "explicit lost-Backend outcome");
    assert.match(transportErrors[0], /unknown outcome.*not replayed/);
    const second = await launch(roots[1]); peers.push(second);
    second.on("error", error => transportErrors.push(error.message));
    await until(() => fs.existsSync(path.join(roots[1], "accepted")), "independent Root after Backend restart");
    assert.equal(second.backendId, first.backendId);
    const restored = await api.inspectAccountBackend();
    assert.equal(restored.roots.find(record => record.root === roots[0]).state, "action-required");
    await assert.rejects(launch(roots[0]), /ROOT_SERVICE_ALREADY_ADMITTED/);
    assert.equal(fs.readFileSync(path.join(roots[0], "accepted"), "utf8"), "accepted\n");
    await assert.rejects(api.inspectAccountBackend(true), /BUSY/);
    const receipt = restored.roots.find(record => record.root === roots[0]);
    const recovery = { backendId: restored.id, backendPid: restored.pid, root: receipt.root,
      subsystem: receipt.subsystem, requestId: receipt.requestId, reason: "Reviewed the synthetic launch receipt; process exit only, no business outcome inferred." };
    await assert.rejects(api.reconcileAccountBackendLaunch(recovery), /still alive.*not adopted or stopped/);
    assert(alive(first.pid), "reconciliation must neither adopt nor terminate a live orphan");
    fs.writeFileSync(path.join(roots[0], "release"), "");
    await until(() => fs.existsSync(path.join(roots[0], "completed")), "accepted work survives its supervisor crash");
    await until(() => !alive(first.pid), "synthetic orphan process exit before explicit review");
    await assert.rejects(api.reconcileAccountBackendLaunch({ ...recovery, backendPid: first.backendPid }), /current Backend identity/);
    await assert.rejects(api.reconcileAccountBackendLaunch({ ...recovery, requestId: "stale" }), /receipt changed/);
    await assert.rejects(api.reconcileAccountBackendLaunch({ ...recovery, reason: "" }), /review reason/);
    fs.renameSync(roots[0], `${roots[0]}-original`);
    fs.mkdirSync(roots[0], { mode: 0o700 });
    try { await assert.rejects(api.reconcileAccountBackendLaunch(recovery), /Root filesystem identity changed/); }
    finally { fs.rmdirSync(roots[0]); fs.renameSync(`${roots[0]}-original`, roots[0]); }
    const reconciled = await api.reconcileAccountBackendLaunch(recovery);
    const reviewed = reconciled.roots.find(record => record.root === roots[0]);
    assert.equal(reviewed.state, "stopped");
    assert.equal(reviewed.recovery.outcome, "process-exit-acknowledged");
    assert.equal(reviewed.recovery.automaticReplay, false);
    assert.equal(fs.readFileSync(path.join(roots[0], "accepted"), "utf8"), "accepted\n", "acknowledging process exit must never replay accepted work");
    assert.equal(reviewed.exitCode, undefined, "unknown business outcome must not become a fabricated successful exit");
    await assert.rejects(api.reconcileAccountBackendLaunch(recovery), /receipt changed/);
    fs.writeFileSync(path.join(roots[1], "release"), "");
    await until(async () => (await api.inspectAccountBackend()).roots.every(record => record.state === "stopped"), "observed second Root exit");
    await assert.rejects(api.stopAccountBackend({ id: restored.id, pid: first.backendPid }), /changed during review/);
    await api.inspectAccountBackend(true);
    await until(() => !alive(restored.pid), "reviewed account Backend clean stop");
    const restarted = await launch(roots[1]); peers.push(restarted);
    restarted.on("error", error => transportErrors.push(error.message));
    const audit = (await api.inspectAccountBackend()).roots.find(record => record.root === roots[0]);
    assert.deepEqual(audit.recovery, reviewed.recovery, "explicit recovery audit survives coordinator restart");
    assert.equal(audit.state, "stopped");
    assert.equal(fs.readFileSync(path.join(roots[0], "accepted"), "utf8"), "accepted\n");
  });
}
