import * as vscode from "vscode";
import { applicationEnabled } from "../runtime/application-policy";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { createHash } from "crypto";
import { exec, execFile, execFileSync, execSync } from "child_process";
import { getStorePath } from "../knowledge/filestore";
import { condaEnvs, pyenvAdd, pyenvCreate, pyenvDelete, pyenvList, pyenvUpdate } from "../servers/pyenvs";
import { managedEnvironmentsRoot } from "../runtime/environment-paths";
import { isAbsoluteForPlatform, isForeignAbsolutePath } from "../knowledge/store-path";
import { compareVersionOrder } from "../runtime/version-order";
import { generateManagedMcpFiles, generateManagedChatMcpFile } from "./mcp-generation-files";
import { UNIFIED_MCP_VERSION, KNOWLEDGE_MCP_VERSION, CHAT_MCP_VERSION,
  RECIPE_MCP_VERSION, AGENT_SESSION_MCP_VERSION } from "./mcp-generation-versions";
import { mcpStdioCommand } from "./mcp-stdio-command";
import { managedMcpAttributionEnv } from "./mcp-attribution";
import { hasNewerMcpRuntime } from "./mcp-version-policy";
import { withCrossProcessLock } from "../runtime/cross-process-lock";
import { bundledMcpBuildIdentity, managedMcpLauncher, managedMcpLifecycleStatus, publishManagedMcpGeneration, readManagedMcpManifest, stageManagedMcpGeneration, withManagedMcpGenerationLock } from "./mcp-lifecycle";
import { withLegacyLinuxRootWriterAsync } from "../runtime/linux-root-writer-fence";
export { handshakeManagedMcpConnection, readManagedMcpManifest, verifyManagedMcpHandshake, waitForManagedMcpDrain } from "./mcp-lifecycle";

export async function trashKnowledgeFileViaMcp(
  extensionRoot: string, storeRoot: string, area: string, relative: string, expectedSha256: string,
): Promise<void> {
  const script = `
import asyncio, json, sys
from fastmcp import Client
from fastmcp.client.transports import StdioTransport
async def main():
    helper, root, node, extension, area, relative, digest = sys.argv[1:]
    transport = StdioTransport(command=sys.executable, args=[helper, "--root", root, "--node", node, "--extension-root", extension])
    async with Client(transport, timeout=60) as client:
        result = await client.call_tool("knowledge_file_trash", {"area": area, "path": relative, "expected_sha256": digest})
        value = result.structured_content or json.loads(result.content[0].text)
        if value.get("ok") is not True or not value.get("trash"):
            raise RuntimeError("MCP did not confirm the file was moved to Trash.")
        print(json.dumps(value))
asyncio.run(main())
`;
  await new Promise<void>((resolve, reject) => {
    execFile(resolveMcpPython(), ["-c", script, path.join(extensionRoot, "resources", "knowledge_mutations.py"),
      storeRoot, process.execPath, extensionRoot, area, relative, expectedSha256],
    { timeout: 90_000, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" } },
    (error, stdout, stderr) => {
      if (error) { reject(new Error(`MCP Trash failed: ${stderr.trim() || error.message}`)); return; }
      try {
        const result: unknown = JSON.parse(stdout);
        if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true || !("trash" in result) || !result.trash) {
          throw new Error("MCP did not confirm the Trash result.");
        }
        resolve();
      } catch (failure) { reject(failure); }
    });
  });
}

// ── MCP server scaffold ────────────────────────────────────────────────────
export { UNIFIED_MCP_VERSION } from "./mcp-generation-versions";
const PROMPT_MANAGER_WHEEL = "uone_prompt_manager-0.1.0-py3-none-any.whl";
const PROMPT_MANAGER_WHEEL_SHA256 = "eb9fd76058134f9ab9711d8e7604c75f761db5762d93e67f65740dc07fdc1518";
const RETRIEVAL_ENGINE_WHEEL = "adaptive_skill_retrieval-0.3.0.dev2026100504-py3-none-any.whl";
const RETRIEVAL_ENGINE_WHEEL_SHA256 = "332e434272a3cc88410eb50c7e4bfc3e3f69c5bf1e13f7f9a799087c37124f89";

interface McpServerStatus {
  installed: boolean;
  serverPath: string;
  expectedVersion: string;
  installedVersion: string;
  current: boolean;
  knowledgeVersion: string;
  chatVersion: string;
  installedKnowledgeVersion: string;
  installedChatVersion: string;
  recipeVersion: string;
  installedRecipeVersion: string;
  agentSessionVersion: string;
  installedAgentSessionVersion: string;
  newerThanExpected: boolean;
  lifecycle?: ReturnType<typeof managedMcpLifecycleStatus>;
}

function readMcpVersion(serverPath: string): string {
  if (!fs.existsSync(serverPath)) return "";
  try { return /^SERVER_VERSION\s*=\s*["']([^"']+)["']/m.exec(fs.readFileSync(serverPath, "utf-8"))?.[1] || "legacy"; }
  catch { return "unknown"; }
}

function readMcpComponentVersion(serverPath: string, constant: string): string {
  if (!fs.existsSync(serverPath)) return "";
  try {
    const source = fs.readFileSync(serverPath, "utf-8");
    return new RegExp(`^${constant}\\s*=\\s*["']([^"']+)["']`, "m").exec(source)?.[1] || "legacy";
  } catch { return "unknown"; }
}

interface McpPythonStatus { path: string; version: string; valid: boolean; source: string; error: string; }
interface McpPythonCandidate { path: string; version: string; source: string; label: string; }
interface McpRuntimeStatus { path: string; python: string; exists: boolean; healthy: boolean; version: string; error: string; registered: boolean; }
export interface McpProcessStatus { running: boolean; pid: string; checkedAt: number; available: boolean; detail: string; }
export const MCP_FEATURE_DOMAINS = ["knowledge", "automation", "skillRouter"] as const;
export type McpFeatureDomain = typeof MCP_FEATURE_DOMAINS[number];

export function configuredMcpFeatureDomains(): McpFeatureDomain[] {
  const configured = vscode.workspace.getConfiguration("personalKnowledge").get<string[]>("mcpEnabledFeatureDomains");
  const enabled = new Set(Array.isArray(configured) ? configured : MCP_FEATURE_DOMAINS);
  return MCP_FEATURE_DOMAINS.filter(domain => enabled.has(domain)
    && (domain !== "automation" || applicationEnabled("automation"))
    && (domain !== "skillRouter" || applicationEnabled("skill-router")));
}

export function writeMcpFeatureDomainConfig(domains = configuredMcpFeatureDomains(), directory = managedMcpServerDirectory()): string {
  const destination = path.join(directory, "feature-domains.json");
  fs.mkdirSync(directory, { recursive: true });
  const temporary = `${destination}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ schema: 1, enabled: domains }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.renameSync(temporary, destination);
  return destination;
}

export function writeActionWorkspaceConfig(): void {
  const store = getStorePath();
  if (!store) return;
  const roots = vscode.workspace.getConfiguration("personalKnowledge").get<Record<string, string>>("actions.workspaceRoots", {});
  const toolchains = vscode.workspace.getConfiguration("personalKnowledge").get<Record<string, Record<string, string>>>("actions.toolchains", {});
  const directory = path.join(store, ".pkm", "state", "actions");
  const destination = path.join(directory, "settings.json");
  const current = fs.existsSync(destination) ? JSON.parse(fs.readFileSync(destination, "utf8")) : { workspace_roots: {} };
  fs.mkdirSync(directory, { recursive: true });
  const temporary = `${destination}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ ...current, workspace_roots: { ...current.workspace_roots, ...roots }, toolchains }, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(temporary, destination);
}

export function managedMcpServerDirectory(): string {
  const configured = vscode.workspace.getConfiguration("personalKnowledge").get<string>("mcpServerPath", "").trim();
  const normalized = configured && isAbsoluteForPlatform(configured) && !isForeignAbsolutePath(configured) ? path.normalize(configured) : "";
  const extensionRoot = path.resolve(require("path").resolve(__dirname, ".."), "..");
  const insideInstalledExtension = normalized === extensionRoot || normalized.startsWith(extensionRoot + path.sep);
  return normalized && !insideInstalledExtension ? normalized : path.join(getStorePath(), "mcp-server");
}

export function managedMcpRuntimePath(): string {
  const configured = vscode.workspace.getConfiguration("personalKnowledge").get<string>("mcpRuntimePath", "").trim();
  return configured && isAbsoluteForPlatform(configured) && !isForeignAbsolutePath(configured)
    ? path.normalize(configured)
    : path.join(managedEnvironmentsRoot(), "pkm-mcp");
}

export function mcpProcessStatus(includeRuntimeUsers = false): McpProcessStatus {
  const serverPath = path.join(managedMcpServerDirectory(), "server.py");
  if (process.platform === "win32") {
    return {
      running: false,
      pid: "",
      checkedAt: Date.now(),
      available: false,
      detail: "Passive MCP process inspection is disabled on Windows to avoid opening a PowerShell console.",
    };
  }
  try {
    const output = execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8", timeout: 3000, windowsHide: true });
    const normalizedPath = serverPath.replace(/\\/g, "/").toLowerCase();
    const lines = output.split(/\r?\n/);
    const generationPrefix = path.join(managedMcpServerDirectory(), "generations").replace(/\\/g, "/").toLowerCase() + "/";
    const runtimePython = mcpRuntimePythonPath().replace(/\\/g, "/").toLowerCase();
    const match = lines.find(line => {
      const command = String(line).replace(/\\/g, "/").toLowerCase();
      return command.includes(normalizedPath) || (command.includes(generationPrefix) && command.includes("/server.py"))
        || (includeRuntimeUsers && command.includes(runtimePython));
    });
    const pid = match ? /^\s*(\d+)/.exec(String(match))?.[1] || "" : "";
    return { running: !!match, pid, checkedAt: Date.now(), available: true, detail: match ? "Generated server process detected." : "No generated server process detected." };
  } catch (error: any) {
    return { running: false, pid: "", checkedAt: Date.now(), available: false, detail: `Process detection unavailable: ${error?.message || String(error)}` };
  }
}

function mcpRuntimePath(): string { return managedMcpRuntimePath(); }
function mcpRuntimeBaseMarker(): string { return path.join(mcpRuntimePath(), ".pkm-base-python.json"); }
function mcpRuntimePythonPath(): string {
  return process.platform === "win32" ? path.join(mcpRuntimePath(), "Scripts", "python.exe") : path.join(mcpRuntimePath(), "bin", "python");
}

// Python probes are child processes: ~15 ms on a warm Linux host but seconds on a cold Windows host (Defender scans every
// .pyd/.pyc on first import). Startup used to run them synchronously several times on the Extension Host thread, which
// froze PKM (health pings unanswered, Chat rename/copy waiting). Results are cached by executable identity, and the
// startup paths warm the cache with the async variants first so the synchronous callers only read the cache.
const PYTHON_PROBE_OK_TTL_MS = 5 * 60_000, PYTHON_PROBE_ERROR_TTL_MS = 15_000, RUNTIME_PROBE_TTL_MS = 60_000;
const pythonProbes = new Map<string, { at: number; value: { path: string; version: string; error: string } }>();
let runtimeProbe: { at: number; key: string; value: McpRuntimeStatus } | undefined;
let runtimeProbeInFlight: Promise<McpRuntimeStatus> | undefined;
let pathPythonProbe: { at: number; value: string[] } | undefined;
export function invalidateMcpPythonProbes(): void { pythonProbes.clear(); runtimeProbe = undefined; pathPythonProbe = undefined; }
function executableIdentity(file: string): string {
  try { const stat = fs.statSync(file); return `${file}\0${stat.size}\0${stat.mtimeMs}`; } catch { return `${file}\0missing`; }
}
function cachedProbe(key: string): { path: string; version: string; error: string } | undefined {
  const hit = pythonProbes.get(key);
  return hit && Date.now() - hit.at < (hit.value.error ? PYTHON_PROBE_ERROR_TTL_MS : PYTHON_PROBE_OK_TTL_MS) ? hit.value : undefined;
}
function pythonVersionResult(executable: string, version: string): { path: string; version: string; error: string } {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(version);
  if (!match || Number(match[1]) < 3 || (Number(match[1]) === 3 && Number(match[2]) < 10)) {
    return { path: executable, version, error: `Python 3.10+ is required (found ${version || "unknown"}).` };
  }
  return { path: executable, version, error: "" };
}
function precheckPython(candidate: string): { value: string; result?: { path: string; version: string; error: string } } {
  const value = String(candidate || "").trim();
  if (!value || !path.isAbsolute(value)) return { value, result: { path: value, version: "", error: "Enter an absolute Python executable path." } };
  if (!fs.existsSync(value) || fs.statSync(value).isDirectory()) return { value, result: { path: value, version: "", error: "Python executable was not found." } };
  return { value };
}

export function validateMcpPython(candidate: string): { path: string; version: string; error: string } {
  const { value, result } = precheckPython(candidate);
  if (result) return result;
  const executable = path.normalize(value), key = executableIdentity(executable);
  const cached = cachedProbe(key);
  if (cached) return cached;
  let validated: { path: string; version: string; error: string };
  try {
    const version = execFileSync(executable, ["-c", "import platform;print(platform.python_version())"], {
      encoding: "utf-8", timeout: 8000, stdio: ["ignore", "pipe", "pipe"], windowsHide: process.platform === "win32",
    }).trim();
    validated = pythonVersionResult(executable, version);
  } catch (error: any) {
    validated = { path: value, version: "", error: `Could not run Python: ${error?.message || String(error)}` };
  }
  pythonProbes.set(key, { at: Date.now(), value: validated });
  return validated;
}

export async function validateMcpPythonAsync(candidate: string): Promise<{ path: string; version: string; error: string }> {
  const { value, result } = precheckPython(candidate);
  if (result) return result;
  const executable = path.normalize(value), key = executableIdentity(executable);
  const cached = cachedProbe(key);
  if (cached) return cached;
  const validated = await new Promise<{ path: string; version: string; error: string }>(resolve => execFile(executable, ["-c", "import platform;print(platform.python_version())"],
    { encoding: "utf-8", timeout: 8000, windowsHide: process.platform === "win32" },
    (error, stdout) => resolve(error ? { path: value, version: "", error: `Could not run Python: ${error.message}` } : pythonVersionResult(executable, String(stdout).trim()))));
  pythonProbes.set(key, { at: Date.now(), value: validated });
  return validated;
}

function pathPythonCommand(): string { return process.platform === "win32" ? "where python" : "command -v python3 || command -v python"; }
function pathPythonCandidates(): string[] {
  if (pathPythonProbe && Date.now() - pathPythonProbe.at < PYTHON_PROBE_OK_TTL_MS) return pathPythonProbe.value;
  let value: string[] = [];
  try { value = execSync(pathPythonCommand(), { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], windowsHide: process.platform === "win32" }).split(/\r?\n/); }
  catch { /* no executable on PATH */ }
  pathPythonProbe = { at: Date.now(), value };
  return value;
}
async function pathPythonCandidatesAsync(): Promise<string[]> {
  if (pathPythonProbe && Date.now() - pathPythonProbe.at < PYTHON_PROBE_OK_TTL_MS) return pathPythonProbe.value;
  const value = await new Promise<string[]>(resolve => exec(pathPythonCommand(), { encoding: "utf-8", windowsHide: process.platform === "win32", timeout: 10_000 },
    (error, stdout) => resolve(error && !stdout ? [] : String(stdout).split(/\r?\n/))));
  pathPythonProbe = { at: Date.now(), value };
  return value;
}
function detectionCandidates(pathCandidates: string[]): string[] {
  const prefixes = [process.env.CONDA_PREFIX, process.env.VIRTUAL_ENV].filter(Boolean).map(String);
  const candidates: string[] = [];
  for (const prefix of prefixes) {
    if (process.platform === "win32") candidates.push(path.join(prefix, "python.exe"), path.join(prefix, "Scripts", "python.exe"));
    else candidates.push(path.join(prefix, "bin", "python"), path.join(prefix, "bin", "python3"));
  }
  candidates.push(...pathCandidates);
  return [...new Set(candidates.map(value => value.trim()).filter(Boolean))];
}

/** Non-blocking warm-up of every probe startup needs; later synchronous callers then read cached results. */
export async function warmMcpPythonProbes(): Promise<void> {
  const configured = vscode.workspace.getConfiguration("personalKnowledge").get<string>("mcpPythonPath", "").trim();
  if (configured) await validateMcpPythonAsync(configured);
  else for (const candidate of detectionCandidates(await pathPythonCandidatesAsync())) if (!(await validateMcpPythonAsync(candidate)).error) break;
  await mcpRuntimeStatusAsync();
}

export function detectMcpPython(ignoreConfigured = false): McpPythonStatus {
  const configured = vscode.workspace.getConfiguration("personalKnowledge").get<string>("mcpPythonPath", "").trim();
  if (configured && !ignoreConfigured) {
    const result = validateMcpPython(configured);
    return { ...result, valid: !result.error, source: "configured" };
  }
  for (const candidate of detectionCandidates(pathPythonCandidates())) {
    const result = validateMcpPython(candidate);
    if (!result.error) return { ...result, valid: true, source: "detected" };
  }
  return { path: configured, version: "", valid: false, source: configured ? "configured" : "none", error: configured ? validateMcpPython(configured).error : "Python 3.10+ was not found on this machine." };
}

async function listMcpPythonCandidates(): Promise<McpPythonCandidate[]> {
  const raw: { path: string; source: string; label: string }[] = [];
  const add = (candidate: unknown, source: string, label: string) => {
    const value = String(candidate || "").trim();
    if (value) raw.push({ path: value, source, label });
  };
  const configured = vscode.workspace.getConfiguration("personalKnowledge").get<string>("mcpPythonPath", "").trim();
  add(configured, "configured", "Current MCP selection");
  for (const env of pyenvList()) add(env.python, "pkm-env", `PKM Env · ${env.name}`);
  for (const [variable, label] of [["CONDA_PREFIX", "Active conda"], ["VIRTUAL_ENV", "Active virtualenv"]] as const) {
    const prefix = process.env[variable];
    if (!prefix) continue;
    if (process.platform === "win32") { add(path.join(prefix, "python.exe"), "active-env", label); add(path.join(prefix, "Scripts", "python.exe"), "active-env", label); }
    else add(path.join(prefix, "bin", "python"), "active-env", label);
  }
  for (const env of await condaEnvs()) add(env.python, "conda", `Conda · ${env.name}`);
  const pythonConfig = vscode.workspace.getConfiguration("python");
  for (const key of ["defaultInterpreterPath", "interpreterPath"]) {
    let value = pythonConfig.get<string>(key, "").trim();
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (workspace) value = value.replace(/\$\{workspaceFolder\}/g, workspace);
    add(value, "vscode-python", `VS Code Python · ${key}`);
  }
  try {
    if (process.platform === "win32") {
      for (const command of ["where python", "where python3"]) {
        try { execSync(command, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).split(/\r?\n/).forEach(value => add(value, "path", "PATH")); } catch { /* absent */ }
      }
      try {
        execSync("py -0p", { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).split(/\r?\n/).forEach(line => {
          const match = /([A-Za-z]:\\[^*]+python\.exe)\s*$/i.exec(line.trim()); if (match) add(match[1], "py-launcher", "Python Launcher");
        });
      } catch { /* py launcher absent */ }
    } else {
      const names = ["python3", "python", "python3.14", "python3.13", "python3.12", "python3.11", "python3.10"];
      execSync(`which -a ${names.join(" ")} 2>/dev/null || true`, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true })
        .split(/\r?\n/).forEach(value => add(value, "path", "PATH"));
    }
  } catch { /* no PATH candidates */ }
  const seen = new Set<string>(), candidates: McpPythonCandidate[] = [];
  for (const candidate of raw) {
    const validated = validateMcpPython(candidate.path);
    if (validated.error || seen.has(validated.path)) continue;
    seen.add(validated.path);
    candidates.push({ path: validated.path, version: validated.version, source: candidate.source, label: candidate.label });
  }
  const versionParts = (version: string) => version.split(".").map(Number);
  candidates.sort((left, right) => {
    if (left.path === configured) return -1;
    if (right.path === configured) return 1;
    const a = versionParts(left.version), b = versionParts(right.version);
    return (b[0] - a[0]) || (b[1] - a[1]) || ((b[2] || 0) - (a[2] || 0)) || left.label.localeCompare(right.label);
  });
  return candidates;
}

let mcpPythonScanGeneration = 0;
export function cancelMcpPythonScan(): void { mcpPythonScanGeneration++; }
export async function streamMcpPythonCandidates(respond: (message: object) => void): Promise<void> {
  const generation = ++mcpPythonScanGeneration;
  const seen = new Set<string>(); let count = 0;
  const emit = (candidatePath: unknown, source: string, label: string) => {
    if (generation !== mcpPythonScanGeneration) return;
    const result = validateMcpPython(String(candidatePath || "").trim());
    if (result.error || seen.has(result.path)) return;
    seen.add(result.path); count++;
    respond({ command: "mcpPythonCandidate", data: { candidate: { path: result.path, version: result.version, source, label }, count } });
  };
  respond({ command: "mcpPythonScanStarted", data: { text: "Scanning configured Python, PKM Envs, PATH, conda, and miniconda…" } });
  const configured = vscode.workspace.getConfiguration("personalKnowledge").get<string>("mcpPythonPath", "").trim();
  emit(configured, "configured", "Current MCP selection");
  for (const env of pyenvList()) emit(env.python, "pkm-env", `PKM Env · ${env.name}`);
  for (const [variable, label] of [["CONDA_PREFIX", "Active conda"], ["VIRTUAL_ENV", "Active virtualenv"]] as const) {
    const prefix = process.env[variable]; if (!prefix) continue;
    emit(process.platform === "win32" ? path.join(prefix, "python.exe") : path.join(prefix, "bin", "python"), "active-env", label);
  }
  const pythonConfig = vscode.workspace.getConfiguration("python");
  for (const key of ["defaultInterpreterPath", "interpreterPath"]) {
    let value = pythonConfig.get<string>(key, "").trim(); const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (workspace) value = value.replace(/\$\{workspaceFolder\}/g, workspace);
    emit(value, "vscode-python", `VS Code Python · ${key}`);
  }
  try {
    const command = process.platform === "win32" ? "where python" : "which -a python3 python python3.14 python3.13 python3.12 python3.11 python3.10 2>/dev/null || true";
    execSync(command, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], windowsHide: process.platform === "win32" }).split(/\r?\n/).forEach(value => emit(value, "path", "PATH"));
  } catch { /* no PATH Python */ }
  if (generation !== mcpPythonScanGeneration) return;
  respond({ command: "mcpPythonScanProgress", data: { text: `Scanning conda/miniconda installations… ${count} found`, count } });
  const condaRoots = new Set<string>();
  for (const root of [process.env.CONDA_PREFIX, process.env.CONDA_EXE ? path.dirname(path.dirname(process.env.CONDA_EXE)) : "", path.join(os.homedir(), "miniconda3"), path.join(os.homedir(), "anaconda3")].filter(Boolean).map(String)) condaRoots.add(root);
  try {
    const raw = await new Promise<string>((resolve) => execFile("conda", ["env", "list", "--json"], { timeout: 20000, maxBuffer: 1 << 20, windowsHide: process.platform === "win32" }, (_error, stdout) => resolve(String(stdout || ""))));
    const parsed = JSON.parse(raw || "{}");
    for (const prefix of parsed.envs || []) {
      const base = String(prefix); if (!/[\\/]envs[\\/]/.test(base)) condaRoots.add(base);
      emit(process.platform === "win32" ? path.join(base, "python.exe") : path.join(base, "bin", "python"), "conda", /[\\/]envs[\\/]/.test(base) ? `Conda Env · ${path.basename(base)}` : `Conda Base · ${path.basename(base)}`);
      respond({ command: "mcpPythonScanProgress", data: { text: `Scanning conda/miniconda installations… ${count} found`, count } });
    }
  } catch { /* invalid/no conda JSON */ }
  for (const root of condaRoots) emit(process.platform === "win32" ? path.join(root, "python.exe") : path.join(root, "bin", "python"), "conda-base", `Conda/Miniconda Base · ${path.basename(root)}`);
  if (generation !== mcpPythonScanGeneration) return;
  respond({ command: "mcpPythonScanComplete", data: { count, text: count ? `Scan complete · ${count} usable Python 3.10+ runtime(s)` : "Scan complete · no usable Python 3.10+ runtimes found" } });
}

export function resolveMcpPython(): string {
  const runtimePython = validateMcpPython(mcpRuntimePythonPath());
  if (!runtimePython.error) return runtimePython.path;
  throw new Error("Managed PKM MCP runtime is missing or broken. Create or Repair it in the Config tab.");
}

export function mcpServerDefinitionData(attributeNativeProvider = false): { label: string; command: string; args: string[]; env?: Record<string, string>; cwd: string; version: string } {
  const cwd = managedMcpServerDirectory();
  const python = mcpRuntimePythonPath();
  if (!fs.existsSync(python) || !fs.existsSync(path.join(cwd, "server.py"))) {
    throw new Error("Managed PKM MCP runtime or generated server is missing. Finish setup in Config.");
  }
  // Discovery must not synchronously spawn Python; runtime health is checked on explicit startup.
  const launch = mcpStdioCommand(python, [path.join(cwd, "server.py")]);
  launch.env = { ...launch.env, PKM_NODE_EXECUTABLE: process.execPath };
  return {
    label: "pkm",
    command: launch.command,
    args: launch.args,
    // Persisted account/profile registrations must not pin the configuring window's identity.
    env: attributeNativeProvider ? managedMcpAttributionEnv(launch.env) : launch.env,
    cwd,
    version: UNIFIED_MCP_VERSION,
  };
}

function runtimeImportProbe(): string {
  const core = "import fastmcp, prompt_manager, websockets, cryptography";
  return require("../runtime/application-policy").applicationInstalled("retrieval")
    ? core + "; from adaptive_skill_retrieval import ContentType, RetrievalEngine, SkillDocument, academic_bm25_benchmark_route, exact_match_route"
    : core;
}
function runtimeProbeKey(): string {
  return `${executableIdentity(mcpRuntimePythonPath())}\0${executableIdentity(mcpRuntimeBaseMarker())}\0${pyenvList().some(env => env.path && path.resolve(env.path) === path.resolve(mcpRuntimePath()))}`;
}
function runtimeStatusFrom(validation: { path: string; version: string; error: string }, importError: string | undefined): McpRuntimeStatus {
  const runtimePath = mcpRuntimePath(), python = mcpRuntimePythonPath();
  const exists = fs.existsSync(runtimePath);
  const registered = pyenvList().some(env => env.path && path.resolve(env.path) === path.resolve(runtimePath));
  if (validation.error) return { path: runtimePath, python, exists, healthy: false, version: validation.version, error: exists ? validation.error : "Managed MCP runtime has not been created.", registered };
  if (importError !== undefined) return { path: runtimePath, python: validation.path, exists: true, healthy: false, version: validation.version, error: `MCP dependencies are missing or broken: ${importError}`, registered };
  return { path: runtimePath, python: validation.path, exists: true, healthy: true, version: validation.version, error: "", registered };
}
function cachedRuntimeStatus(key: string): McpRuntimeStatus | undefined {
  return runtimeProbe && runtimeProbe.key === key && Date.now() - runtimeProbe.at < RUNTIME_PROBE_TTL_MS ? runtimeProbe.value : undefined;
}

export function mcpRuntimeStatus(): McpRuntimeStatus {
  const key = runtimeProbeKey();
  const cached = cachedRuntimeStatus(key);
  if (cached) return cached;
  if (runtimeProbe?.key === key) {
    void mcpRuntimeStatusAsync().catch(() => undefined);
    return runtimeProbe.value;
  }
  const validation = validateMcpPython(mcpRuntimePythonPath());
  let importError: string | undefined;
  if (!validation.error) {
    try { execFileSync(validation.path, ["-c", runtimeImportProbe()], { timeout: 10000, stdio: ["ignore", "pipe", "pipe"], windowsHide: process.platform === "win32" }); }
    catch (error: any) { importError = error?.message || String(error); }
  }
  const value = runtimeStatusFrom(validation, importError);
  runtimeProbe = { at: Date.now(), key, value };
  return value;
}

export function mcpRuntimeStatusAsync(): Promise<McpRuntimeStatus> {
  const key = runtimeProbeKey();
  const cached = cachedRuntimeStatus(key);
  if (cached) return Promise.resolve(cached);
  return runtimeProbeInFlight ||= (async () => {
    const validation = await validateMcpPythonAsync(mcpRuntimePythonPath());
    const importError = validation.error ? undefined : await new Promise<string | undefined>(resolve => execFile(validation.path, ["-c", runtimeImportProbe()],
      { timeout: 30_000, windowsHide: process.platform === "win32" }, error => resolve(error ? error.message : undefined)));
    const value = runtimeStatusFrom(validation, importError);
    runtimeProbe = { at: Date.now(), key, value };
    return value;
  })().finally(() => { runtimeProbeInFlight = undefined; });
}

export interface McpRuntimeProgress {
  phase: string;
  text: string;
  startedAt: number;
  updatedAt: number;
  output?: string;
}
export type McpRuntimeProgressObserver = (progress: McpRuntimeProgress) => void;

// Progress is advisory: a broken observer must never change maintenance or pip outcomes.
function mcpProgressReporter(onProgress?: McpRuntimeProgressObserver): (phase: string, text: string, output?: string) => void {
  const startedAt = Date.now();
  return (phase, text, output) => {
    try { onProgress?.({ phase, text, startedAt, updatedAt: Date.now(), ...(output ? { output } : {}) }); }
    catch (error) { console.warn("[PKM MCP] Runtime progress observer failed:", mcpProgressOutput(error instanceof Error ? error.message : String(error))); }
  };
}

function mcpProgressOutput(value: string): string {
  return value.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/(https?:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi, "$1[redacted]@")
    .replace(/([?&](?:token|key|password|secret|signature)=)[^\s&]+/gi, "$1[redacted]")
    .replace(/((?:token|password|secret|api[_-]?key)\s*[:=]\s*)\S+/gi, "$1[redacted]")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").slice(-2048);
}

// Keep the original bounded execFile child and callback error detail; stream only a bounded tail.
function mcpPipInstall(python: string, args: string[], onOutput: (output: string) => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let latest = "", lastSent = 0, dirty = false, timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (!latest || !dirty) return;
      dirty = false;
      lastSent = Date.now();
      try { onOutput(mcpProgressOutput(latest)); }
      catch (error) { console.warn("[PKM MCP] Dependency progress observer failed:", mcpProgressOutput(error instanceof Error ? error.message : String(error))); }
    };
    const receive = (chunk: Buffer | string) => {
      latest = mcpProgressOutput(latest + String(chunk).slice(-4096));
      dirty = true;
      if (Date.now() - lastSent >= 250) flush();
      else timer ||= setTimeout(flush, 250 - (Date.now() - lastSent));
    };
    const child = execFile(python, ["-m", "pip", "install", ...args], {
      timeout: 600000, maxBuffer: 1 << 24, windowsHide: process.platform === "win32",
    }, (error, stdout, stderr) => {
      flush();
      if (error) reject(new Error(`${error.message}\n${String(stdout || "")}\n${String(stderr || "")}`.trim()));
      else resolve();
    });
    child.stdout?.on("data", receive);
    child.stderr?.on("data", receive);
  });
}

export async function ensureMcpRuntime(context: vscode.ExtensionContext, onProgress?: McpRuntimeProgressObserver): Promise<McpRuntimeStatus> {
  const report = mcpProgressReporter(onProgress);
  report("checking", "Checking shared runtime and waiting for safe maintenance access…");
  try {
    const root = getStorePath();
    const maintain = () => {
      if (getStorePath() !== root) throw new Error("Knowledge Root changed before MCP runtime maintenance.");
      return ensureMcpRuntimeLocked(context, report);
    };
    const result = root && fs.existsSync(root)
      ? await withLegacyLinuxRootWriterAsync(root, maintain)
      : await maintain();
    report("ready", "Managed runtime health verified; retrieval and client discovery are separate checks.");
    return result;
  } catch (error) {
    report("error", mcpProgressOutput(error instanceof Error ? error.message : String(error)));
    throw error;
  }
}

async function ensureMcpRuntimeLocked(context: vscode.ExtensionContext, report: (phase: string, text: string, output?: string) => void): Promise<McpRuntimeStatus> {
  const directory = managedMcpServerDirectory();
  return withCrossProcessLock(`${mcpRuntimePath()}.pkm-maintenance-lock`, "MCP runtime maintenance", 2_000, async () => {
    fs.mkdirSync(directory, { recursive: true });
    const marker = path.join(directory, "runtime-maintenance.json");
    const runtimeMarker = `${mcpRuntimePath()}.pkm-maintenance.json`;
    const record = JSON.stringify({ schema: "pkm.mcp.maintenance/v1", pid: process.pid }) + "\n";
    const assertIdle = () => {
      const processes = mcpProcessStatus(true);
      const instances = managedMcpLifecycleStatus(directory).instances;
      const observedInstances = instances.some(instance => {
        if (!Number.isSafeInteger(instance.pid) || instance.pid <= 0) return true;
        try { process.kill(instance.pid, 0); return true; }
        catch (error: any) { return error?.code !== "ESRCH"; }
      });
      const mayHaveExistingRuntime = fs.existsSync(mcpRuntimePath()) || fs.existsSync(path.join(directory, "server.py"));
      if ((!processes.available && mayHaveExistingRuntime) || processes.running || observedInstances) {
        throw new Error("PKM MCP runtime repair is action-required: close/reconnect all managed PKM clients and let in-flight writes finish before changing shared Python dependencies. "
          + "Legacy/uninstrumented processes have unknown drain state. No process was killed and no call was replayed. "
          + (!processes.available ? "Process inspection is unavailable; choose a new empty managed runtime path instead of modifying a possibly active environment." : processes.detail));
      }
    };
    // Original treats maintenance markers as a permanent admission fence, even
    // when a rejected repair immediately removes them.
    assertIdle();
    fs.writeFileSync(runtimeMarker, record, { mode: 0o600 });
    try {
      fs.writeFileSync(marker, record, { mode: 0o600 });
      assertIdle();
      return await ensureMcpRuntimeFiles(context, report);
    } finally {
      fs.rmSync(marker, { force: true });
      fs.rmSync(runtimeMarker, { force: true });
    }
  });
}

async function ensureMcpRuntimeFiles(context: vscode.ExtensionContext, report: (phase: string, text: string, output?: string) => void): Promise<McpRuntimeStatus> {
  report("checking", "Checking base Python and current managed runtime…");
  invalidateMcpPythonProbes();
  await warmMcpPythonProbes();
  const base = detectMcpPython();
  if (!base.valid) throw new Error(base.error);
  const runtimePath = mcpRuntimePath(), root = path.dirname(runtimePath);
  const runtimeName = path.basename(runtimePath);
  if (!/^[A-Za-z0-9._-]+$/.test(runtimeName)) throw new Error("Managed MCP Runtime folder name may only contain letters, digits, . _ -");
  fs.mkdirSync(root, { recursive: true });
  let validation = validateMcpPython(mcpRuntimePythonPath());
  let baseChanged = false;
  const markerExists = fs.existsSync(mcpRuntimeBaseMarker());
  try {
    const marker = JSON.parse(fs.readFileSync(mcpRuntimeBaseMarker(), "utf-8"));
    baseChanged = marker.path !== base.path || marker.version !== base.version;
  } catch { baseChanged = fs.existsSync(runtimePath); }
  if (validation.error || baseChanged) {
    if (fs.existsSync(runtimePath) && !markerExists) {
      throw new Error(`Refusing to replace unrecognized directory: ${runtimePath}. Choose an empty path or an existing PKM-managed runtime.`);
    }
    const stale = pyenvList().find(env => env.name === "PKM MCP Runtime" || (env.path && path.resolve(env.path) === path.resolve(runtimePath)));
    if (stale) await pyenvDelete(stale.id, false);
    if (fs.existsSync(runtimePath)) fs.rmSync(runtimePath, { recursive: true, force: true });
    report("creating-environment", "Creating an isolated managed Python environment…");
    const created = await pyenvCreate({
      manager: "venv", name: runtimeName, parentDir: root, baseInterpreter: base.path,
      description: "Managed runtime for the unified PKM MCP server",
    });
    if (!created.ok) throw new Error(created.error || "Could not create the managed MCP runtime.");
    if (created.env) pyenvUpdate(created.env.id, { name: "PKM MCP Runtime", description: "Managed runtime for the unified PKM MCP server" });
    validation = validateMcpPython(mcpRuntimePythonPath());
    if (validation.error) throw new Error(validation.error);
  }
  report("generating-server", "Generating current MCP server code (newer versions remain protected)…");
  await generateMcpServer(context);
  const requirements = path.join(managedMcpServerDirectory(), "requirements.txt");
  let pipPhase = "installing-requirements", pipText = "Installing managed runtime requirements…";
  const pipInstall = (args: string[]) => {
    report(pipPhase, pipText);
    return mcpPipInstall(validation.path, args, output => report(pipPhase, pipText, output));
  };
  try {
    await pipInstall(["-r", requirements]);
  } catch (initialError: any) {
    const detail = initialError?.message || String(initialError);
    const promptManagerDownloadFailure = /uone[-_]prompt[-_]manager/i.test(detail)
      && /(No matching distribution|Could not find a version|SSL|TLS|HTTPSConnectionPool|files\.pythonhosted\.org)/i.test(detail);
    if (!promptManagerDownloadFailure) throw initialError;
    const wheel = path.join(context.extensionPath, "resources", "vendor", PROMPT_MANAGER_WHEEL);
    if (!fs.existsSync(wheel)) throw new Error(`Prompt Manager download failed and the bundled fallback wheel is missing: ${wheel}\n${detail}`);
    const digest = createHash("sha256").update(fs.readFileSync(wheel)).digest("hex");
    if (digest !== PROMPT_MANAGER_WHEEL_SHA256) throw new Error("Bundled Prompt Manager wheel failed integrity verification.");
    pipPhase = "installing-fallback"; pipText = "Installing integrity-verified bundled Prompt Manager fallback…";
    await pipInstall(["--no-deps", wheel]);
    pipPhase = "installing-requirements"; pipText = "Retrying runtime requirements after verified fallback…";
    await pipInstall(["-r", requirements]);
  }
  if (require("../runtime/application-policy").applicationInstalled("retrieval")) {
    const retrievalWheel = path.join(context.extensionPath, "resources", "vendor", RETRIEVAL_ENGINE_WHEEL);
    if (!fs.existsSync(retrievalWheel)) throw new Error(`Bundled retrieval engine wheel is missing: ${retrievalWheel}`);
    const retrievalDigest = createHash("sha256").update(fs.readFileSync(retrievalWheel)).digest("hex");
    if (retrievalDigest !== RETRIEVAL_ENGINE_WHEEL_SHA256) throw new Error("Bundled retrieval engine wheel failed integrity verification.");
    pipPhase = "installing-retrieval"; pipText = "Installing integrity-verified bundled retrieval wheel…";
    await pipInstall(["--no-deps", "--upgrade", retrievalWheel]);
  }
  fs.writeFileSync(mcpRuntimeBaseMarker(), JSON.stringify({ path: base.path, version: base.version }, null, 2) + "\n");
  const existing = pyenvList().find(env => env.path && path.resolve(env.path) === path.resolve(runtimePath));
  if (existing) pyenvUpdate(existing.id, { name: "PKM MCP Runtime", manager: "venv", python: validation.path, description: "Managed runtime for the unified PKM MCP server" });
  else pyenvAdd({ name: "PKM MCP Runtime", manager: "venv", path: runtimePath, python: validation.path, description: "Managed runtime for the unified PKM MCP server" });
  report("health-check", "Verifying managed runtime imports and Python health…");
  invalidateMcpPythonProbes();
  const status = await mcpRuntimeStatusAsync();
  if (!status.healthy) throw new Error(status.error || "Managed MCP runtime failed its final health check.");
  return status;
}

export function mcpRuntimeManualCommands(basePython: string): string[] {
  const runtime = mcpRuntimePath();
  const python = mcpRuntimePythonPath();
  const mcpDir = managedMcpServerDirectory();
  const quote = (value: string) => `"${value.replace(/"/g, '\\"')}"`;
  return [
    `${quote(basePython)} -m venv ${quote(runtime)}`,
    `${quote(python)} -m pip install -r ${quote(path.join(mcpDir, "requirements.txt"))}`,
  ];
}

export function combinedMcpRegistry(): string {
  const mcpDir = managedMcpServerDirectory();
  const launch = mcpStdioCommand(resolveMcpPython(), [path.join(mcpDir, "server.py")]);
  launch.env = { ...launch.env, PKM_NODE_EXECUTABLE: process.execPath };
  return JSON.stringify({
    servers: {
      pkm: { type: "stdio", command: launch.command, args: launch.args, ...(launch.env ? { env: launch.env } : {}) },
    },
  }, null, 2);
}

export function combinedMcpInstallInstruction(nativeProvider = true): string {
  const storePath = getStorePath();
  const mcpDir = managedMcpServerDirectory();
  const runtimePython = mcpRuntimePythonPath();
  const serverPath = path.join(mcpDir, "server.py");
  const launch = mcpStdioCommand(runtimePython, [serverPath]);
  launch.env = { ...launch.env, PKM_NODE_EXECUTABLE: process.execPath };
  const requirementsPath = path.join(mcpDir, "requirements.txt");
  const chatServerPath = chatMcpStatus().serverPath;
  const quote = (value: string) => `"${value.replace(/"/g, '\\"')}"`;
  if (nativeProvider) return [
    "Verify the unified pkm server supplied by the Personal Knowledge Manager extension's native MCP provider.",
    "This registration belongs to the target machine and OS account, not this workspace.",
    "Do not add duplicate registrations to MCP Agency, workspace .vscode/mcp.json, or user MCP configuration.",
    "Do not delete or modify existing registrations without the user's explicit approval.",
    "On Remote SSH, use the remote account's runtime; do not launch its paths on the Windows client.",
    "",
    `Knowledge Root: ${storePath}`,
    `Managed runtime Python: ${runtimePython}`,
    `pkm server: ${serverPath}`,
    "",
    "1. Use PKM Config to check or repair the managed runtime and generated server if necessary.",
    "2. With user approval, start the provider's pkm entry using PKM: Start PKM MCP or MCP: List Servers. Preserve native trust and tool consent.",
    `3. Discover and call pkm.check_version through the actual agent tool surface; expected unified version ${UNIFIED_MCP_VERSION}.`,
    "4. Call pkm.chat_capabilities and verify chat_join, chat_standby, and chat_post.",
    "5. Verify the same provider is discoverable in a second workspace on this target/account without a project MCP file.",
    "Report configured, discovered, trusted, started, tools-listed, and agent-visible separately. Provider presence alone is not successful tool access.",
  ].join("\n");
  return [
    "Use a manual account-level adapter only when it is the explicitly selected registration owner or this client lacks native provider support.",
    "A manual adapter requires explicit user approval; native provider registration remains the preferred VS Code path.",
    "Select exactly one registration owner. Do not register the same server through both an extension provider and a manual adapter.",
    "IMPORTANT: these paths were generated for this machine. Preserve all unrelated MCP server registrations.",
    "On Remote SSH, configure the remote user's MCP settings; never launch Linux paths on the Windows client.",
    "",
    `Store: ${storePath}`,
    `Managed runtime Python: ${runtimePython}`,
    `pkm server: ${serverPath}`,
    `Internal chat module: ${chatServerPath}`,
    "",
    `1. Verify the managed runtime exists and can import fastmcp, prompt_manager, and websockets: ${quote(runtimePython)} -c "import fastmcp, prompt_manager, websockets"`,
    `2. Verify the generated entry and chat module exist at ${serverPath} and ${chatServerPath}. If missing or outdated, regenerate them from the extension Config tab.`,
    "3. Inventory any existing pkm, pkm-chat, and pkm-chat-live registrations. Do not remove user-authored entries automatically.",
    "4. After approval, import this Local/stdio server into this target account's user-level MCP configuration. Do not create a workspace MCP file:",
    "",
    "```json",
    JSON.stringify({
      servers: {
        pkm: { type: "stdio", command: launch.command, args: launch.args, ...(launch.env ? { env: launch.env } : {}) },
      },
    }, null, 2),
    "```",
    "",
    "5. The Config tab normally installs dependencies automatically. If Repair reported an install failure, run:",
    `   ${quote(runtimePython)} -m pip install -r ${quote(requirementsPath)}`,
    "6. With user approval, start the selected manual pkm registration using the client's native MCP controls.",
    "7. Refresh tool discovery without automatically restarting or reloading other windows.",
    `8. Discover pkm.check_version and verify unified version ${UNIFIED_MCP_VERSION}.`,
    "9. Call pkm.chat_capabilities and verify its chat_tools includes chat_join, chat_standby, and chat_post.",
    "Report any missing file, dependency error, start failure, or version mismatch with the exact error text.",
  ].join("\n");
}

export function mcpStatus(): McpServerStatus {
  const serverPath = path.join(managedMcpServerDirectory(), "server.py");
  const manifest = readManagedMcpManifest(managedMcpServerDirectory());
  const installedVersion = manifest?.version || readMcpVersion(serverPath);
  const installedKnowledgeVersion = manifest?.components.knowledge || readMcpComponentVersion(serverPath, "KNOWLEDGE_SCHEMA_VERSION");
  const installedChatVersion = manifest?.components.chat || readMcpComponentVersion(serverPath, "CHAT_SCHEMA_VERSION");
  const installedRecipeVersion = manifest?.components.recipes || readMcpComponentVersion(serverPath, "RECIPE_SCHEMA_VERSION");
  const installedAgentSessionVersion = manifest?.components.agent_sessions || readMcpComponentVersion(serverPath, "AGENT_SESSION_SCHEMA_VERSION");
  let bundledBuild = "";
  let newerExtensionGeneration = false;
  if (manifest) {
    try {
      const extensionRoot = path.resolve(__dirname, "..", "..");
      bundledBuild = bundledMcpBuildIdentity(extensionRoot);
      const extensionVersion = JSON.parse(fs.readFileSync(path.join(extensionRoot, "package.json"), "utf8")).version;
      newerExtensionGeneration = (compareVersionOrder(manifest.extensionVersion, extensionVersion) || 0) > 0;
    }
    catch { /* Missing bundled artifacts are not a current managed runtime. */ }
  }
  const newerThanExpected = newerExtensionGeneration || hasNewerMcpRuntime(
    {
      unified: installedVersion,
      knowledge: installedKnowledgeVersion,
      chat: installedChatVersion,
      recipe: installedRecipeVersion,
      agentSession: installedAgentSessionVersion,
    },
    {
      unified: UNIFIED_MCP_VERSION,
      knowledge: KNOWLEDGE_MCP_VERSION,
      chat: CHAT_MCP_VERSION,
      recipe: RECIPE_MCP_VERSION,
      agentSession: AGENT_SESSION_MCP_VERSION,
    },
  );
  return {
    installed: !!installedVersion, serverPath,
    expectedVersion: UNIFIED_MCP_VERSION, installedVersion,
    current: !!manifest && manifest.runtimeBuild === bundledBuild && installedVersion === UNIFIED_MCP_VERSION && installedKnowledgeVersion === KNOWLEDGE_MCP_VERSION
      && installedChatVersion === CHAT_MCP_VERSION && installedRecipeVersion === RECIPE_MCP_VERSION
      && installedAgentSessionVersion === AGENT_SESSION_MCP_VERSION,
    knowledgeVersion: KNOWLEDGE_MCP_VERSION,
    chatVersion: CHAT_MCP_VERSION,
    recipeVersion: RECIPE_MCP_VERSION,
    agentSessionVersion: AGENT_SESSION_MCP_VERSION,
    installedKnowledgeVersion,
    installedChatVersion,
    installedRecipeVersion,
    installedAgentSessionVersion,
    newerThanExpected,
    lifecycle: managedMcpLifecycleStatus(managedMcpServerDirectory()),
  };
}

export async function generateMcpServer(context: vscode.ExtensionContext): Promise<{ serverPath: string; configSnippet: string }> {
  const directory = managedMcpServerDirectory();
  const storeRoot = getStorePath();
  const source = () => JSON.stringify([getStorePath(), managedMcpServerDirectory(), mcpRuntimePath(),
    configuredMcpFeatureDomains(), vscode.workspace.isTrusted]);
  const expectedSource = source();
  const assertSource = () => {
    if (source() !== expectedSource) throw new Error("PKM configuration or workspace trust changed during MCP preparation; no generation was published.");
  };
  const generate = () => withManagedMcpGenerationLock(directory, async () => {
    assertSource();
    try {
      if (!path.isAbsolute(process.execPath) || !fs.statSync(process.execPath).isFile()) throw new Error();
    } catch {
      throw new Error("The current VS Code Extension Host executable no longer exists at process.execPath. Reopen the VS Code window before regenerating the PKM MCP runtime.");
    }
    const previous = readManagedMcpManifest(directory);
    if (fs.existsSync(path.join(directory, "active-generation.json")) && !previous) {
      throw new Error("Managed MCP generation ownership is unreadable. Preserve existing generations and repair the control file explicitly before upgrading.");
    }
    const extensionVersion = JSON.parse(fs.readFileSync(path.join(context.extensionPath, "package.json"), "utf8")).version;
    if (previous && (compareVersionOrder(previous.extensionVersion, extensionVersion) || 0) > 0) {
      throw new Error(`Refusing to downgrade managed MCP generation from extension ${previous.extensionVersion} using ${extensionVersion}. Upgrade this extension window before regenerating.`);
    }
    const manifest = await stageManagedMcpGeneration(directory, context.extensionPath, {
      version: UNIFIED_MCP_VERSION,
      components: { knowledge: KNOWLEDGE_MCP_VERSION, chat: CHAT_MCP_VERSION, recipes: RECIPE_MCP_VERSION, agent_sessions: AGENT_SESSION_MCP_VERSION },
      runtimeMaintenance: `${mcpRuntimePath()}.pkm-maintenance.json`,
    }, target => {
      assertSource();
      const snapshotContext: vscode.ExtensionContext = Object.create(context);
      Object.defineProperty(snapshotContext, "extensionPath", { value: path.join(target, "runtime") });
      generateMcpServerFiles(snapshotContext, target);
    });
    assertSource();
    const serverPath = path.join(directory, "server.py");
    const temporary = `${serverPath}.${manifest.generation}.tmp`;
    try {
      fs.writeFileSync(temporary, managedMcpLauncher(manifest, storeRoot), { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, serverPath);
      fs.copyFileSync(path.join(directory, "generations", manifest.generation, "requirements.txt"), path.join(directory, "requirements.txt"));
      publishManagedMcpGeneration(directory, manifest);
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
    const launch = mcpStdioCommand(resolveMcpPython(), [serverPath]);
    launch.env = { ...launch.env, PKM_NODE_EXECUTABLE: process.execPath };
    return { serverPath, configSnippet: JSON.stringify({ servers: { pkm: { type: "stdio", ...launch } } }, null, 2) };
  });
  return storeRoot && fs.existsSync(storeRoot)
    ? withLegacyLinuxRootWriterAsync(storeRoot, generate)
    : generate();
}

function generateMcpServerFiles(context: vscode.ExtensionContext, mcpDir: string): { serverPath: string; configSnippet: string } {
  const existingStatus = mcpStatus();
  if (existingStatus.newerThanExpected) {
    throw new Error(
      `Refusing to downgrade the installed PKM MCP runtime with the older runtime bundled by this extension. `
      + `Installed unified/components: ${existingStatus.installedVersion || "unknown"} / `
      + `${existingStatus.installedKnowledgeVersion || "unknown"} / ${existingStatus.installedChatVersion || "unknown"} / `
      + `${existingStatus.installedRecipeVersion || "unknown"} / ${existingStatus.installedAgentSessionVersion || "unknown"}; `
      + `bundled: ${UNIFIED_MCP_VERSION} / ${KNOWLEDGE_MCP_VERSION} / ${CHAT_MCP_VERSION} / `
      + `${RECIPE_MCP_VERSION} / ${AGENT_SESSION_MCP_VERSION}. The newer runtime was preserved. `
      + `Upgrade Personal Knowledge Manager before regenerating or repairing the MCP server.`,
    );
  }
  writeActionWorkspaceConfig();
  const applications = require("../runtime/application-policy");
  return generateManagedMcpFiles({
    extensionPath: context.extensionPath, knowledgeRoot: getStorePath(),
    storageDirectory: context.globalStorageUri.fsPath, python: resolveMcpPython(),
    features: {
      enabledFeatureDomains: configuredMcpFeatureDomains(),
      enabledApplications: ["research", "retrieval", "skill-router"].filter(id => applications.applicationEnabled(id)),
      installedApplications: ["research", "retrieval", "skill-router"].filter(id => applications.applicationInstalled(id)),
    },
  }, mcpDir);
}

// ── Agent-Room MCP server (Phase C) ─────────────────────────────────────────
// A standalone MCP server that lets an AI agent join a chatroom over WebSocket.
// The server config is room-agnostic; each invitation supplies a one-paste Magic
// Link plus the alias the agent should use for that meeting.
export function chatMcpStatus(): McpServerStatus {
  const directory = managedMcpServerDirectory();
  const manifest = readManagedMcpManifest(directory);
  const serverPath = manifest
    ? path.join(directory, "generations", manifest.generation, "chat_server.py")
    : path.join(directory, "chat_server.py");
  const installedVersion = readMcpVersion(serverPath);
  return {
    installed: !!installedVersion, serverPath,
    expectedVersion: CHAT_MCP_VERSION, installedVersion,
    current: installedVersion === CHAT_MCP_VERSION,
    knowledgeVersion: KNOWLEDGE_MCP_VERSION,
    chatVersion: CHAT_MCP_VERSION,
    recipeVersion: RECIPE_MCP_VERSION,
    agentSessionVersion: AGENT_SESSION_MCP_VERSION,
    installedKnowledgeVersion: readMcpComponentVersion(serverPath, "KNOWLEDGE_SCHEMA_VERSION"),
    installedChatVersion: readMcpComponentVersion(serverPath, "CHAT_SCHEMA_VERSION"),
    installedRecipeVersion: readMcpComponentVersion(serverPath, "RECIPE_SCHEMA_VERSION"),
    installedAgentSessionVersion: readMcpComponentVersion(serverPath, "AGENT_SESSION_SCHEMA_VERSION"),
    newerThanExpected: (compareVersionOrder(installedVersion, CHAT_MCP_VERSION) || 0) > 0,
  };
}

export function generateChatMcpServer(context: vscode.ExtensionContext, outputDirectory?: string): { serverPath: string; configSnippet: string } {
  return generateManagedChatMcpFile({
    extensionPath: context?.extensionPath || path.resolve(__dirname, "..", ".."), python: resolveMcpPython(),
  }, outputDirectory || managedMcpServerDirectory());
}
