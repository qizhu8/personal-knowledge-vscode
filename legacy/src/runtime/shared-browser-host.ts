import * as fs from "node:fs";
import { startSharedBrowserServer, type SharedBrowserOptions } from "./shared-browser-server";

export interface SharedBrowserHostOptions extends Omit<SharedBrowserOptions, "assertCurrent" | "tls"> {
  authorization(): { root: string; scope: string };
  assertAdmission(): void;
}

export class SharedBrowserHost {
  private active?: Awaited<ReturnType<typeof startSharedBrowserServer>>;
  private starting?: Promise<Awaited<ReturnType<typeof startSharedBrowserServer>>>;
  private stopping?: Promise<void>;
  private disposed = false;
  private generation = 0;

  constructor(private readonly options: SharedBrowserHostOptions) {}

  get connection(): Readonly<{ origin: string; token: string }> | undefined {
    return this.active && { origin: this.active.origin, token: this.active.token };
  }

  async start(tls?: SharedBrowserOptions["tls"]): Promise<Readonly<{ origin: string; token: string }>> {
    if (this.disposed) throw new Error("PKM Browser host was disposed.");
    if (this.stopping || this.starting) throw new Error("PKM Browser host is already changing.");
    if (this.active) throw new Error("PKM Browser host is already running.");
    const generation = this.generation;
    const granted = this.options.authorization();
    const root = fs.realpathSync(granted.root), identity = fs.statSync(root);
    const assertIdentity = () => {
      const current = this.options.authorization();
      if (this.disposed || generation !== this.generation || current.scope !== granted.scope
        || fs.realpathSync(current.root) !== root)
        throw new Error("PKM Browser workspace authorization changed. Reconnect explicitly.");
      const stat = fs.statSync(root);
      if (stat.dev !== identity.dev || stat.ino !== identity.ino) throw new Error("PKM Browser root identity changed.");
    };
    const assertCurrent = () => { this.options.assertAdmission(); assertIdentity(); };
    const assertReceiptAuthority = () => {
      (this.options.assertReceiptAuthority || this.options.assertAdmission)();
      assertIdentity();
    };
    const pending = startSharedBrowserServer({ ...this.options, tls, assertCurrent, assertReceiptAuthority }).then(async server => {
      this.active = server;
      try { assertCurrent(); }
      catch (error) {
        await server.close();
        if (this.active === server) this.active = undefined;
        throw error;
      }
      return server;
    });
    this.starting = pending;
    try { const server = await pending; return { origin: server.origin, token: server.token }; }
    finally { if (this.starting === pending) this.starting = undefined; }
  }

  refresh(): void {
    if (!this.active || this.disposed || this.stopping) throw new Error("Start the browser host before refreshing it.");
    this.active.refresh();
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.generation++;
    const pending = this.starting;
    const work = (async () => {
      if (pending) {
        try { await pending; }
        catch (error) { this.options.report(error instanceof Error ? error : new Error(String(error))); }
      }
      const server = this.active;
      if (server) {
        await server.close();
        if (this.active === server) this.active = undefined;
      }
    })();
    this.stopping = work;
    void work.then(() => { if (this.stopping === work) this.stopping = undefined; },
      () => { if (this.stopping === work) this.stopping = undefined; });
    return work;
  }

  close(): Promise<void> {
    this.disposed = true;
    return this.stop();
  }
}
