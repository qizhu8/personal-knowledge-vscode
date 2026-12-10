import * as fs from "fs";
import * as path from "path";
import { createHash, randomUUID } from "crypto";
import { spawn, execFile } from "child_process";
import { withCrossProcessLockSync } from "../runtime/cross-process-lock";
import { assertChatProcessAttribution, assertChatProcessOutput, currentChatProcessAttribution, enrollChatProcessEffect,
  prepareChatProcessSpawn, type ChatProcessAttribution } from "./chat-process-tools";
import type { DevelopmentTaskSettlement } from "./development-task-harness";

const rawProcesses = new Map<string, { settled: Promise<DevelopmentTaskSettlement>; developmentTask: ChatProcessAttribution; payloadDigest: string }>();
const processPayloadDigest = (spec: ChatProcessSpec, developmentTask: ChatProcessAttribution | undefined) =>
  createHash("sha256").update(JSON.stringify({ spec, developmentTask })).digest("hex");

export const processOutputLimit = 64 * 1024 * 1024;
export interface ChatProcessSpec { program: string; arguments: string[]; cwd: string; timeoutSeconds: number; }
export interface ChatProcessRecord {
  schema: "pkm.chat.process/v1";
  handle: string;
  spec: ChatProcessSpec;
  state: "launching" | "running" | "paused" | "complete" | "failed" | "cancelled" | "timed-out" | "output-limit" | "unknown";
  createdAt: number;
  updatedAt: number;
  pausedAt?: number;
  pausedMs?: number;
  runnerPid?: number;
  childPid?: number;
  exitCode?: number | null;
  exitSignal?: string | null;
  stdoutBytes: number;
  stderrBytes: number;
  detail?: string;
  developmentTask?: ChatProcessAttribution;
}

export function isChatProcessRecord(value: unknown): value is ChatProcessRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<ChatProcessRecord>, spec = record.spec;
  return record.schema === "pkm.chat.process/v1" && typeof record.handle === "string" && /^process_[a-f0-9]{64}$/.test(record.handle)
    && typeof record.state === "string" && ["launching", "running", "paused", "complete", "failed", "cancelled", "timed-out", "output-limit", "unknown"].includes(record.state)
    && typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt)
    && typeof record.createdAt === "number" && Number.isFinite(record.createdAt)
    && (record.pausedAt === undefined || typeof record.pausedAt === "number" && Number.isFinite(record.pausedAt))
    && (record.pausedMs === undefined || Number.isSafeInteger(record.pausedMs) && record.pausedMs >= 0)
    && (record.state !== "paused" || typeof record.pausedAt === "number")
    && typeof record.stdoutBytes === "number" && Number.isSafeInteger(record.stdoutBytes) && record.stdoutBytes >= 0
    && typeof record.stderrBytes === "number" && Number.isSafeInteger(record.stderrBytes) && record.stderrBytes >= 0
    && !!spec && typeof spec.program === "string" && !!spec.program && !spec.program.includes("\0") && spec.program.length <= 1024
    && Array.isArray(spec.arguments) && spec.arguments.length <= 32 && spec.arguments.every(argument => typeof argument === "string" && !argument.includes("\0"))
    && JSON.stringify(spec.arguments).length <= 8000 && typeof spec.cwd === "string" && path.isAbsolute(spec.cwd)
    && Number.isSafeInteger(spec.timeoutSeconds) && spec.timeoutSeconds >= 1 && spec.timeoutSeconds <= 86400;
}

export function chatProcessEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const name of ["PATH", "Path", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "APPDATA", "LOCALAPPDATA"]) {
    if (process.env[name]) environment[name] = process.env[name];
  }
  return environment;
}

function processDirectory(root: string, handle: string): string {
  if (!/^process_[a-f0-9]{64}$/.test(handle)) throw new Error("Choose an exact process handle returned by run_process.");
  const directory = path.join(root, "processes", handle);
  for (const candidate of [root, path.join(root, "processes"), directory]) {
    try {
      const stat = fs.lstatSync(candidate);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Process evidence directories cannot be symbolic links or files.");
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return directory;
}

export function writeChatProcessRecord(directory: string, record: ChatProcessRecord): void {
  const temporary = path.join(directory, `${randomUUID()}.tmp`);
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(record)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    // Windows briefly denies replacing a file that a reader, indexer or antivirus has open.
    const waitArray = new Int32Array(new SharedArrayBuffer(4));
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(temporary, path.join(directory, "record.json")); break; }
      catch (error) {
        if (!["EPERM", "EBUSY", "EACCES"].includes((error as NodeJS.ErrnoException).code || "") || attempt >= 9) throw error;
        Atomics.wait(waitArray, 0, 0, 20 * (attempt + 1));
      }
    }
  } finally { fs.rmSync(temporary, { force: true }); }
}

function loadRecord(directory: string): ChatProcessRecord {
  const file = path.join(directory, "record.json");
  if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > 32000) throw new Error("Invalid process evidence record.");
  const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!isChatProcessRecord(value) || value.handle !== path.basename(directory)) {
    throw new Error("Invalid process evidence record; preserve it for recovery.");
  }
  return value;
}

export function getChatProcess(root: string, handle: string): ChatProcessRecord {
  const record = loadRecord(processDirectory(root, handle));
  const raw = rawProcesses.get(path.resolve(root, "processes", handle));
  if (currentChatProcessAttribution() && raw) {
    assertChatProcessAttribution(raw.developmentTask);
    if (raw.payloadDigest !== processPayloadDigest(record.spec, record.developmentTask))
      throw new Error("Persisted process inputs/attribution changed from their private producer identity.");
  }
  if (record.developmentTask && !rawProcesses.has(path.resolve(root, "processes", handle)) && process.argv[2] !== "--pkm-process-worker")
    return { ...record, state: "unknown", detail: "The private raw process witness is unavailable after host restart. Preserve the exact Work Item attempt; PID/record JSON is not termination evidence." };
  if (["launching", "running", "paused"].includes(record.state) && Date.now() - record.updatedAt > 10000) {
    return { ...record, state: "unknown", detail: "The process supervisor heartbeat is stale. Execution may still have effects; do not relaunch or signal a historical PID." };
  }

  return record;
}

export function observeChatProcessCustody(root: string, record: ChatProcessRecord): void {
  const finish = enrollChatProcessEffect();
  if (!finish) return;
  assertChatProcessAttribution(record.developmentTask);
  const raw = rawProcesses.get(path.resolve(root, "processes", record.handle));
  if (!raw || JSON.stringify(raw.developmentTask) !== JSON.stringify(record.developmentTask)) {
    finish({ outcome: "unknown", evidence: [], reason: "Original private process witness is unavailable; never replay." });
    return;
  }
  void raw.settled.then(finish);
}

function writeProcessControl(directory: string, action: "pause" | "resume"): void {
  const control = path.join(directory, "control.json");
  try {
    if (fs.lstatSync(control).isSymbolicLink()) throw new Error("Process control evidence cannot be a symbolic link.");
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const temporary = path.join(directory, `${randomUUID()}.control.tmp`);
  try {
    fs.writeFileSync(temporary, JSON.stringify({ action, requestId:randomUUID(), issuedAt:Date.now() }), { flag:"wx", mode:0o600 });
    fs.renameSync(temporary, control);
  } finally { fs.rmSync(temporary, { force:true }); }
}

function latestProcessControl(directory: string): { action: "pause" | "resume"; requestId: string; issuedAt: number } | undefined {
  const control = path.join(directory, "control.json");
  try {
    if (fs.lstatSync(control).isSymbolicLink()) throw new Error("Process control evidence cannot be a symbolic link.");
    const value: unknown = JSON.parse(fs.readFileSync(control, "utf8"));
    if (!value || typeof value !== "object") throw new Error("Invalid process control evidence.");
    const item = value as { action?: unknown; requestId?: unknown; issuedAt?: unknown };
    if ((item.action !== "pause" && item.action !== "resume") || typeof item.requestId !== "string"
      || typeof item.issuedAt !== "number" || !Number.isFinite(item.issuedAt)) throw new Error("Invalid process control evidence.");
    return item as { action: "pause" | "resume"; requestId: string; issuedAt: number };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

export function pauseChatProcess(root: string, handle: string): ChatProcessRecord {
  if (process.platform === "win32") throw new Error("Reliable process-tree pause is not available on Windows yet.");
  const directory = processDirectory(root, handle);
  const record = getChatProcess(root, handle);
  const control = latestProcessControl(directory);
  if (record.state === "paused" && control?.action !== "resume" || record.state === "running" && control?.action === "pause") return record;
  if (record.state !== "running" && record.state !== "paused") throw new Error(record.state === "unknown" ? record.detail : `Only a running process can be paused (current state: ${record.state}).`);
  writeProcessControl(directory, "pause");
  return { ...record, detail:"Pause requested; query this handle until the supervisor confirms the process tree is paused." };
}

export function resumeChatProcess(root: string, handle: string): ChatProcessRecord {
  if (process.platform === "win32") throw new Error("Reliable process-tree resume is not available on Windows yet.");
  const directory = processDirectory(root, handle);
  const record = getChatProcess(root, handle);
  const control = latestProcessControl(directory);
  if (record.state === "running" && control?.action !== "pause" || record.state === "paused" && control?.action === "resume") return record;
  if (record.state !== "paused" && record.state !== "running") throw new Error(record.state === "unknown" ? record.detail : `Only a paused process can be resumed (current state: ${record.state}).`);
  writeProcessControl(directory, "resume");
  return { ...record, detail:"Resume requested; query this handle until the supervisor confirms the process tree is running." };
}

export function recoverChatProcess(root: string, key: string, spec: ChatProcessSpec): ChatProcessRecord | undefined {
  if (typeof key !== "string" || !key.trim() || key.length > 200) throw new Error("Invalid background process idempotency key.");
  const handle = "process_" + createHash("sha256").update(key).digest("hex");
  const directory = processDirectory(root, handle);
  if (!fs.existsSync(path.join(directory, "record.json"))) return undefined;
  const record = getChatProcess(root, handle);
  if (JSON.stringify(record.spec) !== JSON.stringify(spec)) throw new Error("This idempotency key already belongs to different process inputs. No process was launched.");
  return record;
}

export async function launchChatProcess(root: string, key: string, spec: ChatProcessSpec): Promise<ChatProcessRecord> {
  const developmentTask = currentChatProcessAttribution();
  if (typeof key !== "string" || !key.trim() || key.length > 200) throw new Error("Background execution requires an explicit idempotency_key of 1-200 characters; reuse it only for the same invocation.");
  if (!spec.program || spec.program.includes("\0") || spec.program.length > 1024 || !Array.isArray(spec.arguments)
    || spec.arguments.length > 32 || spec.arguments.some(item => typeof item !== "string" || item.includes("\0"))
    || JSON.stringify(spec.arguments).length > 8000 || !path.isAbsolute(spec.cwd)
    || !Number.isSafeInteger(spec.timeoutSeconds) || spec.timeoutSeconds < 1 || spec.timeoutSeconds > 86400) {
    throw new Error("Invalid background process specification; choose an absolute working directory and a 1-86400 second deadline.");
  }
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(spec.program)) throw new Error("Use a native executable instead of a Windows batch wrapper.");
  const handle = "process_" + createHash("sha256").update(key).digest("hex");
  const directory = processDirectory(root, handle);
  const created = withCrossProcessLockSync(path.join(root, "processes.lock"), "background process launch", () => {
    if (fs.existsSync(path.join(directory, "record.json"))) {
      const record = loadRecord(directory);
      if (JSON.stringify(record.spec) !== JSON.stringify(spec)) throw new Error("This idempotency key already belongs to different process inputs. No process was launched.");
      return false;
    }
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeChatProcessRecord(directory, { schema: "pkm.chat.process/v1", handle, spec, state: "launching", ...(developmentTask ? { developmentTask } : {}),
      createdAt: Date.now(), updatedAt: Date.now(), stdoutBytes: 0, stderrBytes: 0 });
    return true;
  });
  if (created) {
    const finish = enrollChatProcessEffect();
    const nonce = randomUUID();
    const payloadDigest = processPayloadDigest(spec, developmentTask);
    let receipt: DevelopmentTaskSettlement | undefined;
    let rawResolve!: (value: DevelopmentTaskSettlement) => void;
    if (developmentTask) {
      const settled = new Promise<DevelopmentTaskSettlement>(resolve => { rawResolve = resolve; });
      rawProcesses.set(path.resolve(directory), { settled, developmentTask, payloadDigest });
      void settled.then(value => finish?.(value));
    }
    let worker: ReturnType<typeof spawn>;
    try {
      worker = spawn(process.execPath, [path.join(__dirname, "chat-process-runtime.js"), "--pkm-process-worker", directory, nonce, payloadDigest], {
        detached: true, windowsHide: true, stdio: developmentTask ? ["ignore", "ignore", "ignore", "ipc"] : "ignore", env: { ...chatProcessEnvironment(), ELECTRON_RUN_AS_NODE: "1" },
      });
    } catch (error) {
      if (developmentTask) rawResolve({ outcome: "unknown", evidence: [], reason: `Supervisor launch failed: ${String(error)}` });
      throw error;
    }
    if (developmentTask) {
      worker.on("message", (value: unknown) => {
        const message = value as { nonce?: string; settlement?: DevelopmentTaskSettlement };
        if (message?.nonce === nonce && message.settlement && ["complete", "failed", "cancelled", "unknown"].includes(message.settlement.outcome)
          && Array.isArray(message.settlement.evidence)) receipt = message.settlement;
      });
      worker.once("close", (code, signal) => rawResolve(code === 0 && !signal && receipt ? receipt
        : { outcome: "unknown", evidence: [], reason: "Original supervisor closed without a verified private raw settlement." }));
    }
    await new Promise<void>((resolve, reject) => {
      worker.once("spawn", resolve);
      worker.once("error", error => reject(new Error(`Cannot start the background supervisor: ${error.message}. The original handle remains; do not blindly relaunch.`)));
    });
    if (!developmentTask) worker.unref();
  } else if (developmentTask) {
    observeChatProcessCustody(root, getChatProcess(root, handle));
  }
  return getChatProcess(root, handle);
}

export function cancelChatProcess(root: string, handle: string): ChatProcessRecord {
  const directory = processDirectory(root, handle);
  const record = getChatProcess(root, handle);
  assertChatProcessAttribution(record.developmentTask);
  if (!["launching", "running", "paused"].includes(record.state)) {
    if (record.state === "unknown") throw new Error(record.detail);
    return record;
  }
  const marker = path.join(directory, "cancel");
  try { fs.writeFileSync(marker, "Cancellation requested by the owning Chat.\n", { flag: "wx", mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  return { ...record, detail: "Cancellation requested; completion is not yet confirmed. Query the same handle." };
}

/** Requests cancellation of every launching/running process under one Chat's evidence root. */
export function cancelAllChatProcesses(root: string, startedBefore = Infinity): { cancelled: string[]; errors: string[] } {
  const cancelled: string[] = []; const errors: string[] = [];
  let handles: string[];
  try { handles = fs.readdirSync(path.join(root, "processes")).filter(name => /^process_[a-f0-9]{64}$/.test(name)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { cancelled, errors }; throw error; }
  for (const handle of handles) {
    try {
      const record = getChatProcess(root, handle);
      if (record.createdAt > startedBefore) continue;
      if (record.state === "unknown") throw new Error(record.detail || "Process termination cannot be confirmed.");
      if (!["launching", "running", "paused"].includes(record.state)) continue;
      cancelChatProcess(root, handle); cancelled.push(handle);
    } catch (error) { errors.push(`${handle}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  return { cancelled, errors };
}

export function readChatProcessOutput(root: string, handle: string, stream: "stdout" | "stderr", start: number, length: number) {
  if (!["stdout", "stderr"].includes(stream) || !Number.isSafeInteger(start) || start < 0
    || !Number.isSafeInteger(length) || length < 1 || length > 12000) throw new Error("Choose stdout/stderr, a non-negative byte offset and 1-12000 bytes.");
  const foreground = /^foreground_(\d{13}-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(handle);
  if (foreground) {
    const stat = fs.lstatSync(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("Process evidence directories cannot be symbolic links or files.");
  }
  const directory = foreground ? root : processDirectory(root, handle);
  const record = foreground ? { state:"foreground-log" } : getChatProcess(root, handle);
  if (!foreground) assertChatProcessAttribution((record as ChatProcessRecord).developmentTask);
  else assertChatProcessOutput(path.resolve(root, handle));
  const filename = path.join(directory, foreground ? `${foreground[1]}.${stream}.log` : `${stream}.log`);
  let fd: number;
  try {
    if (fs.lstatSync(filename).isSymbolicLink()) throw new Error("Process output cannot be a symbolic link.");
    fd = fs.openSync(filename, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !["launching", "cancelled"].includes(record.state)) throw error;
    return { handle, stream, start, end: start, availableBytes: 0, text: "", state: record.state, pending: true };
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (start > size) throw new Error("Output byte offset is beyond the currently available evidence.");
    const buffer = Buffer.alloc(Math.min(length, size - start));
    const read = fs.readSync(fd, buffer, 0, buffer.length, start);
    const result = (bytes: number) => ({ handle, stream, start, end: start + bytes, availableBytes: size, text: buffer.subarray(0, bytes).toString("utf8"),
      state: record.state, more: start + bytes < size, encoding: "utf8",
      note: "Offsets are bytes; ranges may be shortened to fit the tool-result envelope. A split UTF-8 boundary may display a replacement character. Full bytes remain in the local log." });
    let bytes = read;
    while (JSON.stringify(result(bytes)).length > 15000 && bytes > 0) bytes = Math.floor(bytes / 2);
    return result(bytes);
  } finally { fs.closeSync(fd); }
}

async function supervise(directory: string): Promise<void> {
  let record = withCrossProcessLockSync(path.join(directory, "claim.lock"), "background supervisor claim", () => {
    const current = loadRecord(directory);
    if (current.developmentTask && processPayloadDigest(current.spec, current.developmentTask) !== process.argv[5])
      throw new Error("Approved background process payload changed before producer launch.");
    if (current.state !== "launching" || current.runnerPid !== undefined) throw new Error("The original supervisor already claimed this process. Refusing duplicate launch.");
    const claimed = { ...current, runnerPid: process.pid, updatedAt: Date.now() };
    writeChatProcessRecord(directory, claimed);
    return claimed;
  });
  if (fs.existsSync(path.join(directory, "cancel"))) {
    writeChatProcessRecord(directory, { ...record, state: "cancelled", updatedAt: Date.now(), detail: "Cancelled before program launch; no program was started." });
    if (record.developmentTask) process.send?.({ nonce: process.argv[4], settlement: {
      outcome: "cancelled", evidence: ["supervisor-observed:cancelled-before-program-launch"] } });
    return;
  }
  const stdout = fs.openSync(path.join(directory, "stdout.log"), "wx", 0o600);
  let stderr: number;
  try { stderr = fs.openSync(path.join(directory, "stderr.log"), "wx", 0o600); }
  catch (error) { fs.closeSync(stdout); throw error; }
  try {
    await new Promise<void>((resolve, reject) => {
      let rawSettlement: DevelopmentTaskSettlement | undefined;
      const prepared = prepareChatProcessSpawn(record.spec.program, record.spec.arguments, { cwd: record.spec.cwd, env: chatProcessEnvironment(),
        shell: false, detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
      record.developmentTask ? value => { rawSettlement = value; } : undefined);
      const child = spawn(prepared.program, prepared.args, prepared.options);
      prepared.observe(child);
      let stopping: ChatProcessRecord["state"] | undefined;
      let termination: Promise<void> | undefined;
      let completed = false;
      let appliedControlId = "";
      let pausedAt: number | undefined;
      let pausedMs = 0;
      const persist = () => { record.updatedAt = Date.now(); writeChatProcessRecord(directory, record); };
      const stop = (state: ChatProcessRecord["state"], detail: string) => {
        if (stopping || completed) return;
        stopping = state;
        record.detail = detail;
        if (!child.pid) return;
        if (prepared.terminate(child)) return;
        if (process.platform === "win32") {
          termination = new Promise(resolve => execFile(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
            ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 3000 }, error => {
              if (error) { stopping = record.state = "unknown"; record.detail += ` Process-tree termination could not be confirmed: ${error.message}`; }
              resolve();
            }));
        } else {
          const kill = (signal: NodeJS.Signals) => {
            try { process.kill(-child.pid!, signal); }
            catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
                stopping = record.state = "unknown";
                record.detail += ` Process-tree termination was not confirmed: ${error instanceof Error ? error.message : String(error)}`;
              }
            }
          };
          kill("SIGTERM");
          termination = new Promise(resolve => setTimeout(() => { kill("SIGKILL"); resolve(); }, 1000));
        }
      };
      const started = Date.now();
      let heartbeatFailures = 0;
      const heartbeat = setInterval(() => {
        try {
          persist();
          heartbeatFailures = 0;
          if (fs.existsSync(path.join(directory, "cancel"))) stop("cancelled", "Explicit process cancellation requested.");
          else {
            const control = latestProcessControl(directory);
            if (control && control.requestId !== appliedControlId) {
              appliedControlId = control.requestId;
              if (control.action === "pause" && record.state === "running" && child.pid) {
                try {
                  process.kill(-child.pid, "SIGSTOP");
                  pausedAt = Date.now(); record.pausedAt = pausedAt; record.pausedMs = pausedMs;
                  record.state = "paused"; record.detail = "The process group is paused; the supervisor remains active.";
                  persist();
                } catch (error) {
                  record.state = "unknown";
                  record.detail = `Process-tree pause could not be confirmed: ${error instanceof Error ? error.message : String(error)}`;
                  persist();
                }
              } else if (control.action === "resume" && record.state === "paused" && child.pid) {
                try {
                  process.kill(-child.pid, "SIGCONT");
                  if (pausedAt !== undefined) pausedMs += Date.now() - pausedAt;
                  pausedAt = undefined; delete record.pausedAt; record.pausedMs = pausedMs;
                  record.state = "running"; record.detail = "The process group is running.";
                  persist();
                } catch (error) {
                  record.state = "unknown";
                  record.detail = `Process-tree resume could not be confirmed: ${error instanceof Error ? error.message : String(error)}`;
                  persist();
                }
              } else if (control.action !== "pause" && control.action !== "resume") {
                throw new Error("Invalid process control request.");
              }
            }
            const activeElapsedMs = Date.now() - started - pausedMs - (pausedAt === undefined ? 0 : Date.now() - pausedAt);
            if (activeElapsedMs >= record.spec.timeoutSeconds * 1000) stop("timed-out", "Approved active-runtime deadline reached; paused time was excluded.");
          }
        } catch (error) {
          if (++heartbeatFailures >= 5) stop("unknown", `Supervisor evidence failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }, 200);
      const append = (chunk: Buffer, error: boolean) => {
        try {
          const total = record.stdoutBytes + record.stderrBytes;
          const bytes = chunk.subarray(0, Math.max(0, processOutputLimit - total));
          for (let offset = 0; offset < bytes.length;) offset += fs.writeSync(error ? stderr : stdout, bytes, offset, bytes.length - offset);
          if (error) record.stderrBytes += bytes.length; else record.stdoutBytes += bytes.length;
          if (chunk.length > bytes.length) stop("output-limit", "Combined stdout/stderr reached the separate 64 MiB storage limit; model-visible output size did not cause termination.");
        } catch (error) { stop("unknown", `Output persistence failed: ${error instanceof Error ? error.message : String(error)}`); }
      };
      child.stdout!.on("data", chunk => append(chunk, false));
      child.stderr!.on("data", chunk => append(chunk, true));
      child.once("spawn", () => {
        record.state = "running"; record.childPid = child.pid;
        try { persist(); } catch (error) { stop("unknown", `Launch receipt persistence failed: ${error instanceof Error ? error.message : String(error)}`); }
      });
      child.once("error", error => { record.detail = `Program launch failed: ${error.message}`; stopping = "failed"; });
      child.once("close", async (code, signal) => {
        completed = true; clearInterval(heartbeat);
        try {
          await termination;
          record.state = stopping || (code === 0 ? "complete" : "failed");
          const status = prepared.status(code, signal);
          if (record.developmentTask && !stopping && rawSettlement?.outcome === "failed") record.state = "failed";
          if (record.developmentTask && !stopping && rawSettlement?.outcome === "cancelled") record.state = "cancelled";
          if (record.developmentTask && (!rawSettlement || rawSettlement.outcome === "unknown")) {
            record.state = "unknown";
            record.detail = rawSettlement?.reason || "No actual descendant domain receipt.";
          }
          record.exitCode = status.code; record.exitSignal = status.signal;
          if (status.launchFailed) record.detail = "Program launch failed; the managed domain confirms no program was started.";
          fs.fsyncSync(stdout); fs.fsyncSync(stderr); persist();
          if (record.developmentTask) process.send?.({ nonce: process.argv[4], settlement: rawSettlement
            ?? { outcome: "unknown", evidence: [], reason: record.detail } });
          resolve();
        } catch (error) { reject(error); }
      });
    });
  } finally { fs.closeSync(stdout); fs.closeSync(stderr); }
}

if (require.main === module && process.argv[2] === "--pkm-process-worker") {
  const directory = process.argv[3];
  void supervise(directory).catch(error => {
    try {
      const record = loadRecord(directory);
      if (record.runnerPid === process.pid) writeChatProcessRecord(directory, { ...record, state: "unknown", updatedAt: Date.now(),
        detail: `Supervisor failed; execution may have effects. ${error instanceof Error ? error.message : String(error)}` });
    } finally { process.exitCode = 1; }
  }).finally(() => { if (process.connected) process.disconnect?.(); });
}
