import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fork, type ChildProcess } from "node:child_process";
import { Script } from "node:vm";
import { AsyncLocalStorage } from "node:async_hooks";
import { pathToFileURL } from "node:url";
import { ChatPluginExecutionError, ChatToolLoopGuard, chatToolRoundLimit, parseChatToolLoopCheckpoint, type ChatLoopRequest, type ChatToolLoop, type ChatToolLoopNotice } from "./api-chat-client";
import { chatPluginUiFiles } from "./chat-plugin-ui";
import { withCrossProcessLockRejectAbandoned } from "../runtime/cross-process-lock";
import { ContextCandidateLimitError } from "./chat-context";
import type { ApiChatMessage } from "./api-chat-client";
import { summaryDescriptors, type SummaryArchive, type SummaryEvidenceOwner, type ChatConvergenceService } from "./chat-engine-projection";
import { PluginLifecycleGate, PluginLifecycleBlockedError, PluginLifecycleJournal } from "../runtime/plugin-lifecycle";

interface Manifest {
  schema: "pkm.chat.plugin/v1"; abi: "pkm.chat.engine/v2"; version: string;
  uiAbi: "pkm.chat.ui/v1";
  files: Record<string, string>;
}
export interface ChatPluginSelection {
  root: string; digest: string; version: string; files: Readonly<Record<string, string>>;
}
export type ChatPluginActivationPolicy = "pinned-attempts" | "drained";
export class ChatPluginActivationBlockedError extends Error {
  constructor(readonly activeAttempts: number, readonly activeRequests: number, readonly engineResources: number, readonly detail?: string) {
    super(`Chat plugin activation is blocked by ${activeAttempts} active attempt(s), ${activeRequests} inference request(s) and ` +
      `${engineResources} engine resource(s). Running-task migration is not implemented. Wait for drain; nothing was cancelled, replayed or switched.` +
      (detail ? ` ${detail}` : ""));
    this.name = "ChatPluginActivationBlockedError";
  }
}
interface Options {
  bundledRoot: string; storage: string; worker: string; isTrusted(): boolean;
  bundledFiles?: Readonly<Record<string, string>>;
  trace(event: string, facts: Record<string, unknown>): void;
}
type Response = { summarizing: boolean; value?: unknown };
export interface ChatPluginResource {
  invoke(operation: string, args: unknown): Promise<unknown>;
  close(): Promise<void>;
}
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
function privateBundledSelection(options: Options): ChatPluginSelection {
  if (!options.bundledFiles) return readSelection(options.bundledRoot);
  const names = ["manifest.json", "engine.cjs", ...chatPluginUiFiles.map(name => `ui/${name}`)];
  const bytes = new Map<string, Buffer>();
  for (const name of names) {
    const expected = options.bundledFiles[`dist/chat-plugin/${name}`];
    if (!expected || !/^[a-f0-9]{64}$/.test(expected)) throw new Error(`Missing bundled Chat artifact pin: ${name}`);
    const filename = path.join(options.bundledRoot, name);
    const stat = fs.lstatSync(filename);
    if (fs.realpathSync(filename) !== filename || !stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024
      || process.getuid && stat.uid !== process.getuid() || process.platform !== "win32" && (stat.mode & 0o022))
      throw new Error(`Unsafe bundled Chat artifact: ${name}`);
    const value = fs.readFileSync(filename);
    if (hash(value) !== expected) throw new Error(`Bundled Chat artifact pin mismatch: ${name}`);
    bytes.set(name, value);
  }
  const directory = fs.mkdtempSync(path.join(options.storage, "bundled-"));
  fs.chmodSync(directory, 0o700);
  try {
    fs.mkdirSync(path.join(directory, "ui"), { mode: 0o700 });
    for (const [name, value] of bytes) fs.writeFileSync(path.join(directory, name), value, { flag: "wx", mode: 0o600 });
    const candidate = readSelection(directory);
    const target = path.join(options.storage, `bundled-${candidate.digest}`);
    if (fs.existsSync(target)) {
      const current = readSelection(target);
      if (current.digest !== candidate.digest) throw new Error("Private bundled Chat generation changed.");
      return current;
    }
    fs.renameSync(directory, target);
    return readSelection(target);
  } finally { if (fs.existsSync(directory)) fs.rmSync(directory, { recursive: true }); }
}
function readSelection(root: string): ChatPluginSelection {
  if (!path.isAbsolute(root) || fs.realpathSync(root) !== root) throw new Error("Chat plugin requires a canonical absolute directory.");
  const stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || process.getuid && stat.uid !== process.getuid()
    || process.platform !== "win32" && (stat.mode & 0o022)) throw new Error("Chat plugin directory must be owner-controlled.");
  const read = (name: string) => {
    const filename = path.join(root, name), stat = fs.lstatSync(filename);
    if (fs.realpathSync(filename) !== filename || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024
      || process.getuid && stat.uid !== process.getuid() || process.platform !== "win32" && (stat.mode & 0o022))
      throw new Error(`Unsafe Chat plugin file: ${name}`);
    return fs.readFileSync(filename);
  };
  const bytes = read("manifest.json");
  if (bytes.length > 8192) throw new Error("Chat plugin manifest is too large.");
  const value: unknown = JSON.parse(bytes.toString());
  if (!object(value) || Object.keys(value).sort().join() !== "abi,files,schema,uiAbi,version"
    || value.schema !== "pkm.chat.plugin/v1" || value.abi !== "pkm.chat.engine/v2" || value.uiAbi !== "pkm.chat.ui/v1"
    || typeof value.version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(value.version) || !object(value.files))
    throw new Error("Chat plugin manifest/ABI is incompatible.");
  const files: Record<string, string> = {};
  const expected = ["engine.cjs", ...chatPluginUiFiles.map(name => `ui/${name}`)].sort();
  if (Object.keys(value.files).sort().join() !== expected.join()) throw new Error("Chat plugin inventory must contain exactly the engine and Chat UI assets.");
  for (const name of expected) {
    const digest = value.files[name];
    if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest) || hash(read(name)) !== digest)
      throw new Error(`Chat plugin digest mismatch: ${name}`);
    files[name] = digest;
  }
  const html = read("ui/api-chat.html").toString("utf8");
  if (!html.includes('id="pkm-chat-loading"') || !html.includes("{{hostHealthScript}}") || !html.includes("{{script}}"))
    throw new Error("Chat plugin UI template ABI is incompatible.");
  for (const name of ["api-chat.js", "api-chat-library.js"])
    new Script(read(`ui/${name}`).toString("utf8"), { filename: name });
  const manifest: Manifest = { schema: value.schema, abi: value.abi, uiAbi: value.uiAbi, version: value.version, files };
  return { root, digest: hash(Buffer.from(JSON.stringify(manifest))), version: manifest.version, files };
}
function notice(value: unknown): value is ChatToolLoopNotice {
  return object(value) && ["round-limit", "stalled", "no-progress", "repeated-failure"].includes(String(value.reason))
    && Number.isSafeInteger(value.rounds) && Number.isSafeInteger(value.limit);
}

class PluginProcess {
  readonly loops = new Map<string, ChatLoopRequest>();
  readonly resources = new Map<string, (operation: string, args: unknown) => Promise<unknown>>();
  readonly child: ChildProcess;
  readonly ready: Promise<void>;
  private failed?: Error;
  private closing?: Promise<void>;
  private readonly fail: (error: Error) => void;
  private readonly reviewControllers = new Map<string, Set<AbortController>>();
  private readonly pending = new Map<string, { resolve(value: Response): void; reject(error: Error): void;
    timer: NodeJS.Timeout; operation: string; loopId: string }>();
  get unavailable(): boolean { return !!this.failed || !this.child.connected; }
  get retired(): boolean { return !!this.closing && !this.failed; }
  constructor(readonly selection: ChatPluginSelection, private readonly options: Options) {
    const diagnostics = path.join(options.storage, "diagnostics");
    fs.mkdirSync(diagnostics, { recursive: true, mode: 0o700 });
    const stderr = path.join(diagnostics, `${randomUUID()}.stderr.log`);
    fs.closeSync(fs.openSync(stderr, "wx", 0o600));
    const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: "1" };
    for (const key of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP"]) if (process.env[key]) env[key] = process.env[key];
    this.child = fork(options.worker, [path.join(selection.root, "engine.cjs"), selection.files["engine.cjs"]], {
      execArgv: [], cwd: selection.root, env, stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    const failure = (error: Error) => {
      this.failed = error;
      options.trace("process.failed", { digest: selection.digest, pid: this.child.pid, reason: error.message });
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
      this.pending.clear();
    };
    this.fail = failure;
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error("Chat plugin startup timed out.")); this.child.kill("SIGTERM"); }, 10_000);
      this.child.once("error", error => { clearTimeout(timer); reject(error); });
      this.child.once("exit", () => { clearTimeout(timer); reject(new Error("Chat plugin exited before readiness.")); });
      this.child.on("message", value => {
        if (!object(value)) return;
        if (value.ready === true && value.abi === "pkm.chat.engine/v2") {
          clearTimeout(timer); options.trace("process.ready", { digest: selection.digest, version: selection.version, pid: this.child.pid }); resolve();
        }
        if (typeof value.hostCall === "string" && typeof value.loopId === "string" && typeof value.operation === "string") {
          const id = value.hostCall, loopId = value.loopId, operation = value.operation;
          const callback = this.resources.get(loopId);
          Promise.resolve().then(() => {
            if (!callback || !options.isTrusted()) throw new Error("Chat plugin host callback is unavailable or trust was revoked.");
            return callback(operation, value.args);
          }).then(result => this.send({ id, loopId, operation: "host-result", args: { ok: true, value: result } }),
            error => this.send({ id, loopId, operation: "host-result", args: { ok: false,
              error: error instanceof Error ? error.message : "Chat plugin host callback failed.",
              kind: error instanceof ContextCandidateLimitError ? "candidate-limit" : "host" } })).catch(failure);
        }
        if (typeof value.review === "string" && typeof value.loopId === "string" && notice(value.notice)) {
          const request = this.loops.get(value.loopId);
          if (!request) return;
          const controller = new AbortController(), reviewNotice = value.notice;
          const loopId = value.loopId;
          for (const pending of this.pending.values())
            if (pending.operation === "before-round" && pending.loopId === loopId) clearTimeout(pending.timer);
          const controllers = this.reviewControllers.get(value.loopId) || new Set<AbortController>();
          controllers.add(controller); this.reviewControllers.set(value.loopId, controllers);
          const disconnect = () => controller.abort();
          this.child.once("disconnect", disconnect);
          Promise.resolve().then(() => request.onToolLoopNotice?.(reviewNotice, controller.signal) ?? "summarize")
            .then(decision => this.send({ id: value.review, operation: "review-result", loopId: value.loopId, args: decision }),
              () => this.send({ id: value.review, operation: "review-result", loopId: value.loopId, args: "cancel" }))
            .finally(() => {
              this.child.off("disconnect", disconnect); controllers.delete(controller);
              if (!controllers.size) {
                this.reviewControllers.delete(loopId);
                for (const [id, pending] of this.pending) if (pending.operation === "before-round" && pending.loopId === loopId)
                  pending.timer = setTimeout(() => {
                    this.pending.delete(id); pending.reject(new Error("Chat plugin before-round timed out after review; no replay."));
                  }, 180_000);
              }
            }).catch(failure);
        }
        if (typeof value.id !== "string") return;
        const pending = this.pending.get(value.id);
        if (!pending) return;
        this.pending.delete(value.id); clearTimeout(pending.timer);
        if (typeof value.error === "string") pending.reject(new ChatPluginExecutionError(value.error, typeof value.errorKind === "string" ? value.errorKind : undefined));
        else if (object(value.result) && typeof value.result.summarizing === "boolean") pending.resolve({ summarizing: value.result.summarizing, value: value.result.value });
        else pending.reject(new Error("Chat plugin returned an invalid response."));
      });
    });
    this.child.on("error", failure);
    this.child.once("exit", (code, signal) => {
      if (this.closing && !this.pending.size && !this.loops.size && !this.resources.size)
        options.trace("process.stopped", { digest: selection.digest, pid: this.child.pid, code, signal });
      else failure(new Error(`Chat plugin exited (code=${code}, signal=${signal}); no request was replayed.`));
    });
    this.child.stderr?.on("data", bytes => {
      try {
        fs.appendFileSync(stderr, bytes);
        options.trace("process.stderr", { digest: selection.digest, pid: this.child.pid, bytes: bytes.length, uri: pathToFileURL(stderr).href });
      } catch (error) {
        failure(error instanceof Error ? error : new Error("Chat plugin stderr could not be retained."));
        this.child.kill("SIGTERM");
      }
    });
  }
  private send(value: object): void {
    if (this.failed || !this.child.connected) throw this.failed || new Error("Chat plugin channel is unavailable.");
    this.child.send(value, error => { if (error) {
      this.failed = error;
      for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
      this.pending.clear();
    } });
  }
  async call(operation: string, loopId: string, args: unknown, signal?: AbortSignal): Promise<Response> {
    await this.ready.catch(error => { throw new ChatPluginExecutionError(error instanceof Error ? error.message : "Chat plugin startup failed."); });
    if (!this.options.isTrusted() && operation !== "cancel" && operation !== "close" && !operation.endsWith("-close")) throw new ChatPluginExecutionError("Chat plugin workspace trust was revoked.");
    if (signal?.aborted) throw new ChatPluginExecutionError("Request cancelled.");
    if (operation === "cancel" || operation === "close") {
      for (const controller of this.reviewControllers.get(loopId) || []) controller.abort();
    }
    const value = { id: randomUUID(), operation, loopId, args };
    const requestBytes = Buffer.byteLength(JSON.stringify(value));
    if (requestBytes > 8 * 1024 * 1024) throw new ChatPluginExecutionError("Chat plugin observation exceeds the IPC limit; no silent truncation.");
    const started = Date.now();
    return new Promise<Response>((resolve, reject) => {
      const cancel = () => {
        const pending = this.pending.get(value.id);
        this.pending.delete(value.id);
        if (pending) { clearTimeout(pending.timer); pending.reject(new ChatPluginExecutionError("Request cancelled.")); }
      };
      const timer = setTimeout(() => {
        // A busy owning host may have replies waiting in its IPC poll queue.
        setImmediate(() => {
          if (!this.pending.has(value.id)) return;
          this.fail(new Error(`Chat plugin ${operation} timed out; no replay.`));
          this.child.kill("SIGTERM");
        });
      }, operation === "close" || operation.endsWith("-close") ? 2000 : 180_000);
      this.pending.set(value.id, {
        resolve: result => { signal?.removeEventListener("abort", cancel); resolve(result); },
        reject: error => { signal?.removeEventListener("abort", cancel); reject(error); },
        timer, operation, loopId });
      signal?.addEventListener("abort", cancel, { once: true });
      try { this.send(value); } catch (error) {
        clearTimeout(timer); this.pending.delete(value.id); signal?.removeEventListener("abort", cancel); reject(error);
      }
    }).catch(error => {
      this.options.trace("rpc.failed", { operation, resourceId: loopId, digest: this.selection.digest,
        elapsedMs: Date.now() - started, reason: error instanceof Error ? error.message : String(error) });
      if (error instanceof ChatPluginExecutionError) throw error;
      throw new ChatPluginExecutionError(error instanceof Error ? error.message : "Chat plugin request failed; no replay.");
    }).finally(() => this.options.trace("rpc.finished", { operation, resourceId: loopId, digest: this.selection.digest,
      requestBytes, elapsedMs: Date.now() - started }));
  }
  async close(): Promise<void> {
    if (this.loops.size || this.resources.size) throw new Error("Chat plugin has active requests; drain them before unloading.");
    return this.closing ??= this.stop();
  }
  private async stop(): Promise<void> {
    await this.ready.catch(error => {
      if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill("SIGTERM");
      throw error;
    });
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.child.kill("SIGTERM"), 2000);
      this.child.once("exit", () => { clearTimeout(timer); resolve(); });
      this.child.once("error", reject);
      this.child.disconnect();
    });
  }
}

interface PluginAttempt {
  id: string;
  owner?: string;
  selection: ChatPluginSelection;
  cleanup: Set<() => Promise<void>>;
  closed: boolean;
  engine?: PluginProcess;
}

export class ChatPluginHost {
  private readonly bundled: ChatPluginSelection;
  private active: ChatPluginSelection;
  private previous?: ChatPluginSelection;
  private staged?: ChatPluginSelection;
  private readonly processes = new Map<string, PluginProcess>();
  private readonly attempts = new AsyncLocalStorage<PluginAttempt>();
  private readonly activeAttempts = new Set<string>();
  private readonly lifecycle: PluginLifecycleGate;
  private revision = randomUUID();
  private closed = false;
  private readonly options: Options;
  constructor(options: Options) {
    fs.mkdirSync(options.storage, { recursive: true, mode: 0o700 });
    this.options = { ...options, storage: fs.realpathSync(options.storage) };
    this.lifecycle = new PluginLifecycleGate(() => !this.closed && this.options.isTrusted(), new PluginLifecycleJournal(this.options.storage));
    this.bundled = privateBundledSelection(this.options);
    this.active = this.bundled;
    const stateFile = path.join(this.options.storage, "selection.json");
    if (fs.existsSync(stateFile)) {
      const saved: unknown = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (!object(saved) || typeof saved.digest !== "string" || !/^[a-f0-9]{64}$/.test(saved.digest)) throw new Error("Invalid saved Chat plugin selection.");
      this.active = readSelection(path.join(this.options.storage, "generations", saved.digest));
      if (this.active.digest !== saved.digest) throw new Error("Saved Chat plugin selection changed.");
      if (saved.previousDigest !== undefined) {
        if (typeof saved.previousDigest !== "string" || !/^[a-f0-9]{64}$/.test(saved.previousDigest))
          throw new Error("Invalid previous Chat plugin selection.");
        this.previous = readSelection(path.join(this.options.storage, "generations", saved.previousDigest));
        if (this.previous.digest !== saved.previousDigest) throw new Error("Previous Chat plugin selection changed.");
      }
    }
  }
  private assertAvailable(): void {
    if (this.closed || !this.options.isTrusted()) throw new Error("Chat plugin host is closed or workspace trust is unavailable.");
  }
  private currentAttempt(): PluginAttempt | undefined {
    const attempt = this.attempts.getStore();
    if (attempt?.closed) throw new Error("Chat plugin attempt is closed; start a new attempt.");
    return attempt;
  }
  private engineFor(selection: ChatPluginSelection, attempt?: PluginAttempt): PluginProcess {
    if (attempt?.engine && !attempt.engine.retired) return attempt.engine;
    let engine = this.processes.get(selection.digest);
    if (!engine || engine.unavailable) {
      engine = new PluginProcess(selection, this.options);
      this.processes.set(selection.digest, engine);
    }
    if (attempt) attempt.engine = engine;
    return engine;
  }
  private async releaseEngine(engine: PluginProcess): Promise<void> {
    if (engine.loops.size || engine.resources.size) return;
    if (this.processes.get(engine.selection.digest) === engine) this.processes.delete(engine.selection.digest);
    await engine.close();
  }
  snapshot() {
    return { schema: "pkm.chat.plugin-status/v1", revision: this.revision,
      coverage: "engine-context-summary-convergence-ui", runningTaskMigration: "unsupported",
      active: { digest: this.active.digest, version: this.active.version },
      staged: this.staged && { digest: this.staged.digest, version: this.staged.version },
      previous: this.previous && { digest: this.previous.digest, version: this.previous.version },
      activeAttempts: this.activeAttempts.size,
      lifecycle: this.lifecycle.snapshot(),
      processes: [...this.processes.values()].map(item => ({ digest: item.selection.digest, pid: item.child.pid, activeRequests: item.loops.size, engineResources: item.resources.size })),
      isolation: "separate-process-not-os-sandbox", automaticReplay: false };
  }
  uiRoot(): string {
    this.assertAvailable();
    const selection = readSelection(this.active.root);
    if (selection.digest !== this.active.digest) throw new Error("Active Chat plugin bytes changed; restage explicitly.");
    return path.join(selection.root, "ui");
  }
  async stage(root: string): Promise<ReturnType<ChatPluginHost["snapshot"]>> {
    this.assertAvailable();
    const candidate = readSelection(root);
    const generations = path.join(this.options.storage, "generations");
    fs.mkdirSync(generations, { recursive: true, mode: 0o700 });
    const target = path.join(generations, candidate.digest);
    if (!fs.existsSync(target)) {
      const scratch = fs.mkdtempSync(path.join(generations, "staging-"));
      try {
        fs.mkdirSync(path.join(scratch, "ui"), { mode: 0o700 });
        for (const name of ["manifest.json", ...Object.keys(candidate.files)]) {
          const bytes = fs.readFileSync(path.join(root, name));
          fs.writeFileSync(path.join(scratch, name), bytes, { flag: "wx", mode: 0o600 });
        }
        if (readSelection(scratch).digest !== candidate.digest) throw new Error("Chat plugin changed during staging.");
        fs.renameSync(scratch, target);
      } finally { if (fs.existsSync(scratch)) fs.rmSync(scratch, { recursive: true }); }
    }
    const pinned = readSelection(target);
    if (pinned.digest !== candidate.digest) throw new Error("Staged Chat plugin digest changed.");
    const process = new PluginProcess(pinned, this.options);
    try {
      await process.ready;
      await process.call("start", "stage-probe", { maxToolRounds: 30 });
      await process.call("close", "stage-probe", null);
      await process.call("context-start", "context-probe", { update: { messages: [], automatic: [], removedAutomatic: [] }, messages: [], toolSchema: [] });
      await process.call("context-plan", "context-probe", { update: { messages: [], automatic: [], removedAutomatic: [] }, messages: [], inputBudget: 1024, query: "" });
      await process.call("context-close", "context-probe", null);
      await process.call("summary-start", "summary-probe", { maxBytes: 1024, archive: { uri: "fixture://stage", sha256: "0".repeat(64), calls: 0 } });
      await process.call("summary-finish", "summary-probe", null);
      await process.call("summary-close", "summary-probe", null);
      await process.call("convergence-start", "convergence-probe", "");
      await process.call("convergence-next", "convergence-probe", { planning: true, handoff: false, workActive: false,
        goalActive: false, workEvidence: "", goalContext: "", debugActive: false, debugInvestigating: false });
      await process.call("convergence-close", "convergence-probe", null);
    } finally { await process.close(); }
    this.assertAvailable(); this.staged = pinned;
    this.options.trace("staged", { digest: pinned.digest, version: pinned.version });
    return this.snapshot();
  }
  async activate(expectedRevision: string, digest: string, policy: ChatPluginActivationPolicy = "pinned-attempts"): Promise<ReturnType<ChatPluginHost["snapshot"]>> {
    this.assertAvailable();
    if (policy !== "pinned-attempts" && policy !== "drained") throw new Error("Unsupported Chat plugin activation policy.");
    fs.mkdirSync(this.options.storage, { recursive: true, mode: 0o700 });
    return withCrossProcessLockRejectAbandoned(path.join(this.options.storage, "selection.lock"),
      "PKM Chat plugin selection", 2000, async () => {
        if (policy === "pinned-attempts") return this.commitSelection(expectedRevision, digest, policy);
        // Reserve only after the cross-process lock wait: admissions during that wait must count.
        let permit;
        try { permit = this.lifecycle.beginActivation(); }
        catch (error) {
          if (!(error instanceof PluginLifecycleBlockedError)) throw error;
          const counts = error.snapshot.counts;
          const blocked = new ChatPluginActivationBlockedError(counts.work, counts.request, counts.resource + counts.effect,
            error.snapshot.unknownEffects || (error.reason === "busy" ? undefined : error.message));
          this.options.trace("activation.blocked", { digest, policy, activeAttempts: blocked.activeAttempts,
            activeRequests: blocked.activeRequests, engineResources: blocked.engineResources, reason: error.reason });
          throw blocked;
        }
        try {
          let result!: ReturnType<ChatPluginHost["snapshot"]>;
          permit.commit(() => { result = this.commitSelection(expectedRevision, digest, policy); });
          return result;
        } finally { permit.release(); }
      });
  }
  private commitSelection(expectedRevision: string, digest: string, policy: ChatPluginActivationPolicy): ReturnType<ChatPluginHost["snapshot"]> {
    this.assertAvailable();
    const next = this.staged?.digest === digest ? this.staged : this.previous?.digest === digest ? this.previous : undefined;
    if (expectedRevision !== this.revision || !next || readSelection(next.root).digest !== digest) throw new Error("Chat plugin selection changed or candidate was not staged.");
    const stateFile = path.join(this.options.storage, "selection.json");
    if (fs.existsSync(stateFile)) {
      const saved: unknown = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      if (!object(saved) || saved.digest !== this.active.digest)
        throw new Error("Another window changed the Chat plugin selection. Reopen this host before switching.");
    } else if (this.active.root !== this.bundled.root)
      throw new Error("Saved Chat plugin selection disappeared; explicit inspection required.");
    // A bundled baseline can also be selected durably during rollback.
    for (const bundled of [next, this.active].filter(item => item.root === this.bundled.root)) {
      const generations = path.join(this.options.storage, "generations");
      fs.mkdirSync(generations, { recursive: true, mode: 0o700 });
      const target = path.join(generations, bundled.digest);
      if (!fs.existsSync(target)) {
        fs.mkdirSync(target, { mode: 0o700 });
        fs.mkdirSync(path.join(target, "ui"), { mode: 0o700 });
        for (const name of ["manifest.json", ...Object.keys(bundled.files)])
          fs.copyFileSync(path.join(bundled.root, name), path.join(target, name), fs.constants.COPYFILE_EXCL);
      }
      if (readSelection(target).digest !== bundled.digest) throw new Error("Bundled rollback copy changed.");
    }
    fs.mkdirSync(this.options.storage, { recursive: true, mode: 0o700 });
    const temporary = path.join(this.options.storage, `selection-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, JSON.stringify({ digest, previousDigest: this.active.digest }), { mode: 0o600, flag: "wx" });
      this.assertAvailable();
      fs.renameSync(temporary, path.join(this.options.storage, "selection.json"));
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
    this.previous = this.active; this.active = next; this.staged = undefined; this.revision = randomUUID();
    this.options.trace("activated", { digest, previous: this.previous.digest, revision: this.revision, policy });
    return this.snapshot();
  }
  createLoop(request: ChatLoopRequest): ChatToolLoop {
    this.assertAvailable();
    const local = new ChatToolLoopGuard(request);
    if (request.continuation) local.restoreCheckpoint(request.continuation);
    const attempt = this.currentAttempt(), pinned = attempt?.selection || this.active;
    const selection = readSelection(pinned.root);
    if (selection.digest !== pinned.digest) throw new Error("Chat plugin bytes changed before request admission.");
    const lease = this.lifecycle.admit("request");
    let engine: PluginProcess;
    try { engine = this.engineFor(selection, attempt); }
    catch (error) { lease.settle("unknown"); throw error; }
    const id = randomUUID();
    engine.loops.set(id, request);
    const started = engine.call("start", id, { maxToolRounds: local.limit, hardToolRoundLimit: request.hardToolRoundLimit,
      loopExemptTools: request.loopExemptTools, loopReviewAfterMs: request.loopReviewAfterMs, continuation: request.continuation });
    let queue: Promise<unknown> = started;
    let summarizing = local.summarizing, disposed = false, terminalError: unknown, hardReported = false;
    const observeFailure = (error: unknown) => { terminalError = error; };
    started.catch(observeFailure);
    this.options.trace("request.admitted", { requestId: id, attemptId: attempt?.id, digest: selection.digest, version: selection.version });
    const close = async () => {
      if (disposed) return;
      disposed = true;
      let outcome: "known" | "unknown" = "unknown";
      try {
        await queue;
        await engine.call("close", id, null);
        outcome = "known";
      } finally {
        engine.loops.delete(id); attempt?.cleanup.delete(close);
        this.options.trace("request.closed", { requestId: id, digest: selection.digest, failed: terminalError !== undefined });
        try { await this.releaseEngine(engine); }
        catch (error) { outcome = "unknown"; throw error; }
        finally { lease.settle(outcome); }
      }
    };
    attempt?.cleanup.add(close);
    return {
      limit: local.limit, get summarizing() { return summarizing; },
      reuse: (...args) => local.reuse(...args), remember: (...args) => local.remember(...args),
      record(tool, name, arguments_, result, succeeded = true) {
        queue = queue.then(() => {
          if (disposed) throw new Error("Chat plugin request is closed.");
          return engine.call("record", id, { name, arguments: arguments_, result, succeeded,
            tool: tool && { label: tool.label, execution: tool.execution } });
        });
        queue.catch(observeFailure);
      },
      async beforeRound(round, signal) {
        if (disposed) throw new Error("Chat plugin request is closed.");
        if (signal.aborted) throw new Error("Request cancelled.");
        const cancel = () => { void engine.call("cancel", id, null).catch(observeFailure); };
        signal.addEventListener("abort", cancel, { once: true });
        try {
          await queue;
          if (terminalError) throw terminalError;
          const status = await engine.call("before-round", id, round);
          if (signal.aborted) throw new Error("Request cancelled.");
          // The untrusted plugin cannot override the host's explicitly configured hard cap.
          summarizing = summarizing || status.summarizing || request.hardToolRoundLimit !== undefined && round >= chatToolRoundLimit(request.hardToolRoundLimit);
          if (!hardReported && request.hardToolRoundLimit !== undefined && round >= request.hardToolRoundLimit) {
            hardReported = true;
            request.onHardToolRoundLimit?.({ limit: request.hardToolRoundLimit, rounds: round });
          }
        } finally { signal.removeEventListener("abort", cancel); }
      },
      checkpoint() {
        if (disposed) return Promise.reject(new Error("Chat plugin request is closed."));
        const captured = queue.then(async () => {
          if (disposed) throw new Error("Chat plugin request is closed.");
          if (terminalError) throw terminalError;
          const remote = parseChatToolLoopCheckpoint((await engine.call("checkpoint", id, null)).value, request);
          return parseChatToolLoopCheckpoint({ ...remote, reads: local.checkpoint().reads }, request);
        });
        queue = captured;
        captured.catch(observeFailure);
        return captured;
      },
      close,
    };
  }
  hasCurrentAttempt(): boolean { const attempt = this.attempts.getStore(); return !!attempt && !attempt.closed; }
  async projectSummary(evidence: readonly ApiChatMessage[], maxBytes: number, signal?: AbortSignal, owner?: SummaryEvidenceOwner): Promise<string> {
    this.assertAvailable();
    if (owner && [owner.chatId, owner.responseId, owner.attemptId].filter(value => value !== undefined)
      .some(value => !/^[a-f0-9-]{36}$/i.test(value))) throw new Error("Invalid host summary evidence ownership.");
    const directory = path.join(this.options.storage, "evidence", ...(owner ? [owner.chatId, owner.responseId] : []));
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const bytes = Buffer.from(JSON.stringify({ schema: "pkm.chat.summary-evidence/v1", owner,
      engineAttemptId: this.attempts.getStore()?.id, evidence }) + "\n");
    const file = path.join(directory, `${randomUUID()}.json`);
    const descriptor = fs.openSync(file, "wx", 0o600);
    try { fs.writeFileSync(descriptor, bytes); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
    const archive: SummaryArchive = { uri: pathToFileURL(file).href, sha256: hash(bytes),
      calls: evidence.reduce((count, message) => count + (message.tool_calls?.length || 0), 0) };
    this.options.trace("summary.evidence", { ...owner, engineAttemptId: this.attempts.getStore()?.id, ...archive, bytes: bytes.length });
    const resource = this.createResource("summary-start", "summary-close", { maxBytes, archive },
      async () => { throw new Error("Summary projection cannot invoke host tools or providers."); }, signal);
    const expected = new Map<number, string>();
    try {
      let chunk = [];
      for (const item of summaryDescriptors(evidence)) {
        expected.set(item.index, hash(Buffer.from(JSON.stringify(item))));
        chunk.push(item);
        if (chunk.length === 64) { await resource.invoke("summary-add", chunk); chunk = []; }
      }
      if (chunk.length) await resource.invoke("summary-add", chunk);
      const result = await resource.invoke("summary-finish", null);
      if (typeof result !== "string" || Buffer.byteLength(result) > maxBytes) throw new Error("Chat plugin exceeded the summary projection budget.");
      const projection: unknown = JSON.parse(result);
      if (!object(projection) || projection.schema !== "pkm.chat.summary-projection/v1" || projection.observedCalls !== archive.calls
        || !Array.isArray(projection.calls) || projection.omittedCalls !== archive.calls - projection.calls.length
        || !object(projection.archive) || projection.archive.sha256 !== archive.sha256 || projection.archive.uri !== archive.uri
        || projection.calls.some(item => !object(item) || typeof item.index !== "number" || expected.get(item.index) !== hash(Buffer.from(JSON.stringify(item))))
        || new Set(projection.calls.map(item => object(item) ? item.index : undefined)).size !== projection.calls.length)
        throw new Error("Chat plugin summary does not match original evidence.");
      return result;
    } finally { await resource.close(); }
  }
  createConvergence(initialEvidence: string, signal?: AbortSignal): ChatConvergenceService {
    const resource = this.createResource("convergence-start", "convergence-close", initialEvidence,
      async () => { throw new Error("Harness convergence cannot invoke host tools or providers."); }, signal);
    return { async next(state) {
      const result = await resource.invoke("convergence-next", state);
      if (result === null) return undefined;
      if (typeof result !== "string" || result.length > 32_000) throw new Error("Invalid Chat plugin convergence decision.");
      return result;
    } };
  }
  createResource(startOperation: string, closeOperation: string, args: unknown,
    callback: (operation: string, args: unknown) => Promise<unknown>, signal?: AbortSignal): ChatPluginResource {
    this.assertAvailable();
    if (signal?.aborted) throw new ChatPluginExecutionError("Request cancelled.");
    const attempt = this.currentAttempt(), selection = attempt?.selection || this.active, id = randomUUID();
    if (readSelection(selection.root).digest !== selection.digest) throw new Error("Chat plugin resource generation changed.");
    const lease = this.lifecycle.admit("resource");
    let process: PluginProcess;
    try { process = this.engineFor(selection, attempt); }
    catch (error) { lease.settle("unknown"); throw error; }
    process.resources.set(id, async (operation, args) => {
      if (signal?.aborted) throw new ChatPluginExecutionError("Request cancelled.");
      const effect = this.lifecycle.admit("effect");
      let outcome: "known" | "unknown" = "unknown";
      try { const result = await callback(operation, args); outcome = "known"; return result; }
      finally { effect.settle(outcome); }
    });
    const started = process.call(startOperation, id, args, signal);
    started.catch(error => this.options.trace("resource.failed", { resourceId: id, attemptId: attempt?.id,
      digest: selection.digest, reason: error instanceof Error ? error.message : String(error) }));
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      let outcome: "known" | "unknown" = "unknown";
      try { await started; await process.call(closeOperation, id, null); outcome = "known"; }
      finally {
        process.resources.delete(id); attempt?.cleanup.delete(close);
        try { await this.releaseEngine(process); }
        catch (error) { outcome = "unknown"; throw error; }
        finally { lease.settle(outcome); }
      }
    };
    attempt?.cleanup.add(close);
    this.options.trace("resource.admitted", { resourceId: id, attemptId: attempt?.id, digest: selection.digest, operation: startOperation });
    return {
      async invoke(operation, args) {
        if (closed) throw new Error("Chat plugin resource is closed.");
        await started; return (await process.call(operation, id, args, signal)).value;
      }, close,
    };
  }
  async runAttempt<T>(work: () => Promise<T>, owner?: string): Promise<T> {
    this.assertAvailable();
    const parent = this.attempts.getStore();
    if (parent && !parent.closed && (owner === undefined || parent.owner === owner)) return work();
    const selection = readSelection(this.active.root), id = randomUUID();
    if (selection.digest !== this.active.digest) throw new Error("Chat plugin bytes changed before attempt admission.");
    const lease = this.lifecycle.admit("work");
    this.activeAttempts.add(id);
    this.options.trace("attempt.admitted", { attemptId: id, digest: selection.digest, version: selection.version });
    const attempt: PluginAttempt = { id, owner, selection, cleanup: new Set(), closed: false };
    try { return await this.attempts.run(attempt, work); }
    finally {
      attempt.closed = true;
      let outcome: "known" | "unknown" = "unknown";
      try {
        const results = await Promise.allSettled([...attempt.cleanup].map(close => close()));
        const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
        if (failure) throw failure.reason;
        outcome = "known";
      }
      finally {
        try { lease.settle(outcome); }
        finally { this.activeAttempts.delete(id); this.options.trace("attempt.closed", { attemptId: id, digest: selection.digest }); }
      }
    }
  }
  async dispose(): Promise<void> {
    if (this.activeAttempts.size || [...this.processes.values()].some(item => item.loops.size || item.resources.size)) throw new Error("Chat plugin requests still active; stop/drain before disabling.");
    this.closed = true;
    await Promise.all([...this.processes.values()].map(item => item.close()));
    this.processes.clear();
  }
}
