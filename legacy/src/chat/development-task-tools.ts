import { createHash, randomUUID } from "node:crypto";
import type { ApiChatTool } from "./api-chat-client";
import type { DevelopmentTaskExecutionGate } from "./development-task-contract";
import { startDevelopmentTaskChild } from "./development-task-harness";
import type { ChatExecutionContext } from "./execution-context";
import { createPortalNodeTools, portalNodeToolNames } from "../runtime/portal-node-tools";
import type { CanonicalDevelopmentWorkers } from "./agent-control";

export const developmentTaskLocalToolNames = ["read_file", "list_directory", "replace_text", "save_file", "spawn_workers"] as const;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Linux existing-file adapters own raw settlement. Native/remote/detached executors remain unadvertised. */
export function createDevelopmentTaskTools(options: {
  gate: DevelopmentTaskExecutionGate; chatId: string; context: ChatExecutionContext; enabled: readonly string[];
  assertCurrent(): void;
  authorize(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<boolean>;
  workers?: CanonicalDevelopmentWorkers;
}): ApiChatTool[] {
  const cwd = options.context.cwd;
  const enabled = options.enabled.filter(name => (developmentTaskLocalToolNames as readonly string[]).includes(name));
  if (!cwd && enabled.some(name => (portalNodeToolNames as readonly string[]).includes(name)))
    throw new Error("Finite development tools require the exact sending workspace cwd.");
  const effectAdmitted = new WeakSet<Record<string, unknown>>();
  const authorize = async (name: string, args: Record<string, unknown>, signal: AbortSignal) => {
    options.assertCurrent();
    const approved = await options.authorize(name, args, signal);
    options.assertCurrent();
    if (approved) effectAdmitted.add(args);
    return approved;
  };
  const rawTools: ApiChatTool[] = (cwd ? createPortalNodeTools({
    scope: () => ({ cwd, programs: [], environment: {} }),
    assertCurrent: options.assertCurrent,
    authorize,
  }) : []).filter(tool => enabled.includes(tool.name));
  if (enabled.includes("spawn_workers") && options.workers) {
    const workers = options.workers;
    rawTools.push({
      name: "list_worker_tasks", execution: "parallel-read",
      description: "List currently ready authoritative Work Items in this project for separate canonical worker claims. No inference is started; only exact returned identities may be dispatched.",
      parameters: { type: "object", properties: { offset: { type: "integer", minimum: 0 } }, additionalProperties: false },
      execute: async args => {
        options.assertCurrent();
        const offset = args.offset ?? 0;
        if (!Number.isSafeInteger(offset) || Number(offset) < 0) throw new Error("Use a nonnegative worker task offset.");
        const ready = workers.ready(options.chatId), tasks = ready.tasks.slice(Number(offset), Number(offset) + 10);
        return JSON.stringify({ projectId: ready.projectId, revision: ready.revision,
          tasks: tasks.map(task => ({ workItemId: task.workItemId, title: task.title.slice(0, 120),
            specificationDigest: task.specificationDigest })),
          total: ready.tasks.length, nextOffset: Number(offset) + tasks.length < ready.tasks.length ? Number(offset) + tasks.length : null });
      },
    }, {
      name: "spawn_workers",
      description: "Dispatch 1-4 exact currently ready Work Items as fresh canonical workers in deterministic order (four total including descendants per root attempt). Every worker receives its own current source specification, Chat, attempt and Harness claim. Waits for actual settlement, not a fire-and-forget acknowledgement. Results require independent review, never automatic acceptance. Arbitrary prompts, legacy workers and continuation are unsupported.",
      parameters: { type: "object", properties: {
        expectedRevision: { type: "integer", minimum: 0 },
        workItemIds: { type: "array", minItems: 1, maxItems: 4, items: { type: "string", minLength: 1, maxLength: 200 } },
      }, required: ["expectedRevision", "workItemIds"], additionalProperties: false },
      execute: async (args, signal) => {
        options.assertCurrent();
        if (!Number.isSafeInteger(args.expectedRevision) || Number(args.expectedRevision) < 0
          || !Array.isArray(args.workItemIds) || !args.workItemIds.length || args.workItemIds.length > 4
          || args.workItemIds.some(id => typeof id !== "string" || !id || id.length > 200)
          || new Set(args.workItemIds).size !== args.workItemIds.length)
          throw new Error("Choose 1-4 distinct ready Work Item identities and their exact current project revision.");
        if (!await authorize("spawn_workers", args, signal)) throw new Error("Canonical worker dispatch permission denied.");
        return JSON.stringify(await workers.dispatch(options.chatId, {
          expectedRevision: Number(args.expectedRevision), workItemIds: args.workItemIds as string[],
        }, signal));
      },
    });
  }
  return rawTools.map(tool => ({
    ...tool,
    execute(args, signal) {
      options.assertCurrent();
      const input = structuredClone(args), operationId = `tool:${tool.name}:${randomUUID()}`;
      const execution = startDevelopmentTaskChild(options.gate, options.chatId, {
        kind: "tool", operationId, inputDigest: digest({ name: tool.name, input }),
        executionContextDigest: options.context.digest,
      }, scope => {
        const result = Promise.resolve().then(() => {
          scope.assertCurrent();
          options.assertCurrent();
          if (signal.aborted) throw new Error("Development tool cancelled before raw invocation.");
          return tool.execute(input, signal);
        });
        const settled = result.then(value => {
          const workers = tool.name === "spawn_workers" ? JSON.parse(value) as Array<{ status: string }> : undefined;
          const failed = !!workers?.some(worker => worker.status === "failed");
          return { outcome: failed ? "failed" as const : "complete" as const,
            evidence: [`raw-tool:${tool.name}`, `operation:${operationId}`, `result-sha256:${digest(value)}`],
            ...(failed ? { reason: "A separately claimed canonical worker failed; its actual result is retained." } : {}) };
        }, error => ({
          outcome: effectAdmitted.has(input) && !["read_file", "list_directory", "list_worker_tasks"].includes(tool.name)
            ? "unknown" as const : signal.aborted ? "cancelled" as const : "failed" as const,
          evidence: [`raw-tool:${tool.name}`, `operation:${operationId}`],
          reason: error instanceof Error ? error.message : String(error),
        }));
        return { result, settled };
      });
      return execution.result;
    },
  }));
}
