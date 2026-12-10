import { fork, type ChildProcess } from "child_process";
import { object, type PluginSelection } from "./contracts";
import { PluginStore, pluginStorage } from "./registry";

export interface PluginHostOptions {
  store: PluginStore;
  worker: string;
  isTrusted(): boolean;
  showMessage(selection: PluginSelection, text: string): Promise<void>;
  openView(selection: PluginSelection, title: string, content: string): Promise<void>;
  report(id: string, error: Error): void;
  onBusyChange?(busy: boolean): void;
  timeoutMs?: number;
}
type Callback = { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout };

class PluginProcess {
  private readonly child: ChildProcess;
  private readonly ready: Promise<void>;
  private readonly pending = new Map<number, Callback>();
  private readonly exited: Promise<void>;
  private sequence = 0;
  private failed?: Error;
  private closed = false;
  private killTimer?: NodeJS.Timeout;
  constructor(readonly selection: PluginSelection, private readonly options: PluginHostOptions) {
    const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: "1" };
    for (const key of ["PATH", "Path", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "SystemRoot", "WINDIR", "LANG"])
      if (process.env[key] !== undefined) env[key] = process.env[key];
    this.child = fork(options.worker, [selection.root], {
      cwd: selection.root, env, execArgv: [], stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    this.exited = new Promise(resolve => this.child.once("exit", () => resolve()));
    let diagnostics = "";
    this.child.stderr?.on("data", (chunk: Buffer) => { diagnostics = (diagnostics + chunk.toString()).slice(-2048); });
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error("Plugin activation timed out. The process was stopped; no operation was replayed.");
        this.fail(error); reject(error);
      }, options.timeoutMs ?? 10_000);
      const finish = (error?: Error) => { clearTimeout(timer); if (error) reject(error); else resolve(); };
      this.child.on("error", error => { this.fail(error); finish(error); });
      this.child.on("exit", (code, signal) => {
        clearTimeout(this.killTimer);
        const error = new Error(`Plugin process exited (${signal || code}).${diagnostics ? " " + diagnostics : ""}`);
        if (!this.closed) this.fail(error);
        finish(error);
      });
      this.child.on("message", (message: unknown) => {
        if (!object(message)) { this.fail(new Error("Malformed plugin response.")); return; }
        if (Buffer.byteLength(JSON.stringify(message)) > 256 * 1024) { this.fail(new Error("Plugin response exceeds 256 KiB.")); return; }
        if (message.type === "ready") finish();
        else if (message.type === "host" && typeof message.id === "number") {
          void this.handleHostRequest(message).then(
            value => this.send({ type: "reply", id: message.id, value: value ?? null }),
            error => this.send({ type: "reply", id: message.id, error: error instanceof Error ? error.message : String(error) }),
          );
        } else if (message.type === "result" && typeof message.id === "number") {
          const callback = this.pending.get(message.id);
          if (!callback) return;
          this.pending.delete(message.id); clearTimeout(callback.timer);
          if (typeof message.error === "string") callback.reject(new Error(message.error)); else callback.resolve(message.value);
        }
      });
    });
  }
  async invoke(command: string, input: unknown): Promise<unknown> {
    await this.ready;
    if (this.failed) throw this.failed;
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error("Plugin command timed out. Effects may be incomplete; it will not be retried.")),
        this.options.timeoutMs ?? 30_000);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ type: "invoke", id, command, input: input ?? null });
    });
  }
  async close(): Promise<void> {
    this.closed = true;
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.send({ type: "stop" });
    const timer = setTimeout(() => this.fail(new Error("Plugin did not deactivate within 2 seconds.")), 2000);
    try { await this.exited; }
    finally { clearTimeout(timer); this.fail(new Error("Plugin host disposed.")); }
  }
  private send(message: Record<string, unknown>): void {
    if (!this.child.connected) { this.fail(new Error("Plugin process disconnected.")); return; }
    try {
      this.child.send(message, error => { if (error) this.fail(error); });
    } catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))); }
  }
  private fail(error: Error): void {
    if (this.failed) return;
    this.failed = error;
    for (const callback of this.pending.values()) { clearTimeout(callback.timer); callback.reject(error); }
    this.pending.clear();
    if (!this.closed) this.options.report(this.selection.manifest.id, error);
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill();
      this.killTimer = setTimeout(() => this.child.kill("SIGKILL"), 1000);
    }
  }
  private async handleHostRequest(message: Record<string, unknown>): Promise<unknown> {
    if (!this.options.isTrusted() || this.closed || this.failed) throw new Error("Plugin workspace trust is unavailable.");
    const args = message.args;
    if (!object(args)) throw new Error("Invalid plugin Host request.");
    const storage = pluginStorage(this.options.store.root, this.selection.manifest);
    if (message.method === "storage.get" && typeof args.key === "string") return storage.get(args.key);
    if (message.method === "storage.update" && typeof args.key === "string") return storage.update(args.key, args.value);
    if (message.method === "ui.message" && typeof args.text === "string" && args.text.length > 0 && args.text.length <= 2048)
      return this.options.showMessage(this.selection, args.text);
    if (message.method === "ui.view" && typeof args.title === "string" && args.title.length > 0 && args.title.length <= 100
      && typeof args.content === "string" && args.content.length <= 64 * 1024)
      return this.options.openView(this.selection, args.title, args.content);
    throw new Error("Unknown or invalid plugin Host API request.");
  }
}

export class FeaturePluginHost {
  readonly active = new Map<string, PluginSelection>();
  readonly errors = new Map<string, string>();
  private readonly processes = new Map<string, PluginProcess>();
  private readonly busy = new Set<string>();
  private readonly idleWaiters = new Set<() => void>();
  private disposed = false;
  private draining = false;
  constructor(private readonly options: PluginHostOptions) {
    let records;
    try { records = options.store.snapshot().registry.plugins; }
    catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      this.errors.set("registry", failure.message); options.report("registry", failure); return;
    }
    for (const record of records.filter(plugin => plugin.enabled)) {
      try { this.active.set(record.id, options.store.selection(record.id, record.digest)); }
      catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        this.errors.set(record.id, failure.message); options.report(record.id, failure);
      }
    }
  }
  get isBusy(): boolean { return this.busy.size > 0; }
  async invoke(id: string, command: string, input?: unknown): Promise<unknown> {
    if (this.disposed || this.draining || !this.options.isTrusted()) throw new Error("A trusted, active plugin Host is required; it may be draining.");
    const selected = this.active.get(id);
    if (!selected || !selected.manifest.contributes.commands.some(item => item.id === command)) throw new Error("Plugin command is not enabled in this window.");
    if (this.errors.has(id)) throw new Error(this.errors.get(id));
    if (this.busy.has(id)) throw new Error("This plugin is already executing a command.");
    if (Buffer.byteLength(JSON.stringify(input ?? null)) > 64 * 1024) throw new Error("Plugin input exceeds 64 KiB.");
    this.busy.add(id);
    try {
      this.options.onBusyChange?.(true);
      let process = this.processes.get(id);
      if (!process) {
        const verified = this.options.store.selection(id, selected.digest);
        process = new PluginProcess(verified, { ...this.options, report: (pluginId, error) => {
          this.errors.set(pluginId, error.message); this.options.report(pluginId, error);
        } });
        this.processes.set(id, process);
      }
      return await process.invoke(command, input);
    } finally {
      this.busy.delete(id);
      if (!this.isBusy) { for (const resolve of this.idleWaiters) resolve(); this.idleWaiters.clear(); }
      this.options.onBusyChange?.(this.isBusy);
    }
  }
  async drain(): Promise<void> {
    this.draining = true;
    if (this.isBusy) await new Promise<void>(resolve => this.idleWaiters.add(resolve));
    await this.dispose();
  }
  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.all([...this.processes.values()].map(process => process.close()));
    this.processes.clear();
  }
}
