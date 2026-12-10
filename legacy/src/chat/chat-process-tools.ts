import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import type { Readable } from "node:stream";
import { constants } from "node:os";
import * as fs from "node:fs";
import type { DevelopmentTaskChildScope, DevelopmentTaskSettlement } from "./development-task-harness";

export interface ChatProcessAttribution {
  binding: DevelopmentTaskChildScope["binding"];
  identity: DevelopmentTaskChildScope["identity"];
}
type Custody = {
  scope: DevelopmentTaskChildScope;
  open: boolean;
  raw: Promise<DevelopmentTaskSettlement>[];
};
const custody = new AsyncLocalStorage<Custody>();
const outputOwners = new Map<string, ChatProcessAttribution>();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function currentChatProcessAttribution(): ChatProcessAttribution | undefined {
  const owner = custody.getStore();
  if (!owner) return undefined;
  if (!owner.open) throw new Error("Process producer lifetime has ended.");
  owner.scope.assertCurrent();
  return { binding: owner.scope.binding, identity: owner.scope.identity };
}

export function assertChatProcessAttribution(attribution: ChatProcessAttribution | undefined): void {
  const current = currentChatProcessAttribution();
  if (current && (!attribution || hash(attribution.binding) !== hash(current.binding)
    || attribution.identity.executionContextDigest !== current.identity.executionContextDigest))
    throw new Error("Process handle does not belong to this exact development Work Item attempt/context.");
}

export function rememberChatProcessOutput(key: string): void {
  const owner = currentChatProcessAttribution();
  if (owner) outputOwners.set(key, owner);
}

export function assertChatProcessOutput(key: string): void {
  if (currentChatProcessAttribution()) assertChatProcessAttribution(outputOwners.get(key));
}

/** Called synchronously by the producer before creating the actual child. */
export function enrollChatProcessEffect(): ((value: DevelopmentTaskSettlement) => void) | undefined {
  const owner = custody.getStore();
  if (!owner) return undefined;
  currentChatProcessAttribution();
  let resolve!: (value: DevelopmentTaskSettlement) => void;
  owner.raw.push(new Promise(done => { resolve = done; }));
  let settled = false;
  return value => {
    if (settled) return;
    settled = true;
    resolve(value);
  };
}

export function withChatProcessCustody<T>(scope: DevelopmentTaskChildScope, work: () => Promise<T>) {
  const owner: Custody = { scope, open: true, raw: [] };
  const result = custody.run(owner, () => Promise.resolve().then(() => { scope.assertCurrent(); return work(); }));
  const settled = result.then(value => ({ value }), error => ({ error })).then(async publicResult => {
    owner.open = false;
    const raw = await Promise.all(owner.raw);
    if (!raw.length) return {
      outcome: "error" in publicResult ? "failed" as const : "complete" as const,
      evidence: [`process-tool-result-sha256:${hash("value" in publicResult ? publicResult.value : String(publicResult.error))}`],
    };
    const outcome = raw.some(item => item.outcome === "unknown") ? "unknown"
      : raw.some(item => item.outcome === "failed") ? "failed"
      : raw.some(item => item.outcome === "cancelled") ? "cancelled" : "complete";
    return { outcome, evidence: raw.flatMap(item => item.evidence),
      ...(outcome === "unknown" ? { reason: "Actual process/domain settlement is unknown; preserve this attempt reservation." } : {}) } satisfies DevelopmentTaskSettlement;
  });
  return { result, settled };
}

// The control descriptor is not inherited by the program. A subreaper waits for
// all adopted descendants, including setsid/double-fork children, before receipt.
const supervisor = `
import ctypes,json,os,signal,subprocess,sys,time
nonce,program=sys.argv[1:3]
os.set_inheritable(3,False)
libc=ctypes.CDLL(None,use_errno=True)
if libc.prctl(36,1,0,0,0)!=0 or libc.prctl(4,0,0,0,0)!=0 or libc.prctl(38,1,0,0,0)!=0:
 sys.exit(125)
subreaper=ctypes.c_int()
if libc.prctl(37,ctypes.byref(subreaper),0,0,0)!=0 or subreaper.value!=1:
 sys.exit(125)
class Header(ctypes.Structure):
 _fields_=[("version",ctypes.c_uint32),("pid",ctypes.c_int)]
class Data(ctypes.Structure):
 _fields_=[("effective",ctypes.c_uint32),("permitted",ctypes.c_uint32),("inheritable",ctypes.c_uint32)]
if libc.capset(ctypes.byref(Header(0x20080522,0)),(Data*2)())!=0:
 sys.exit(125)
stopping=False
signal.signal(signal.SIGCHLD,signal.SIG_DFL)
def cancel(_signal,_frame):
 global stopping
 stopping=True
signal.signal(signal.SIGTERM,cancel)
signal.signal(signal.SIGINT,cancel)
try:
 child=subprocess.Popen([program]+sys.argv[3:],stdin=subprocess.DEVNULL,close_fds=True)
except Exception:
 os.write(3,(json.dumps({"nonce":nonce,"phase":"not-started"})+"\\n").encode())
 sys.exit(0)
manager=child.pid
code=None
stop_at=None
observed=0
while True:
 if stopping:
  if stop_at is None: stop_at=time.monotonic()
  # Signal only kernel-reported current children, never a caller supplied PID.
  with open("/proc/self/task/%s/children"%os.getpid()) as f:
   children=[int(pid) for pid in f.read().split()]
  for pid in children:
   try:
    os.kill(pid,signal.SIGKILL if time.monotonic()-stop_at>=1 else signal.SIGTERM)
   except ProcessLookupError: pass
 try:
  pid,status=os.waitpid(-1,os.WNOHANG)
 except ChildProcessError:
  # ECHILD, not a process-group or /proc sample, proves this subreaper drained.
  break
 except InterruptedError:
  continue
 if pid:
  observed+=1
  if pid==manager: code=os.WEXITSTATUS(status) if os.WIFEXITED(status) else -os.WTERMSIG(status)
 else: time.sleep(0.01)
if code is None: sys.exit(125)
os.write(3,(json.dumps({"nonce":nonce,"phase":"drained","code":code,"cancelled":stopping,"reaped":observed})+"\\n").encode())
sys.exit(code if code>=0 else 128-code)
`;

export interface PreparedChatProcessSpawn {
  program: string;
  args: string[];
  options: SpawnOptions;
  observe(child: ChildProcess): void;
  failed(error: unknown): void;
  terminate(child: ChildProcess): boolean;
  status(code: number | null, signal: NodeJS.Signals | null): { code: number | null; signal: NodeJS.Signals | null; launchFailed?: boolean };
}

/**
 * Existing producers keep output/result policy; custody owns raw drain. Linux
 * requires protected system Python and verified kernel subreaper support.
 * Completion requires waitpid ECHILD plus the exact private receipt and raw
 * supervisor close, not process-group emptiness. Other platforms and lost
 * receipts report unknown, never direct-child close as full-domain evidence.
 */
export function prepareChatProcessSpawn(program: string, args: string[], options: SpawnOptions,
  complete?: (value: DevelopmentTaskSettlement) => void): PreparedChatProcessSpawn {
  const enrolled = enrollChatProcessEffect();
  const finish = complete ? (value: DevelopmentTaskSettlement) => { complete(value); enrolled?.(value); } : enrolled;
  const nonce = randomUUID();
  const managed = !!finish && process.platform === "linux";
  let python = "";
  if (managed) {
    for (const candidate of ["/usr/bin/python3", "/usr/local/bin/python3"]) {
      try {
        const executable = fs.realpathSync(candidate), stat = fs.statSync(executable);
        if (!stat.isFile() || stat.uid !== 0 || stat.mode & 0o022) continue;
        fs.accessSync(executable, fs.constants.X_OK);
        python = executable;
        break;
      } catch { /* Try the other protected system interpreter, never the tool's PATH. */ }
    }
    if (!python) {
      finish?.({ outcome: "failed", evidence: ["no-native-spawn:protected-subreaper-interpreter-unavailable"] });
      throw new Error("Managed process custody requires a protected installed Python 3 interpreter; no program was started.");
    }
  }
  let receipt = "", invalid = false;
  let actualStatus: { code: number | null; signal: NodeJS.Signals | null; launchFailed?: boolean } | undefined;
  const unknown = (reason: string): DevelopmentTaskSettlement => ({ outcome: "unknown", evidence: [], reason });
  return {
    program: managed ? python : program,
    args: managed ? ["-I", "-B", "-c", supervisor, nonce, program, ...args] : args,
    options: managed ? { ...options, stdio: ["ignore", "pipe", "pipe", "pipe"] } : options,
    terminate(child) {
      if (!managed) return false;
      // Never SIGKILL the subreaper: it must survive to reap adopted descendants.
      child.kill("SIGCONT");
      child.kill("SIGTERM");
      return true;
    },
    failed(error) { finish?.(unknown(`Raw spawn failed before observation: ${String(error)}`)); },
    status(code, signal) { return actualStatus ?? { code, signal }; },
    observe(child) {
      if (!finish) return;
      if (managed) {
        const control = child.stdio[3] as Readable;
        control.on("data", (chunk: Buffer) => {
          if (receipt.length + chunk.length > 4096) { invalid = true; return; }
          receipt += chunk.toString("utf8");
        });
        control.on("error", () => { invalid = true; });
      }
      child.once("close", (code, signal) => {
        if (!managed) { finish(unknown("This platform has no observed managed descendant-domain boundary.")); return; }
        try {
          const value = JSON.parse(receipt);
          if (invalid || signal || value.nonce !== nonce
            || !["drained", "not-started"].includes(value.phase)
            || code !== (value.phase === "not-started" ? 0 : value.code >= 0 ? value.code : 128 - value.code)
            || value.phase === "drained" && (!Number.isSafeInteger(value.code) || !Number.isSafeInteger(value.reaped) || value.reaped < 1))
            throw new Error("Missing exact private descendant drain receipt.");
          const signalName = value.code < 0
            ? Object.entries(constants.signals).find(([, number]) => number === -value.code)?.[0] as NodeJS.Signals | undefined
            : undefined;
          actualStatus = value.phase === "not-started" ? { code: null, signal: null, launchFailed: true }
            : { code: value.code >= 0 ? value.code : null, signal: signalName ?? null };
          finish({ outcome: value.phase === "not-started" ? "failed" : value.cancelled ? "cancelled" : value.code === 0 ? "complete" : "failed",
            evidence: [`native-domain-receipt-sha256:${hash(value)}`, `raw-close:${code}`, `descendants-reaped:${value.reaped ?? 0}`] });
        } catch (error) { finish(unknown(String(error))); }
      });
    },
  };
}
