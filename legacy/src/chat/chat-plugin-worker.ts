import { createHash } from "node:crypto";
import * as fs from "node:fs";
import type { ChatLoopRequest, ChatToolLoop, ChatToolLoopDecision, ChatToolLoopNotice } from "./api-chat-client";
import type { ChatContextPlanner } from "./chat-context";
import type { SummaryProjector, ChatConvergence, SummaryDescriptor, SummaryArchive, ConvergenceSnapshot } from "./chat-engine-projection";
import { ContextWireRegistry, contextUpdate, contextBaseline, wireObject, wireString, wireStrings, wireNumber, wireMessage } from "./chat-plugin-context-wire";

type Input = { id: string; operation: string; loopId: string; args: unknown };
const [entry, expected] = process.argv.slice(2);
if (!process.send || !entry || !/^[a-f0-9]{64}$/.test(expected || "")
  || createHash("sha256").update(fs.readFileSync(entry)).digest("hex") !== expected)
  throw new Error("Verified Chat plugin entry and private host channel required.");
const engine: unknown = require(entry);
interface Engine {
  abi: string; createLoop(request: ChatLoopRequest): ChatToolLoop;
  ContextPlanner: typeof ChatContextPlanner;
  refinementError(message: string, kind?: string): Error;
  errorKind(error: unknown): string;
  SummaryProjector: typeof SummaryProjector;
  ChatConvergence: typeof ChatConvergence;
}
function validEngine(value: unknown): value is Engine {
  return wireObject(value) && value.abi === "pkm.chat.engine/v2" && typeof value.createLoop === "function"
    && typeof value.ContextPlanner === "function" && typeof value.refinementError === "function" && typeof value.errorKind === "function"
    && typeof value.SummaryProjector === "function" && typeof value.ChatConvergence === "function";
}
if (!validEngine(engine)) throw new Error("Chat plugin engine ABI is incompatible.");
const loops = new Map<string, { loop: ChatToolLoop; controller: AbortController }>();
const reviews = new Map<string, { resolve(value: ChatToolLoopDecision): void; reject(error: Error): void }>();
const hostCalls = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
const contexts = new Map<string, { registry: ContextWireRegistry; planner: ChatContextPlanner; rollback?: () => void }>();
const summaries = new Map<string, SummaryProjector>();
const convergence = new Map<string, ChatConvergence>();
let reviewId = 0;
const reply = (value: object) => process.send?.(value);
function callHost(loopId: string, operation: string, args: unknown): Promise<unknown> {
  const id = "host:" + String(++reviewId);
  return new Promise((resolve, reject) => {
    hostCalls.set(id, { resolve, reject }); reply({ hostCall: id, loopId, operation, args });
  });
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function input(value: unknown): value is Input {
  return object(value) && typeof value.id === "string" && typeof value.operation === "string"
    && typeof value.loopId === "string" && "args" in value;
}
function descriptor(value: unknown): SummaryDescriptor {
  if (!wireObject(value) || (value.outcome !== "recorded" && value.outcome !== "failed" && value.outcome !== "unrecorded"))
    throw new Error("Invalid summary evidence descriptor.");
  wireNumber(value.index); wireString(value.id); wireString(value.name); wireString(value.argumentsHash);
  wireNumber(value.argumentsBytes); wireString(value.argumentsExcerpt);
  if (value.resultHash !== undefined) wireString(value.resultHash);
  if (value.resultBytes !== undefined) wireNumber(value.resultBytes);
  if (value.resultExcerpt !== undefined) wireString(value.resultExcerpt);
  return { index: wireNumber(value.index), id: wireString(value.id), name: wireString(value.name),
    argumentsHash: wireString(value.argumentsHash), argumentsBytes: wireNumber(value.argumentsBytes),
    argumentsExcerpt: wireString(value.argumentsExcerpt), outcome: value.outcome,
    ...(value.resultHash === undefined ? {} : { resultHash: wireString(value.resultHash) }),
    ...(value.resultBytes === undefined ? {} : { resultBytes: wireNumber(value.resultBytes) }),
    ...(value.resultExcerpt === undefined ? {} : { resultExcerpt: wireString(value.resultExcerpt) }) };
}
function snapshot(value: unknown): ConvergenceSnapshot {
  if (!wireObject(value) || ["planning", "handoff", "workActive", "goalActive", "debugActive", "debugInvestigating"].some(key => typeof value[key] !== "boolean"))
    throw new Error("Invalid Harness convergence snapshot.");
  wireString(value.workEvidence); wireString(value.goalContext);
  return { planning: value.planning === true, handoff: value.handoff === true, workActive: value.workActive === true,
    goalActive: value.goalActive === true, workEvidence: wireString(value.workEvidence), goalContext: wireString(value.goalContext),
    debugActive: value.debugActive === true, debugInvestigating: value.debugInvestigating === true };
}
process.on("message", async value => {
  if (!input(value)) return;
  if (value.operation === "host-result") {
    const pending = hostCalls.get(value.id);
    hostCalls.delete(value.id);
    if (!pending) return;
    if (wireObject(value.args) && value.args.ok === true) pending.resolve(value.args.value);
    else if (wireObject(value.args) && typeof value.args.error === "string")
      pending.reject(engine.refinementError(value.args.error, typeof value.args.kind === "string" ? value.args.kind : undefined));
    else pending.reject(new Error("Invalid Chat plugin host callback response."));
    return;
  }
  if (value.operation === "review-result") {
    const review = reviews.get(value.id);
    reviews.delete(value.id);
    if (!review) return;
    if (value.args === "continue" || value.args === "summarize" || value.args === "cancel") review.resolve(value.args);
    else review.reject(new Error("Host rejected Chat plugin review."));
    return;
  }
  try {
    if (value.operation.startsWith("summary-")) {
      let result: unknown;
      if (value.operation === "summary-start") {
        if (!wireObject(value.args) || !wireObject(value.args.archive) || summaries.size >= 64) throw new Error("Invalid summary admission.");
        const archive: SummaryArchive = { uri: wireString(value.args.archive.uri), sha256: wireString(value.args.archive.sha256), calls: wireNumber(value.args.archive.calls) };
        summaries.set(value.loopId, new engine.SummaryProjector(wireNumber(value.args.maxBytes), archive));
      } else {
        const projector = summaries.get(value.loopId);
        if (!projector) throw new Error("Summary projection is unavailable.");
        if (value.operation === "summary-close") summaries.delete(value.loopId);
        else if (value.operation === "summary-add" && Array.isArray(value.args)) for (const item of value.args) projector.add(descriptor(item));
        else if (value.operation === "summary-finish") result = projector.finish();
        else throw new Error("Unknown summary operation.");
      }
      reply({ id: value.id, result: { summarizing: false, value: result } }); return;
    }
    if (value.operation.startsWith("convergence-")) {
      let result: unknown;
      if (value.operation === "convergence-start") convergence.set(value.loopId, new engine.ChatConvergence(wireString(value.args)));
      else {
        const decision = convergence.get(value.loopId);
        if (!decision) throw new Error("Harness convergence is unavailable.");
        if (value.operation === "convergence-close") convergence.delete(value.loopId);
        else if (value.operation === "convergence-next") result = decision.next(snapshot(value.args)) ?? null;
        else throw new Error("Unknown Harness convergence operation.");
      }
      reply({ id: value.id, result: { summarizing: false, value: result } }); return;
    }
    if (value.operation.startsWith("context-")) {
      if (value.operation === "context-start") {
        if (contexts.has(value.loopId) || contexts.size >= 128 || !wireObject(value.args) || !Array.isArray(value.args.toolSchema))
          throw new Error("Invalid Chat plugin context admission.");
        const registry = new ContextWireRegistry();
        registry.sync(contextUpdate(value.args.update));
        const planner = new engine.ContextPlanner(wireStrings(value.args.messages).map(id => registry.message(id)),
          registry.automatic, value.args.toolSchema.map(wireMessage));
        contexts.set(value.loopId, { registry, planner });
        reply({ id: value.id, result: { summarizing: false } }); return;
      }
      const context = contexts.get(value.loopId);
      if (!context) throw new Error("Chat plugin context is unavailable.");
      const { registry, planner } = context;
      let result: unknown;
      if (value.operation === "context-close") contexts.delete(value.loopId);
      else if (value.operation === "context-checkpoint") context.rollback = planner.checkpoint();
      else if (value.operation === "context-restore") {
        if (!context.rollback) throw new Error("Chat context checkpoint is unavailable.");
        context.rollback(); context.rollback = undefined;
      } else {
        if (!wireObject(value.args)) throw new Error("Invalid Chat context invocation.");
        registry.sync(contextUpdate(value.args.update));
        const messages = wireStrings(value.args.messages).map(id => registry.message(id));
        const inputBudget = wireNumber(value.args.inputBudget);
        if (value.operation === "context-measure") {
          const measurement = await planner.measure(messages, inputBudget, {
            countMessage: async message => wireNumber(await callHost(value.loopId, "count-message", { id: registry.id(message) })),
            countTools: async () => wireNumber(await callHost(value.loopId, "count-tools", {})),
          });
          result = { measurement: registry.serializeMeasurement(measurement) };
        } else if (value.operation === "context-plan") {
          const plan = await planner.planAsync(messages, inputBudget, wireString(value.args.query), async (reference, query) => {
            const refined = await callHost(value.loopId, "refine", { id: registry.referenceId(reference), query });
            if (!wireObject(refined)) throw new Error("Invalid Chat context refinement response.");
            registry.sync(contextUpdate(refined.update));
            return wireStrings(refined.messages).map(id => {
              const message = registry.message(id), reference = registry.automatic.get(message);
              if (!reference) throw new Error("Refinement returned an unbound source.");
              return { message, reference };
            });
          }, registry.measurement(value.args.measurement), contextBaseline(value.args.baseline));
          result = { selected: [...plan.selected], receipt: plan.receipt, messages: messages.map(message => registry.id(message)),
            update: registry.snapshot() };
        } else throw new Error("Unknown Chat plugin context operation.");
      }
      reply({ id: value.id, result: { summarizing: false, value: result } }); return;
    }
    if (value.operation === "start") {
      if (loops.has(value.loopId) || !object(value.args) || loops.size >= 64) throw new Error("Invalid Chat plugin loop admission.");
      const config = value.args;
      if (typeof config.maxToolRounds !== "number" || typeof config.hardToolRoundLimit !== "number" && config.hardToolRoundLimit !== undefined
        || config.loopReviewAfterMs !== undefined && typeof config.loopReviewAfterMs !== "number"
        || config.loopExemptTools !== undefined && (!Array.isArray(config.loopExemptTools) || !config.loopExemptTools.every(item => typeof item === "string")))
        throw new Error("Invalid Chat plugin loop configuration.");
      const controller = new AbortController();
      const loop = engine.createLoop({
        maxToolRounds: config.maxToolRounds,
        hardToolRoundLimit: config.hardToolRoundLimit,
        loopReviewAfterMs: config.loopReviewAfterMs,
        loopExemptTools: config.loopExemptTools,
        onToolLoopNotice: (notice: ChatToolLoopNotice, signal: AbortSignal) => new Promise((resolve, reject) => {
          const id = String(++reviewId);
          const abort = () => { reviews.delete(id); reject(new Error("Chat plugin loop cancelled.")); };
          signal.addEventListener("abort", abort, { once: true });
          reviews.set(id, { resolve(value) { signal.removeEventListener("abort", abort); resolve(value); },
            reject(error) { signal.removeEventListener("abort", abort); reject(error); } });
          reply({ review: id, loopId: value.loopId, notice });
        }),
      });
      if (!loop || typeof loop.beforeRound !== "function" || typeof loop.record !== "function"
        || typeof loop.summarizing !== "boolean" || !Number.isSafeInteger(loop.limit) || loop.limit < 1)
        throw new Error("Chat plugin loop ABI is incompatible.");
      if (config.continuation !== undefined) {
        try {
          if (!loop.restoreCheckpoint) throw new Error("Selected Chat plugin does not support exact loop restore.");
          await loop.restoreCheckpoint(config.continuation);
        } catch (error) {
          controller.abort();
          await loop.close?.();
          throw error;
        }
      }
      loops.set(value.loopId, { loop, controller });
      reply({ id: value.id, result: { summarizing: loop.summarizing } });
      return;
    }
    const active = loops.get(value.loopId);
    if (!active) throw new Error("Chat plugin loop is unavailable.");
    if (value.operation === "record") {
      const args = value.args;
      if (!object(args) || typeof args.name !== "string" || typeof args.arguments !== "string"
        || typeof args.result !== "string" || typeof args.succeeded !== "boolean")
        throw new Error("Invalid Chat plugin tool observation.");
      const tool = object(args.tool)
        ? { name: args.name, label: typeof args.tool.label === "string" ? args.tool.label : undefined,
          execution: args.tool.execution === "parallel-read" ? "parallel-read" as const : undefined,
          description: "", parameters: {}, execute: async () => "" } : undefined;
      active.loop.record(tool, args.name, args.arguments, args.result, args.succeeded);
    } else if (value.operation === "before-round") {
      if (!Number.isSafeInteger(value.args) || typeof value.args !== "number" || value.args < 0)
        throw new Error("Invalid Chat plugin inference round.");
      await active.loop.beforeRound(value.args, active.controller.signal);
    } else if (value.operation === "checkpoint") {
      if (active.controller.signal.aborted) throw new Error("Cancelled Chat plugin loop cannot checkpoint.");
      if (!active.loop.checkpoint) throw new Error("Selected Chat plugin does not support exact loop checkpoints.");
      const checkpoint = await active.loop.checkpoint();
      reply({ id: value.id, result: { summarizing: active.loop.summarizing, value: checkpoint } });
      return;
    } else if (value.operation === "close") {
      active.controller.abort();
      loops.delete(value.loopId);
      await active.loop.close?.();
    } else if (value.operation === "cancel") {
      active.controller.abort();
    } else throw new Error("Unknown Chat plugin operation.");
    reply({ id: value.id, result: { summarizing: active.loop.summarizing } });
  } catch (error) {
    reply({ id: value.id, error: error instanceof Error ? error.message : "Chat plugin execution failed.", errorKind: engine.errorKind(error) });
  }
});
process.on("disconnect", () => {
  for (const active of loops.values()) active.controller.abort();
  for (const review of reviews.values()) review.reject(new Error("Chat plugin host disconnected."));
  for (const pending of hostCalls.values()) pending.reject(new Error("Chat plugin host disconnected."));
  process.exitCode = loops.size || contexts.size || summaries.size || convergence.size ? 1 : 0;
});
reply({ ready: true, abi: "pkm.chat.engine/v2" });
