import type * as vscode from "vscode";
import { URI } from "vscode-uri";
import type { SharedBrowserBinding } from "../runtime/shared-browser-server";
import { HostEventSource as EventSource, HostWebview } from "../host/webview";

export class BrowserWebview extends HostWebview<vscode.Uri> implements vscode.Webview {
  constructor(binding: SharedBrowserBinding) { super(binding, value => URI.parse(value)); }
}
export class BrowserPanel implements vscode.WebviewPanel {
  readonly allowNativeFocus = false;
  readonly webview: BrowserWebview;
  readonly active = false;
  readonly viewColumn = undefined;
  readonly options = { retainContextWhenHidden: true };
  iconPath: vscode.WebviewPanel["iconPath"];
  private readonly disposed = new EventSource<void>();
  private readonly changed = new EventSource<vscode.WebviewPanelOnDidChangeViewStateEvent>();
  readonly onDidDispose = this.disposed.event;
  readonly onDidChangeViewState = this.changed.event;
  private alive = true;
  get visible(): boolean { return this.alive; }
  constructor(readonly viewType: string, public title: string, binding: SharedBrowserBinding) {
    this.webview = new BrowserWebview(binding);
  }
  reveal(): void {}
  dispose(): void {
    if (!this.alive) return;
    this.alive = false; this.disposed.fire(); this.disposed.dispose(); this.changed.dispose(); this.webview.dispose();
  }
}
export class BrowserChatView implements vscode.WebviewView {
  readonly webview: BrowserWebview;
  readonly viewType = "personalKnowledge.apiChat";
  title?: string;
  description?: string;
  badge?: vscode.ViewBadge;
  private alive = true;
  private readonly disposed = new EventSource<void>();
  private readonly changed = new EventSource<void>();
  readonly onDidDispose = this.disposed.event;
  readonly onDidChangeVisibility = this.changed.event;
  get visible(): boolean { return this.alive; }
  constructor(binding: SharedBrowserBinding) { this.webview = new BrowserWebview(binding); }
  show(): void { this.changed.fire(); }
  dispose(): void {
    if (!this.alive) return;
    this.alive = false; this.disposed.fire(); this.disposed.dispose(); this.changed.dispose(); this.webview.dispose();
  }
}
