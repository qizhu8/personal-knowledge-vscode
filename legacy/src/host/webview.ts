import type { SharedBrowserBinding } from "../runtime/shared-browser-server";

export interface HostDisposable { dispose(): void; }
export type HostEvent<T> = (listener: (value: T) => unknown, thisArgs?: unknown, disposables?: HostDisposable[]) => HostDisposable;

export class HostEventSource<T> {
  private readonly entries = new Set<{ listener?: (value: T) => unknown }>();
  readonly event: HostEvent<T> = (listener, thisArgs, disposables) => {
    const entry = { listener: (value: T) => listener.call(thisArgs, value) };
    this.entries.add(entry);
    const subscription = { dispose: () => { this.entries.delete(entry); entry.listener = () => undefined; } };
    disposables?.push(subscription);
    return subscription;
  };
  fire(value: T): void { for (const entry of this.entries) entry.listener?.(value); }
  dispose(): void { for (const entry of this.entries) entry.listener = undefined; this.entries.clear(); }
}

export class HostWebview<Resource extends { fsPath: string }> {
  private content = "";
  get html(): string { return this.content; }
  set html(value: string) {
    const changed = !!this.content && this.content !== value;
    this.content = value;
    if (changed) this.binding.reload();
  }
  options: { enableScripts?: boolean; localResourceRoots?: readonly Resource[] } = {};
  get cspSource(): string { return this.binding.cspSource || "'self'"; }
  private readonly messages = new HostEventSource<unknown>();
  readonly onDidReceiveMessage = this.messages.event;
  constructor(private readonly binding: SharedBrowserBinding, private readonly parseResource: (value: string) => Resource) {}
  asWebviewUri(uri: Resource): Resource {
    return this.parseResource(this.binding.resource(uri.fsPath, (this.options.localResourceRoots || []).map(root => root.fsPath)));
  }
  readResource(filename: string): Buffer | undefined { return this.binding.readResource?.(filename); }
  async postMessage(message: unknown): Promise<boolean> { return this.binding.postMessage(message); }
  async postFullState(message: unknown, projection: { id: string; revision: number },
    coverage?: readonly import("../chat/chat-text-projection").InlineTextCoverage[]): Promise<boolean> {
    return this.binding.postFullState ? this.binding.postFullState(message, projection, coverage) : this.binding.postMessage(message);
  }
  async postTextAppend(message: unknown, cursor: import("../chat/chat-text-projection").TextCursor, prefix: string): Promise<boolean> {
    return this.binding.postTextAppend ? this.binding.postTextAppend(message, cursor, prefix) : this.binding.postMessage(message);
  }
  acceptsTextProjection(): boolean { return this.binding.acceptsTextProjection?.() === true; }
  acceptsTerminalText(): boolean { return this.binding.acceptsTerminalText?.() === true; }
  async sealTextCheckpoint(value: import("../runtime/presentation-text").TerminalTextSeal): Promise<boolean> {
    if (!this.binding.sealTextCheckpoint) throw new Error("Terminal text checkpoint owner port is absent.");
    this.binding.sealTextCheckpoint(value); return true;
  }
  receive(message: unknown): void { this.messages.fire(message); }
  dispose(): void { this.messages.dispose(); }
}
