import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { prepareLinuxEnvironmentQuery, reservePreparedLinuxEnvironmentQuery,
  startPreparedLinuxEnvironmentQuery, environmentDrainProof } from "./linux-environment-supervisor";
import type { HostWriterAdmission } from "./host-writer-admission";

/** Reuse the installed subreaper and its physical family-drain proof, not a second execution engine. */
export function createAccountSystemSupervisor(options: {
  directory: string; root: string; sessionId: string; admission: HostWriterAdmission;
  python(): string; environment(): NodeJS.ProcessEnv; assertCurrent(): void;
}) {
  const children = new Set<ChildProcess>();
  let closed = false, uncertain = false;
  const check = () => {
    if (closed) throw new Error("Account system execution is closed.");
    options.assertCurrent();
    options.admission.assertCurrentRoot(options.root);
  };
  const stop = () => { for (const child of children) child.kill("SIGTERM"); };
  options.admission.denySignal.addEventListener("abort", stop);
  return {
    async execute(program: string, args: string[], input = "", timeout = 30000): Promise<string> {
      check();
      if (process.platform !== "linux") throw new Error("Physical process-family supervision is unavailable on this platform; no execution was started.");
      // The canonical service expects stdin. Pass bounded data to its own entrypoint through runpy.
      if (input) {
        if (Buffer.byteLength(input) > 1024 * 1024) throw new Error("Canonical service request is too large.");
        const chunks = Buffer.from(input).toString("base64").match(/.{1,60000}/g)!;
        args = ["-c", "import base64,io,runpy,sys; n=int(sys.argv.pop(1)); data=''.join(sys.argv[1:n+1]); del sys.argv[1:n+1]; entry=sys.argv.pop(1); sys.stdin=io.StringIO(base64.b64decode(data).decode('utf-8')); sys.argv[0]=entry; sys.path.insert(0,__import__('os').path.dirname(entry)); runpy.run_path(entry,run_name='__main__')",
          String(chunks.length), ...chunks, ...args];
      }
      const prepared = prepareLinuxEnvironmentQuery({
        intent: { requestId: randomUUID(), workspaceId: options.sessionId, actorId: "local:owner",
          knowledgeRoot: options.root, globalStorageDirectory: options.directory,
          operation: "metadata", refresh: true, environments: [] },
        environmentId: "account-system", kind: "version", program, args, environment: options.environment(),
      }, { python: options.python(), timeoutMs: timeout, maxBuffer: 2 * 1024 * 1024 });
      const reservation = reservePreparedLinuxEnvironmentQuery(prepared);
      check();
      const execution = startPreparedLinuxEnvironmentQuery(prepared, reservation);
      children.add(execution.child);
      execution.child.once("close", () => {
        try { environmentDrainProof(execution.child, execution.trace); children.delete(execution.child); }
        catch { /* Missing proof remains blocking, even when the direct child has exited. */ }
      });
      try { return await execution.result; }
      finally {
        try { environmentDrainProof(execution.child, execution.trace); children.delete(execution.child); }
        catch {
          uncertain = true;
          options.admission.markUncertain("Account system child family has no physical drain proof; no replay or ownership handoff is safe.");
        }
      }
    },
    get isBusy() { return children.size > 0 || uncertain; },
    status() { return { children: children.size, uncertain, closed }; },
    async drain() {
      if (uncertain) throw new Error("Account system process-family outcome is unknown; ownership cannot drain.");
      if (children.size) throw new Error("Account system child families are active; no implicit cancellation or replay was requested.");
    },
    dispose() {
      closed = true; stop();
      options.admission.denySignal.removeEventListener("abort", stop);
      if (children.size) {
        uncertain = true;
        options.admission.markUncertain("Account system children remain unconfirmed at disposal.");
      }
    },
  };
}
