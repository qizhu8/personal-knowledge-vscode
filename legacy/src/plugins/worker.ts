import * as path from "path";
import { inspectPlugin } from "./registry";
import { object } from "./contracts";

type Handler = (input: unknown) => unknown | Promise<unknown>;
type Reply = { resolve(value: unknown): void; reject(error: Error): void };
const pending = new Map<number, Reply>();
let sequence = 0;
const send = (message: unknown) => {
  if (!process.connected || !process.send) throw new Error("Plugin host disconnected.");
  if (Buffer.byteLength(JSON.stringify(message)) > 256 * 1024) throw new Error("Plugin message exceeds 256 KiB.");
  process.send(message);
};
const request = (method: string, args: unknown): Promise<unknown> => {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try { send({ type: "host", id, method, args }); }
    catch (error) { pending.delete(id); reject(error); }
  });
};
async function main(): Promise<void> {
  const selection = inspectPlugin(process.argv[2]);
  const module: unknown = require(path.join(selection.root, selection.manifest.entry));
  if (!object(module) || typeof module.activate !== "function") throw new Error("Plugin must export activate(context).");
  let commands: Record<string, Handler> | undefined;
  let deactivate: (() => unknown) | undefined;
  let busy = false;
  process.on("message", (message: unknown) => {
    if (!object(message)) return;
    if (message.type === "reply" && typeof message.id === "number") {
      const callback = pending.get(message.id);
      if (!callback) return;
      pending.delete(message.id);
      if (typeof message.error === "string") callback.reject(new Error(message.error)); else callback.resolve(message.value);
    } else if (message.type === "stop") {
      void Promise.resolve().then(() => deactivate?.()).then(() => process.exit(0), error => {
        process.stderr.write(String(error)); process.exit(1);
      });
    } else if (message.type === "invoke" && typeof message.id === "number") {
      const id = message.id;
      void (async () => {
        if (busy) throw new Error("This plugin is already executing a command.");
        if (!commands || typeof message.command !== "string" || !Object.prototype.hasOwnProperty.call(commands, message.command))
          throw new Error("Plugin command is not available.");
        busy = true;
        try {
          const value = await commands[message.command](message.input);
          send({ type: "result", id, value: value ?? null });
        } finally { busy = false; }
      })().catch(error => send({ type: "result", id, error: error instanceof Error ? error.message : String(error) }));
    }
  });
  process.once("disconnect", () => process.exit(0));
  const context = Object.freeze({
    apiVersion: 1, id: selection.manifest.id, version: selection.manifest.version,
    storage: Object.freeze({
      get: (key: string) => request("storage.get", { key }),
      update: (key: string, value: unknown) => request("storage.update", { key, value: value ?? null }),
    }),
    ui: Object.freeze({
      showMessage: (text: string) => request("ui.message", { text }),
      openView: (view: { title: string; content: string }) => request("ui.view", view),
    }),
  });
  const result: unknown = await module.activate(context);
  if (!object(result) || !object(result.commands)) throw new Error("activate() must return a commands object.");
  commands = Object.create(null) as Record<string, Handler>;
  const expected = selection.manifest.contributes.commands.map(command => command.id).sort();
  if (JSON.stringify(Object.keys(result.commands).sort()) !== JSON.stringify(expected))
    throw new Error("Activated commands must exactly match the plugin manifest.");
  for (const id of expected) {
    const handler = result.commands[id];
    if (typeof handler !== "function") throw new Error("Plugin command handlers must be functions.");
    commands[id] = handler as Handler;
  }
  if (result.deactivate !== undefined) {
    if (typeof result.deactivate !== "function") throw new Error("Plugin deactivate must be a function.");
    deactivate = result.deactivate as () => unknown;
  }
  send({ type: "ready" });
}
void main().catch(error => {
  process.stderr.write(error instanceof Error ? error.message : String(error)); process.exit(1);
});
