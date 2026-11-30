import { randomUUID } from "node:crypto";
import type { ApiChatMessage, ChatInputBaseline } from "./api-chat-client";
import type { AutomaticChatContext, ContextPlanReceipt, ContextTokenMeasurement } from "./chat-context";

export interface WireReference {
  ids: string[]; priority: number; budget?: "knowledge"; groupId?: string;
  preferRefinement?: boolean; canRefine: boolean; current: boolean;
}
export interface ContextUpdate {
  messages: Array<{ id: string; message: ApiChatMessage }>;
  automatic: Array<{ id: string; reference: WireReference }>;
  removedAutomatic: string[];
}
export const wireObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
export function wireString(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid Chat context string.");
  return value;
}
export function wireNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid Chat context count.");
  return value;
}
export function wireStrings(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error("Invalid Chat context identifiers.");
  return value.map(wireString);
}
function choice<T extends string>(value: unknown, values: readonly T[]): T {
  function matches(item: unknown): item is T { return typeof item === "string" && values.some(value => item === value); }
  if (!matches(value)) throw new Error("Invalid Chat context enum.");
  return value;
}
function assertWireMessage(value: unknown): asserts value is ApiChatMessage {
  if (!wireObject(value) || Object.keys(value).some(key => !["role", "content", "images", "tool_call_id", "tool_calls"].includes(key))) throw new Error("Invalid Chat context message.");
  const message: ApiChatMessage = { role: choice(value.role, ["system", "user", "assistant", "tool"]),
    content: wireString(value.content) };
  if (value.tool_call_id !== undefined) message.tool_call_id = wireString(value.tool_call_id);
  if (value.tool_calls !== undefined) {
    if (!Array.isArray(value.tool_calls)) throw new Error("Invalid Chat context calls.");
    message.tool_calls = value.tool_calls.map(call => {
      if (!wireObject(call) || call.type !== "function" || !wireObject(call.function)) throw new Error("Invalid Chat context call.");
      return { id: wireString(call.id), type: "function", function: {
        name: wireString(call.function.name), arguments: wireString(call.function.arguments) } };
    });
  }
  if (value.images !== undefined) {
    if (!Array.isArray(value.images)) throw new Error("Invalid Chat context images.");
    message.images = value.images.map(image => {
      if (!wireObject(image)) throw new Error("Invalid Chat context image.");
      return { label: wireString(image.label), mimeType: choice(image.mimeType, ["image/png", "image/jpeg"]),
        dataBase64: wireString(image.dataBase64) };
    });
  }
}
export function wireMessage(value: unknown): ApiChatMessage {
  assertWireMessage(value);
  // Preserve insertion order: transport/context receipts hash the original JSON bytes.
  return value;
}
export function wireReference(value: unknown): WireReference {
  if (!wireObject(value) || typeof value.canRefine !== "boolean" || typeof value.current !== "boolean"
    || typeof value.priority !== "number" || !Number.isFinite(value.priority)) throw new Error("Invalid Chat context reference.");
  return { ids: wireStrings(value.ids), priority: value.priority, canRefine: value.canRefine, current: value.current,
    ...(value.budget !== undefined ? { budget: choice(value.budget, ["knowledge"] as const) } : {}),
    ...(value.groupId !== undefined ? { groupId: wireString(value.groupId) } : {}),
    ...(value.preferRefinement !== undefined ? { preferRefinement: value.preferRefinement === true } : {}) };
}
export function contextUpdate(value: unknown): ContextUpdate {
  if (!wireObject(value) || !Array.isArray(value.messages) || !Array.isArray(value.automatic)) throw new Error("Invalid Chat context update.");
  const messages = value.messages.map(item => {
    if (!wireObject(item)) throw new Error("Invalid Chat context identity.");
    return { id: wireString(item.id), message: wireMessage(item.message) };
  });
  const automatic = value.automatic.map(item => {
    if (!wireObject(item)) throw new Error("Invalid Chat context reference identity.");
    return { id: wireString(item.id), reference: wireReference(item.reference) };
  });
  if (new Set(messages.map(item => item.id)).size !== messages.length
    || new Set(automatic.map(item => item.id)).size !== automatic.length) throw new Error("Duplicate Chat context identity.");
  return { messages, automatic, removedAutomatic: wireStrings(value.removedAutomatic) };
}
export function contextBaseline(value: unknown): ChatInputBaseline | undefined {
  if (value === undefined) return undefined;
  if (!wireObject(value)) throw new Error("Invalid Chat context baseline.");
  return { inputTokens: wireNumber(value.inputTokens), outputTokens: wireNumber(value.outputTokens), messageHashes: wireStrings(value.messageHashes) };
}
export function contextReceipt(value: unknown): ContextPlanReceipt {
  if (!wireObject(value) || value.schema !== "pkm.chat.context-plan/v1" || !Array.isArray(value.manifest))
    throw new Error("Invalid Chat plugin context receipt.");
  const receipt: ContextPlanReceipt = {
    schema: value.schema, estimatedBefore: wireNumber(value.estimatedBefore), estimatedAfter: wireNumber(value.estimatedAfter),
    inputBudget: wireNumber(value.inputBudget), refinements: wireNumber(value.refinements),
    stopReason: choice(value.stopReason, ["fits", "selected-subset", "refinement-limit", "candidate-limit", "no-progress", "deadline", "stale-source"]),
    omittedIds: wireStrings(value.omittedIds), unresolved: wireStrings(value.unresolved), toolSchemaHash: wireString(value.toolSchemaHash),
    manifest: value.manifest.map(item => {
      if (!wireObject(item)) throw new Error("Invalid Chat context manifest.");
      return { role: choice(item.role, ["system", "user", "assistant", "tool"]), hash: wireString(item.hash),
        referenceIds: wireStrings(item.referenceIds), callIds: wireStrings(item.callIds) };
    }),
  };
  if (value.measuredInput !== undefined) {
    if (!wireObject(value.measuredInput)) throw new Error("Invalid measured Chat context.");
    receipt.measuredInput = { inputTokens: wireNumber(value.measuredInput.inputTokens),
      countingMethod: choice(value.measuredInput.countingMethod, ["vscode-countTokens-plus-overhead", "mixed-token-counts-and-byte-bounds", "provider-usage-plus-byte-bound"]) };
  }
  if (value.automaticKnowledge !== undefined) {
    if (!wireObject(value.automaticKnowledge) || value.automaticKnowledge.countingMethod !== "utf8-byte-upper-bound") throw new Error("Invalid automatic context accounting.");
    receipt.automaticKnowledge = { inputBudget: wireNumber(value.automaticKnowledge.inputBudget),
      estimatedBefore: wireNumber(value.automaticKnowledge.estimatedBefore), estimatedAfter: wireNumber(value.automaticKnowledge.estimatedAfter),
      countingMethod: value.automaticKnowledge.countingMethod };
  }
  return receipt;
}

export class ContextWireRegistry {
  constructor(readonly automatic = new Map<ApiChatMessage, AutomaticChatContext>()) {}
  private readonly messages = new Map<string, ApiChatMessage>();
  private readonly ids = new WeakMap<ApiChatMessage, string>();
  private readonly references = new WeakMap<AutomaticChatContext, string>();
  private readonly sentMessages = new Map<string, string>();
  private readonly sentReferences = new Map<string, string>();
  entries(): IterableIterator<[string, ApiChatMessage]> { return this.messages.entries(); }
  lookup(id: string): ApiChatMessage | undefined { return this.messages.get(id); }
  bind(id: string, message: ApiChatMessage): void {
    if (this.messages.has(id)) throw new Error("Chat context identity is already bound.");
    this.messages.set(id, message); this.ids.set(message, id);
  }
  id(message: ApiChatMessage): string {
    let id = this.ids.get(message);
    if (!id) { id = randomUUID(); this.ids.set(message, id); this.messages.set(id, message); }
    return id;
  }
  message(id: string): ApiChatMessage {
    const message = this.messages.get(id);
    if (!message) throw new Error("Unknown Chat context message identity.");
    return message;
  }
  referenceId(reference: AutomaticChatContext): string {
    const id = this.references.get(reference);
    if (!id) throw new Error("Unknown Chat context refinement identity.");
    return id;
  }
  sync(update: ContextUpdate): void {
    for (const { id, message } of update.messages) {
      const existing = this.messages.get(id);
      if (existing) Object.assign(existing, message, { images: message.images, tool_calls: message.tool_calls, tool_call_id: message.tool_call_id });
      else { this.messages.set(id, message); this.ids.set(message, id); }
    }
    for (const id of update.removedAutomatic) this.automatic.delete(this.message(id));
    for (const { id, reference } of update.automatic) {
      const value: AutomaticChatContext = { ...reference,
        isCurrent: () => reference.current,
        ...(reference.canRefine ? { refine: () => { throw new Error("Context refinement requires its owning host."); } } : {}) };
      this.automatic.set(this.message(id), value); this.references.set(value, id);
    }
  }
  snapshot(): ContextUpdate {
    for (const message of this.automatic.keys()) this.id(message);
    const messages = [...this.messages].filter(([id, message]) => {
      const bytes = JSON.stringify(message);
      if (this.sentMessages.get(id) === bytes) return false;
      this.sentMessages.set(id, bytes); return true;
    }).map(([id, message]) => ({ id, message }));
    const all = [...this.automatic].map(([message, reference]) => ({ id: this.id(message), reference: {
        ids: reference.ids, priority: reference.priority, canRefine: !!reference.refine, current: reference.isCurrent?.() !== false,
        ...(reference.budget ? { budget: reference.budget } : {}), ...(reference.groupId ? { groupId: reference.groupId } : {}),
        ...(reference.preferRefinement !== undefined ? { preferRefinement: reference.preferRefinement } : {}),
      } }));
    const ids = new Set(all.map(item => item.id));
    const removedAutomatic = [...this.sentReferences.keys()].filter(id => !ids.has(id));
    for (const id of removedAutomatic) this.sentReferences.delete(id);
    const automatic = all.filter(item => {
      const bytes = JSON.stringify(item.reference);
      if (this.sentReferences.get(item.id) === bytes) return false;
      this.sentReferences.set(item.id, bytes); return true;
    });
    return { messages, automatic, removedAutomatic };
  }
  measurement(value: unknown): ContextTokenMeasurement | undefined {
    if (value === undefined || value === null) return undefined;
    if (!wireObject(value) || !Array.isArray(value.messages)) throw new Error("Invalid Chat context measurement.");
    return { tools: wireNumber(value.tools), messages: new Map(value.messages.map(item => {
      if (!wireObject(item)) throw new Error("Invalid Chat context token measurement.");
      return [this.message(wireString(item.id)), { hash: wireString(item.hash), tokens: wireNumber(item.tokens) }];
    })) };
  }
  serializeMeasurement(value: ContextTokenMeasurement | undefined): unknown {
    return value ? { tools: value.tools, messages: [...value.messages].map(([message, count]) => ({ id: this.id(message), ...count })) } : null;
  }
}
