import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { originalMcpBrokerProcessPin } from "./original-mcp-relay.js";
import { validateSharedManagedBinding, type SharedManagedBinding } from "./shared-managed-client.js";

export interface RelayScope {
  accountId: string;
  targetId: string;
  knowledgeRoot: string;
  rootIdentity: string;
  slotId: string;
  authorizationId: string;
  role: "workbench" | "chat";
  writable: boolean;
}
export interface RelayRendezvous {
  schema: "pkm.mcp-relay-rendezvous/v1";
  protocol: "pkm.shared-relay/v1";
  revision: string;
  scope: RelayScope;
  publisher: ReturnType<typeof originalMcpBrokerProcessPin>;
  binding: SharedManagedBinding;
}
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hex = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function privateEntry(filename: string, directory: boolean): void {
  const stat = fs.lstatSync(filename);
  if (fs.realpathSync(filename) !== filename || stat.isSymbolicLink()
    || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > 16384)
    || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
    throw new Error("MCP reconnect metadata must be canonical, private and owner-controlled.");
}
export function validateRelayScope(scope: RelayScope): void {
  if (!scope || !hex(scope.accountId) || !hex(scope.targetId) || !hex(scope.slotId) || !hex(scope.authorizationId)
    || !path.isAbsolute(scope.knowledgeRoot) || fs.realpathSync(scope.knowledgeRoot) !== scope.knowledgeRoot
    || !["workbench", "chat"].includes(scope.role) || typeof scope.writable !== "boolean")
    throw new Error("MCP reconnect requires the exact previously authorized account, root, slot and role.");
  const stat = fs.lstatSync(scope.knowledgeRoot);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o022)
    || scope.rootIdentity !== `${stat.dev}:${stat.ino}`)
    throw new Error("MCP reconnect Knowledge Root identity or ownership changed.");
}
export function readRelayRendezvous(filename: string, expectedScope: RelayScope): RelayRendezvous {
  validateRelayScope(expectedScope);
  privateEntry(path.dirname(filename), true);
  privateEntry(filename, false);
  const value: RelayRendezvous = JSON.parse(fs.readFileSync(filename, "utf8"));
  if (value?.schema !== "pkm.mcp-relay-rendezvous/v1" || value.protocol !== "pkm.shared-relay/v1"
    || typeof value.revision !== "string" || !/^[a-f0-9-]{36}$/.test(value.revision)
    || !isDeepStrictEqual(value.scope, expectedScope))
    throw new Error("MCP reconnect scope or protocol changed; explicit authorization is required.");
  validateSharedManagedBinding(value.binding);
  if (!value.publisher || !isDeepStrictEqual(originalMcpBrokerProcessPin(value.publisher.pid), value.publisher))
    throw new Error("MCP reconnect publisher is not the verified live host.");
  return value;
}
export function publishRelayRendezvous(directory: string, scope: RelayScope, binding: SharedManagedBinding) {
  validateRelayScope(scope);
  validateSharedManagedBinding(binding);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  directory = fs.realpathSync(directory);
  privateEntry(directory, true);
  const filename = path.join(directory, `${digest(scope)}.json`);
  const value: RelayRendezvous = { schema: "pkm.mcp-relay-rendezvous/v1", protocol: "pkm.shared-relay/v1",
    revision: randomUUID(), scope, publisher: originalMcpBrokerProcessPin(), binding };
  if (fs.existsSync(filename)) privateEntry(filename, false);
  const temporary = `${filename}.${value.revision}.tmp`;
  const fd = fs.openSync(temporary, "wx", 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temporary, filename);
  const parent = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
  return { filename, revision: value.revision, scope,
    revoke() {
      if (!fs.existsSync(filename)) return;
      privateEntry(filename, false);
      const current: RelayRendezvous = JSON.parse(fs.readFileSync(filename, "utf8"));
      if (current.revision === value.revision) fs.unlinkSync(filename);
    } };
}
