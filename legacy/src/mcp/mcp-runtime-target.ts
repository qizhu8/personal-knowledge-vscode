import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync, type Stats } from "node:fs";
import * as path from "node:path";

export interface McpRuntimeSelection { path: string; sha256: string }
export interface McpRuntimeTarget {
  schema: "pkm.mcp-runtime-target/v1";
  knowledgeRoot: string;
  command: { path: string; sha256: string };
  entry: { path: string; sha256: string };
  args: string[];
  cwd: string;
  expectedVersion: string;
  runtimeBuild: string;
}

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const sha = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function exact(value: unknown, fields: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).sort().join() !== fields.sort().join())
    throw new Error("Unrecognized PKM MCP runtime target.");
}
function canonical(value: unknown): string {
  if (typeof value !== "string" || !path.isAbsolute(value) || realpathSync(value) !== value)
    throw new Error("MCP runtime paths must be canonical absolute paths.");
  return value;
}
const verifiedFiles = new Map<string, { identity: string; sha256: string }>();
const identity = (stat: Stats) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
function checkedFile(value: unknown, maximumBytes: number) {
  exact(value, ["path", "sha256"]);
  const filename = canonical(value.path), stat = lstatSync(filename);
  if (!sha(value.sha256) || !stat.isFile() || stat.isSymbolicLink() || stat.size > maximumBytes)
    throw new Error("MCP runtime executable or entry changed.");
  const cached = verifiedFiles.get(filename);
  if (cached?.identity !== identity(stat) || cached.sha256 !== value.sha256) {
    const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (identity(fstatSync(fd)) !== identity(stat)) throw new Error("MCP runtime file changed during verification.");
      const buffer = Buffer.allocUnsafe(262144), hash = createHash("sha256");
      for (let count; (count = readSync(fd, buffer, 0, buffer.length, null)) !== 0;) hash.update(buffer.subarray(0, count));
      if (hash.digest("hex") !== value.sha256 || identity(fstatSync(fd)) !== identity(stat)
        || identity(lstatSync(filename)) !== identity(stat))
        throw new Error("MCP runtime executable or entry changed.");
      if (verifiedFiles.size >= 16) verifiedFiles.clear();
      verifiedFiles.set(filename, { identity: identity(stat), sha256: value.sha256 });
    } finally { closeSync(fd); }
  }
  return { path: filename, sha256: value.sha256 };
}

/** Transport selection only; a target never grants storage adoption or tool authority. */
export function readMcpRuntimeTarget(selection: McpRuntimeSelection, knowledgeRoot: string): McpRuntimeTarget {
  const filename = canonical(selection.path), stat = lstatSync(filename);
  if (!sha(selection.sha256) || !stat.isFile() || stat.isSymbolicLink() || stat.size > 16_384
    || process.platform !== "win32" && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
    throw new Error("The runtime target must be an owner-only regular JSON file.");
  const bytes = readFileSync(filename);
  if (digest(bytes) !== selection.sha256) throw new Error("MCP runtime target changed; review it again.");
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  exact(value, ["schema", "knowledgeRoot", "command", "entry", "args", "cwd", "expectedVersion", "runtimeBuild"]);
  if (value.schema !== "pkm.mcp-runtime-target/v1" || value.knowledgeRoot !== canonical(knowledgeRoot)
    || !Array.isArray(value.args) || value.args.length > 64
    || value.args.some(arg => typeof arg !== "string" || arg.includes("\0") || Buffer.byteLength(arg) > 4096)
    || typeof value.expectedVersion !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][a-zA-Z0-9.-]+)?$/.test(value.expectedVersion)
    || !sha(value.runtimeBuild))
    throw new Error("MCP runtime target does not match this Knowledge Root or expected runtime.");
  const command = checkedFile(value.command, 512 * 1024 * 1024);
  const entry = checkedFile(value.entry, 64 * 1024 * 1024), cwd = canonical(value.cwd);
  if (!/\.(?:mjs|cjs|js)$/.test(entry.path) || !lstatSync(cwd).isDirectory())
    throw new Error("Expected a Node MCP entry and a real working directory.");
  accessSync(command.path, constants.X_OK);
  return { schema: value.schema, knowledgeRoot, command, entry, cwd, args: [...value.args],
    expectedVersion: value.expectedVersion, runtimeBuild: value.runtimeBuild };
}

export function pinMcpRuntimeTarget(filename: string, knowledgeRoot: string): McpRuntimeSelection {
  const canonicalPath = canonical(filename), stat = lstatSync(canonicalPath);
  if (!stat.isFile() || stat.size > 16_384) throw new Error("MCP runtime target is not a bounded regular file.");
  const selection = { path: canonicalPath, sha256: digest(readFileSync(canonicalPath)) };
  readMcpRuntimeTarget(selection, knowledgeRoot);
  return selection;
}
