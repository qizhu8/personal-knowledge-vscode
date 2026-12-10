const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const Module = require("node:module");
const esbuild = require("esbuild");

const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
function sourceTools(filesystem = fs.promises) {
  const filename = path.resolve(__dirname, "../src/runtime/.portal-node-actual-tests.cjs");
  const compiled = esbuild.buildSync({
    entryPoints: [path.resolve(__dirname, "../src/runtime/portal-node-tools.ts")],
    bundle: true, write: false, platform: "node", format: "cjs", packages: "external", logLevel: "silent",
  }).outputFiles[0].text;
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const originalRequire = loaded.require.bind(loaded);
  loaded.require = name => name === "node:fs/promises" ? filesystem : originalRequire(name);
  loaded._compile(compiled, filename);
  return loaded.exports.createPortalNodeTools;
}
function fixture(t, create = sourceTools(), programs = []) {
  const root = path.resolve(__dirname, `.portal-node-actual-${randomUUID()}`);
  fs.mkdirSync(root, { mode: 0o700 });
  fs.writeFileSync(path.join(root, "selected.txt"), "before");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tools = create({
    scope: () => ({ cwd: root, programs, environment: {} }),
    assertCurrent() {}, authorize: async () => true,
  });
  return { root, tool: name => tools.find(tool => tool.name === name), signal: new AbortController().signal };
}

test("private observed Portal file operations attest actual results and saved bytes", { skip: process.platform !== "linux" }, async t => {
  const { root, tool, signal } = fixture(t);
  const read = tool("read_file").executeObserved({ path: "selected.txt" }, signal);
  assert.equal(JSON.parse(await read.result).content, "before");
  assert.equal((await read.settled).outcome, "complete");
  const staged = tool("replace_text").executeObserved({ path: "selected.txt", oldText: "before", newText: "after" }, signal);
  const expectedHash = JSON.parse(await staged.result).afterHash;
  await staged.settled;
  assert.equal(fs.readFileSync(path.join(root, "selected.txt"), "utf8"), "before");
  const saved = tool("save_file").executeObserved({ path: "selected.txt", expectedHash }, signal);
  await saved.result;
  const actual = await saved.settled;
  assert.equal(actual.outcome, "complete");
  assert.match(actual.evidence[0], /Actual save_file result sha256:[a-f0-9]{64}$/);
  assert.equal(fs.readFileSync(path.join(root, "selected.txt"), "utf8"), "after");
  const changed = tool("save_file").executeObserved({ path: "selected.txt", expectedHash }, signal);
  await assert.rejects(changed.result, /exact current staged edit/);
  assert.equal((await changed.settled).outcome, "failed");
});

test("Portal cancellation cannot settle an actual file write before sync and handle close", {
  skip: process.platform !== "linux", timeout: 10000,
}, async t => {
  const syncing = deferred(), release = deferred(), closed = deferred();
  t.after(() => release.resolve());
  const filesystem = {
    ...fs.promises,
    async open(file, flags, ...rest) {
      const handle = await fs.promises.open(file, flags, ...rest);
      if (flags !== (fs.constants.O_RDWR | fs.constants.O_NOFOLLOW)) return handle;
      return new Proxy(handle, {
        get(target, key) {
          if (key === "sync") return async () => { syncing.resolve(); await release.promise; await target.sync(); };
          if (key === "close") return async () => { await target.close(); closed.resolve(); };
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });

    },
  };
  const { root, tool, signal } = fixture(t, sourceTools(filesystem));
  const staged = JSON.parse(await tool("replace_text").execute({
    path: "selected.txt", oldText: "before", newText: "after-cancellation",
  }, signal));
  const controller = new AbortController();
  const save = tool("save_file").executeObserved({
    path: "selected.txt", expectedHash: staged.afterHash,
  }, controller.signal);
  const result = assert.rejects(save.result, /cancelled/);
  let settled = false;
  void save.settled.then(() => { settled = true; });
  await syncing.promise;
  controller.abort();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  assert.equal(fs.readFileSync(path.join(root, "selected.txt"), "utf8"), "after-cancellation");
  release.resolve();
  await result;
  await closed.promise;
  assert.equal((await save.settled).outcome, "cancelled");
  assert.equal(fs.readFileSync(path.join(root, "selected.txt"), "utf8"), "after-cancellation",
    "Cancellation does not pretend an already-written effect was rolled back.");
});

test("private Portal process observation captures the genuine producer settlement", {
  skip: process.platform !== "linux", timeout: 10000,
}, async t => {
  const program = fs.realpathSync(process.execPath);
  const { root, tool, signal } = fixture(t, sourceTools(), [program]);
  const execution = tool("run_process").executeObserved({
    program, timeoutSeconds: 5,
    arguments: ["-e", "require('fs').writeFileSync('observed-process.txt',process.cwd());console.log('actual-process')"],
  }, signal);
  const output = JSON.parse(await execution.result), actual = await execution.settled;
  assert.equal(output.exitCode, 0);
  assert.match(output.stdout, /actual-process/);
  assert.equal(actual.outcome, "complete", JSON.stringify(actual));
  assert(actual.evidence.some(value => /process|group/i.test(value)));
  assert.equal(fs.readFileSync(path.join(root, "observed-process.txt"), "utf8"), root);
});

test("Portal actual process custody outlives a parent with a live ignored-stdio descendant", {
  skip: process.platform !== "linux", timeout: 10000,
}, async t => {
  const program = fs.realpathSync(process.execPath);
  const { root, tool, signal } = fixture(t, sourceTools(), [program]);
  const descendant = "const fs=require('fs');fs.writeFileSync('descendant-started.txt',String(process.pid));"
    + "const timer=setInterval(()=>{if(fs.existsSync('release-descendant.txt')){clearInterval(timer);"
    + "fs.writeFileSync('descendant-finished.txt','finished')}},5);setTimeout(()=>process.exit(5),5000).unref()";
  const execution = tool("run_process").executeObserved({
    program, timeoutSeconds: 8,
    arguments: ["-e", `require('child_process').spawn(process.execPath,['-e',${JSON.stringify(descendant)}],`
      + "{stdio:'ignore'}).unref();console.log('parent-finished')"],
  }, signal);
  let actualSettled = false;
  void execution.settled.then(() => { actualSettled = true; });
  const started = path.join(root, "descendant-started.txt"), finished = path.join(root, "descendant-finished.txt");
  const untilFile = async file => {
    const deadline = Date.now() + 5000;
    while (!fs.existsSync(file)) {
      if (Date.now() > deadline) throw new Error("Owned Portal descendant did not reach its explicit barrier.");
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };
  try {
    await untilFile(started);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(actualSettled, false, "A parent exit cannot attest descendant settlement.");
    assert.equal(fs.existsSync(finished), false);
  } finally {
    fs.writeFileSync(path.join(root, "release-descendant.txt"), "release");
    await untilFile(finished);
  }
  assert.match(JSON.parse(await execution.result).stdout, /parent-finished/);
  assert.equal((await execution.settled).outcome, "complete");
});
