import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import type { ApiChatTool } from "../chat/api-chat-client";
import { prepareChatProcessSpawn } from "../chat/chat-process-tools";
import type { DevelopmentTaskSettlement } from "../chat/development-task-harness";

export const portalNodeToolNames = ["read_file", "list_directory", "replace_text", "save_file", "run_process"] as const;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export interface PortalNodeTool extends ApiChatTool {
  executeObserved(args: Record<string, unknown>, signal: AbortSignal): {
    result: Promise<string>;
    settled: Promise<DevelopmentTaskSettlement>;
  };
}

/** Actual Node executors, not a VS Code facade. Authority is required separately for every invocation. */
export function createPortalNodeTools(options: {
  scope(): { cwd: string; programs: readonly string[]; environment: NodeJS.ProcessEnv };
  assertCurrent(): void;
  authorize(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<boolean>;
  observeProcessSettlement?(settled: Promise<DevelopmentTaskSettlement>): boolean | void;
}): PortalNodeTool[] {
  const drafts = new Map<string, { before: string; after: string }>();
  const actualProcesses = new AsyncLocalStorage<Set<Promise<DevelopmentTaskSettlement>>>();
  const observeProcessSettlement = (settled: Promise<DevelopmentTaskSettlement>) => {
    const observed = settled.catch(error => ({
      outcome: "unknown" as const, evidence: [],
      reason: `Actual Portal process settlement rejected: ${error instanceof Error ? error.message : String(error)}`,
    }));
    const collector = actualProcesses.getStore();
    collector?.add(observed);
    const external = options.observeProcessSettlement?.(observed);
    return collector !== undefined || external === true;
  };
  const check = (signal: AbortSignal) => {
    if (signal.aborted) throw new Error("Portal operation cancelled.");
    if (process.platform !== "linux") throw new Error("Portal filesystem/process execution requires qualified Linux native confinement.");
    options.assertCurrent();
  };
  const resolve = async (value: unknown, signal: AbortSignal) => {
    check(signal);
    if (typeof value !== "string" || !value || value.length > 4096 || value.includes("\0")) throw new Error("A bounded filesystem path is required.");
    const cwd = await fs.realpath(options.scope().cwd), target = await fs.realpath(path.resolve(cwd, value));
    const relative = path.relative(cwd, target);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
      || relative.split(path.sep).some(part => part.startsWith(".") || part === "node_modules")
      || /(^|[/\\])(credentials|id_rsa|id_ed25519)(\.|$)|\.(pem|key)$/i.test(relative))
      throw new Error("Path is outside the reviewed Portal scope or is sensitive.");
    check(signal);
    return target;
  };
  const read = async (file: string) => {
    const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("A regular text file up to 1 MiB is required.");
      if (process.platform !== "linux") throw new Error("Portable Portal filesystem handle confinement requires Linux qualification.");
      if (await fs.realpath(`/proc/self/fd/${handle.fd}`) !== file) throw new Error("File target changed before reading.");
      const text = await handle.readFile("utf8");
      if (text.includes("\0")) throw new Error("A text file is required.");
      return text;
    } finally { await handle.close(); }
  };
  const define = (name: string, description: string, properties: Record<string, unknown>, required: string[],
    execute: ApiChatTool["execute"]): PortalNodeTool => {
    const checkedExecute: ApiChatTool["execute"] = async (args, signal) => {
      check(signal);
      if (!await options.authorize(name, args, signal)) throw new Error("Reviewed Portal tool authority denied.");
      check(signal);
      const result = await execute(args, signal);
      check(signal);
      return result;
    };
    return {
      name, description, parameters: { type: "object", properties, required, additionalProperties: false },
      ...(["read_file", "list_directory"].includes(name) ? { execution: "parallel-read" as const } : {}),
      execute: checkedExecute,
      executeObserved(args, signal) {
        const processes = new Set<Promise<DevelopmentTaskSettlement>>();
        const result = actualProcesses.run(processes, () => checkedExecute(args, signal));
        const own = result.then(value => ({
          outcome: "complete" as const, evidence: [`Actual ${name} result sha256:${hash(value)}`],
        }), error => ({
          outcome: signal.aborted ? "cancelled" as const : "failed" as const, evidence: [] as string[],
          reason: error instanceof Error ? error.message : String(error),
        }));
        const settled = own.then(async value => {
          const children = await Promise.all([...processes]);
          const uncertain = children.find(child => child.outcome === "unknown");
          const failed = children.find(child => child.outcome === "failed");
          const cancelled = children.find(child => child.outcome === "cancelled");
          const adverse = uncertain ?? failed ?? cancelled;
          return {
            outcome: adverse?.outcome ?? value.outcome,
            evidence: [...value.evidence, ...children.flatMap(child => child.evidence)].slice(0, 64),
            ...(adverse ? { reason: adverse.reason || `Actual ${name} subprocess ${adverse.outcome}.` }
              : "reason" in value ? { reason: value.reason } : {}),
          };
        }).catch(error => ({
          outcome: "unknown" as const, evidence: [],
          reason: `Actual ${name} settlement could not be established: ${error instanceof Error ? error.message : String(error)}`,
        }));
        return { result, settled };
      },
    };
  };
  return [
    define("read_file", "Read text on the selected backend, relative to its reviewed cwd. Hidden/sensitive paths are excluded.",
      { path: { type: "string" }, startLine: { type: "integer" }, endLine: { type: "integer" } }, ["path"], async (args, signal) => {
        const file = await resolve(args.path, signal), text = drafts.get(file)?.after ?? await read(file);
        const start = args.startLine ?? 1, end = args.endLine ?? Number(start) + 99;
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || Number(start) < 1
          || Number(end) < Number(start) || Number(end) - Number(start) >= 200) throw new Error("Choose 1-200 lines.");
        const lines = text.split(/\r?\n/), content = lines.slice(Number(start) - 1, Number(end)).join("\n");
        return JSON.stringify({ path: file, content: content.slice(0, 10000), totalLines: lines.length,
          truncated: content.length > 10000 || Number(end) < lines.length, staged: drafts.has(file) });
      }),
    define("list_directory", "List names within the selected backend's reviewed cwd.",
      { path: { type: "string" } }, [], async (args, signal) => {
        const directory = await resolve(args.path || ".", signal);
        const entries = (await fs.readdir(directory, { withFileTypes: true })).filter(entry => !entry.name.startsWith(".")
          && entry.name !== "node_modules").slice(0, 100).map(entry => ({
          name: entry.name, type: entry.isSymbolicLink() ? "symlink" : entry.isDirectory() ? "directory" : "file",
        }));
        return JSON.stringify({ path: directory, entries });
      }),
    define("replace_text", "Stage one exact unique replacement on the selected backend. save_file requires its afterHash.",
      { path: { type: "string" }, oldText: { type: "string" }, newText: { type: "string" } }, ["path", "oldText", "newText"],
      async (args, signal) => {
        if (typeof args.oldText !== "string" || !args.oldText || typeof args.newText !== "string"
          || args.oldText.length + args.newText.length > 16000) throw new Error("A bounded unique replacement is required.");
        const file = await resolve(args.path, signal), disk = await read(file), draft = drafts.get(file);
        if (draft && hash(disk) !== draft.before) throw new Error("Disk changed; the staged edit was not replayed.");
        const text = draft?.after ?? disk, offset = text.indexOf(args.oldText);
        if (offset < 0 || text.indexOf(args.oldText, offset + 1) >= 0) throw new Error("The old text must match exactly once.");
        const after = text.slice(0, offset) + args.newText + text.slice(offset + args.oldText.length);
        if (Buffer.byteLength(after) > 1024 * 1024) throw new Error("Staged file exceeds the 1 MiB limit.");
        check(signal); drafts.set(file, { before: hash(disk), after });
        return JSON.stringify({ path: file, afterHash: hash(after), saved: false });
      }),
    define("save_file", "Save the exact staged replacement on the selected backend using expectedHash; rejects changed disk content.",
      { path: { type: "string" }, expectedHash: { type: "string" } }, ["path", "expectedHash"], async (args, signal) => {
        const file = await resolve(args.path, signal), draft = drafts.get(file);
        if (!draft || hash(draft.after) !== args.expectedHash || hash(await read(file)) !== draft.before)
          throw new Error("The exact current staged edit and unchanged disk are required.");
        check(signal);
        const handle = await fs.open(file, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW);
        try {
          if (process.platform !== "linux" || await fs.realpath(`/proc/self/fd/${handle.fd}`) !== file)
            throw new Error("Native file handle confinement is unavailable or changed.");
          if (hash(await handle.readFile("utf8")) !== draft.before) throw new Error("File changed before save.");
          check(signal);
          await handle.write(draft.after, 0, "utf8"); await handle.truncate(Buffer.byteLength(draft.after)); await handle.sync();
        } finally { await handle.close(); }
        drafts.delete(file);
        return JSON.stringify({ path: file, saved: true, afterHash: hash(draft.after) });
      }),
    define("run_process", "Run a reviewed absolute native executable on the selected backend with separate arguments, no shell. This is not a sandbox.",
      { program: { type: "string" }, arguments: { type: "array", items: { type: "string" } },
        cwd: { type: "string" }, timeoutSeconds: { type: "integer" } }, ["program", "arguments"], async (args, signal) => {
        if (typeof args.program !== "string" || !path.isAbsolute(args.program) || !Array.isArray(args.arguments)
          || args.arguments.length > 32 || args.arguments.some(value => typeof value !== "string" || value.includes("\0"))
          || JSON.stringify(args.arguments).length > 8000 || /\.(cmd|bat)$/i.test(args.program))
          throw new Error("A reviewed absolute native program and bounded arguments are required.");
        const program = await fs.realpath(args.program);
        if (!options.scope().programs.includes(program)) throw new Error("Program is not on the reviewed native allowlist.");
        const cwd = await resolve(args.cwd || ".", signal), seconds = args.timeoutSeconds ?? 30;
        if (!Number.isSafeInteger(seconds) || Number(seconds) < 1 || Number(seconds) > 120) throw new Error("Choose a 1-120 second deadline.");
        return new Promise<string>((resolveResult, reject) => {
          let complete!: (value: DevelopmentTaskSettlement) => void;
          const settled = new Promise<DevelopmentTaskSettlement>(resolve => { complete = resolve; });
          let observed: unknown;
          try { observed = observeProcessSettlement(settled); }
          catch (error) {
            complete({ outcome: "failed", evidence: ["no-native-spawn:process-observer-registration-rejected"] });
            throw error;
          }
          const unmanaged = () => complete({ outcome: "unknown", evidence: [],
            reason: "Legacy direct-child close is not an observed managed descendant-domain boundary." });
          let prepared: ReturnType<typeof prepareChatProcessSpawn> | undefined;
          let child: ReturnType<typeof spawn>;
          let spawned = false;
          try {
            prepared = prepareChatProcessSpawn(program, [...args.arguments as string[]], { cwd, env: { ...options.scope().environment },
              shell: false, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] }, observed === true ? complete : undefined);
            check(signal); child = spawn(prepared.program, prepared.args, prepared.options); spawned = true; prepared.observe(child);
          } catch (error) {
            prepared?.failed(error);
            complete({ outcome: spawned ? "unknown" : "failed",
              evidence: spawned ? [] : ["no-native-spawn:process-preparation-rejected"] });
            throw error;
          }
          let stdout = "", stderr = "", stopped = false, terminationUnconfirmed = false;
          const stop = () => {
            stopped = true;
            if (!child.pid) return;
            if (prepared.terminate(child)) return;
            try { if (process.platform === "win32") child.kill("SIGKILL"); else process.kill(-child.pid, "SIGKILL"); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") terminationUnconfirmed = true; }
          };
          const timer = setTimeout(stop, Number(seconds) * 1000);
          signal.addEventListener("abort", stop, { once: true });
          child.stdout!.on("data", bytes => { stdout = (stdout + bytes.toString("utf8")).slice(0, 8000); });
          child.stderr!.on("data", bytes => { stderr = (stderr + bytes.toString("utf8")).slice(0, 2000); });
          child.on("error", reject);
          child.on("close", exitCode => {
            if (observed !== true) unmanaged();
            clearTimeout(timer); signal.removeEventListener("abort", stop);
            const status = prepared.status(exitCode, child.signalCode);
            if (status.launchFailed) { reject(new Error("Cannot launch the reviewed native program.")); return; }
            if (stopped) reject(new Error(terminationUnconfirmed ? "Owned process-tree cancellation was unconfirmed; never replay."
              : "Program interrupted; never replay automatically."));
            else resolveResult(JSON.stringify({ stdout, stderr, exitCode: status.code, cwd }));
          });
        });
      }),
  ];
}
