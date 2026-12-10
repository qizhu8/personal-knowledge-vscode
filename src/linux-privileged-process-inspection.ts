import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import { CoreError } from "./contracts.js";
import { readLinuxProcessRootAccess, type LinuxProcessAccessPin, type LinuxProcessRootAccess } from "./linux-process-root-access.js";

const access = z.enum(["gone", "clear", "root-working-directory", "writable-root-handle"]);
const messageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready"), nonce: z.string(), pid: z.number().int().positive() }),
  z.strictObject({ type: z.literal("result"), nonce: z.string(), id: z.number().int().positive(), access }),
  z.strictObject({ type: z.literal("error"), nonce: z.string(), id: z.number().int().positive(), message: z.string().max(4096) }),
]);
const unavailable = (message: string) => new CoreError("LEGACY_WRITER_INVENTORY_UNAVAILABLE", message);
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
interface Inspector {
  root: string;
  assertHeld(): Promise<void>;
  read(pin: LinuxProcessAccessPin): Promise<LinuxProcessRootAccess>;
}
const active = new AsyncLocalStorage<Inspector>();

export const linuxPrivilegedProcessObserverSource = `
const fs = require("node:fs/promises"), path = require("node:path"), readline = require("node:readline");
const inspect = (${readLinuxProcessRootAccess.toString()});
(async () => {
  const scope = JSON.parse(process.argv[1]);
  if (process.getuid() !== 0 || process.geteuid() !== 0) throw new Error("An actual privileged observer is required.");
  if (!Number.isSafeInteger(scope.uid) || scope.uid <= 0 || typeof scope.root !== "string"
    || !/^[a-f0-9]{64}$/.test(scope.nonce)) throw new Error("Invalid observer scope.");
  const assertRoot = async () => {
    const info = await fs.stat(scope.root, {bigint:true});
    if (await fs.realpath(scope.root) !== scope.root || !info.isDirectory()
      || info.uid.toString() !== String(scope.uid) || info.dev.toString() !== scope.dev
      || info.ino.toString() !== scope.ino) throw new Error("Observer Root identity changed.");
  };
  await assertRoot();
  const send = value => process.stdout.write(JSON.stringify({...value, nonce:scope.nonce})+"\\n");
  send({type:"ready",pid:process.pid});
  const lifetime = setTimeout(() => process.exit(1), 900000);
  let count = 0;
  try {
    for await (const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})) {
      if (line.length > 4096 || ++count > 16384) throw new Error("Observer request bound exceeded.");
      const request = JSON.parse(line);
      if (request.nonce !== scope.nonce || !Number.isSafeInteger(request.id) || request.id <= 0
        || !request.pin || request.pin.uid !== scope.uid
        || Object.keys(request).sort().join(",") !== "id,nonce,pin"
        || Object.keys(request.pin).sort().join(",") !== "pid,startTimeTicks,uid")
        throw new Error("Invalid observer request.");
      try {
        await assertRoot();
        const result = await inspect(scope.root, request.pin, fs, path);
        await assertRoot();
        send({type:"result",id:request.id,access:result});
      } catch (error) {
        send({type:"error",id:request.id,message:error instanceof Error ? error.message : String(error)});
      }
    }
  } finally { clearTimeout(lifetime); }
})().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode=1; });
`;

async function assertTrustedExecutable(filename: string): Promise<void> {
  for (const directory of ["/usr", "/usr/bin"]) {
    const value = await stat(directory);
    if (value.uid !== 0 || !value.isDirectory() || (value.mode & 0o022) !== 0)
      throw unavailable("The privileged observer's system executable paths are writable or untrusted.");
  }
  const canonical = await realpath(filename);
  const pieces = canonical.split("/").filter(Boolean);
  for (let index = 0; index <= pieces.length; index++) {
    const value = await stat(`/${pieces.slice(0, index).join("/")}`);
    if (value.uid !== 0 || (value.mode & 0o022) !== 0 || index === pieces.length && !value.isFile())
      throw unavailable("The privileged observer requires administrator-owned, non-writable system executables.");
  }
}

async function assertObserverAncestry(pid: number, sudoPid: number): Promise<void> {
  const seen = new Set<number>();
  for (let depth = 0; depth < 8; depth++) {
    if (seen.has(pid)) break;
    seen.add(pid);
    const value = await readFile(`/proc/${pid}/status`, "utf8");
    const uids = /^Uid:\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/m.exec(value);
    if (!uids || uids.slice(1).some(uid => uid !== "0")) break;
    if (pid === sudoPid) return;
    const parent = Number(/^PPid:\s+(\d+)/m.exec(value)?.[1]);
    if (!Number.isSafeInteger(parent) || parent <= 0) break;
    pid = parent;
  }
  throw unavailable("Observer privilege or its actual spawned sudo ancestry could not be verified.");
}

export async function assertLinuxPrivilegedInspectionScope(root: string): Promise<void> {
  const scope = active.getStore();
  if (!scope) return;
  if (scope.root !== root) throw unavailable("Privileged inspection cannot be retargeted to another Root.");
  await scope.assertHeld();
}

export async function readPrivilegedLinuxProcessRootAccess(root: string, pin: LinuxProcessAccessPin,
  error: unknown): Promise<LinuxProcessRootAccess | undefined> {
  const scope = active.getStore();
  if (!scope) return undefined;
  await assertLinuxPrivilegedInspectionScope(root);
  if (!error || typeof error !== "object" || !("code" in error)
    || !["EACCES", "EPERM"].includes(String(error.code))) return undefined;
  return scope.read(pin);
}

/** Explicit opt-in; the observer reads /proc only and never grants writer/drain authority. */
export async function withLinuxPrivilegedProcessInspection<T>(root: string, action: () => Promise<T>): Promise<T> {
  if (process.platform !== "linux" || !process.getuid || !process.geteuid || process.getuid() === 0
    || process.getuid() !== process.geteuid() || active.getStore() || typeof action !== "function")
    throw unavailable("Privileged inspection requires a non-root Linux operator and a new explicit scope.");
  const uid = process.getuid(), canonical = await realpath(root), identity = await stat(canonical, { bigint: true });
  if (canonical !== resolve(root) || !identity.isDirectory() || identity.uid !== BigInt(uid))
    throw unavailable("Privileged inspection requires the operator's canonical Knowledge Root.");
  for (const filename of ["/usr/bin/sudo", "/usr/bin/env", "/usr/bin/node"]) await assertTrustedExecutable(filename);
  const nonce = randomBytes(32).toString("hex");
  const child = spawn("/usr/bin/sudo", ["-A", "/usr/bin/env", "-i", "PATH=/usr/bin:/bin",
    "/usr/bin/node", "-e", linuxPrivilegedProcessObserverSource,
    JSON.stringify({ root: canonical, uid, dev: String(identity.dev), ino: String(identity.ino), nonce })],
  { cwd: "/tmp", stdio: ["pipe", "pipe", "pipe"] });
  let closed = false, closing = false, observerPid = 0, sequence = 0, stderr = "";
  let failure: Error | undefined;
  const pending = new Map<number, { resolve(value: LinuxProcessRootAccess): void; reject(error: Error): void }>();
  const ready = deferred<number>(), exited = deferred<void>();
  const fail = (error: Error) => {
    failure ??= error;
    ready.reject(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    child.stdin.end();
  };
  const startup = setTimeout(() => fail(unavailable("Privileged observer startup timed out; no evidence was accepted.")), 120_000);
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4096); });
  child.on("error", error => fail(unavailable(`Privileged observer failed: ${error.message}`)));
  child.stdin.on("error", error => fail(unavailable(`Privileged observer transport failed: ${error.message}`)));
  child.on("close", (code, signal) => {
    closed = true;
    if (!closing || code !== 0 || signal)
      fail(unavailable(`Privileged observer exited (${code ?? signal}): ${stderr.trim()}`));
    exited.resolve();
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", line => {
    try {
      if (line.length > 8192) throw unavailable("Observer response exceeded its bound.");
      const message = messageSchema.parse(JSON.parse(line));
      if (message.nonce !== nonce) throw unavailable("Observer response scope changed.");
      if (message.type === "ready") {
        if (observerPid) throw unavailable("Observer issued duplicate identities.");
        observerPid = message.pid;
        ready.resolve(observerPid);
      } else {
        const request = pending.get(message.id);
        if (!request) throw unavailable("Observer response has no matching live request.");
        pending.delete(message.id);
        if (message.type === "error") request.reject(unavailable(`Observer refused process inspection: ${message.message}`));
        else request.resolve(message.access);
      }
    } catch (error) {
      fail(unavailable(`Invalid privileged observer response: ${error instanceof Error ? error.message : String(error)}`));
    }
  });
  let actionError: unknown, actionFailed = false;
  try {
    await ready.promise;
    clearTimeout(startup);
    if (!child.pid) throw unavailable("The actual sudo child identity is missing.");
    await assertObserverAncestry(observerPid, child.pid);
    const observer = await readFile(`/proc/${observerPid}/stat`, "utf8");
    const observerTicks = observer.slice(observer.lastIndexOf(")") + 1).trim().split(/\s+/)[19];
    if (!observerTicks || !/^\d+$/.test(observerTicks)) throw unavailable("Observer start identity is unavailable.");
    const assertHeld = async () => {
      if (closed || closing || failure) throw failure ?? unavailable("The privileged observer is no longer live.");
      const info = await stat(canonical, { bigint: true });
      if (await realpath(canonical) !== canonical || info.dev !== identity.dev || info.ino !== identity.ino
        || info.uid !== identity.uid) throw unavailable("Privileged inspection Root identity changed.");
      await assertObserverAncestry(observerPid, child.pid!);
      const current = await readFile(`/proc/${observerPid}/stat`, "utf8");
      if (current.slice(current.lastIndexOf(")") + 1).trim().split(/\s+/)[19] !== observerTicks)
        throw unavailable("The privileged observer process was replaced.");
    };
    const inspector: Inspector = { root: canonical, assertHeld, async read(pin) {
      await assertHeld();
      if (pin.uid !== uid || pending.size >= 128)
        throw unavailable("Observer process ownership or bounded request scope is invalid.");
      const id = ++sequence, response = deferred<LinuxProcessRootAccess>();
      pending.set(id, response);
      const timeout = setTimeout(() => fail(unavailable("Privileged process inspection timed out.")), 10_000);
      try {
        child.stdin.write(`${JSON.stringify({ nonce, id,
          pin: { pid: pin.pid, uid: pin.uid, startTimeTicks: pin.startTimeTicks } })}\n`);
        const result = await response.promise;
        await assertHeld();
        return result;
      } finally { clearTimeout(timeout); }
    } };
    await assertHeld();
    const result = await active.run(inspector, action);
    await assertHeld();
    return result;
  } catch (error) {
    actionError = error;
    actionFailed = true;
    throw error;
  } finally {
    clearTimeout(startup);
    closing = true;
    child.stdin.end();
    const timeout = setTimeout(() => exited.reject(unavailable("Observer shutdown was not confirmed; no process was force-terminated.")), 5000);
    try {
      await exited.promise;
      if (failure && !actionFailed) throw failure;
    } catch (error) {
      if (actionFailed) throw new AggregateError([actionError, error], "Inspection failed and observer shutdown is unconfirmed.");
      throw error;
    } finally { clearTimeout(timeout); lines.close(); }
  }
}
