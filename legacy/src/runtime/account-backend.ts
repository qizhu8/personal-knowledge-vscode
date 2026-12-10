import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import * as net from "node:net";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  ownedServicePath, privateServiceDirectory, privateServiceFile, serviceProcessAlive, withServiceLifecycleLock,
} from "./service-private-state";

const protocol = "pkm.account-backend/v1";
const maximum = 1024 * 1024;
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export type AccountBackendSubsystem = "sync" | "compatibility" | "application-host";
export type AccountBackendRoot = {
  root: string; identity: string; subsystem: AccountBackendSubsystem; requestId: string;
  state: "starting" | "running" | "stopped" | "action-required"; pid?: number;
  exitCode?: number | null; signal?: string | null;
  recovery?: { at: string; reason: string; outcome: "process-exit-acknowledged"; automaticReplay: false };
};
type RecordState = AccountBackendRoot;
export interface AccountBackendRecovery {
  backendId: string; backendPid: number; root: string; subsystem: AccountBackendSubsystem; requestId: string;
  reason: string;
}
export interface AccountApplicationAttachment {
  backendId: string; backendPid: number; root: string; identity: string; requestId: string; pid: number;
}
type Metadata = { protocol: string; id: string; pid: number; nonce: string; build: string; endpoint: string };
type Packet = { type: string; [key: string]: unknown };
export interface AccountBackendLaunch {
  root: string; subsystem: AccountBackendSubsystem; command: string; args: string[]; cwd: string;
  env: NodeJS.ProcessEnv; log: string;
}

function directory(): string {
  const isolated = process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
  if (isolated && !process.env.PKM_SERVICE_TEST_EXTENSION_ROOT && !process.env.PKM_BROWSER_DEVELOPMENT_NONCE)
    throw new Error("An isolated Backend directory requires an explicit test/development host.");
  const parent = isolated ? path.dirname(path.resolve(isolated)) : path.join(os.homedir(), ".pkm-platform");
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const result = isolated ? path.resolve(isolated) : path.join(parent, "backend");
  privateServiceDirectory(result);
  if (fs.realpathSync(result) !== result) throw new Error("Canonical account Backend directory required.");
  return result;
}

function endpointFor(base: string): string {
  const account = process.getuid ? String(process.getuid()) : os.userInfo().username;
  const name = hash(JSON.stringify([account, base]));
  if (process.platform === "win32") return `\\\\.\\pipe\\pkm-backend-${name}`;
  if (process.platform === "linux") return `\0pkm-backend-${name}`;
  const endpoint = path.join(base, "s");
  if (Buffer.byteLength(endpoint) >= 100) throw new Error("Account Backend IPC path is too long.");
  return endpoint;
}

function readPrivate<T>(filename: string): T {
  privateServiceFile(filename);
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (fs.fstatSync(fd).size > maximum) throw new Error("Account Backend state exceeds its bounded budget.");
    return JSON.parse(fs.readFileSync(fd, "utf8")) as T;
  } finally { fs.closeSync(fd); }
}

function save(filename: string, value: unknown): void {
  const staging = `${filename}.${randomUUID()}.tmp`;
  const fd = fs.openSync(staging, "wx", 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  try {
    fs.renameSync(staging, filename);
    if (process.platform !== "win32") {
      const parent = fs.openSync(path.dirname(filename), "r");
      try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
    }
  } finally { fs.rmSync(staging, { force: true }); }
}

function loadCode() {
  const files = ["account-backend.js", "account-backend-entry.js", "service-private-state.js"];
  const bytes = files.map(name => fs.readFileSync(path.join(__dirname, name)));
  return { files, bytes, build: hash(Buffer.concat(bytes)) };
}
const loadedCode = loadCode();
function code() {
  const current = loadCode();
  if (current.build !== loadedCode.build) throw new Error("Account Backend coordinator files changed after loading; restart this client explicitly.");
  return loadedCode;
}

function metadata(base: string): Metadata | undefined {
  try {
    const value = readPrivate<Metadata>(path.join(base, "endpoint.json"));
    if (value.protocol !== protocol || !/^[a-f0-9-]{36}$/.test(value.id)
      || !/^[a-f0-9-]{36}$/.test(value.nonce) || !/^[a-f0-9]{64}$/.test(value.build)
      || !Number.isSafeInteger(value.pid) || value.pid <= 0 || value.endpoint !== endpointFor(base))
      throw new Error("Account Backend discovery identity changed.");
    return value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

function frames(socket: net.Socket, receive: (packet: Packet) => void, failed: (error: Error) => void): void {
  let pending = Buffer.alloc(0);
  socket.on("data", bytes => {
    try {
      pending = Buffer.concat([pending, typeof bytes === "string" ? Buffer.from(bytes) : bytes]);
      while (true) {
        const end = pending.indexOf(10);
        if (end < 0) break;
        if (end > maximum) throw new Error("Account Backend frame exceeds its bounded budget.");
        const packet: unknown = JSON.parse(pending.subarray(0, end).toString("utf8"));
        pending = pending.subarray(end + 1);
        if (!packet || typeof packet !== "object" || Array.isArray(packet) || !("type" in packet)
          || typeof packet.type !== "string") throw new Error("Invalid account Backend frame.");
        receive(packet as Packet);
      }
      if (pending.length > maximum) throw new Error("Account Backend frame exceeds its bounded budget.");
    } catch (error) { socket.destroy(); failed(error instanceof Error ? error : new Error("Invalid account Backend frame.")); }
  });
}

function send(socket: net.Socket, packet: object, callback?: (error: Error | null | undefined) => void): void {
  const bytes = Buffer.from(JSON.stringify(packet) + "\n");
  if (bytes.length > maximum) throw new Error("Account Backend frame exceeds its bounded budget.");
  socket.write(bytes, callback);
}

async function connect(selected: Metadata): Promise<net.Socket> {
  const socket = net.createConnection(selected.endpoint);
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => { socket.destroy(); reject(new Error("Account Backend connection timed out.")); }, 3000);
    const error = (failure: Error) => { clearTimeout(timeout); reject(failure); };
    socket.once("error", error);
    socket.once("connect", () => { clearTimeout(timeout); socket.off("error", error); resolve(); });
  });
  return socket;
}

async function ensureBackend(): Promise<Metadata> {
  const base = directory(), currentCode = code();
  return withServiceLifecycleLock(base, async () => {
    const existing = metadata(base);
    if (existing && serviceProcessAlive(existing.pid)) {
      if (existing.build !== currentCode.build)
        throw new Error("ACCOUNT_BACKEND_UPGRADE_REQUIRED: Drain the running platform Backend explicitly; no parallel Backend was started.");
      return existing;
    }
    if (process.platform !== "linux" && process.platform !== "win32" && fs.existsSync(endpointFor(base))) {
      if (!existing || !ownedServicePath(existing.endpoint).isSocket())
        throw new Error("Unowned account Backend endpoint; no socket was removed.");
      fs.unlinkSync(existing.endpoint);
    }
    const runtime = path.join(base, `runtime-${currentCode.build}`);
    privateServiceDirectory(runtime);
    currentCode.files.forEach((name, index) => {
      const filename = path.join(runtime, name), expected = currentCode.bytes[index];
      try { fs.writeFileSync(filename, expected, { flag: "wx", mode: 0o600 }); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      privateServiceFile(filename);
      if (!fs.readFileSync(filename).equals(expected)) throw new Error("Immutable account Backend runtime changed.");
    });
    const logPath = path.join(base, "backend.log");
    const log = fs.openSync(logPath, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT
      | (fs.constants.O_NOFOLLOW || 0), 0o600);
    try {
      privateServiceFile(logPath);
      const child = spawn(process.execPath, [path.join(runtime, "account-backend-entry.js"), "--account-backend", base], {
        cwd: runtime, detached: true, windowsHide: true, stdio: ["ignore", log, log],
        env: { ELECTRON_RUN_AS_NODE: "1", PATH: process.env.PATH, HOME: os.homedir(),
          SystemRoot: process.env.SystemRoot, USERPROFILE: process.env.USERPROFILE },
      });
      let failure: Error | undefined;
      child.once("error", error => { failure = error; });
      child.unref();
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        if (failure) throw failure;
        if (child.exitCode !== null) throw new Error("Account Backend startup failed; inspect its private log.");
        const selected = metadata(base);
        if (selected && selected.pid === child.pid && selected.build === currentCode.build) return selected;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error("Account Backend startup is unconfirmed; no second launch was attempted.");
    } finally { fs.closeSync(log); }
  });
}

export class AccountBackendChild extends EventEmitter {
  exitCode: number | null = null;
  private disconnectRequested = false;
  constructor(readonly pid: number, readonly backendId: string, readonly backendPid: number, private readonly socket: net.Socket,
    readonly clientId: string) { super(); }
  send(message: unknown, callback?: (error: Error | null | undefined) => void): boolean {
    send(this.socket, { type: "message", message }, callback); return true;
  }
  get connected(): boolean { return !this.socket.destroyed && !this.socket.writableEnded; }
  get detached(): boolean { return this.disconnectRequested; }
  disconnect(): void { this.disconnectRequested = true; this.socket.end(); }
  unref(): void { this.socket.unref(); }
}

/** Platform-only launch; Root custody and business authorization stay with the subsystem. */
export async function launchAccountBackendChild(options: AccountBackendLaunch): Promise<AccountBackendChild> {
  const executableSha256 = hash(fs.readFileSync(options.command)), entrySha256 = hash(fs.readFileSync(options.args[0]));
  const selected = await ensureBackend();
  return openAccountBackendChild(selected, { type: "launch", requestId: randomUUID(), options, executableSha256, entrySha256 });
}

/** Reconnects to the same live platform-owned application process; never starts or adopts one. */
export async function attachAccountApplicationHost(attachment: AccountApplicationAttachment): Promise<AccountBackendChild> {
  const selected = metadata(directory());
  if (!selected || selected.id !== attachment.backendId || selected.pid !== attachment.backendPid)
    throw new Error("Account Backend changed or is unavailable; no application Host was started or adopted.");
  return openAccountBackendChild(selected, { type: "attach", attachment });
}

async function openAccountBackendChild(selected: Metadata, request: Packet): Promise<AccountBackendChild> {
  const socket = await connect(selected);
  return new Promise<AccountBackendChild>((resolve, reject) => {
    let child: AccountBackendChild | undefined;
    let broken = false;
    const timeout = setTimeout(() => { socket.destroy(); reject(new Error("Account Backend launch is unconfirmed; do not replay it.")); }, 30_000);
    const failed = (error: Error) => {
      if (broken) return;
      broken = true;
      clearTimeout(timeout);
      if (child) setImmediate(() => child!.emit("error", error)); else reject(error);
    };
    socket.on("error", failed);
    socket.on("close", () => {
      if (!child) failed(new Error("Account Backend disconnected before launch acknowledgement; no retry was attempted."));
      else if (child.exitCode === null && !child.detached)
        failed(new Error("Account Backend disconnected; supervised work has an unknown outcome and was not replayed."));
    });
    frames(socket, packet => {
      if (packet.type === "error") { failed(new Error(String(packet.error))); socket.end(); }
      else if (packet.type === "spawned" && Number.isSafeInteger(packet.pid) && !child
        && typeof packet.clientId === "string" && /^[a-f0-9-]{36}$/.test(packet.clientId)) {
        clearTimeout(timeout);
        child = new AccountBackendChild(Number(packet.pid), selected.id, selected.pid, socket, packet.clientId);
        resolve(child);
      } else if (child && packet.type === "message") setImmediate(() => child!.emit("message", packet.message));
      else if (child && packet.type === "exit") {
        child.exitCode = typeof packet.code === "number" ? packet.code : 1;
        setImmediate(() => { child!.emit("exit", child!.exitCode, packet.signal); socket.end(); });
      } else failed(new Error("Unexpected account Backend launch response."));
    }, failed);
    send(socket, { ...request, protocol, nonce: selected.nonce, build: selected.build });
  });
}

async function manageAccountBackend(action: "status" | "stop" | "reconcile", recovery?: AccountBackendRecovery,
  expected?: { id: string; pid: number }): Promise<{
  id: string; pid: number; roots: RecordState[];
} | undefined> {
  const selected = metadata(directory());
  if (!selected || !serviceProcessAlive(selected.pid)) return undefined;
  const socket = await connect(selected);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { socket.destroy(); reject(new Error("Account Backend management timed out.")); }, 3000);
    const failed = (error: Error) => { clearTimeout(timeout); socket.destroy(); reject(error); };
    socket.on("error", failed);
    socket.on("close", () => { clearTimeout(timeout); reject(new Error("Account Backend management acknowledgement was lost.")); });
    frames(socket, packet => {
      clearTimeout(timeout);
      if (packet.type === "status" && Array.isArray(packet.roots)) {
        resolve({ id: selected.id, pid: selected.pid, roots: packet.roots as RecordState[] }); socket.end();
      } else failed(new Error(String(packet.error || "Invalid account Backend management response.")));
    }, failed);
    send(socket, { type: action, protocol, nonce: selected.nonce, build: selected.build,
      ...(recovery ? { recovery } : {}), ...(expected ? { expected } : {}) });
  });
}

export function inspectAccountBackend(stop = false): ReturnType<typeof manageAccountBackend> {
  return manageAccountBackend(stop ? "stop" : "status");
}

export function stopAccountBackend(expected: { id: string; pid: number }): ReturnType<typeof manageAccountBackend> {
  return manageAccountBackend("stop", undefined, expected);
}

/** Acknowledges an observed dead launch only; domain custody and uncertain effects remain unresolved. */
export function reconcileAccountBackendLaunch(recovery: AccountBackendRecovery): ReturnType<typeof manageAccountBackend> {
  return manageAccountBackend("reconcile", recovery);
}

export async function runAccountBackend(base: string): Promise<void> {
  if (fs.realpathSync(base) !== base || !path.isAbsolute(base)) throw new Error("Canonical account Backend state required.");
  ownedServicePath(base, true);
  if (process.platform !== "win32" && (fs.statSync(base).mode & 0o077) !== 0) throw new Error("Private account Backend state required.");
  const selected: Metadata = { protocol, id: "", pid: process.pid, nonce: randomUUID(), build: code().build, endpoint: endpointFor(base) };
  const statePath = path.join(base, "roots.json");
  let records: RecordState[];
  try {
    records = readPrivate(statePath);
    if (!Array.isArray(records) || records.length > 128 || records.some(record => !record
      || typeof record.root !== "string" || typeof record.identity !== "string"
      || !["sync", "compatibility", "application-host"].includes(record.subsystem)
      || !["starting", "running", "stopped", "action-required"].includes(record.state)))
      throw new Error("Account Backend Root journal changed.");
    for (const record of records) if (record.state !== "stopped") record.state = "action-required";
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; records = []; }
  const sockets = new Set<net.Socket>();
  const applicationHosts = new Map<string, { child: ChildProcess; record: RecordState; clients: Set<net.Socket>;
    clientLifecycle?: boolean }>();
  const notify = (clients: Iterable<net.Socket>, packet: Packet) => {
    for (const client of clients) {
      if (client.destroyed) continue;
      try { send(client, packet); }
      catch {
        console.error("PKM_ACCOUNT_BACKEND_NOTIFICATION_FAILED");
        client.destroy();
      }
    }
  };
  const server = net.createServer(socket => {
    const applicationClientId = randomUUID();
    sockets.add(socket);
    socket.setTimeout(3000, () => socket.destroy());
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    let admitted = false;
    let child: ReturnType<typeof spawn> | undefined;
    const fail = (error: unknown) => {
      if (!socket.destroyed) send(socket, { type: "error", error: error instanceof Error ? error.message : "Account Backend refused the operation." });
      socket.end();
    };
    frames(socket, packet => {
      try {
        if (admitted) {
          if (packet.type !== "message" || !child?.connected) throw new Error("Account Backend child channel is unavailable.");
          if (!packet.message || typeof packet.message !== "object") throw new Error("Invalid platform child message.");
          const forwarded = [...applicationHosts.values()].some(live => live.child === child)
            ? { ...packet.message, accountBackendClientId: applicationClientId } : packet.message;
          child.send(forwarded, error => { if (error) fail(error); }); return;
        }
        admitted = true;
        const received = Buffer.from(typeof packet.nonce === "string" ? packet.nonce : "");
        const expected = Buffer.from(selected.nonce);
        if (received.length !== expected.length || !timingSafeEqual(received, expected) || packet.protocol !== protocol
          || packet.build !== selected.build) throw new Error("Account Backend connection binding changed.");
        socket.setTimeout(0);
        if (packet.expected !== undefined) {
          const expected = packet.expected as { id?: unknown; pid?: unknown } | null;
          if (!expected || expected.id !== selected.id || expected.pid !== process.pid)
            throw new Error("Account Backend changed during review; inspect the current coordinator before stopping it.");
        }
        if (packet.type === "attach") {
          const attachment = packet.attachment as AccountApplicationAttachment | undefined;
          const live = attachment && applicationHosts.get(attachment.requestId);
          if (!attachment || !live || attachment.backendId !== selected.id || attachment.backendPid !== process.pid
            || attachment.root !== live.record.root || attachment.identity !== live.record.identity
            || attachment.pid !== live.record.pid || live.record.state !== "running" || !live.child.connected)
            throw new Error("The reviewed application Host is not the same live owned launch; nothing was started or adopted.");
          const stat = fs.statSync(attachment.root, { bigint: true });
          if (fs.realpathSync(attachment.root) !== attachment.root || !stat.isDirectory()
            || `${stat.dev}:${stat.ino}` !== attachment.identity)
            throw new Error("Application Host Root identity changed; no client was attached.");
          child = live.child;
          live.clients.add(socket);
          socket.once("close", () => {
            live.clients.delete(socket);
            if (live.clientLifecycle && live.child.connected)
              live.child.send({ type: "account-backend-client-detached", clientId: applicationClientId }, () => {});
          });
          send(socket, { type: "spawned", pid: live.record.pid, clientId: applicationClientId });
          return;
        }
        if (packet.type === "reconcile") {
          const recovery = packet.recovery as AccountBackendRecovery | undefined;
          if (!recovery || recovery.backendId !== selected.id || recovery.backendPid !== process.pid
            || typeof recovery.root !== "string" || typeof recovery.requestId !== "string"
            || typeof recovery.reason !== "string" || !recovery.reason.trim() || recovery.reason.length > 1024
            || /[\u0000-\u001f\u007f]/.test(recovery.reason))
            throw new Error("Recovery requires the current Backend identity, launch receipt and an explicit bounded review reason.");
          const record = records.find(item => item.root === recovery.root && item.subsystem === recovery.subsystem
            && item.requestId === recovery.requestId);
          if (!record || record.state !== "action-required")
            throw new Error("Recovery receipt changed; inspect the current account Backend before continuing.");
          if (!Number.isSafeInteger(record.pid) || record.pid! <= 0)
            throw new Error("Launch process identity was never observed; automatic or unverified reconciliation is forbidden.");
          if (serviceProcessAlive(record.pid!))
            throw new Error("The recorded process is still alive or its identity is uncertain; it was not adopted or stopped.");
          const rootStat = fs.statSync(record.root, { bigint: true });
          if (fs.realpathSync(record.root) !== record.root || !rootStat.isDirectory() || `${rootStat.dev}:${rootStat.ino}` !== record.identity)
            throw new Error("Root filesystem identity changed; process-exit review cannot grant new Root admission.");
          const reviewed: RecordState = { ...record, state: "stopped",
            recovery: { at: new Date().toISOString(), reason: recovery.reason.trim(),
              outcome: "process-exit-acknowledged", automaticReplay: false } };
          save(statePath, records.map(item => item === record ? reviewed : item));
          Object.assign(record, reviewed);
        }
        if (packet.type === "status" || packet.type === "stop" || packet.type === "reconcile") {
          if (packet.type === "stop" && records.some(record => record.state !== "stopped"))
            throw new Error("BUSY: Root services or unresolved launch receipts remain; Backend custody was retained.");
          send(socket, { type: "status", roots: records });
          socket.end();
          if (packet.type === "stop") server.close(() => {
            const current = metadata(base);
            if (current?.nonce === selected.nonce) fs.unlinkSync(path.join(base, "endpoint.json"));
          });
          return;
        }
        if (packet.type !== "launch" || typeof packet.requestId !== "string" || !/^[a-f0-9-]{36}$/.test(packet.requestId))
          throw new Error("Invalid account Backend launch.");
        const launch = packet.options as AccountBackendLaunch;
        if (!launch || !["sync", "compatibility", "application-host"].includes(launch.subsystem)
          || !Array.isArray(launch.args) || !launch.args.length || !launch.args.every(value => typeof value === "string")
          || !launch.env || typeof launch.env !== "object" || Array.isArray(launch.env)
          || Object.values(launch.env).some(value => typeof value !== "string")
          || [launch.root, launch.command, launch.args[0], launch.cwd].some(value =>
            typeof value !== "string" || !path.isAbsolute(value) || fs.realpathSync(value) !== value)
          || !fs.statSync(launch.root).isDirectory() || !fs.statSync(launch.cwd).isDirectory()
          || hash(fs.readFileSync(launch.command)) !== packet.executableSha256
          || hash(fs.readFileSync(launch.args[0])) !== packet.entrySha256)
          throw new Error("Account Backend requires the exact canonical Root, runtime and platform subsystem launch.");
        const stat = fs.statSync(launch.root, { bigint: true }), rootIdentity = `${stat.dev}:${stat.ino}`;
        const previous = records.find(record => record.root === launch.root && record.subsystem === launch.subsystem);
        if (records.some(record => record.subsystem === launch.subsystem && record.identity === rootIdentity && record.root !== launch.root)
          || previous && (previous.identity !== rootIdentity || previous.state !== "stopped"))
          throw new Error("ROOT_SERVICE_ALREADY_ADMITTED: Existing or uncertain Root work cannot be replaced or replayed.");
        if (records.length >= 128 && !previous) throw new Error("Account Backend Root session budget exhausted.");
        const logParent = path.dirname(launch.log), logDirectory = ownedServicePath(logParent, true);
        if (!path.isAbsolute(launch.log) || path.resolve(launch.log) !== launch.log || fs.realpathSync(logParent) !== logParent
          || process.platform !== "win32" && (logDirectory.mode & 0o077) !== 0)
          throw new Error("A private Root runtime log is required.");
        const log = fs.openSync(launch.log, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT
          | (fs.constants.O_NOFOLLOW || 0), 0o600);
        try {
          privateServiceFile(launch.log);
          const record: RecordState = { root: launch.root, identity: rootIdentity, subsystem: launch.subsystem,
            requestId: packet.requestId, state: "starting" };
          if (previous) records.splice(records.indexOf(previous), 1, record); else records.push(record);
          save(statePath, records);
          child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: launch.env,
            windowsHide: true, stdio: launch.subsystem === "sync" ? ["ignore", log, log] : ["ignore", log, log, "ipc"] });
          const launched = child;
          const clients = new Set([socket]);
          if (launch.subsystem === "application-host") applicationHosts.set(record.requestId, { child: launched, record, clients });
          launched.once("spawn", () => {
            record.pid = launched.pid; record.state = "running"; save(statePath, records);
            if (!socket.destroyed) send(socket, { type: "spawned", pid: launched.pid, clientId: applicationClientId });
          });
          launched.on("message", message => {
            if (launch.subsystem === "application-host" && message && typeof message === "object"
              && "type" in message && message.type === "account-backend-client-lifecycle/v1") {
              const application = applicationHosts.get(record.requestId);
              if (application) application.clientLifecycle = true;
              return;
            }
            notify(clients, { type: "message", message });
          });
          launched.once("error", error => {
            record.state = "action-required"; save(statePath, records);
            notify(clients, { type: "error", error: error.message });
            for (const client of clients) client.end();
          });
          launched.once("exit", (exitCode, signal) => {
            record.state = "stopped"; record.exitCode = exitCode; record.signal = signal; save(statePath, records);
            applicationHosts.delete(record.requestId);
            notify(clients, { type: "exit", code: exitCode, signal });
            for (const client of clients) client.end();
          });
          server.maxConnections = 128;
          socket.once("close", () => {
            clients.delete(socket);
            if (applicationHosts.get(record.requestId)?.clientLifecycle && launched.connected)
              launched.send({ type: "account-backend-client-detached", clientId: applicationClientId }, () => {});
            if (launch.subsystem !== "application-host" && launched.connected) launched.disconnect();
          });
        } finally { fs.closeSync(log); }
      } catch (error) { fail(error); }
    }, fail);
  });
  server.on("error", error => {
    console.error("PKM_ACCOUNT_BACKEND_LISTENER_FAILED", (error as NodeJS.ErrnoException).code || "UNKNOWN");
    process.exitCode = 1;
    for (const socket of sockets) socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(selected.endpoint, () => { server.off("error", reject); resolve(); });
  });
  try {
    const idPath = path.join(base, "identity.json");
    let identity: { protocol: string; id: string };
    try { identity = readPrivate(idPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      identity = { protocol, id: randomUUID() }; save(idPath, identity);
    }
    if (identity.protocol !== protocol || !/^[a-f0-9-]{36}$/.test(identity.id)) throw new Error("Account Backend identity changed.");
    selected.id = identity.id;
    save(statePath, records);
    save(path.join(base, "endpoint.json"), selected);
  } catch (error) {
    for (const socket of sockets) socket.destroy();
    server.close();
    throw error;
  }
}

