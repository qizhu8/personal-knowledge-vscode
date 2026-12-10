import type { startAccountApplicationHost } from "./account-application-host";
import type { DevelopmentTaskView } from "../chat/development-task-contract";

type Owner = Pick<Awaited<ReturnType<typeof startAccountApplicationHost>>, "developmentTasks">;
type ExecutionSelection = NonNullable<Parameters<Owner["developmentTasks"]["manager"]["enqueue"]>[0]["execution"]>;

function object(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Development tree control requires an explicit operation object.");
}
function fields(value: Record<string, unknown>, allowed: string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key)))
    throw new Error("Unsupported development tree control fields; no supplied JSON was treated as execution authority.");
}
function text(value: unknown, maximum = 4096): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value))
    throw new Error("Development tree control requires bounded nonempty text.");
  return value;
}
function revision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Development tree control requires an exact nonnegative revision/version.");
  return value;
}
function evidence(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 32)
    throw new Error("Development tree review requires bounded independent evidence.");
  return value.map(item => text(item));
}
function view(value: unknown): DevelopmentTaskView {
  if (value === undefined) return "all";
  if (value !== "all" && value !== "active-todo" && value !== "failed" && value !== "planning")
    throw new Error("Unsupported development tree view.");
  return value;
}
function executionSelection(value: unknown): ExecutionSelection | undefined {
  if (value === undefined) return undefined;
  object(value);
  fields(value, ["kind", "previousAttemptId", "replyId", "inputId"]);
  const kind = value.kind;
  if (kind !== "retry" && kind !== "continue") throw new Error("Development tree execution requires an explicit retry or continue selector.");
  return { kind, previousAttemptId: text(value.previousAttemptId, 256),
    replyId: text(value.replyId, 256), inputId: text(value.inputId, 256) };
}

/** Authenticated account-owner IPC only. Enable and arbitrary execute/binding are deliberately absent. */
export async function controlAccountDevelopmentTask(owner: Owner, input: unknown): Promise<unknown> {
  const request = input;
  object(request);
  fields(request, ["operation", "arguments"]);
  const args = request.arguments;
  object(args);
  const projectId = text(args.projectId, 80);
  const tasks = owner.developmentTasks;
  switch (request.operation) {
    case "project":
      fields(args, ["projectId", "view"]);
      return tasks.project(projectId, view(args.view));
    case "register":
      fields(args, ["projectId", "workItemId", "expectedRevision"]);
      return tasks.register(projectId, text(args.workItemId, 80), revision(args.expectedRevision));
    case "transition": {
      fields(args, ["projectId", "workItemId", "expectedRevision", "expectedVersion", "status", "reason"]);
      const status = args.status;
      if (status !== "planning" && status !== "todo" && status !== "blocked" && status !== "need-input" && status !== "ignored")
        throw new Error("Execution and accepted completion cannot be assigned by a JSON status.");
      return tasks.transition({ projectId, workItemId: text(args.workItemId, 80),
        expectedRevision: revision(args.expectedRevision), expectedVersion: revision(args.expectedVersion), status,
        ...(args.reason === undefined ? {} : { reason: text(args.reason) }) });
    }
    case "review": {
      fields(args, ["projectId", "workItemId", "expectedRevision", "expectedVersion", "decision", "evidence"]);
      const decision = args.decision;
      if (decision !== "accept" && decision !== "reject") throw new Error("Development tree review requires an explicit decision.");
      return tasks.review({ projectId, workItemId: text(args.workItemId, 80),
        expectedRevision: revision(args.expectedRevision), expectedVersion: revision(args.expectedVersion), decision, evidence: evidence(args.evidence) });
    }
    case "ready":
      fields(args, ["projectId"]);
      return tasks.manager.ready(projectId);
    case "prepareModel": {
      fields(args, ["projectId", "expectedRevision", "chatId", "modelId"]);
      const modelId = text(args.modelId, 512);
      if (!/^vscode:(copilot|copilot-sdk):[^\s\u0000-\u001f\u007f]+$/.test(modelId))
        throw new Error("Prepare an exact reviewed native/SDK model identifier; this operation never discovers a catalog.");
      const chatId = text(args.chatId, 256);
      await tasks.manager.prepareModel(chatId, modelId, { projectId, expectedRevision: revision(args.expectedRevision) });
      return { operation: "prepareModel", chatId, modelId };
    }
    case "requestCheckpoint":
    case "restore": {
      fields(args, ["projectId", "expectedRevision", "chatId", "workItemId", "attemptId"]);
      const chatId = text(args.chatId, 256), selection = { projectId, expectedRevision: revision(args.expectedRevision),
        workItemId: text(args.workItemId, 80), attemptId: text(args.attemptId, 256) };
      if (request.operation === "restore") return tasks.manager.restore(chatId, selection);
      await tasks.manager.requestCheckpoint(chatId, selection);
      return { operation: "requestCheckpoint", chatId, attemptId: selection.attemptId, status: "requested" };
    }
    case "enqueue":
    case "dispatch": {
      fields(args, ["projectId", "expectedRevision", "chatId", "workItemId", "execution"]);
      const execution = executionSelection(args.execution);
      const command = { projectId, expectedRevision: revision(args.expectedRevision),
        ...(args.chatId === undefined ? {} : { chatId: text(args.chatId, 256) }),
        ...(args.workItemId === undefined ? {} : { workItemId: text(args.workItemId, 80) }),
        ...(execution === undefined ? {} : { execution }) };
      return request.operation === "enqueue" ? tasks.manager.enqueue(command) : tasks.manager.dispatch(command);
    }
    default:
      throw new Error("Unsupported development tree owner operation. Enable requires stopped/drained operator review; JSON cannot grant an attempt.");
  }
}
