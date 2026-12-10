import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { randomUUID, createHash } from "crypto";
import { ApiChatStore, apiChatQueueSnapshot, readyQueuedTasks, type ApiConversation, type CanonicalQueueCommand, type QueueTask, type QueueTaskEvent, type QueuedChatInput, QueueRecipientUnavailableError } from "./api-chat-store";
import { safeTaskQueueCheckpoint, type TaskQueueCheckpoint } from "./task-context-checkpoint";
import type { DevelopmentTaskDefinition, DevelopmentTaskExecutionGate } from "./development-task-contract";
import type { ChatStoppedCheckpointReceipt } from "./chat-stopped-checkpoint";
import type { ApiChatMessage } from "./api-chat-client";
import type { ChatManagerSession } from "./chat-manager-policy";

export interface CanonicalTaskRestoreMaterial {
  inputId: string;
  initialMessages: ApiChatMessage[];
  automaticKnowledgeIndices: number[];
  automaticMessageIndices: number[];
  automaticInputBudget?: number;
}
export interface CanonicalTaskRestore {
  receipt: ChatStoppedCheckpointReceipt;
  material: CanonicalTaskRestoreMaterial;
}

export interface CanonicalDevelopmentWorkers {
  ready(parentChatId: string): { projectId: string; revision: number; tasks: DevelopmentTaskDefinition[] };
  dispatch(parentChatId: string, command: { expectedRevision: number; workItemIds: string[] },
    signal: AbortSignal): Promise<Array<{ workItemId: string; chatId: string; attemptId: string;
      receiptId: string; status: "need-input" | "failed"; reply: string; replyTruncated: boolean }>>;
}

export interface FreshCanonicalTaskPort {
  managerContext?(chatId: string): { session?: ChatManagerSession;
    continuation?: NonNullable<QueuedChatInput["developmentTask"]>["execution"] };
  create(): string;
  prepareModel?(chatId: string, modelId: string): void;
  capture(chatId: string, text: string, execution?: NonNullable<QueuedChatInput["developmentTask"]>["execution"]):
    { inputDigest: string; chatStateDigest: string };
  enqueue(chatId: string, text: string, binding: NonNullable<QueuedChatInput["developmentTask"]>, inputId?: string): QueuedChatInput;
  execute(chat: ApiConversation, input: QueuedChatInput, restore?: CanonicalTaskRestore):
    Promise<{ reply: { id: string; status: string; content: string }; stopped?: CanonicalTaskRestore }>;
  requestCheckpoint?(chatId: string): void;
  captureRestore?(chat: ApiConversation, input: QueuedChatInput): string;
  captureGrants?(chatId: string): { revision: number; digest: string };
  suspend?(chatId: string, inputId: string, checkpoint: TaskQueueCheckpoint): void;
  projection(chatId: string): ReturnType<CanonicalAgentQueue["projection"]>;
  advance(chatId: string): Promise<void>;
  readResult(chatId: string, attemptId: string): string;
  finish(event: QueueTaskEvent): ApiConversation;
}

export class CanonicalQueueBlockedError extends Error {
  constructor(readonly reason: "authorization" | "dependency", readonly blocker: NonNullable<QueueTask["blocker"]>) {
    super(`Canonical queue ${reason} blocked: ${blocker.action}`);
  }
}

/** Only the account Backend may construct this adapter. No editor/client timer owns scheduling. */
export interface CanonicalQueueRuntime {
  prepareModel?(chatId: string, modelId: string): void;
  workers?: CanonicalDevelopmentWorkers;
  /** Private exception identity check across separately bundled owner/controller code. */
  classifyBlocker?(error: unknown): CanonicalQueueBlockedError | undefined;
  /** Private owner binding, not a capability reconstructed from queued metadata. */
  bindFreshTasks?(gate: DevelopmentTaskExecutionGate, port: FreshCanonicalTaskPort): void;
  /** Claims the real Harness attempt, then commits that exact attempt before starting any work. */
  admitFreshTask?(chat: ApiConversation, input: QueuedChatInput,
    commit: (attemptId: string) => { chat: ApiConversation; input: QueuedChatInput }): Promise<void>;
  admitRestoreTask?(chat: ApiConversation, input: QueuedChatInput,
    commit: (attemptId: string, restore?: NonNullable<TaskQueueCheckpoint["restore"]>) =>
      { chat: ApiConversation; input: QueuedChatInput }): Promise<void>;
  verifiedSuspendedTask?(chat: ApiConversation, input: QueuedChatInput): boolean;
  verifiedStoppedHistory?(chatId: string, replyId: string, attemptId: string): boolean;
  prepareControllerRetirement?(): { commit(): void; release(): void };
  ownsRunningTask?(chat: ApiConversation, input: QueuedChatInput): boolean;
  authorize(chat: ApiConversation, input: QueuedChatInput, purpose: "claim" | "restore" | "apply"): void;
  authorizeEvent(event: QueueTaskEvent): boolean;
  requestInput(event: QueueTaskEvent): Parameters<ApiChatStore["receiveQueueEvent"]>[2];
  reconcile(event: QueueTaskEvent): NonNullable<Parameters<ApiChatStore["applyQueueEvent"]>[2]["reconciliation"]>;
  /** Must verify durable receipts, live model/tool/effect quiescence and retained ownership. Never abort to obtain this. */
  checkpoint(chat: ApiConversation, task: QueueTask): TaskQueueCheckpoint | undefined;
  validateRestore(chat: ApiConversation, input: QueuedChatInput): NonNullable<TaskQueueCheckpoint["restore"]>;
  dispatch(chat: ApiConversation, input: QueuedChatInput): Promise<void>;
}

export const canonicalQueueId = (...parts: string[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** A runnable, injected Backend slice. Dispatch must resume the exact continuation, not legacy send/retry. */
export class CanonicalAgentQueue {
  private readonly advancing = new Set<string>();
  constructor(private readonly store: ApiChatStore, private readonly runtime: CanonicalQueueRuntime) {}
  private blocker(error: unknown): CanonicalQueueBlockedError | undefined {
    return error instanceof CanonicalQueueBlockedError ? error : this.runtime.classifyBlocker?.(error);
  }
  isAdmissionDenied(error: unknown): boolean { return !!this.blocker(error); }
  prepareModel(chatId: string, modelId: string): void {
    if (!this.runtime.prepareModel) throw new Error("Canonical model preparation is unavailable.");
    this.runtime.prepareModel(chatId, modelId);
  }
  requestCheckpoint(chatId: string, taskId: string, attemptId: string): void {
    const chat = this.store.load(chatId, false);
    const input = chat.queuedInputs?.find(value => value.task?.status === "running");
    if (!input?.task || input.task.taskId !== taskId || input.task.attemptId !== attemptId)
      throw new Error("Checkpoint requires the exact currently running task and attempt.");
    this.runtime.checkpoint(chat, input.task);
  }
  async restore(chatId: string, taskId: string, attemptId: string): Promise<void> {
    const chat = this.store.load(chatId, false);
    const input = chat.queuedInputs?.find(value => value.task?.status === "suspended" && value.task.taskId === taskId);
    if (chat.paused || !input || input.task!.attemptId !== attemptId
      || chat.queuedInputs?.some(value => value.task?.status === "running")
      || readyQueuedTasks(chat, this.store.queueAgent(chatId)).length)
      throw new Error("Restore requires the exact suspended attempt in an unpaused queue with no competing ready task.");
    await this.advance(chatId);
  }
  projection(chatId: string) {
    const chat = this.store.load(chatId, false);
    const active = chat.queuedInputs?.find(i => i.task?.status === "running");
    return { agent: this.store.queueAgent(chatId), active: chat.queuedInputs?.find(i => i.task?.status === "running")?.task,
      ...(active && this.runtime.ownsRunningTask
        ? { activeOwnership: this.runtime.ownsRunningTask(chat, active) ? "live" as const : "unknown" as const } : {}),
      ready: readyQueuedTasks(chat, this.store.queueAgent(chatId)), inputs: chat.queuedInputs || [],
      history: chat.taskHistory || [], inbox: chat.taskInbox || [], outbox: chat.taskOutbox || [],
      queue: apiChatQueueSnapshot(chat) };
  }
  /** Explicit controls change admission/order only, never dispatch or synthesize terminal receipts. */
  control(chatId: string, command: CanonicalQueueCommand): ApiConversation {
    const chat = this.store.load(chatId, false);
    for (const input of chat.queuedInputs || []) {
      if (input.task && (command?.operation !== "priority" || input.task.taskId === command.taskId)) {
        this.runtime.authorize(chat, input, "apply");
      }
    }
    return this.store.controlQueue(chatId, command);
  }
  recoverOutbox(chatId: string): void {
    for (const event of this.store.load(chatId, false).taskOutbox || []) {
      if (event.delivery !== "pending") continue;
      const authorized = this.runtime.authorizeEvent(event);
      const { deliveryBlocker: _blocker, ...original } = event;
      try {
        this.store.receiveQueueEvent(event.target.chatId, original, authorized
          ? event.envelope?.kind === "request" ? this.runtime.requestInput(event) : {}
          : { disposition: "revoked" });
        this.store.acknowledgeQueueEvent(chatId, event.eventId, "outbox");
      } catch (error) {
        if (!(error instanceof QueueRecipientUnavailableError)) throw error;
        this.store.blockQueueDelivery(chatId, event.eventId);
      }
    }
  }
  apply(chatId: string, eventId: string, command: Parameters<ApiChatStore["applyQueueEvent"]>[2]): ApiConversation {
    const chat = this.store.load(chatId, false), event = chat.taskInbox?.find(e => e.eventId === eventId);
    if (!event) throw new Error("Unknown canonical inbox event.");
    if (!this.runtime.authorizeEvent(event)) {
      const { audit: _audit, application: _application, ...original } = event;
      this.store.receiveQueueEvent(chatId, original, { disposition: "revoked" });
      throw new Error("Current event grant revoked; retained for review.");
    }
    const input = chat.queuedInputs?.find(i => i.task?.taskId === event.target.taskId);
    if (!input || ["complete", "failed", "cancelled", "interrupted"].includes(input.task!.status)) {
      return this.store.applyQueueEvent(chatId, eventId, { ...command, notification: true,
        expectedVersion: event.target.workerVersion,
        reconciliation: event.application?.reconciliation || command.reconciliation || this.runtime.reconcile(event) });
    }
    try { this.runtime.authorize(chat, input, "apply"); }
    catch (error) {
      const { audit: _audit, application: _application, ...original } = event;
      this.store.receiveQueueEvent(chatId, original, { disposition: "revoked" });
      throw error;
    }
    // Retry uses the exact persisted application command; never refresh a consumed event.
    const reconciliation = event.application?.reconciliation || command.reconciliation;
    return this.store.applyQueueEvent(chatId, eventId, { ...command, ...(reconciliation ? { reconciliation } : {}) });
  }
  reconcileAndApply(chatId: string, eventId: string, command: Parameters<ApiChatStore["applyQueueEvent"]>[2]): ApiConversation {
    const event = this.store.load(chatId, false).taskInbox?.find(e => e.eventId === eventId);
    if (!event) throw new Error("Unknown callback.");
    return this.apply(chatId, eventId, { ...command, reconciliation: event.application?.reconciliation || this.runtime.reconcile(event) });
  }
  async advance(chatId: string): Promise<void> {
    if (this.advancing.has(chatId)) return;
    this.advancing.add(chatId);
    let ownsAdmission = true;
    try {
      this.recoverOutbox(chatId);
      let chat = this.store.load(chatId, false);
      if (chat.paused) return;
      const active = chat.queuedInputs?.find(i => i.task?.status === "running");
      const head = readyQueuedTasks(chat, this.store.queueAgent(chatId))[0];
      if (active) {
        if (this.runtime.ownsRunningTask && !this.runtime.ownsRunningTask(chat, active)) {
          this.store.markQueueCheckpointNeeded(chatId, active.task!.taskId, active.task!.workerVersion);
          throw new Error("Canonical task ownership is unknown; running migration and automatic replay are unsupported. Explicit reconciliation is required.");
        }
        if (!head || head.task!.priority >= active.task!.priority) return;
        const expectedRevision = chat.revision || 0;
        const checkpoint = this.runtime.checkpoint(chat, active.task!);
        if (!checkpoint || !safeTaskQueueCheckpoint(checkpoint)) {
          // Keep the active fence: unknown effects cannot make another task runnable.
          const task = active.task!;
          this.store.markQueueCheckpointNeeded(chatId, task.taskId, task.workerVersion);
          return;
        }
        const task = active.task!;
        chat = this.store.updateQueueTask(chatId, task.taskId, task.workerVersion,
          { ...task, status: "suspended", workerVersion: task.workerVersion + 1, checkpoint, blocker: undefined }, expectedRevision);
      }
      // Only our typed dependency blocker may clear automatically. Grants/resources/input need their owner.
      for (const candidate of chat.queuedInputs || []) {
        const task = candidate.task;
        if (!task || task.status !== "queued" && !(task.status === "blocked" && task.blocker?.kind === "dependency")) continue;
        const missing = task.dependencies.filter(id => !chat.taskHistory?.some(t => t.taskId === id && t.status === "complete"));
        if (missing.length && task.status === "queued") chat = this.store.updateQueueTask(chatId, task.taskId, task.workerVersion,
          { ...task, status: "blocked", workerVersion: task.workerVersion + 1,
            blocker: { kind: "dependency", owner: "runtime", action: "Revalidate completed dependencies", resumeConditions: missing } }, chat.revision || 0);
        else if (!missing.length && task.status === "blocked") chat = this.store.updateQueueTask(chatId, task.taskId, task.workerVersion,
          { ...task, status: "queued", workerVersion: task.workerVersion + 1, blocker: undefined }, chat.revision || 0);
      }
      // Only typed, known admission failures may release this task's admission slot.
      for (;;) {
      let input = readyQueuedTasks(chat, this.store.queueAgent(chatId))[0];
      if (!input) {
        const suspended = chat.queuedInputs?.filter(i => i.task?.status === "suspended")
          .sort((a, b) => a.task!.priority - b.task!.priority || a.task!.sequence - b.task!.sequence)[0];
        if (!suspended) return;
        const task = suspended.task!;
        const expectedRevision = chat.revision || 0;
        if (this.runtime.admitRestoreTask) {
          input = suspended;
        } else {
        let restore: NonNullable<TaskQueueCheckpoint["restore"]>;
        try {
          this.runtime.authorize(chat, suspended, "restore");
          restore = this.runtime.validateRestore(chat, suspended);
        } catch (error) {
          const denied = this.blocker(error);
          if (!denied) throw error;
          chat = this.store.updateQueueTask(chatId, task.taskId, task.workerVersion, { ...task, status: "blocked",
            workerVersion: task.workerVersion + 1, blocker: denied.blocker }, expectedRevision);
          continue;
        }
        chat = this.store.updateQueueTask(chatId, task.taskId, task.workerVersion, { ...task, status: "queued",
          workerVersion: task.workerVersion + 1, attemptId: restore.attemptId, checkpoint: { ...task.checkpoint!, restore } }, expectedRevision);
        input = readyQueuedTasks(chat, this.store.queueAgent(chatId))[0];
        }
      }
      if (!input) return;
      const task = input.task!;
      const expectedRevision = chat.revision || 0;
      const checkpointed = !!task.checkpoint;
      const restoring = checkpointed && !!this.runtime.admitRestoreTask;
      try { this.runtime.authorize(chat, input, restoring ? "restore" : "claim"); }
      catch (error) {
        const denied = this.blocker(error);
        if (!denied) throw error;
        chat = this.store.updateQueueTask(chatId, task.taskId, task.workerVersion, { ...task, status: "blocked",
          workerVersion: task.workerVersion + 1, blocker: denied.blocker }, expectedRevision);
        continue;
      }
      const admit = checkpointed ? this.runtime.admitRestoreTask : this.runtime.admitFreshTask;
      if (checkpointed && this.runtime.admitFreshTask && !admit)
        throw new Error("Canonical checkpoint restore cannot enter fresh admission.");
      if (admit) {
        const selected = input;
        this.advancing.delete(chatId); ownsAdmission = false;
        await admit.call(this.runtime, chat, selected, (attemptId: string, restore?: NonNullable<TaskQueueCheckpoint["restore"]>) => {
          const claimed = this.store.updateQueueTask(chatId, task.taskId, task.workerVersion,
            { ...task, status: "running", attemptId, workerVersion: task.workerVersion + 1,
              ...(restore ? { checkpoint: { ...task.checkpoint!, restore } } : {}) }, expectedRevision);
          return { chat: claimed, input: claimed.queuedInputs!.find(item => item.id === selected.id)! };
        });
        return;
      }
      chat = this.store.updateQueueTask(chatId, task.taskId, task.workerVersion,
        { ...task, status: "running", attemptId: task.attemptId || randomUUID(), workerVersion: task.workerVersion + 1 }, expectedRevision);
      input = chat.queuedInputs!.find(i => i.id === input!.id)!;
      // Admission is complete. A later Backend tick may inspect quiescence while dispatch runs.
      this.advancing.delete(chatId); ownsAdmission = false;
      // A thrown/unknown dispatch retains running, never retries external effects after restart.
      await this.runtime.dispatch(chat, input);
      return;
      }
    } finally { if (ownsAdmission) this.advancing.delete(chatId); }
  }
  finish(event: QueueTaskEvent): ApiConversation {
    if (!this.runtime.authorizeEvent(event)) throw new CanonicalQueueBlockedError("authorization", {
      kind: "authorization", owner: "runtime", action: "Terminal callback is not currently authorized.",
      resumeConditions: ["genuine-durable-settlement-receipt"],
    });
    return this.store.finishQueueTask(event.source.chatId, event);
  }
}

export const API_CHAT_CONTROL_OPERATIONS = ["models", "tools", "list", "create", "get", "send", "cancel", "fixture-e2e", "portal"] as const;

export class ApiChatAgentControl {
  readonly hostId = randomUUID();
  private readonly root: string;
  private readonly requests: string;
  private readonly portalRequests: string;
  private readonly active = new Set<string>();
  private readonly settled = new Set<string>();
  private readonly timer: ReturnType<typeof setInterval>;
  private heartbeatAt = 0;
  private disposed = false;

  constructor(stateDirectory: string, private readonly metadata: Record<string, unknown>,
    private readonly handle: (operation: string, args: Record<string, unknown>) => Promise<unknown>) {
    this.root = path.join(stateDirectory, "api-chat-control");
    this.requests = path.join(this.root, "requests", this.hostId);
    fs.mkdirSync(this.requests, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(this.root, "hosts"), { recursive: true, mode: 0o700 });
    this.portalRequests = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-portal-ipc-"));
    this.heartbeat();
    this.timer = setInterval(() => this.poll(), 300); this.timer.unref();
  }

  private write(destination: string, data: unknown): void {
    const temporary = destination + "." + randomUUID() + ".tmp";
    fs.writeFileSync(temporary, JSON.stringify(data), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(temporary, destination);
  }

  private heartbeat(): void {
    if (Date.now() - this.heartbeatAt < 3000) return;
    this.write(path.join(this.root, "hosts", this.hostId + ".json"), {
      ...this.metadata, schema: "pkm.api-chat.host/v1", hostId: this.hostId,
      pid: process.pid, updatedAt: Date.now(), operations: API_CHAT_CONTROL_OPERATIONS,
      sendLimits: { hardToolRoundLimit: { min: 1, max: 1000 } },
      portalRequestDirectory: this.portalRequests,
    });
    this.heartbeatAt = Date.now();
  }

  poll(): void {
    if (this.disposed) return;
    try {
      this.heartbeat();
      for (const directory of [this.requests, this.portalRequests]) {
      for (const name of fs.readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
        const destination = path.join(directory, name);
        if (this.active.has(destination) || this.settled.has(destination)) continue;
        try {
          if (fs.statSync(destination).size > 256 * 1024) continue;
          const request = JSON.parse(fs.readFileSync(destination, "utf8"));
          if (request.status !== "queued") { this.settled.add(destination); continue; }
          if (request.schema !== "pkm.api-chat.request/v1" || request.hostId !== this.hostId || request.requestId + ".json" !== name
            || !request.arguments || typeof request.arguments !== "object" || Array.isArray(request.arguments)
            || !Number.isFinite(request.expiresAt) || request.expiresAt < Date.now()) {
            this.write(destination, { ...request, status: "failed", error: "Invalid or expired request; no action was executed." });
            this.settled.add(destination);
            continue;
          }
          if ((request.operation === "portal") !== (directory === this.portalRequests)) {
            this.write(destination, { ...request, status: "failed", error: "Portal requires the live Host's temporary IPC directory. Upgrade the MCP server; no action was executed." });
            this.settled.add(destination);
            continue;
          }
          if (this.active.size >= 16 && !["get", "cancel", "list"].includes(request.operation)) continue;
          this.active.add(destination); request.status = "running"; request.startedAt = Date.now();
          this.write(destination, request);
          void Promise.resolve().then(() => this.handle(request.operation, request.arguments)).then(result => {
            if (directory === this.portalRequests && this.disposed) return;
            this.write(destination, { ...request, status: "succeeded", completedAt: Date.now(), result });
          }, error => {
            if (directory === this.portalRequests && this.disposed) return;
            this.write(destination, { ...request, status: "failed", completedAt: Date.now(), error: error instanceof Error ? error.message.slice(0, 1000) : "PKM Chat request failed." });
          }).catch(error => { console.error("PKM Chat control receipt failed:", error); }).finally(() => { this.active.delete(destination); this.settled.add(destination); });
        } catch (error) { this.active.delete(destination); console.error("PKM Chat control request failed:", error); }
      }
      }
    } catch { }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; clearInterval(this.timer);
    try { fs.unlinkSync(path.join(this.root, "hosts", this.hostId + ".json")); } catch { }
    try {
      for (const name of fs.readdirSync(this.portalRequests)) {
        if (!/^[a-f0-9]{64}\.(json|submit\.lock)$/.test(name)) throw new Error("Unexpected temporary Portal IPC member; cleanup stopped.");
        fs.unlinkSync(path.join(this.portalRequests, name));
      }
      fs.rmdirSync(this.portalRequests);
    } catch (error) { console.error("Temporary Portal IPC cleanup failed:", error); }
  }
}