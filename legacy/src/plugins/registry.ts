import * as fs from "fs";
import * as path from "path";
import { randomUUID } from "crypto";
import { withCrossProcessLockRejectAbandoned } from "../runtime/cross-process-lock";
import { parsePluginManifest, parsePluginRegistry, sha256, type PluginManifest, type PluginRegistry, type PluginSelection } from "./contracts";

function readRegular(filename: string, maximum: number): Buffer {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > maximum
    || fs.realpathSync(filename) !== filename) throw new Error(`Plugin file is not a bounded regular file: ${path.basename(filename)}`);
  const bytes = fs.readFileSync(filename);
  if (bytes.length > maximum) throw new Error("Plugin file exceeded its size limit.");
  return bytes;
}
export function inspectPlugin(directory: string): PluginSelection {
  const root = path.resolve(directory);
  if (fs.realpathSync(root) !== root || !fs.lstatSync(root).isDirectory()) throw new Error("Select a canonical plugin directory, not a symbolic link.");
  const manifest = parsePluginManifest(JSON.parse(readRegular(path.join(root, "pkm-plugin.json"), 128 * 1024).toString("utf8")));
  let total = 0;
  for (const [name, digest] of Object.entries(manifest.files)) {
    const bytes = readRegular(path.join(root, ...name.split("/")), 8 * 1024 * 1024);
    total += bytes.length;
    if (total > 32 * 1024 * 1024 || sha256(bytes) !== digest) throw new Error(`Plugin inventory verification failed: ${name}`);
  }
  return { root, manifest, digest: sha256(JSON.stringify(manifest)) };
}
function atomicJson(filename: string, value: unknown): void {
  const temporary = `${filename}.${randomUUID()}.pending`;
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + "\n"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temporary, filename);
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
export class PluginStore {
  private readonly filename: string;
  constructor(readonly root: string) {
    this.filename = path.join(root, "registry.json");
  }
  snapshot(): { revision: string; registry: PluginRegistry } {
    const registry = fs.existsSync(this.filename)
      ? parsePluginRegistry(JSON.parse(readRegular(this.filename, 256 * 1024).toString("utf8")))
      : { schema: "pkm.plugins.registry/v1" as const, plugins: [] };
    return { registry, revision: sha256(JSON.stringify(registry)) };
  }
  selection(id: string, digest: string): PluginSelection {
    if (!/^[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}$/.test(id) || !/^[a-f0-9]{64}$/.test(digest))
      throw new Error("Invalid plugin selection.");
    const selected = inspectPlugin(path.join(this.root, "packages", id, digest));
    if (selected.manifest.id !== id || selected.digest !== digest) throw new Error("Installed plugin identity changed; reinstall a reviewed package.");
    return selected;
  }
  async install(candidate: PluginSelection, revision: string): Promise<void> {
    await this.change(revision, registry => {
      const verified = inspectPlugin(candidate.root);
      if (verified.digest !== candidate.digest) throw new Error("Plugin changed after review. Review it again before installation.");
      const target = path.join(this.root, "packages", verified.manifest.id, verified.digest);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      if (!fs.existsSync(target)) {
        const temporary = path.join(path.dirname(target), `${verified.digest}.${randomUUID()}.pending`);
        fs.mkdirSync(temporary, { mode: 0o700 });
        try {
          for (const name of Object.keys(verified.manifest.files)) {
            const bytes = readRegular(path.join(verified.root, ...name.split("/")), 8 * 1024 * 1024);
            if (sha256(bytes) !== verified.manifest.files[name]) throw new Error("Plugin changed while being copied.");
            const destination = path.join(temporary, ...name.split("/"));
            fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
            fs.writeFileSync(destination, bytes, { flag: "wx", mode: 0o600 });
          }
          fs.writeFileSync(path.join(temporary, "pkm-plugin.json"), JSON.stringify(verified.manifest), { flag: "wx", mode: 0o600 });
          if (inspectPlugin(temporary).digest !== verified.digest) throw new Error("Staged plugin did not verify.");
          fs.renameSync(temporary, target);
        } finally { if (fs.existsSync(temporary)) fs.rmSync(temporary, { recursive: true }); }
      }
      this.selection(verified.manifest.id, verified.digest);
      const existing = registry.plugins.find(item => item.id === verified.manifest.id);
      if (existing) {
        if (existing.digest !== verified.digest) { existing.previous = existing.digest; existing.digest = verified.digest; }
      } else {
        if (registry.plugins.length >= 128) throw new Error("At most 128 external plugins can be installed.");
        registry.plugins.push({ id: verified.manifest.id, digest: verified.digest, enabled: false });
      }
    });
  }
  async toggle(id: string, enabled: boolean, revision: string): Promise<void> {
    await this.change(revision, registry => {
      const plugin = registry.plugins.find(item => item.id === id);
      if (!plugin) throw new Error("Plugin is not installed.");
      if (enabled) this.selection(id, plugin.digest);
      plugin.enabled = enabled;
    });
  }
  async remove(id: string, revision: string): Promise<void> {
    await this.change(revision, registry => {
      if (!registry.plugins.some(item => item.id === id)) throw new Error("Plugin is not installed.");
      registry.plugins = registry.plugins.filter(item => item.id !== id);
    });
  }
  async rollback(id: string, revision: string): Promise<void> {
    await this.change(revision, registry => {
      const plugin = registry.plugins.find(item => item.id === id);
      if (!plugin?.previous) throw new Error("No previous plugin package is available.");
      this.selection(id, plugin.previous);
      [plugin.digest, plugin.previous] = [plugin.previous, plugin.digest];
    });
  }
  private async change(revision: string, action: (registry: PluginRegistry) => void): Promise<void> {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    await withCrossProcessLockRejectAbandoned(path.join(this.root, "registry.lock"), "PKM plugin registry", 5000, async () => {
      const before = this.snapshot();
      if (before.revision !== revision) throw new Error("Plugin selection changed in another window. Refresh and review it again.");
      action(before.registry);
      atomicJson(this.filename, parsePluginRegistry(before.registry));
    });
  }
}

export interface PluginStorage {
  get(key: string): unknown;
  update(key: string, value: unknown): Promise<void>;
}
export function pluginStorage(root: string, manifest: Pick<PluginManifest, "id">): PluginStorage {
  const directory = path.join(root, "data", manifest.id);
  const filename = path.join(directory, "state.json");
  const validateKey = (key: string) => {
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(key) || ["__proto__", "constructor", "prototype"].includes(key))
      throw new Error("Invalid plugin storage key.");
  };
  const read = (): Record<string, unknown> => {
    if (!fs.existsSync(filename)) return {};
    const value: unknown = JSON.parse(readRegular(filename, 256 * 1024).toString("utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid plugin state; preserve it for recovery.");
    return value as Record<string, unknown>;
  };
  return {
    get(key) { validateKey(key); const state = read(); return Object.prototype.hasOwnProperty.call(state, key) ? state[key] : null; },
    async update(key, value) {
      validateKey(key);
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      await withCrossProcessLockRejectAbandoned(path.join(directory, "state.lock"), "PKM plugin data", 5000, async () => {
        const state = read();
        if (value === undefined) delete state[key]; else state[key] = value;
        if (Buffer.byteLength(JSON.stringify(state)) > 256 * 1024) throw new Error("Plugin state exceeds 256 KiB.");
        atomicJson(filename, state);
      });
    },
  };
}
