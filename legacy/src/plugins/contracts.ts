import { createHash } from "crypto";

export const PLUGIN_API_VERSION = 1;
export interface PluginManifest {
  schema: "pkm.plugin/v1";
  id: string;
  name: string;
  version: string;
  description: string;
  apiVersion: 1;
  entry: string;
  execution: "trusted-node";
  contributes: {
    commands: Array<{ id: string; title: string }>;
  };
  files: Record<string, string>;
}
export interface PluginSelection {
  manifest: PluginManifest;
  digest: string;
  root: string;
}
export interface PluginRecord {
  id: string;
  digest: string;
  previous?: string;
  enabled: boolean;
}
export interface PluginRegistry {
  schema: "pkm.plugins.registry/v1";
  plugins: PluginRecord[];
}
export const pluginIdentifier = /^[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}$/;
export const pluginDigest = /^[a-f0-9]{64}$/;
export const pluginCommandId = /^[a-z][a-zA-Z0-9.-]{0,63}$/;
export const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const keys = (value: Record<string, unknown>, expected: string[]) =>
  Object.keys(value).sort().join(",") === expected.sort().join(",");
const text = (value: unknown, maximum: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= maximum && !/[\u0000-\u001f]/.test(value);
export const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
export function relativePluginPath(value: string): boolean {
  return value.length <= 240 && value.split("/").every(part =>
    /^[a-zA-Z0-9_@.-]+$/.test(part) && part !== "." && part !== ".." && !part.endsWith(".")
    && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part));
}
export function parsePluginManifest(value: unknown): PluginManifest {
  if (!object(value) || !keys(value, ["schema", "id", "name", "version", "description", "apiVersion", "entry", "execution", "contributes", "files"])
    || value.schema !== "pkm.plugin/v1" || value.apiVersion !== PLUGIN_API_VERSION || value.execution !== "trusted-node"
    || typeof value.id !== "string" || !pluginIdentifier.test(value.id) || value.id.startsWith("pkm.")
    || !text(value.name, 100) || !text(value.description, 1000)
    || typeof value.version !== "string" || value.version.length > 100 || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[a-zA-Z0-9.-]+)?$/.test(value.version)
    || typeof value.entry !== "string" || !relativePluginPath(value.entry) || !value.entry.endsWith(".cjs")
    || !object(value.contributes) || !keys(value.contributes, ["commands"])
    || !Array.isArray(value.contributes.commands) || !value.contributes.commands.length || value.contributes.commands.length > 32
    || !object(value.files) || !Object.keys(value.files).length || Object.keys(value.files).length > 256)
    throw new Error("Invalid PKM plugin manifest or unsupported plugin API. Official pkm.* IDs are reserved.");
  const commands: PluginManifest["contributes"]["commands"] = [];
  for (const command of value.contributes.commands) {
    if (!object(command) || !keys(command, ["id", "title"]) || typeof command.id !== "string"
      || !pluginCommandId.test(command.id) || !text(command.title, 100) || commands.some(item => item.id === command.id))
      throw new Error("Plugin commands require unique local IDs and bounded titles.");
    commands.push({ id: command.id, title: command.title });
  }
  const files: Record<string, string> = {};
  const folded = new Set<string>();
  for (const name of Object.keys(value.files).sort()) {
    const digest = value.files[name];
    if (!relativePluginPath(name) || name.toLowerCase() === "pkm-plugin.json" || folded.has(name.toLowerCase())
      || typeof digest !== "string" || !pluginDigest.test(digest))
      throw new Error("Plugin files require safe, unique relative paths and SHA-256 pins.");
    folded.add(name.toLowerCase());
    Object.defineProperty(files, name, { value: digest, enumerable: true });
  }
  if (!Object.prototype.hasOwnProperty.call(files, value.entry)) throw new Error("Plugin entry is missing from the file inventory.");
  return {
    schema: value.schema, id: value.id, name: value.name, description: value.description, version: value.version,
    apiVersion: value.apiVersion, entry: value.entry, execution: value.execution, contributes: { commands }, files,
  };
}
export function parsePluginRegistry(value: unknown): PluginRegistry {
  if (!object(value) || !keys(value, ["schema", "plugins"]) || value.schema !== "pkm.plugins.registry/v1"
    || !Array.isArray(value.plugins) || value.plugins.length > 128) throw new Error("Invalid plugin registry; preserve it for recovery.");
  const plugins: PluginRecord[] = [];
  for (const entry of value.plugins) {
    if (!object(entry) || !keys(entry, entry.previous === undefined ? ["id", "digest", "enabled"] : ["id", "digest", "enabled", "previous"])
      || typeof entry.id !== "string" || !pluginIdentifier.test(entry.id) || entry.id.startsWith("pkm.")
      || typeof entry.digest !== "string" || !pluginDigest.test(entry.digest) || typeof entry.enabled !== "boolean"
      || entry.previous !== undefined && (typeof entry.previous !== "string" || !pluginDigest.test(entry.previous))
      || plugins.some(item => item.id === entry.id)) throw new Error("Invalid plugin selection; preserve it for recovery.");
    plugins.push({ id: entry.id, digest: entry.digest, enabled: entry.enabled,
      ...(typeof entry.previous === "string" ? { previous: entry.previous } : {}) });
  }
  return { schema: value.schema, plugins };
}
