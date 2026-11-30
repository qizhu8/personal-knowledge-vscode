import { createHash } from "node:crypto";
import type { ApiChatMessage, ChatInputBaseline, ChatInputTokenCounter } from "./api-chat-client";
import { ChatPluginExecutionError } from "./api-chat-client";
import { ContextBudgetExceededError, contextInputBound, AUTOMATIC_KNOWLEDGE_INPUT_BUDGET, type AutomaticChatContext, type ChatContextService, type ContextTokenMeasurement } from "./chat-context";
import { estimateInputTokens } from "./api-chat-models";
import { ContextWireRegistry, contextUpdate, contextReceipt, wireObject, wireString, wireStrings } from "./chat-plugin-context-wire";
import type { ChatPluginHost } from "./chat-plugin-host";

const hash = (message: ApiChatMessage) => createHash("sha256").update(JSON.stringify(message)).digest("hex");

export function createPluginContextPlanner(host: ChatPluginHost, messages: ApiChatMessage[],
  automatic: Map<ApiChatMessage, AutomaticChatContext>, schema: ApiChatMessage[], signal?: AbortSignal): ChatContextService {
  const registry = new ContextWireRegistry(automatic);
  const ids = messages.map(message => registry.id(message));
  const derived = new Set<string>();
  let counter: ChatInputTokenCounter | undefined;
  const counts = new Map<ApiChatMessage, { hash: string; tokens: number }>();
  let toolCount: number | undefined;
  const resource = host.createResource("context-start", "context-close",
    { update: registry.snapshot(), messages: ids, toolSchema: schema }, async (operation, args) => {
      if (operation === "count-tools") {
        if (!counter) throw new Error("No owning model token counter is active.");
        return toolCount = await counter.countTools();
      }
      if (!wireObject(args)) throw new Error("Invalid Chat context host callback.");
      const message = registry.message(wireString(args.id));
      if (operation === "count-message") {
        if (!counter) throw new Error("No owning model token counter is active.");
        const tokens = await counter.countMessage(message);
        counts.set(message, { hash: hash(message), tokens });
        return tokens;
      }
      if (operation !== "refine") throw new Error("Unknown Chat context host callback.");
      const reference = automatic.get(message);
      if (!reference?.refine) throw new Error("The owning host has no refinement for this source.");
      const refined = reference.refine(args.query === undefined ? undefined : wireString(args.query));
      for (const item of refined) {
        if (item.message.role !== "system" || item.message.images?.length || item.message.tool_calls || item.message.tool_call_id)
          throw new Error("Refinement can only supply untrusted reference text.");
        automatic.set(item.message, item.reference);
      }
      const messages = refined.map(item => registry.id(item.message));
      return { messages, update: registry.snapshot() };
    }, signal);
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const next = queue.then(work);
    queue = next.then(() => undefined, () => undefined);
    return next.catch(error => {
      if (error instanceof ChatPluginExecutionError && error.kind === "context-budget") throw new ContextBudgetExceededError(error.message);
      throw error;
    });
  }
  return {
    checkpoint() {
      return serial(async () => {
        const before = new Map(automatic);
        const beforeDerived = new Set(derived);
        await resource.invoke("context-checkpoint", {});
        return async () => {
          automatic.clear(); for (const [message, reference] of before) automatic.set(message, reference);
          derived.clear(); for (const id of beforeDerived) derived.add(id);
          await serial(async () => { await resource.invoke("context-restore", {}); });
        };
      });
    },
    measure(roundMessages, inputBudget, owningCounter) {
      return serial(async () => {
        const messages = roundMessages.map(message => registry.id(message));
        counter = owningCounter;
        counts.clear(); toolCount = undefined;
        try {
          const result = await resource.invoke("context-measure", { update: registry.snapshot(), messages, inputBudget });
          if (!wireObject(result)) throw new Error("Chat plugin returned an invalid measurement.");
          const measurement = registry.measurement(result.measurement);
          if (measurement && (measurement.tools !== toolCount || [...measurement.messages].some(([message, count]) => {
            const original = counts.get(message); return !original || original.hash !== count.hash || original.tokens !== count.tokens;
          }))) throw new Error("Chat plugin changed authoritative model token counts.");
          return measurement;
        } finally { counter = undefined; }
      });
    },
    plan(roundMessages: ApiChatMessage[], inputBudget: number, query: string, measurement?: ContextTokenMeasurement, baseline?: ChatInputBaseline) {
      return serial(async () => {
        const messages = roundMessages.map(message => registry.id(message));
        const lastGroup = roundMessages.map((message, index) => message.tool_calls?.length ? index : -1).reduce((last, index) => Math.max(last, index), -1);
        const required = messages.filter((id, index) => !derived.has(id) && !automatic.has(roundMessages[index])
          && !(index < lastGroup && (roundMessages[index].role === "tool" || roundMessages[index].tool_calls?.length)));
        const result = await resource.invoke("context-plan", { update: registry.snapshot(), messages, inputBudget, query,
          measurement: registry.serializeMeasurement(measurement), baseline });
        if (!wireObject(result)) throw new Error("Chat plugin returned an invalid plan.");
        const update = contextUpdate(result.update);
        for (const item of update.messages) {
          const original = registry.lookup(item.id);
          if (original) {
            if (JSON.stringify(original) !== JSON.stringify(item.message)) throw new Error("Chat plugin attempted to replace original context evidence.");
          } else {
            if (item.message.role !== "system" || item.message.tool_calls || item.message.tool_call_id || item.message.images?.length)
              throw new Error("Chat plugin can only propose derived context text, not dialogue, tools or images.");
            registry.bind(item.id, item.message);
            derived.add(item.id);
          }
        }
        const plannedIds = wireStrings(result.messages), planned = plannedIds.map(id => registry.message(id));
        if (new Set(plannedIds).size !== plannedIds.length || required.some(id => !plannedIds.includes(id)))
          throw new Error("Chat plugin omitted or duplicated required host context.");
        const receipt = contextReceipt(result.receipt);
        if (receipt.inputBudget !== inputBudget || receipt.manifest.length !== planned.length
          || receipt.toolSchemaHash !== createHash("sha256").update(JSON.stringify(schema)).digest("hex")
          || planned.some((message, index) => receipt.manifest[index].hash !== hash(message) || receipt.manifest[index].role !== message.role))
          throw new Error("Chat plugin context receipt does not match the admitted payload.");
        if (contextInputBound(planned, schema, measurement, baseline) > inputBudget)
          throw new ContextBudgetExceededError("Chat plugin context exceeds the host's authoritative input budget.");
        if (planned.some(message => automatic.get(message)?.isCurrent?.() === false))
          throw new ContextBudgetExceededError("A selected context source changed during plugin planning; no stale source was admitted.");
        for (const id of update.removedAutomatic) automatic.delete(registry.message(id));
        for (const item of update.automatic) {
          const message = registry.message(item.id), original = automatic.get(message), reference = item.reference;
          if (original && (JSON.stringify(original.ids) !== JSON.stringify(reference.ids)
            || original.budget && original.budget !== reference.budget)) throw new Error("Chat plugin changed authoritative source identity or budget.");
          automatic.set(message, { ids: reference.ids, priority: reference.priority, budget: reference.budget,
            groupId: reference.groupId, preferRefinement: reference.preferRefinement,
            ...(reference.canRefine && original?.refine ? { refine: original.refine } : {}),
            ...(original?.isCurrent ? { isCurrent: original.isCurrent } : { isCurrent: () => reference.current }) });
        }
        if (estimateInputTokens(planned.filter(message => automatic.get(message)?.budget === "knowledge")) > AUTOMATIC_KNOWLEDGE_INPUT_BUDGET)
          throw new ContextBudgetExceededError("Chat plugin exceeded the host's automatic knowledge budget.");
        roundMessages.splice(0, roundMessages.length, ...planned);
        return { selected: new Set(wireStrings(result.selected)), receipt };
      });
    },
  };
}
