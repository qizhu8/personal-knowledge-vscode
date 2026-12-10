import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ChatTurnToolError, type ChatTurnToolPort } from "./chat-turn.js";
import type { ModelProviderTool } from "./model-provider-contracts.js";

const text = z.string().min(1).max(4096);
export const portalExecutionContext = z.strictObject({
  schema: z.literal("pkm.portal.execution-context/v1"),
  backendId: text, machineId: text, accountId: text,
  root: text, cwd: text,
  // Identifies the receiver's environment snapshot; never contains its values.
  environmentId: text, sessionId: text, authorityId: text,
  authorityRevision: z.number().int().safe().positive(),
  epoch: z.string().uuid(),
});
export type PortalExecutionContext = z.infer<typeof portalExecutionContext>;
export interface PortalExecutionPeer { backendId: string; accountId: string }
export type PortalTransportSettlement =
  | { status: "complete"; value: unknown }
  | { status: "failed" | "unknown"; error: Error };
export interface PortalObservedRequest {
  result: Promise<unknown>;
  settled: Promise<PortalTransportSettlement>;
}
export interface PortalExecutionTransport {
  readonly peer: Readonly<PortalExecutionPeer>;
  readonly connected: boolean;
  readonly signal: AbortSignal;
  request(method: string, input: unknown, signal: AbortSignal): Promise<unknown>;
  requestObserved?(method: string, input: unknown, signal: AbortSignal): PortalObservedRequest;
  serve(handler: (method: string, input: unknown, signal: AbortSignal) => Promise<unknown>): void;
  close(): void;
}
export interface PortalExecutionTool extends ModelProviderTool {
  execute(arguments_: Record<string, unknown>, signal: AbortSignal): Promise<string>;
  executeObserved?(arguments_: Record<string, unknown>, signal: AbortSignal): {
    result: Promise<string>;
    settled: Promise<PortalToolSettlement>;
  };
}
export interface PortalToolSettlement {
  outcome: "complete" | "failed" | "cancelled" | "unknown";
  evidence: string[];
  reason?: string;
}
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const portalDevelopmentTask = z.strictObject({
  sourceRoot: text, projectId: text, workItemId: text, attemptId: text, chatId: text, agentId: text,
  specificationDigest: digest, inputDigest: digest, executionContextDigest: digest,
});
export type PortalDevelopmentTask = z.infer<typeof portalDevelopmentTask>;
const settlementSchema = z.strictObject({
  outcome: z.enum(["complete", "failed", "cancelled", "unknown"]),
  evidence: z.array(text).max(64), reason: text.optional(),
}).refine(value => value.outcome === "complete" ? value.evidence.length > 0 : !!value.reason);
const catalogSchema = z.array(z.strictObject({
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,199}$/),
  description: z.string().max(16000), parameters: z.record(z.string(), z.json()),
  actualSettlement: z.literal("v1").optional(),
})).max(256);
const ownerSchema = z.strictObject({ actor: text, turnId: text });
type Owner = z.infer<typeof ownerSchema>;
const selectionSchema = z.strictObject({
  context: portalExecutionContext, owner: ownerSchema, selectionId: z.string().uuid(),
});
const invocationSchema = selectionSchema.extend({
  requestId: z.string().uuid(), name: text, arguments: z.record(z.string(), z.json()),
});
const observedInvocationSchema = invocationSchema.extend({ developmentTask: portalDevelopmentTask });
const observedReceiptSchema = z.strictObject({
  schema: z.literal("pkm.portal.actual-execution-receipt/v1"),
  ...observedInvocationSchema.omit({ arguments: true }).shape,
  argumentsDigest: digest, settlement: settlementSchema, content: z.string().max(96000).optional(),
});
export type PortalActualExecutionReceipt = z.infer<typeof observedReceiptSchema>;
export interface PortalObservedExecution {
  result: Promise<PortalActualExecutionReceipt>;
  settled: Promise<
    { status: "complete"; receipt: PortalActualExecutionReceipt }
    | { status: "failed" | "unknown"; reason: string }
  >;
}
const same = (left: unknown, right: unknown): boolean => {
  const canonical = (value: unknown): string => Array.isArray(value) ? `[${value.map(canonical)}]`
    : value && typeof value === "object" ? `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}` : JSON.stringify(value);
  return canonical(left) === canonical(right);
};
const unavailable = () => new ChatTurnToolError("not-committed", "PORTAL_TARGET_UNAVAILABLE");
const argumentsDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/**
 * Receiver-side composition over its existing ordinary executors. Pairing,
 * transport authentication and advertised tools confer no execution permission.
 */
export class PortalExecutionHost {
  readonly context: Readonly<PortalExecutionContext>;
  private readonly selections = new Map<string, Owner>();
  private readonly used = new Set<string>();
  constructor(private readonly options: {
    transport: PortalExecutionTransport;
    context: Omit<PortalExecutionContext, "schema" | "epoch">;
    tools: readonly PortalExecutionTool[];
    assertCurrent(context: Readonly<PortalExecutionContext>): void;
    authorize(request: {
      peer: Readonly<PortalExecutionPeer>; context: Readonly<PortalExecutionContext>;
      owner: Owner; action: "select" | "execute"; name?: string;
      arguments?: Readonly<Record<string, unknown>>; requestId?: string;
      developmentTask?: Readonly<PortalDevelopmentTask>;
    }, signal: AbortSignal): Promise<boolean>;
    recordActualSettlement?(receipt: PortalActualExecutionReceipt, peer: Readonly<PortalExecutionPeer>): Promise<void> | void;
  }) {
    this.context = Object.freeze(portalExecutionContext.parse({
      ...options.context, schema: "pkm.portal.execution-context/v1", epoch: randomUUID(),
    }));
    const descriptors = catalogSchema.parse(options.tools.map(({ name, description, parameters, executeObserved }) =>
      ({ name, description, parameters, ...(executeObserved ? { actualSettlement: "v1" } : {}) })));
    if (new Set(descriptors.map(tool => tool.name)).size !== descriptors.length) throw unavailable();
    const tools = new Map(options.tools.map(tool => [tool.name, tool]));
    options.transport.serve(async (method, input, signal) => {
      this.check(signal);
      if (method === "describe") return { context: this.context };
      if (method === "select") {
        const request = z.strictObject({ context: portalExecutionContext, owner: ownerSchema }).parse(input);
        if (!same(request.context, this.context)) throw unavailable();
        if (!await options.authorize({ peer: options.transport.peer, context: this.context, owner: request.owner, action: "select" }, signal))
          throw new ChatTurnToolError("not-committed", "PORTAL_AUTHORITY_DENIED");
        this.check(signal);
        if (this.selections.size >= 1000) throw unavailable();
        const selectionId = randomUUID();
        this.selections.set(selectionId, request.owner);
        return { context: this.context, owner: request.owner, selectionId, tools: descriptors };
      }
      if (method !== "execute" && method !== "execute-observed") throw unavailable();
      const observed = method === "execute-observed" ? observedInvocationSchema.parse(input) : undefined;
      const request = observed ?? invocationSchema.parse(input);
      const developmentTask = observed?.developmentTask;
      const inputArgumentsDigest = developmentTask ? argumentsDigest(request.arguments) : undefined;
      const owner = this.selections.get(request.selectionId);
      const tool = tools.get(request.name);
      if (!owner || !same(owner, request.owner) || !same(request.context, this.context) || !tool
        || developmentTask && (developmentTask.chatId !== request.owner.turnId || !tool.executeObserved)
        || this.used.has(request.requestId) || this.used.size >= 10000) throw unavailable();
      // Burn before asynchronous review: concurrent delivery and denied attempts cannot replay.
      this.used.add(request.requestId);
      if (!await options.authorize({ peer: options.transport.peer, context: this.context, owner,
        action: "execute", name: request.name, arguments: request.arguments, requestId: request.requestId,
        ...(developmentTask ? { developmentTask } : {}) }, signal))
        throw new ChatTurnToolError("not-committed", "PORTAL_AUTHORITY_DENIED");
      if (developmentTask) {
        let started = false;
        try {
          this.check(signal);
          started = true;
          const execution = tool.executeObserved!(request.arguments, signal);
          const result = execution.result.then(content => ({ content }), () => ({}));
          const settlement = settlementSchema.parse(await execution.settled);
          const completed = await result;
          if (settlement.outcome === "complete" && !("content" in completed))
            throw new Error("Complete actual settlement requires a successful tool result.");
          const receipt = observedReceiptSchema.parse({
            schema: "pkm.portal.actual-execution-receipt/v1", context: this.context, owner,
            selectionId: request.selectionId, requestId: request.requestId, name: request.name,
            developmentTask, argumentsDigest: inputArgumentsDigest, settlement, ...completed,
          });
          await options.recordActualSettlement?.(receipt, options.transport.peer);
          return receipt;
        } catch {
          if (!started) {
            const receipt = observedReceiptSchema.parse({
              schema: "pkm.portal.actual-execution-receipt/v1", context: this.context, owner,
              selectionId: request.selectionId, requestId: request.requestId, name: request.name,
              developmentTask, argumentsDigest: inputArgumentsDigest,
              settlement: { outcome: "failed", evidence: ["The actual receiver producer was not started."],
                reason: "Receiver authority or caller lifetime ended before effects started." },
            });
            try { await options.recordActualSettlement?.(receipt, options.transport.peer); }
            catch { throw new ChatTurnToolError("unknown", "PORTAL_OUTCOME_UNKNOWN"); }
            return receipt;
          }
          throw new ChatTurnToolError("unknown", "PORTAL_OUTCOME_UNKNOWN");
        }
      }
      this.check(signal);
      let content: string;
      try {
        content = await tool.execute(request.arguments, signal);
        this.check(signal);
        if (typeof content !== "string" || Buffer.byteLength(content) > 96000) throw new Error("Invalid output");
      } catch {
        throw new ChatTurnToolError("unknown", "PORTAL_OUTCOME_UNKNOWN");
      }
      return { schema: "pkm.portal.execution-receipt/v1", context: this.context, owner,
        selectionId: request.selectionId, requestId: request.requestId, name: request.name, content };
    });
  }
  private check(signal: AbortSignal): void {
    if (!this.options.transport.connected || signal.aborted) throw unavailable();
    if ((this.options.assertCurrent(this.context) as unknown) !== undefined) throw unavailable();
  }
}

/**
 * Native, per-turn selection. A failed/revoked remote selection stays remote and
 * unavailable until an explicit local selection. It never falls back or retries.
 */
export class PortalExecutionSelection {
  private generation = 0;
  private mode: "local" | "remote" = "local";
  private selected?: {
    transport: PortalExecutionTransport; context: PortalExecutionContext; owner: Owner;
    selectionId: string; tools: z.infer<typeof catalogSchema>; generation: number;
  };
  private pending = 0;
  private uncertain = 0;
  private readonly sent = new Set<string>();
  private change = new AbortController();
  constructor(private readonly options: {
    /** Sender-side data-sharing authority, independent of receiver execution approval. */
    authorizeDisclosure(request: {
      context: Readonly<PortalExecutionContext>; owner: Owner; name: string;
      arguments: Readonly<Record<string, unknown>>; requestId: string;
    }, signal: AbortSignal): Promise<boolean>;
  }) {}
  get remote(): boolean { return this.mode === "remote"; }
  activity(): number { return this.pending + this.uncertain; }
  useLocal(): void {
    this.change.abort(); this.change = new AbortController();
    this.generation++; this.mode = "local"; this.selected = undefined;
  }
  /** Call synchronously when the user selects a remote target, before dialing it. */
  beginRemoteSelection(): void { this.useLocal(); this.mode = "remote"; }
  async select(transport: PortalExecutionTransport, expectedContext: PortalExecutionContext, owner: Owner,
    signal: AbortSignal): Promise<void> {
    this.beginRemoteSelection();
    const generation = this.generation;
    const context = portalExecutionContext.parse(expectedContext);
    owner = ownerSchema.parse(owner);
    if (!transport.connected || transport.peer.backendId !== context.backendId || transport.peer.accountId !== context.accountId)
      throw unavailable();
    const response = z.strictObject({ ...selectionSchema.shape, tools: catalogSchema }).parse(
      await transport.request("select", { context, owner }, AbortSignal.any([signal, this.change.signal])));
    if (generation !== this.generation || !transport.connected || !same(response.context, context) || !same(response.owner, owner))
      throw unavailable();
    this.selected = { transport, ...response, generation };
  }
  async describe(transport: PortalExecutionTransport, signal: AbortSignal): Promise<PortalExecutionContext> {
    const response = z.strictObject({ context: portalExecutionContext }).parse(await transport.request("describe", {}, signal));
    if (transport.peer.backendId !== response.context.backendId || transport.peer.accountId !== response.context.accountId) throw unavailable();
    return response.context;
  }
  private current(owner?: Owner) {
    const value = this.selected;
    if (!this.remote || !value || value.generation !== this.generation || !value.transport.connected
      || owner && !same(owner, value.owner)) throw unavailable();
    return value;
  }
  async modelTools(actor: string, turnId: string): Promise<ModelProviderTool[]> {
    return structuredClone(this.current({ actor, turnId }).tools.map(({ actualSettlement: _, ...tool }) => tool));
  }
  async contextReceipt(): Promise<Readonly<PortalExecutionContext>> {
    const selected = this.current();
    const context = await this.describe(selected.transport, this.change.signal);
    if (this.current() !== selected || !same(context, selected.context)) throw unavailable();
    return Object.freeze(context);
  }
  /** Captures the selection epoch for leaf executors and their read-cache keys. */
  fence(): () => void {
    const generation = this.generation;
    return () => {
      if (generation !== this.generation) throw unavailable();
      if (this.remote) this.current();
    };
  }
  async executeTool(name: string, args: Record<string, unknown>, signal: AbortSignal, requestId: string = randomUUID()) {
    const selected = this.current();
    if (!selected.tools.some(tool => tool.name === name)) throw new ChatTurnToolError("not-committed", "PORTAL_TOOL_UNAVAILABLE");
    const { transport, context, owner, selectionId } = selected;
    const combined = AbortSignal.any([signal, this.change.signal, transport.signal]);
    if (combined.aborted) throw unavailable();
    args = z.record(z.string(), z.json()).parse(args);
    if (!await this.options.authorizeDisclosure({ context, owner, name, arguments: structuredClone(args), requestId }, combined))
      throw new ChatTurnToolError("not-committed", "PORTAL_DISCLOSURE_DENIED");
    if (combined.aborted || this.current() !== selected) throw unavailable();
    if (this.sent.has(requestId) || this.sent.size >= 10000) throw unavailable();
    this.sent.add(requestId);
    this.pending++;
    let response: unknown;
    try {
      response = await transport.request("execute", { context, owner, selectionId, requestId, name, arguments: args }, combined);
    } catch (error) {
      if (error instanceof ChatTurnToolError) throw error;
      throw new ChatTurnToolError("unknown", "PORTAL_OUTCOME_UNKNOWN");
    } finally { this.pending--; }
    // A reply from an old selection is not evidence for the current target.
    try { if (this.current() !== selected) throw unavailable(); }
    catch { throw new ChatTurnToolError("unknown", "PORTAL_OUTCOME_UNKNOWN"); }
    const receipt = z.strictObject({
      schema: z.literal("pkm.portal.execution-receipt/v1"), ...invocationSchema.omit({ arguments: true }).shape,
      content: z.string().max(96000),
    }).safeParse(response);
    if (!receipt.success || !same(receipt.data.context, context) || !same(receipt.data.owner, owner)
      || receipt.data.selectionId !== selectionId || receipt.data.requestId !== requestId || receipt.data.name !== name)
      throw new ChatTurnToolError("unknown", "PORTAL_RECEIPT_MISMATCH");
    return receipt.data;
  }
  executeToolObserved(name: string, args: Record<string, unknown>, signal: AbortSignal,
    developmentTask: PortalDevelopmentTask, requestId: string = randomUUID()): PortalObservedExecution {
    let resolve!: (value: Awaited<PortalObservedExecution["settled"]>) => void;
    const settled = new Promise<Awaited<PortalObservedExecution["settled"]>>(done => { resolve = done; });
    let dispatched = false;
    const result = (async () => {
      const selected = this.current();
      const { transport, context, owner, selectionId } = selected;
      if (!transport.requestObserved || !selected.tools.some(tool => tool.name === name && tool.actualSettlement === "v1"))
        throw unavailable();
      developmentTask = portalDevelopmentTask.parse(developmentTask);
      if (developmentTask.chatId !== owner.turnId) throw unavailable();
      args = z.record(z.string(), z.json()).parse(args);
      const combined = AbortSignal.any([signal, this.change.signal, transport.signal]);
      if (combined.aborted) throw unavailable();
      if (!await this.options.authorizeDisclosure({ context, owner, name, arguments: structuredClone(args), requestId }, combined))
        throw new ChatTurnToolError("not-committed", "PORTAL_DISCLOSURE_DENIED");
      if (combined.aborted || this.current() !== selected || this.sent.has(requestId) || this.sent.size >= 10000)
        throw unavailable();
      const expected = { context, owner, selectionId, requestId, name, developmentTask, argumentsDigest: argumentsDigest(args) };
      const verify = (value: unknown): PortalActualExecutionReceipt => {
        const receipt = observedReceiptSchema.safeParse(value);
        if (!receipt.success || Object.entries(expected).some(([key, item]) =>
          !same(receipt.data[key as keyof typeof expected], item)))
          throw new ChatTurnToolError("unknown", "PORTAL_RECEIPT_MISMATCH");
        return receipt.data;
      };
      this.sent.add(requestId);
      this.pending++;
      let execution: PortalObservedRequest;
      try { execution = transport.requestObserved("execute-observed", { context, owner, selectionId, requestId,
        name, arguments: args, developmentTask }, combined); }
      catch (error) {
        this.pending--; this.uncertain++;
        resolve({ status: "unknown", reason: "Observed Portal dispatch threw; remote effects cannot be excluded." });
        dispatched = true;
        throw error;
      }
      dispatched = true;
      void execution.settled.then(value => {
        if (value.status !== "complete") {
          if (value.status === "unknown") this.uncertain++;
          resolve({ status: value.status, reason: value.error.message });
          return;
        }
        const receipt = verify(value.value);
        if (receipt.settlement.outcome === "unknown") this.uncertain++;
        resolve({ status: "complete", receipt });
      }).catch(() => {
        this.uncertain++;
        resolve({ status: "unknown", reason: "The receiver's actual settlement receipt is invalid or unavailable." });
      }).finally(() => { this.pending--; });
      const receipt = verify(await execution.result);
      try { if (this.current() !== selected) throw unavailable(); }
      catch { throw new ChatTurnToolError("unknown", "PORTAL_OUTCOME_UNKNOWN"); }
      return receipt;
    })();
    void result.catch(error => {
      if (!dispatched) resolve({ status: "failed", reason: error instanceof Error ? error.message : String(error) });
    });
    return { result, settled };
  }
  async execute(request: Parameters<ChatTurnToolPort["execute"]>[0]): ReturnType<ChatTurnToolPort["execute"]> {
    this.current({ actor: request.actor, turnId: request.turnId });
    const receipt = await this.executeTool(request.call.name, request.call.arguments, request.signal, request.operationId);
    return { executionId: receipt.requestId, content: JSON.stringify(receipt) };
  }
}

/**
 * Apply after composing ordinary leaves, before capability aliases. Target-side
 * executors retain their original validation/approvals. No local readVersion runs.
 * The explicit UI-only set is the only local exemption in remote mode.
 */
export function bindPortalExecutionTools<T extends {
  name: string; execute(args: Record<string, unknown>, signal: AbortSignal): Promise<string>;
  readVersion?: (args: Record<string, unknown>, signal: AbortSignal) => Promise<string>;
}>(tools: readonly T[], selection: PortalExecutionSelection, localControls: readonly string[] = []): T[] {
  const check = selection.fence();
  const controls = new Set(localControls);
  return tools.map(tool => ({
    ...tool,
    readVersion: async (args: Record<string, unknown>, signal: AbortSignal) => {
      check();
      if (selection.remote && !controls.has(tool.name)) return `portal:${randomUUID()}`;
      return await tool.readVersion?.(args, signal) ?? "";
    },
    execute: async (args: Record<string, unknown>, signal: AbortSignal) => {
      check();
      if (selection.remote && !controls.has(tool.name)) return JSON.stringify(await selection.executeTool(tool.name, args, signal));
      return tool.execute(args, signal);
    },
  }));
}
