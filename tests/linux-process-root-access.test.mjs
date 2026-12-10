import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { test } from "node:test";
import { readLinuxProcessRootAccess } from "../dist/linux-process-root-access.js";
import { linuxPrivilegedProcessObserverSource,
  withLinuxPrivilegedProcessInspection } from "../dist/linux-privileged-process-inspection.js";

const linux = { skip: process.platform !== "linux", timeout: 15_000 };
const helper = fileURLToPath(new URL("./linux-legacy-writer-process-child.mjs", import.meta.url));
const cli = fileURLToPath(new URL("../dist/linux-legacy-writer-quiescence-cli.js", import.meta.url));
const pause = () => new Promise(resolve => setTimeout(resolve, 10));

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "pkm-process-access-")));
  const note = path.join(root, "notes", "Existing.md"), children = [];
  await fs.mkdir(path.dirname(note), { mode: 0o700 });
  await fs.writeFile(note, "Unchanged fixture content.\n", { mode: 0o600 });
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = new Promise(resolve => child.once("close", resolve));
        child.stdin.end();
        await closed;
      }
      assert.equal(child.signalCode, null);
      assert.equal(child.exitCode, 0);
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, note, async start(mode) {
    const ready = path.join(root, `ready-${children.length}`);
    const child = spawn(process.execPath, [helper, mode, ready, root],
      { cwd: tmpdir(), stdio: ["pipe", "ignore", "inherit"] });
    children.push(child);
    const deadline = Date.now() + 3000;
    for (;;) {
      try { await fs.readFile(ready); return child; }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (Date.now() > deadline) throw new Error("Fixture process did not become ready.");
      await pause();
    }
  } };
}

async function pin(pid) {
  const value = await fs.readFile(`/proc/${pid}/stat`, "utf8");
  return { pid, uid: process.getuid(), startTimeTicks: value.slice(value.lastIndexOf(")") + 1).trim().split(/\s+/)[19] };
}

test("the shared and serialized readers distinguish read-only handles, actual writers and rooted cwd without changing content", linux, async t => {
  const f = await fixture(t);
  const serialized = vm.runInNewContext(`(${readLinuxProcessRootAccess.toString()})`);
  for (const [mode, expected] of [["hold", "clear"], ["read-only", "clear"],
    ["writable", "writable-root-handle"], ["working-directory", "root-working-directory"]]) {
    const child = await f.start(mode), identity = await pin(child.pid);
    assert.equal(await readLinuxProcessRootAccess(f.root, identity), expected);
    assert.equal(await serialized(f.root, identity, fs, path), expected);
    assert.equal(child.exitCode, null);
  }
  assert.equal(await fs.readFile(f.note, "utf8"), "Unchanged fixture content.\n");
});

test("changed start identity and different ownership refuse inspection before reading another UID's metadata", linux, async t => {
  const f = await fixture(t), child = await f.start("hold"), identity = await pin(child.pid);
  await assert.rejects(readLinuxProcessRootAccess(f.root, { ...identity, startTimeTicks: `${identity.startTimeTicks}0` }),
    { code: "PROCESS_CHANGED" });
  let reads = 0;
  await assert.rejects(readLinuxProcessRootAccess(f.root, { ...identity, uid: identity.uid + 1 }, {
    ...fs, readFile() { reads++; throw new Error("Unexpected metadata read."); },
  }), { code: "PROCESS_CHANGED" });
  assert.equal(reads, 0);
  assert.equal(await readLinuxProcessRootAccess(f.root, identity), "clear");
});

test("a disappearing first descriptor does not conceal a remaining real writable descriptor", linux, async t => {
  const f = await fixture(t), first = await fs.open(f.note, "r+"), second = await fs.open(f.note, "r+");
  const firstFd = first.fd;
  let firstClosed = false;
  try {
    const io = { ...fs, async readFile(filename, ...args) {
      if (filename === `/proc/${process.pid}/fdinfo/${firstFd}`) {
        await first.close();
        firstClosed = true;
      }
      return fs.readFile(filename, ...args);
    } };
    assert.equal(await readLinuxProcessRootAccess(f.root, await pin(process.pid), io), "writable-root-handle");
    assert.equal(firstClosed, true);
    assert.equal(await fs.readFile(f.note, "utf8"), "Unchanged fixture content.\n");
  } finally {
    if (!firstClosed) await first.close();
    await second.close();
  }
});

test("non-canonical scopes are refused before any sudo request", linux, async t => {
  const f = await fixture(t), alias = path.join(f.root, "alias");
  await fs.symlink(f.root, alias);
  let called = false;
  await assert.rejects(withLinuxPrivilegedProcessInspection(alias, async () => { called = true; }),
    { code: "LEGACY_WRITER_INVENTORY_UNAVAILABLE" });
  assert.equal(called, false);
});

test("an ordinary child cannot turn JSON or a claimed PID into privileged observer authority", {
  ...linux, skip: process.platform !== "linux" || process.getuid?.() === 0,
}, async t => {
  const f = await fixture(t);
  const result = spawnSync(process.execPath, ["-e", linuxPrivilegedProcessObserverSource,
    JSON.stringify({ root: f.root, uid: process.getuid(), nonce: randomBytes(32).toString("hex") })],
  { encoding: "utf8", timeout: 5000, input: "" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /actual privileged observer is required/);
  assert.equal(result.stdout, "");
  assert.equal(await fs.readFile(f.note, "utf8"), "Unchanged fixture content.\n");
});

test("the diagnostic CLI does not request privilege by default and cannot archive or accept imported evidence", linux, async t => {
  const f = await fixture(t), writer = await f.start("writable");
  const result = spawnSync(process.execPath, [cli, "inspect", f.root], { encoding: "utf8", timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.readOnly, true);
  assert.equal(report.privilegedReadOnlyRequested, false);
  assert.equal(report.completionEvidence, false);
  assert.equal(report.cutoverAuthorized, false);
  assert(report.blockers.some(item => item.pid === writer.pid && item.kind === "writable-root-handle"));
  for (const args of [["archive", f.root], ["inspect", f.root, "--evidence", f.note],
    ["inspect", f.root, "--privileged-read-only", "--accept-unknown"]]) {
    const invalid = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 5000 });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Usage:/);
  }
  assert.equal(writer.exitCode, null);
  assert.equal(await fs.readFile(f.note, "utf8"), "Unchanged fixture content.\n");
});
