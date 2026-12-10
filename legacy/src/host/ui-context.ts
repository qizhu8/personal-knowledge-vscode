import { AsyncLocalStorage } from "node:async_hooks";
import type { BrowserSurface } from "../runtime/shared-browser-server";

export interface HostUi {
  request(kind: string, payload: Record<string, unknown>): Promise<unknown>;
  navigate?(surface: BrowserSurface, state?: Record<string, unknown>): void;
}

const contexts = new AsyncLocalStorage<HostUi>();

export function withHostUi<T>(ui: HostUi, work: () => T): T { return contexts.run(ui, work); }
export function currentHostUi(): HostUi | undefined { return contexts.getStore(); }
