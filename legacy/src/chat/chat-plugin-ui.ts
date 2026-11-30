import { EventEmitter } from "node:events";

export const chatPluginUiFiles = ["api-chat.html", "api-chat.js", "api-chat.css", "api-chat-library.js"] as const;
const events = new EventEmitter();
let selectedRoot: (() => string) | undefined;
export function configureChatPluginUi(root: (() => string) | undefined): void { selectedRoot = root; }
export function selectedChatPluginUiRoot(): string | undefined { return selectedRoot?.(); }
export function refreshChatPluginUi(): void { events.emit("refresh"); }
export function onChatPluginUiChanged(listener: () => void): { dispose(): void } {
  events.on("refresh", listener);
  return { dispose() { events.off("refresh", listener); } };
}
