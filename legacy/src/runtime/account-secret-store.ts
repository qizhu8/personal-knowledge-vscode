import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { accountApplicationSecretKey } from "./account-application-protocol";

export type AccountSecretProvider = "linux-secret-service" | "windows-dpapi";
export interface AccountSecretBinding {
  root: string;
  sessionId: string;
  accountId: string;
  provider: AccountSecretProvider;
}
export interface AccountSecretConfiguration {
  schema: "pkm.account-secret-provider/v1";
  binding: AccountSecretBinding;
  rootIdentity: string;
  reviewedAt: string;
}
export interface AccountSecretStorage {
  readonly binding: Readonly<AccountSecretBinding>;
  get(key: string): Promise<string | undefined>;
  store(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  status(): { provider: AccountSecretProvider; phase: "ready" | "uncertain"; automaticReplay: false };
}
type Secrets = Pick<AccountSecretStorage, "get" | "store" | "delete">;
const configName = "account-secret-provider.json";
const intentName = "account-secret-intent.json";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const maximum = 256 * 1024;
const providerFailure = () => new Error("Account OS secret provider failed or is unavailable. No plaintext fallback or automatic replay was attempted.");
const uncertainFailure = () => new Error("Account credential persistence is unconfirmed. Stop and explicitly review the OS store before reopening; no automatic replay is permitted.");

function powershell(): string {
  return path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function assertWindowsPrivatePath(filename: string): void {
  if (process.platform !== "win32") return;
  const command = `$ErrorActionPreference='Stop';try{
$p=([Console]::In.ReadToEnd()|ConvertFrom-Json)
$u=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$a=Get-Acl -LiteralPath $p.path
if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $u){exit 2}
foreach($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
if($r.AccessControlType -eq 'Allow' -and $r.IdentityReference.Value -notin @($u,'S-1-5-18','S-1-5-32-544')){exit 3}}
[Console]::Out.Write('ok')
}catch{exit 2}`;
  try {
    const result = execFileSync(powershell(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
      { input: JSON.stringify({ path: filename }), encoding: "utf8", windowsHide: true, timeout: 10000,
        maxBuffer: 4096, stdio: ["pipe", "pipe", "pipe"] });
    if (result === "ok") return;
  } catch { /* Fail closed without echoing helper diagnostics. */ }
  throw new Error("Windows account secret state requires an account-owned ACL limited to this user, SYSTEM and Administrators.");
}

/** Returns the operating-system identity, never an identity supplied by public settings. */
export function accountSecretAccountId(): string {
  if (process.platform === "linux" && process.getuid) return `uid:${process.getuid()}`;
  if (process.platform === "win32") {
    try {
      const sid = execFileSync(powershell(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
        "[Console]::Out.Write([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)"],
      { encoding: "utf8", windowsHide: true, timeout: 10000, maxBuffer: 4096, stdio: ["ignore", "pipe", "pipe"] }).trim();
      if (/^S-\d+(?:-\d+)+$/.test(sid)) return `sid:${sid}`;
    } catch { /* Do not expose helper diagnostics, which may contain protected material. */ }
  }
  throw providerFailure();
}

function assertDirectory(directory: string): void {
  const stat = fs.lstatSync(directory);
  if (!path.isAbsolute(directory) || fs.realpathSync(directory) !== directory || !stat.isDirectory()
    || stat.isSymbolicLink() || process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))
    throw new Error("A canonical private account secret state directory is required.");
  assertWindowsPrivatePath(directory);
}

function readPrivate(filename: string): string {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1
    || process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))
    throw new Error("Account secret metadata must be an owned private regular file.");
  assertWindowsPrivatePath(filename);
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > maximum)
      throw new Error("Account secret state changed or exceeded its bounded budget.");
    return fs.readFileSync(fd, "utf8");
  } finally { fs.closeSync(fd); }
}

function syncDirectory(directory: string): void {
  if (process.platform === "win32") return;
  const fd = fs.openSync(directory, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function persist(filename: string, bytes: string, assertCurrent: () => void, createOnly = false): void {
  assertCurrent();
  const staging = path.join(path.dirname(filename), `.account-secret-${randomUUID()}.entry`);
  try {
    const fd = fs.openSync(staging, "wx", 0o600);
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    assertCurrent();
    if (createOnly) {
      fs.linkSync(staging, filename);
      fs.unlinkSync(staging);
    } else {
      try { readPrivate(filename); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      fs.renameSync(staging, filename);
    }
    syncDirectory(path.dirname(filename));
    assertCurrent();
    if (readPrivate(filename) !== bytes) throw uncertainFailure();
  } finally { fs.rmSync(staging, { force: true }); }
}

function rootIdentity(binding: AccountSecretBinding): string {
  const stat = fs.lstatSync(binding.root, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(binding.root) !== binding.root)
    throw new Error("Canonical account secret Root required.");
  return `${stat.dev}:${stat.ino}`;
}

function normalizedBinding(binding: AccountSecretBinding): AccountSecretBinding {
  if (!binding || Object.keys(binding).sort().join() !== "accountId,provider,root,sessionId"
    || typeof binding.root !== "string" || !path.isAbsolute(binding.root)
    || typeof binding.sessionId !== "string" || !/^[a-f0-9-]{36}$/.test(binding.sessionId)
    || typeof binding.accountId !== "string"
    || binding.provider !== "linux-secret-service" && binding.provider !== "windows-dpapi")
    throw new Error("An exact Root/session/account/provider secret review is required.");
  return { root: binding.root, sessionId: binding.sessionId, accountId: binding.accountId, provider: binding.provider };
}

function assertPlatform(binding: AccountSecretBinding): void {
  if (binding.accountId !== accountSecretAccountId()
    || binding.provider !== (process.platform === "linux" ? "linux-secret-service" : process.platform === "win32" ? "windows-dpapi" : undefined))
    throw new Error("The reviewed secret provider does not match this operating-system account.");
}

/** Reads only reviewed public metadata; this never opens a keyring or reads a credential. */
export function readReviewedAccountSecretConfiguration(directory: string): AccountSecretConfiguration | undefined {
  assertDirectory(directory);
  let value: AccountSecretConfiguration;
  try { value = JSON.parse(readPrivate(path.join(directory, configName))) as AccountSecretConfiguration; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error("Account secret review is unreadable, invalid or not private.");
  }
  if (!value || Object.keys(value).sort().join() !== "binding,reviewedAt,rootIdentity,schema"
    || value.schema !== "pkm.account-secret-provider/v1" || typeof value.rootIdentity !== "string"
    || !/^\d+:\d+$/.test(value.rootIdentity) || typeof value.reviewedAt !== "string" || !Number.isFinite(Date.parse(value.reviewedAt)))
    throw new Error("Invalid reviewed account secret configuration.");
  value.binding = normalizedBinding(value.binding);
  return value;
}

/** Explicit review entry point. Existing reviews are never replaced or silently retargeted. */
export async function createReviewedAccountSecretConfiguration(directory: string, binding: AccountSecretBinding,
  assertCurrent: () => void): Promise<AccountSecretConfiguration> {
  assertCurrent(); assertDirectory(directory);
  const selected = normalizedBinding(binding);
  assertPlatform(selected);
  if (!accountSecretProviderAvailability().prerequisiteAvailable) throw providerFailure();
  const identity = rootIdentity(selected);
  const current = readReviewedAccountSecretConfiguration(directory);
  if (current) {
    if (JSON.stringify(current.binding) !== JSON.stringify(selected) || current.rootIdentity !== identity)
      throw new Error("An existing account secret review cannot be retargeted. Revoke and review explicitly.");
    assertCurrent();
    return current;
  }
  const configuration: AccountSecretConfiguration = {
    schema: "pkm.account-secret-provider/v1", binding: selected, rootIdentity: identity, reviewedAt: new Date().toISOString(),
  };
  persist(path.join(directory, configName), JSON.stringify(configuration), () => {
    assertCurrent(); assertDirectory(directory);
    if (rootIdentity(selected) !== identity) throw new Error("Account secret Root identity changed.");
  }, true);
  return configuration;
}

/** Revoking metadata does not delete vault entries or decrypt/export any credential. */
export async function revokeReviewedAccountSecretConfiguration(directory: string, binding: AccountSecretBinding,
  assertCurrent: () => void): Promise<void> {
  assertCurrent(); assertPlatform(normalizedBinding(binding));
  const current = readReviewedAccountSecretConfiguration(directory);
  if (!current || JSON.stringify(current.binding) !== JSON.stringify(normalizedBinding(binding)))
    throw new Error("The exact existing account secret review is required for revocation.");
  if (fs.existsSync(path.join(directory, intentName))) throw uncertainFailure();
  assertCurrent();
  fs.unlinkSync(path.join(directory, configName));
  syncDirectory(directory);
  assertCurrent();
}

/**
 * Recovery requires explicit external review with all account writers stopped.
 * Acknowledging an unknown outcome only removes its fence; it never replays it.
 */
export async function acknowledgeReviewedAccountSecretUncertainty(directory: string, binding: AccountSecretBinding,
  assertQuiescentAndReviewed: () => void): Promise<void> {
  assertQuiescentAndReviewed();
  const selected = normalizedBinding(binding);
  assertPlatform(selected);
  const configuration = readReviewedAccountSecretConfiguration(directory);
  if (!configuration || JSON.stringify(configuration.binding) !== JSON.stringify(selected)
    || configuration.rootIdentity !== rootIdentity(selected))
    throw new Error("The exact account secret review is required for recovery.");
  const filename = path.join(directory, intentName);
  const bytes = readPrivate(filename);
  let intent: { schema?: string; reviewDigest?: string };
  try { intent = JSON.parse(bytes); } catch { throw new Error("Account secret persistence fence is invalid."); }
  if (!intent || intent.schema !== "pkm.account-secret-intent/v1" || intent.reviewDigest !== hash(JSON.stringify(configuration)))
    throw new Error("Account secret persistence fence has an unrelated review.");
  assertQuiescentAndReviewed();
  if (readPrivate(filename) !== bytes) throw uncertainFailure();
  fs.unlinkSync(filename);
  syncDirectory(directory);
  assertQuiescentAndReviewed();
}

function linuxHelper(): string | undefined {
  for (const filename of ["/usr/bin/secret-tool", "/bin/secret-tool"]) {
    try {
      const stat = fs.statSync(filename);
      if (stat.isFile() && stat.uid === 0 && !(stat.mode & 0o022) && (stat.mode & 0o111)) return filename;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw providerFailure(); }
  }
  return undefined;
}

/**
 * Non-mutating prerequisite inspection only. An installed helper does not qualify an
 * unlocked Secret Service session, a Windows profile, or successful persistence.
 */
export function accountSecretProviderAvailability(): {
  provider?: AccountSecretProvider; prerequisiteAvailable: boolean; qualified: false; requirement: string;
} {
  if (process.platform === "linux") return { provider: "linux-secret-service", prerequisiteAvailable: !!linuxHelper(),
    qualified: false, requirement: "OS-owned secret-tool (libsecret), a user D-Bus session and an explicitly unlocked Secret Service collection." };
  if (process.platform === "win32") return { provider: "windows-dpapi", prerequisiteAvailable: fs.existsSync(powershell()),
    qualified: false, requirement: "Windows PowerShell, .NET ProtectedData CurrentUser, the same loaded OS user profile and private state directory ACLs." };
  return { prerequisiteAvailable: false, qualified: false, requirement: "No qualified provider is implemented on this operating system." };
}

function runHelper(command: string, args: string[], input: string): Promise<{ code: number; output: string; diagnostic: boolean }> {
  return new Promise((resolve, reject) => {
    let output = "", diagnostic = false, size = 0, settled = false;
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const finish = (error?: Error, code = -1) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) reject(error); else resolve({ code, output, diagnostic });
    };
    const timer = setTimeout(() => { child.kill(); finish(providerFailure()); }, 15000);
    child.on("error", () => finish(providerFailure()));
    child.stdin.on("error", () => { diagnostic = true; });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maximum) { child.kill(); finish(providerFailure()); return; }
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      diagnostic = diagnostic || chunk.length > 0;
      size += chunk.length;
      if (size > maximum) { child.kill(); finish(providerFailure()); }
    });
    child.on("close", (code: number | null) => finish(undefined, code ?? -1));
    child.stdin.end(input);
  });
}

// The command is constant: protected material travels exclusively through private pipes.
const dpapiCommand = `$ErrorActionPreference='Stop';try{
Add-Type -AssemblyName System.Security
$p=([Console]::In.ReadToEnd()|ConvertFrom-Json)
$b=[Convert]::FromBase64String($p.value)
$e=[Convert]::FromBase64String($p.entropy)
if($p.operation -eq 'protect'){$r=[Security.Cryptography.ProtectedData]::Protect($b,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser)}
elseif($p.operation -eq 'unprotect'){$r=[Security.Cryptography.ProtectedData]::Unprotect($b,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser)}
else{exit 3}
[Console]::Out.Write([Convert]::ToBase64String($r))
}catch{exit 2}`;

/** Absence alone returns undefined; invalid review or unavailable OS protection fails closed. */
export async function openAccountSecretStorage(options: {
  directory: string; binding: AccountSecretBinding; assertCurrent(): void;
}): Promise<AccountSecretStorage | undefined> {
  const { directory, assertCurrent } = options;
  assertCurrent();
  const configuration = readReviewedAccountSecretConfiguration(directory);
  if (!configuration) return undefined;
  const selected = normalizedBinding(options.binding);
  assertPlatform(selected);
  if (JSON.stringify(configuration.binding) !== JSON.stringify(selected) || configuration.rootIdentity !== rootIdentity(selected))
    throw new Error("Account secret Root/session/account/provider review changed. No credential was read or retargeted.");
  const original = JSON.stringify(configuration), binding = Object.freeze({ ...selected });
  const scope = hash(JSON.stringify([binding, configuration.rootIdentity]));
  const helper = selected.provider === "linux-secret-service" ? linuxHelper() : powershell();
  if (!helper || selected.provider === "windows-dpapi" && !fs.existsSync(helper)) throw providerFailure();
  let uncertain = fs.existsSync(path.join(directory, intentName)), ownedIntent: string | undefined, queue = Promise.resolve();
  const guard = () => {
    assertCurrent(); assertDirectory(directory);
    if (JSON.stringify(readReviewedAccountSecretConfiguration(directory)) !== original
      || rootIdentity(selected) !== configuration.rootIdentity) throw new Error("Account secret review changed; no operation was retargeted.");
    if (fs.existsSync(path.join(directory, intentName))
      && readPrivate(path.join(directory, intentName)) !== ownedIntent) uncertain = true;
    if (uncertain) throw uncertainFailure();
  };
  const attributes = (key: string) => ["application", "pkm-account-secrets-v1", "binding", scope, "slot", hash(key)];
  const filename = (key: string) => path.join(directory, `account-secret-${scope}-${hash(key)}.dpapi`);
  const entropy = Buffer.from(hash(JSON.stringify([scope, "pkm-account-dpapi-v1"])), "hex").toString("base64");
  const dpapi = async (operation: "protect" | "unprotect", value: string) => {
    const result = await runHelper(helper, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", dpapiCommand],
      JSON.stringify({ operation, value, entropy }));
    guard();
    if (result.code !== 0 || result.diagnostic || !/^[A-Za-z0-9+/]+={0,2}$/.test(result.output)) throw providerFailure();
    return result.output;
  };
  const envelope = (key: string, value: string) => Buffer.from(JSON.stringify({ scope, key, value }), "utf8").toString("base64");
  const read = async (key: string): Promise<string | undefined> => {
    guard();
    let encoded: string;
    if (selected.provider === "linux-secret-service") {
      const result = await runHelper(helper, ["lookup", ...attributes(key)], "");
      guard();
      if (result.code === 1 && !result.diagnostic && !result.output) return undefined;
      if (result.code !== 0 || result.diagnostic) throw providerFailure();
      encoded = result.output.trimEnd();
    } else {
      let ciphertext: string;
      try { ciphertext = readPrivate(filename(key)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
      encoded = Buffer.from(await dpapi("unprotect", ciphertext), "base64").toString("utf8");
    }
    try {
      const value = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
      if (value.scope !== scope || value.key !== key || typeof value.value !== "string"
        || Buffer.byteLength(value.value) > 65536) throw providerFailure();
      return value.value;
    } catch { throw providerFailure(); }
  };
  const execute = <T>(key: string, action: () => Promise<T>): Promise<T> => {
    const operation = queue.then(() => {
      guard();
      if (typeof key !== "string" || !accountApplicationSecretKey(key)) throw new Error("Unsupported account credential key.");
      return action();
    });
    queue = operation.then(() => undefined, () => undefined);
    return operation;
  };
  const mutation = (key: string, value: string | undefined) => execute(key, async () => {
    if (value !== undefined && (typeof value !== "string" || Buffer.byteLength(value) > 65536))
      throw new Error("Account credential exceeds its bounded budget.");
    try {
      ownedIntent = JSON.stringify({
        schema: "pkm.account-secret-intent/v1", reviewDigest: hash(original), requestId: randomUUID(),
        operation: value === undefined ? "delete" : "store", at: new Date().toISOString(),
      });
      persist(path.join(directory, intentName), ownedIntent, guard, true);
      if (selected.provider === "linux-secret-service") {
        const result = await runHelper(helper, value === undefined ? ["clear", ...attributes(key)]
          : ["store", "--label=PKM account credential", ...attributes(key)], value === undefined ? "" : `${envelope(key, value)}\n`);
        guard();
        if (result.diagnostic || result.code !== 0 && !(value === undefined && result.code === 1 && !result.output)) throw providerFailure();
      } else if (value === undefined) {
        try { readPrivate(filename(key)); fs.unlinkSync(filename(key)); syncDirectory(directory); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      } else {
        const encrypted = await dpapi("protect", Buffer.from(envelope(key, value), "utf8").toString("base64"));
        persist(filename(key), encrypted, guard);
      }
      guard();
      if (await read(key) !== value) throw uncertainFailure();
      guard();
      fs.unlinkSync(path.join(directory, intentName));
      syncDirectory(directory);
      guard();
      ownedIntent = undefined;
    } catch {
      uncertain = true;
      if (ownedIntent && !fs.existsSync(path.join(directory, intentName))) {
        try { persist(path.join(directory, intentName), ownedIntent, () => assertDirectory(directory), true); }
        catch { /* The unconfirmed result remains fenced in memory even if storage itself failed. */ }
      }
      throw uncertainFailure();
    }
  });
  guard();
  return { binding, get: key => execute(key, () => read(key)), store: (key, value) => {
    if (typeof value !== "string") return Promise.reject(new Error("An account credential value must be a string."));
    return mutation(key, value);
  },
    delete: key => mutation(key, undefined),
    status: () => ({ provider: selected.provider, phase: uncertain ? "uncertain" : "ready", automaticReplay: false }) };
}

/**
 * Explicit reviewed import/export, memory only. Refuses observed occupied destinations,
 * never deletes the source, returns values, or retries a partially completed transfer.
 * The caller must quiesce external writers: SecretStorage does not provide compare-and-set.
 */
export async function transferReviewedAccountSecrets(options: {
  account: AccountSecretStorage; external: Secrets; binding: AccountSecretBinding;
  direction: "import-from-secret-storage" | "export-to-secret-storage"; keys: readonly string[];
  assertCurrent(): void;
}): Promise<{ transferred: number; automaticReplay: false }> {
  const { account, external, keys, assertCurrent } = options;
  const expected = JSON.stringify(normalizedBinding(options.binding));
  const guard = () => {
    assertCurrent();
    if (JSON.stringify(account.binding) !== expected || account.status().phase !== "ready")
      throw new Error("The exact ready account secret provider review is required for transfer.");
  };
  guard();
  if (!["import-from-secret-storage", "export-to-secret-storage"].includes(options.direction)
    || !Array.isArray(keys) || keys.length > 129 || new Set(keys).size !== keys.length
    || keys.some(key => typeof key !== "string" || !accountApplicationSecretKey(key)))
    throw new Error("Review the exact supported credential keys and transfer direction.");
  const [source, destination] = options.direction === "import-from-secret-storage" ? [external, account] : [account, external];
  const values = new Map<string, string>();
  const transferRead = async (storage: Secrets, key: string) => {
    try { return await storage.get(key); }
    catch { throw new Error("Credential transfer read is unconfirmed. Stop and review; no automatic replay is permitted."); }
  };
  try {
    for (const key of keys) {
      guard();
      if (await transferRead(destination, key) !== undefined) throw new Error("A credential destination is occupied; no existing secret was overwritten.");
      guard();
      const value = await transferRead(source, key);
      guard();
      if (value !== undefined) {
        if (typeof value !== "string" || Buffer.byteLength(value) > 65536) throw new Error("Credential transfer exceeds its bounded budget.");
        values.set(key, value);
      }
    }
    for (const [key, value] of values) {
      guard();
      if (await transferRead(destination, key) !== undefined) throw new Error("A credential destination changed; transfer stopped without overwrite or replay.");
      guard();
      try {
        await destination.store(key, value);
        guard();
        if (await destination.get(key) !== value) throw uncertainFailure();
        guard();
      } catch { throw uncertainFailure(); }
    }
    return { transferred: values.size, automaticReplay: false };
  } finally { values.clear(); }
}
