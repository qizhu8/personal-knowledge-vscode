import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { ownedServicePath, privateServiceDirectory, privateServiceFile } from "./service-private-state";

export interface AccountApplicationBinding {
  schema: "pkm.account-application/v1";
  root: string;
  rootIdentity: string;
  sessionId: string;
  workspacePaths: string[];
  reviewedAt: string;
  payloadBuild?: string;
}

export function assertPublicAccountApplicationSettings(value: unknown, depth = 0): void {
  if (depth > 16) throw new Error("Account application settings nesting exceeds its budget.");
  if (typeof value === "string" && /^https?:\/\//i.test(value)) {
    const url = new URL(value);
    if (url.username || url.password || [...url.searchParams.keys()].some(key => /key|token|secret|signature|auth/i.test(key)))
      throw new Error("Endpoint credentials cannot be persisted in public settings. Use SecretStorage.");
  }
  if (!value || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    if (/secret|password|api.?key|authorization|access.?token|refresh.?token|bearer/i.test(key) || /^(token|key)$/i.test(key))
      throw new Error("Public settings contain credential fields. Use SecretStorage.");
    assertPublicAccountApplicationSettings(nested, depth + 1);
  }
}

export function accountApplicationDirectory(base: string, root: string): string {
  privateServiceDirectory(base);
  const directory = path.join(base, createHash("sha256").update(root).digest("hex"));
  privateServiceDirectory(directory);
  if (fs.realpathSync(directory) !== directory) throw new Error("Canonical account application state required.");
  return directory;
}

export function readAccountApplicationJson<T>(filename: string): T {
  privateServiceFile(filename);
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    if (fs.fstatSync(fd).size > 1024 * 1024) throw new Error("Account application state exceeds its bounded budget.");
    return JSON.parse(fs.readFileSync(fd, "utf8")) as T;
  } finally { fs.closeSync(fd); }
}

export function writeAccountApplicationJson(filename: string, value: unknown): void {
  const directory = path.dirname(filename);
  const stat = ownedServicePath(directory, true);
  if (process.platform !== "win32" && (stat.mode & 0o077)) throw new Error("Private account application directory required.");
  const bytes = JSON.stringify(value);
  if (Buffer.byteLength(bytes) > 1024 * 1024) throw new Error("Account application state exceeds its bounded budget.");
  const staging = path.join(directory, `${randomUUID()}.entry`);
  const fd = fs.openSync(staging, "wx", 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  try {
    fs.renameSync(staging, filename);
    const parent = fs.openSync(directory, "r");
    try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
  } finally { fs.rmSync(staging, { force: true }); }
}

export function assertAccountApplicationBinding(binding: AccountApplicationBinding): void {
  if (process.platform !== "linux") throw new Error("Account application admission currently requires the Linux managed-owner protocol.");
  if (binding?.schema !== "pkm.account-application/v1" || !path.isAbsolute(binding.root)
    || fs.realpathSync(binding.root) !== binding.root || !/^[a-f0-9-]{36}$/.test(binding.sessionId)
    || !Array.isArray(binding.workspacePaths) || binding.workspacePaths.length > 32
    || binding.workspacePaths.some(directory => !path.isAbsolute(directory)
      || fs.realpathSync(directory) !== directory || !fs.statSync(directory).isDirectory())
    || !Number.isFinite(Date.parse(binding.reviewedAt)))
    throw new Error("An explicitly reviewed account application binding is required.");
  const stat = fs.lstatSync(binding.root, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || `${stat.dev}:${stat.ino}` !== binding.rootIdentity)
    throw new Error("Account application Root identity changed; no Root was adopted.");
}

/** Synchronous updates are serialized by the one account-owned application process. */
export function accountApplicationMemento(filename: string, assertCurrent: () => void) {
  let entries: Record<string, unknown>;
  try { entries = readAccountApplicationJson(filename); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; entries = {}; }
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) throw new Error("Invalid account application state.");
  return {
    get<T>(name: string, fallback?: T): T {
      assertCurrent();
      return (Object.prototype.hasOwnProperty.call(entries, name) ? structuredClone(entries[name]) : fallback) as T;
    },
    async update(name: string, value: unknown): Promise<void> {
      assertCurrent();
      const next = { ...entries };
      if (value === undefined) delete next[name];
      else Object.defineProperty(next, name, { value: structuredClone(value), enumerable: true, configurable: true, writable: true });
      writeAccountApplicationJson(filename, next);
      entries = next;
    },
  };
}
