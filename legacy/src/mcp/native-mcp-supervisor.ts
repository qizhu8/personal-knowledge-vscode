export class NativeMcpSupervisor {
  private timer?: ReturnType<typeof setTimeout>;
  private checking?: Promise<void>;
  private disposed = false;
  private failures = 0;
  private lastError?: string;

  constructor(private readonly options: {
    observe(): Promise<boolean>;
    start(): Promise<void>;
    report(error: unknown): void;
    recovered(): void;
  }) {}

  check(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.checking) return this.checking;
    if (this.timer) clearTimeout(this.timer);
    this.checking = (async () => {
      try {
        const connected = await this.options.observe();
        if (this.disposed) return;
        if (!connected) await this.options.start();
        if (this.lastError) this.options.recovered();
        this.failures = 0;
        this.lastError = undefined;
      } catch (error) {
        this.failures++;
        const message = error instanceof Error ? error.message : String(error);
        if (message !== this.lastError) this.options.report(error);
        this.lastError = message;
      } finally {
        this.checking = undefined;
        if (!this.disposed) {
          const delay = this.failures ? Math.min(60_000, 1_000 * 2 ** Math.min(this.failures - 1, 6)) : 10_000;
          this.timer = setTimeout(() => { void this.check(); }, delay);
          this.timer.unref?.();
        }
      }
    })();
    return this.checking;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
  }
}
