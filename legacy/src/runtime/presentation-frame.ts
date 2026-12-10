import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { PluginLifecycleKind, PluginLifecycleLease } from "./plugin-lifecycle";
import { assertPresentationRetirement, type PresentationLifecycle, type PresentationRetirementAuthority } from "./presentation-lifecycle";
import { uiStateProtocol, uiInputRecoveryProtocol, uiTransferProtocol, validateUiSnapshot, type UiStateOperation, type UiStateSnapshot } from "./presentation-ui-state";
import { terminalTextProtocol, textCoverageProtocol, textHash, textMetadata, literalInlineText, purePublicText, inlineTextSection,
  type TerminalTextSeal, type TextCursor, type InlineTextCoverage } from "./presentation-text";

export const presentationProtocol = "pkm.presentation.receipts/v1";
export const stateReplacementProtocol = "pkm.presentation.state-replacement/v1";
export const hostDialogProtocol = "pkm.presentation.host-dialog/v1";
export const uiRetirementProtocol = "pkm.presentation.ui-retirement/v1";
export interface PresentationRetirement {
  readonly envelope: Record<string, unknown>;
  assertCurrent(): void;
  retire(deliver: (value: Record<string, unknown>) => void): Promise<Record<string, unknown>>;
  acknowledge(value: unknown): Record<string, unknown>;
  cancel(): void;
  fail(): void;
}
export interface StateProjection { id: string; revision: number; }
export interface PresentationFrameIdentity {
  protocol: typeof presentationProtocol;
  owner: string;
  generation: string;
  revision: number;
  frame: string;
  nonce: string;
}
export interface PresentationFrameOwner {
  applicationKinds?: readonly string[];
  stateReplacement?: boolean;
  textCoverage?: boolean;
  terminalText?: boolean;
  hostDialogs?: "browser" | "native";
  uiState?: boolean;
  uiInputRecovery?: boolean;
  uiTransferAuthority?: object;
  uiRetirement?: boolean;
  uiLifecycle?: PresentationLifecycle;
  assertCurrent(): void;
  enroll(kind: PluginLifecycleKind): PluginLifecycleLease;
  enrollUiControl?(): PluginLifecycleLease;
  hasOutstandingReceipts(): boolean;
  retired?(frame: PresentationFrame): void;
}
type Publication = { hash: string; type: string; lease: PluginLifecycleLease; applied: boolean; unsupported: boolean;
  projection?: StateProjection; finiteSettled?: boolean; resolvedBy?: number;
  text?: TextCursor; textInvalidated?: boolean; textStructuralFence?: boolean;
  dialog?: { requestId: string; choices: Set<number>; multiple: boolean; kind: string; replyLease: PluginLifecycleLease;
    admitted: boolean; settled: boolean };
  ui?: { challenge: string; operation: UiStateOperation; source: { sequence: number; hash: string; chat: string };
    recovery: UiRecovery; outcome?: string;
    timer?: ReturnType<typeof setTimeout>; resolve(value: Record<string, unknown>): void; settled: boolean } };
type UiRecovery = { challenge: string; sequence: number; hash: string; lease: PluginLifecycleLease;
  timer?: ReturnType<typeof setTimeout>; consumed: boolean; unknown: boolean;
  resume?: { sequence: number; hash: string } };
type Replacement = { protocol: typeof stateReplacementProtocol; id: string; projection: string;
  replacement: { sequence: number; hash: string; revision: number };
  older: { sequence: number; hash: string; revision: number }[];
  text?: { sequence: number; hash: string; cursor: TextCursor }[] };
type Command = { hash: string; lease: PluginLifecycleLease; settled: boolean };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const keys = (value: Record<string, unknown>, expected: string[]) =>
  Object.keys(value).sort().join() === expected.sort().join();
const identityKeys = ["protocol", "owner", "generation", "revision", "frame", "nonce"];
const same = (a: unknown, b: string) => typeof a === "string" && timingSafeEqual(
  createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** Correlation only. Admission and durable uncertainty belong to the controller's existing lifecycle. */
export class PresentationFrame {
  readonly identity: Readonly<PresentationFrameIdentity>;
  readonly applications: readonly string[];
  private negotiated = false;
  private closed = false;
  private readonly commands = new Map<number, Command>();
  private readonly healthRequests = new Set<string>();
  private readonly publications = new Map<number, Publication>();
  private settledThrough = 0;
  private appliedThrough = 0;
  private resolvedThrough = 0;
  private replacementNegotiated = false;
  private textNegotiated = false;
  private readonly textHeads = new Map<string, TextCursor>();
  private terminalNegotiated = false;
  private dialogNegotiated = false;
  private uiNegotiated = false;
  private uiRecoveryNegotiated = false;
  private uiTransferNegotiated = false;
  private uiTransferred = false;
  private issuingUiControl = false;
  private readonly uiReleaseObservers = new Set<() => void>();
  private uiPhase: "active" | "pending" | "frozen" | "restored" | "recovered" | "recovery-uncertain" = "active";
  private activeUiRecovery?: UiRecovery;
  private retirementIssued = false;
  private readonly uiSnapshots = new Map<string, { snapshot: UiStateSnapshot; recovery: UiRecovery; candidateConsumed?: boolean;
    source: { sequence: number; hash: string; chat: string } }>();
  private uiSource?: { sequence: number; hash: string; chat: string };
  private readonlySource?: { sequence: number; hash: string; message: string };
  get supportsUiState(): boolean { return this.owner.uiState === true; }
  get supportsUiInputRecovery(): boolean { return this.supportsUiState && this.owner.uiInputRecovery === true; }
  get supportsUiTransfer(): boolean { return this.supportsUiInputRecovery && !!this.owner.uiTransferAuthority; }
  get supportsHostDialogs(): boolean { return !!this.owner.hostDialogs; }
  get acceptsHostDialogs(): boolean { return this.dialogNegotiated && !this.closed; }
  private readonly terminalSeals = new Map<string, { seal: TerminalTextSeal; id: string;
    source: { projection: StateProjection; sequence: number; hash: string } }>();
  private readonly terminalStates = new Map<string, { projection: StateProjection; sequence: number; publicationHash: string;
    metadata: string; end: number; hash: string; successful: boolean }>();
  get acceptsTerminalText(): boolean { return this.terminalNegotiated && !this.closed; }
  get supportsTerminalText(): boolean { return this.owner.terminalText === true && this.supportsTextCoverage; }
  private readonly replacements = new Map<string, Replacement>();
  private readonly projectionRevisions = new Map<string, number>();
  get supportsStateReplacement(): boolean { return this.owner.stateReplacement === true; }
  get supportsTextCoverage(): boolean { return this.owner.textCoverage === true && this.supportsStateReplacement; }
  get acceptsTextProjection(): boolean { return this.textNegotiated && !this.closed; }
  private uncertain = false;
  private readonly limit = 4096;
  get isNegotiated(): boolean { return this.negotiated; }

  constructor(identity: Pick<PresentationFrameIdentity, "owner" | "generation" | "revision">,
    private readonly owner: PresentationFrameOwner) {
    owner.assertCurrent();
    const applications = ["modelPickerClosed", ...(owner.applicationKinds || [])];
    if (new Set(applications).size !== applications.length || applications.some(kind => !["modelPickerClosed", "state", "delta", "showChat"].includes(kind)))
      throw new Error("Unsupported owner application producer declaration.");
    this.applications = Object.freeze(applications);
    this.identity = Object.freeze({ ...identity, protocol: presentationProtocol,
      frame: randomUUID(), nonce: randomBytes(32).toString("base64url") });
  }

  prepareUiRetirement(authority: PresentationRetirementAuthority,
    source: { sequence: number; hash: string; chat: string }, captureId: string): PresentationRetirement {
    this.assertStagingCapture(source, captureId);
    assertPresentationRetirement(authority, this.owner.uiLifecycle);
    if (!this.owner.uiRetirement || this.retirementIssued)
      throw new Error("This document cannot issue another reviewed browser retirement.");
    this.retirementIssued = true;
    const capture = this.uiSnapshots.get(captureId)!, recovery = capture.recovery;
    const lease = authority.enroll();
    const envelope = Object.freeze({ protocol: uiRetirementProtocol, transaction: authority.transaction,
      identity: this.identity, source: Object.freeze({ ...source }),
      recovery: Object.freeze({ sequence: recovery.sequence, hash: recovery.hash, challenge: recovery.challenge }),
      challenge: randomBytes(32).toString("hex") });
    let attempted = false, ended = false;
    let resolve: ((value: Record<string, unknown>) => void) | undefined, reject: ((error: Error) => void) | undefined;
    const current = () => {
      assertPresentationRetirement(authority, this.owner.uiLifecycle);
      if (ended || this.closed || this.uncertain || recovery.unknown || recovery.consumed
        || this.activeUiRecovery !== recovery || this.uiPhase !== "frozen"
        || this.uiSnapshots.get(captureId) !== capture || JSON.stringify(this.uiSource) !== JSON.stringify(source))
        throw new Error("Original source retirement custody is stale, consumed or uncertain.");
    };
    const fail = () => {
      if (ended) return;
      ended = true; clearTimeout(timer); clearTimeout(recovery.timer);
      this.uncertain = true; this.uiPhase = "recovery-uncertain"; recovery.unknown = true;
      let unsettled = false;
      try { recovery.lease.settle("unknown"); } catch { unsettled = true; }
      try { lease.settle("unknown"); } catch { unsettled = true; }
      reject?.(new Error(unsettled ? "Source retirement journal remains unresolved." : "Source retirement is unknown; no publication was finalized."));
    };
    const timer = setTimeout(fail, 10000);
    timer.unref?.();
    return Object.freeze({
      envelope,
      assertCurrent: current,
      retire: (deliver: (value: Record<string, unknown>) => void) => {
        current();
        if (attempted) throw new Error("Source retirement delivery is one-use.");
        attempted = true;
        const result = new Promise<Record<string, unknown>>((yes, no) => { resolve = yes; reject = no; });
        try { deliver(envelope); } catch { fail(); }
        return result;
      },
      acknowledge: (value: unknown) => {
        current();
        if (!attempted || !object(value) || !keys(value, [...Object.keys(envelope), "outcome"])
          || value.outcome !== "retired-document" || !same(hash(value), hash({ ...envelope, outcome: "retired-document" })))
          throw new Error("Source retirement evidence is unissued, foreign or malformed.");
        try {
          recovery.lease.settle("known");
          recovery.consumed = true; clearTimeout(recovery.timer);
          lease.settle("known");
        } catch { fail(); throw new Error("Source retirement journal settlement is unknown."); }
        ended = true; clearTimeout(timer);
        this.uiSnapshots.clear();
        const receipt = { protocol: uiRetirementProtocol, transaction: envelope.transaction, frame: this.identity.frame,
          challenge: envelope.challenge, kind: "source-document-retired-not-controller-published" };
        resolve!(receipt);
        return receipt;
      },
      cancel: () => {
        current(); this.owner.assertCurrent();
        if (attempted) throw new Error("Attempted source retirement cannot be cancelled.");
        lease.settle("known"); ended = true; clearTimeout(timer);
      },
      fail,
    });
  }

  private authenticate(value: Record<string, unknown>): void {
    this.owner.assertCurrent();
    if (this.closed || identityKeys.some(key => key === "revision" ? value[key] !== this.identity.revision
      : !same(value[key], String(this.identity[key as keyof PresentationFrameIdentity]))))
      throw new Error("Presentation receipt belongs to a stale or foreign owner/generation/document.");
  }

  command(value: unknown, dispatch: (message: Record<string, unknown>) => Promise<void>,
    completed: (receipt: Record<string, unknown>) => void): number {
    if (!object(value) || !keys(value, [...identityKeys, "sequence", "message"]) || !object(value.message))
      throw new Error("Invalid presentation command envelope.");
    this.authenticate(value);
    if ((this.uiTransferred || this.uiPhase !== "active")
      && !(keys(value.message, ["command", "type", "id"]) && value.message.command === "hostHealth" && value.message.type === "hostHealth"))
      throw new Error("UI-only custody control is active; business admission remains fenced.");
    if (!this.negotiated || value.sequence !== this.commands.size + 1 || this.commands.size >= this.limit)
      throw new Error("Presentation command sequence is duplicate, out of order or unavailable.");
    const sequence = Number(value.sequence), lease = this.owner.enroll("request");
    const record: Command = { hash: hash(value.message), lease, settled: false };
    this.commands.set(sequence, record);
    if (keys(value.message, ["command", "type", "id"]) && value.message.type === "hostHealth"
      && value.message.command === "hostHealth" && typeof value.message.id === "string" && /^host-health-[0-9]{1,12}$/.test(value.message.id))
      this.healthRequests.add(value.message.id);
    let work: Promise<void>;
    try { work = dispatch(value.message); } catch (error) { work = Promise.reject(error); }
    if (!work || typeof work.then !== "function") {
      this.uncertain = true; lease.settle("unknown");
      throw new Error("Presentation dispatch did not return an awaited handler promise.");
    }
    void work.then(() => {
      record.settled = true;
      while (this.commands.get(this.settledThrough + 1)?.settled) this.settledThrough++;
      try {
        this.owner.assertCurrent();
        if (!this.closed) completed({ ...this.identity, kind: "handler-settled-not-task-completed",
          sequence, hash: record.hash, settledThrough: this.settledThrough });
        lease.settle("known");
      } catch { this.uncertain = true; lease.settle("unknown"); }
    }, () => {
      this.uncertain = true;
      lease.settle("unknown");
      this.owner.assertCurrent();
      if (!this.closed) completed({ ...this.identity, kind: "handler-outcome-uncertain", sequence, hash: record.hash });
    }).catch(() => { this.uncertain = true; });
    return sequence;
  }

  publication(message: unknown, authoritative = false): unknown {
    if (!this.negotiated) return message;
    this.owner.assertCurrent();
    if (!this.closed && object(message) && keys(message, ["type", "id"]) && message.type === "hostHealth"
      && typeof message.id === "string" && this.healthRequests.delete(message.id))
      return message;
    if (!authoritative && object(message) && message.type === "state" && object(message.chat))
      for (const old of this.publications.values()) if (old.text?.identity.chat === message.chat.id && !old.applied && !old.resolvedBy)
        old.textStructuralFence = true;
    if (this.closed || this.publications.size >= this.limit) throw new Error("Presentation publication budget or lifetime ended.");
    const sequence = this.publications.size + 1, digest = hash(message);
    this.publications.set(sequence, { hash: digest, type: object(message) && typeof message.type === "string" ? message.type : "",
      lease: this.issuingUiControl && this.owner.enrollUiControl ? this.owner.enrollUiControl() : this.owner.enroll("resource"),
      applied: false, unsupported: false });
    if (object(message) && message.type === "state" && object(message.chat) && typeof message.chat.id === "string") {
      this.uiSource = { sequence, hash: digest, chat: message.chat.id };
      const serialized = JSON.stringify(message);
      this.readonlySource = authoritative && Buffer.byteLength(serialized) <= 256 * 1024
        ? { sequence, hash: digest, message: serialized } : undefined;
    }
    return { ...this.identity, kind: "publication", sequence, hash: digest, message };
  }

  /** Only the internal validated business full-state producer uses this port, never a wire command. */
  textAppend(message: unknown, cursor: TextCursor, prefix: string): unknown {
    this.owner.assertCurrent();
    if (!object(message) || message.type !== "delta" || typeof message.text !== "string" || typeof prefix !== "string"
      || !this.validTextIdentity(cursor?.identity) || message.chatId !== cursor.identity.chat || message.id !== cursor.identity.message
      || cursor.start !== prefix.length || cursor.end !== prefix.length + message.text.length
      || cursor.before !== textHash(prefix) || cursor.after !== textHash(prefix + message.text)
      || !purePublicText(prefix + message.text) || !message.text)
      throw new Error("The canonical public-text append proof is invalid.");
    const key = JSON.stringify([cursor.identity.producer, cursor.identity.chat, cursor.identity.message]), previous = this.textHeads.get(key);
    if ([...this.terminalSeals.values()].some(value => value.seal.identity.producer === cursor.identity.producer
      && value.seal.identity.chat === cursor.identity.chat && value.seal.identity.message === cursor.identity.message))
      throw new Error("A sealed terminal text producer cannot append again.");
    if (previous) {
      if (JSON.stringify(previous.identity) === JSON.stringify(cursor.identity)) {
        if (previous.end !== cursor.start || previous.after !== cursor.before) throw new Error("Canonical text cursor continuity changed.");
      } else {
        if (cursor.identity.revision <= previous.identity.revision) throw new Error("Canonical text identity revision is stale.");
        for (const record of this.publications.values()) if (record.text
          && JSON.stringify([record.text.identity.producer, record.text.identity.chat, record.text.identity.message]) === key)
          { record.textInvalidated = true; record.textStructuralFence = true; }
      }

    }
    const envelope = this.publication(JSON.parse(JSON.stringify(message)));
    if (!this.textNegotiated) return envelope;
    this.textHeads.set(key, Object.freeze({ ...cursor, identity: Object.freeze({ ...cursor.identity }) }));
    const record = this.publications.get(this.publications.size)!;
    record.text = Object.freeze({ ...cursor, identity: Object.freeze({ ...cursor.identity }) });
    return { ...(envelope as Record<string, unknown>), textCursor: record.text };
  }

  /** Only the canonical handler's awaited successful-return producer can call this owner port. */
  sealTextCheckpoint(value: TerminalTextSeal): void {
    this.owner.assertCurrent();
    const key = value && JSON.stringify(value.identity), state = this.terminalStates.get(key);
    const head = value && this.textHeads.get(JSON.stringify([value.identity?.producer, value.identity?.chat, value.identity?.message]));
    if (!this.acceptsTerminalText || this.uncertain || !object(value)
      || !keys(value as unknown as Record<string, unknown>, ["protocol", "identity", "cursor", "end", "hash", "finalMetadata", "settlement"])
      || value.protocol !== terminalTextProtocol || value.settlement !== "http-stop-and-canonical-handler/v1"
      || !this.validTextIdentity(value.identity) || !state?.successful
      || state.projection.id !== `${value.identity.producer}:${value.identity.chat}`
      || value.end !== state.end || value.hash !== state.hash || value.finalMetadata !== state.metadata
      || !head || JSON.stringify(head) !== JSON.stringify(value.cursor) || JSON.stringify(head.identity) !== key || head.end !== value.end || head.after !== value.hash
      || this.terminalSeals.has(key)
      || [...this.publications.values()].some(record => record.text && JSON.stringify(record.text.identity) === key && record.textStructuralFence))
      throw new Error("Terminal text checkpoint is unissued, unsuccessful, structurally changed or uncertain.");
    this.terminalSeals.set(key, { seal: Object.freeze({ ...value, cursor: head, identity: Object.freeze({ ...value.identity }) }),
      id: randomBytes(32).toString("hex"), source: Object.freeze({ projection: Object.freeze({ ...state.projection }),
        sequence: state.sequence, hash: state.publicationHash }) });
    for (const record of this.publications.values()) if (record.text && JSON.stringify(record.text.identity) === key && !record.applied && !record.resolvedBy)
      record.textInvalidated = false;
  }

  private validTextIdentity(value: unknown): value is TextCursor["identity"] {
    return object(value) && keys(value, ["producer", "attempt", "chat", "message", "section", "revision", "policy", "metadata"])
      && ["producer", "attempt", "chat", "message", "section"].every(key => typeof value[key] === "string"
        && !!value[key] && String(value[key]).length <= 200)
      && Number.isSafeInteger(value.revision) && Number(value.revision) > 0
      && value.policy === "markdown-single-literal/v1" && typeof value.metadata === "string" && /^[a-f0-9]{64}$/.test(value.metadata);
  }

  fullState(message: unknown, projection: StateProjection, coverages: readonly InlineTextCoverage[] = []): unknown {
    if (!object(projection) || !keys(projection as unknown as Record<string, unknown>, ["id", "revision"])
      || typeof projection.id !== "string" || !projection.id || projection.id.length > 200
      || !Number.isSafeInteger(projection.revision) || projection.revision < 1
      || !object(message) || message.type !== "state" || !object(message.chat) || !Array.isArray(message.chat.messages)
      || !object(message.history) || message.history.start !== 0 || message.history.total !== message.chat.messages.length
      || message.chat.messages.some(item => !object(item) || item.deferredDiagnostics !== undefined)
      || !object(message.settings) || !object(message.library) || !Array.isArray(message.chats))
      throw new Error("The internal state producer did not provide a complete authoritative projection.");
    this.owner.assertCurrent();
    if (projection.revision <= (this.projectionRevisions.get(projection.id) || 0))
      throw new Error("Authoritative projection revision is stale or out of order.");
    this.projectionRevisions.set(projection.id, projection.revision);
    const envelope = this.publication(JSON.parse(JSON.stringify(message)), true);
    if (!this.replacementNegotiated) return envelope;
    const sequence = this.publications.size, record = this.publications.get(sequence)!;
    record.projection = Object.freeze({ ...projection });
    if (this.terminalNegotiated) for (const head of this.textHeads.values()) {
      if (head.identity.chat !== message.chat.id) continue;
      const inline = message.chat.messages.find(item => object(item) && item.id === head.identity.message);
      const structurallyValid = object(inline) && inline.role === "assistant" && object(inline.progress)
        && inline.progress.attemptId === head.identity.attempt && typeof inline.content === "string"
        && literalInlineText(inline.content) && inlineTextSection(inline, head.identity.section)
        && inline.content.length === head.end && textHash(inline.content) === head.after;
      const key = JSON.stringify(head.identity);
      this.terminalStates.delete(key);
      if (structurallyValid) this.terminalStates.set(key, { projection: { ...projection }, sequence, publicationHash: record.hash, metadata: textMetadata(inline),
        end: head.end, hash: head.after, successful: inline.status === "complete" && object(inline.progress) && inline.progress.status === "complete"
          && Number.isFinite(inline.progress.finishedAt) && !inline.error && !inline.toolRoundLimit
          && (!inline.toolCalls || Array.isArray(inline.toolCalls) && !inline.toolCalls.length) });
      else for (const old of this.publications.values()) if (old.text && JSON.stringify(old.text.identity) === key)
        old.textStructuralFence = true;
    }
    const approved: InlineTextCoverage[] = [];
    if (this.textNegotiated) {
      if (!Array.isArray(coverages) || coverages.length > 20) throw new Error("Inline text coverage exceeds its producer bound.");
      const seen = new Set<string>();
      for (const coverage of coverages) {
        const identity = coverage?.identity;
        const sealed = coverage.terminal && this.terminalSeals.get(JSON.stringify(identity));
        const head = identity && this.textHeads.get(JSON.stringify([identity.producer, identity.chat, identity.message]));
        const inline = this.validTextIdentity(identity) && message.chat.messages.find(item => object(item) && item.id === identity.message);
        if (!object(inline) || !object(inline.progress) || identity.chat !== message.chat.id
          || inline.progress.attemptId !== identity.attempt || typeof inline.content !== "string"
          || !literalInlineText(inline.content) || !inlineTextSection(inline, identity.section) || coverage.end !== inline.content.length
          || coverage.hash !== textHash(inline.content)
          || (coverage.terminal ? !this.terminalNegotiated || !sealed || JSON.stringify(sealed.seal) !== JSON.stringify(coverage.terminal)
            || sealed.seal.finalMetadata !== textMetadata(inline)
            || [...this.publications.values()].some(old => old.text && JSON.stringify(old.text.identity) === JSON.stringify(identity) && old.textStructuralFence)
            : identity.metadata !== textMetadata(inline))
          || head && (JSON.stringify(head.identity) !== JSON.stringify(identity) || coverage.end < head.end
            || textHash(inline.content.slice(0, head.end)) !== head.after)
          || seen.has(identity.message))
          throw new Error("The full inline state does not prove canonical text coverage.");
        seen.add(identity.message);
        if (!head) continue;
        approved.push(Object.freeze({ ...coverage, identity: Object.freeze({ ...identity }),
          ...(sealed ? { checkpoint: Object.freeze({ ...this.identity, ...sealed.seal, id: sealed.id, source: sealed.source }) } : {}) }));
      }
    }
    const older = [...this.publications].filter(([id, item]) => id < sequence && !item.applied && !item.resolvedBy
      && item.projection?.id === projection.id).slice(-32)
      .map(([id, item]) => ({ sequence: id, hash: item.hash, revision: item.projection!.revision }));
    const text: NonNullable<Replacement["text"]> = [];
    if (this.textNegotiated) for (const [id, item] of this.publications) {
      if (!item.text || id >= sequence || item.text.identity.chat !== message.chat.id || item.applied || item.resolvedBy) continue;
      const match = approved.find(value => JSON.stringify(value.identity) === JSON.stringify(item.text!.identity));
      const inline = match && message.chat.messages.find(value => object(value) && value.id === match.identity.message) as Record<string, unknown> | undefined;
      if (!match || !inline || item.text.end > match.end || textHash(String(inline.content).slice(0, item.text.end)) !== item.text.after)
        item.textInvalidated = true;
      else if (!item.textInvalidated && text.length < 32) text.push({ sequence: id, hash: item.hash, cursor: item.text });
    }
    const relation: Replacement = { protocol: stateReplacementProtocol, id: randomBytes(32).toString("hex"),
      projection: projection.id, replacement: { sequence, hash: record.hash, revision: projection.revision }, older,
      ...(text.length ? { text } : {}) };
    for (const item of relation.older) Object.freeze(item);
    Object.freeze(relation.older); Object.freeze(relation.replacement); Object.freeze(relation);
    if (text.length) { for (const item of text) Object.freeze(item); Object.freeze(text); }
    if (older.length || text.length) this.replacements.set(relation.id, relation);
    return { ...(envelope as Record<string, unknown>), projection: record.projection,
      ...(approved.length ? { textCoverage: Object.freeze(approved) } : {}),
      ...(older.length || text.length ? { replacement: relation } : {}) };
  }

  unsupportedHostPublication(message: unknown): void {
    if (!this.negotiated) return;
    this.publication(message);
    this.publications.get(this.publications.size)!.unsupported = true;
  }

  requestUiState(operation: UiStateOperation, deliver: (value: unknown) => void): Promise<Record<string, unknown>> {
    if (operation === "restore") throw new Error("Restore requires an owner-private original capture.");
    return this.issueUiState(operation, deliver);
  }

  stagingSource() {
    this.owner.assertCurrent();
    if (!this.uiNegotiated || !this.uiRecoveryNegotiated || !this.uiSource || this.closed || this.uncertain
      || this.uiPhase !== "active" || this.uiTransferred || this.commands.size !== this.settledThrough
      || this.publications.size !== this.resolvedThrough || !this.publications.get(this.uiSource.sequence)?.applied)
      throw new Error("All-frame staging requires a negotiated, current, fully applied idle document.");
    return Object.freeze({ ...this.uiSource });
  }

  assertStagingSource(source: { sequence: number; hash: string; chat: string }): void {
    this.owner.assertCurrent();
    if (this.closed || this.uncertain || JSON.stringify(source) !== JSON.stringify(this.uiSource)
      || !this.publications.get(source.sequence)?.applied || this.commands.size !== this.settledThrough
      || [...this.publications.values()].some(record => !record.applied && !record.resolvedBy))
      throw new Error("All-frame staging source/application custody drifted or became uncertain.");
  }

  assertStagingCapture(source: { sequence: number; hash: string; chat: string }, captureId: string): void {
    this.assertStagingSource(source);
    const capture = this.uiSnapshots.get(captureId);
    if (!capture || this.uiPhase !== "frozen" || this.uiTransferred || capture.recovery !== this.activeUiRecovery
      || capture.recovery.consumed || capture.recovery.unknown || JSON.stringify(capture.source) !== JSON.stringify(source))
      throw new Error("All-frame private capture custody is no longer live.");
  }

  /** Private canonical producer bytes, never a caller-supplied snapshot or controller facade. */
  readonlyStagingSource(source: { sequence: number; hash: string; chat: string }, captureId: string): unknown {
    this.assertStagingCapture(source, captureId);
    if (!this.readonlySource || this.readonlySource.sequence !== source.sequence || this.readonlySource.hash !== source.hash
      || [...this.publications].some(([sequence, record]) => sequence > source.sequence && record.type === "delta"))
      throw new Error("Candidate rendering requires an exact bounded current full-state source without later deltas.");
    return JSON.parse(this.readonlySource.message);
  }

  async resumeUiStaging(deliver: (value: unknown) => void): Promise<void> {
    if (this.uiPhase === "active" && !this.uncertain && !this.closed) { this.owner.assertCurrent(); return; }
    try { if (this.uiPhase === "frozen" && !this.uncertain) await this.requestUiState("resume", deliver); }
    catch { /* Only an actual retirement/recovery receipt below can establish responsive input. */ }
    if (this.uiPhase !== "active" && this.uiPhase !== "recovered" && !this.closed) await new Promise<void>((resolve, reject) => {
      const observed = () => { clearTimeout(timer); this.uiReleaseObservers.delete(observed); resolve(); };
      const timer = setTimeout(() => {
        this.uiReleaseObservers.delete(observed);
        reject(new Error("UI input release remains unobserved; original custody is uncertain."));
      }, 11000);
      timer.unref?.();
      this.uiReleaseObservers.add(observed);
    });
    this.owner.assertCurrent();
    if (this.closed || this.uncertain || this.uiPhase !== "active")
      throw new Error("UI recovery observed or detached without known normal retirement; business remains fenced.");
  }

  /** Staging only: no controller publication, generation rebind, source detach or business replay. */
  consumeCandidateUiCapture(source: { sequence: number; hash: string; chat: string }, captureId: string): UiStateSnapshot {
    this.assertStagingCapture(source, captureId);
    const capture = this.uiSnapshots.get(captureId)!;
    if (capture.candidateConsumed) throw new Error("Candidate UI capture is one-use.");
    // Keep original freeze/recovery custody; only the private export is consumed.
    capture.candidateConsumed = true;
    return validateUiSnapshot(capture.snapshot);
  }

  transferUiState(captureId: string, destination: PresentationFrame, deliver: (value: unknown) => void): Promise<Record<string, unknown>> {
    this.owner.assertCurrent();
    destination.owner.assertCurrent();
    const capture = this.uiSnapshots.get(captureId);
    if (!capture || capture.candidateConsumed || destination === this || !this.uiTransferNegotiated || !destination.uiTransferNegotiated
      || !this.owner.uiTransferAuthority || this.owner.uiTransferAuthority !== destination.owner.uiTransferAuthority
      || ["owner", "generation", "revision"].some(key => this.identity[key as keyof PresentationFrameIdentity] !== destination.identity[key as keyof PresentationFrameIdentity])
      || this.closed || this.uncertain || this.uiTransferred || this.uiPhase !== "frozen" || !this.activeUiRecovery || this.activeUiRecovery.consumed
      || capture.recovery !== this.activeUiRecovery || capture.recovery.unknown
      || JSON.stringify(capture.source) !== JSON.stringify(this.uiSource)
      || capture.snapshot.chat !== destination.uiSource?.chat || destination.uiTransferred)
      throw new Error("UI custody transfer is stale, foreign, reused or requires unsupported generation publication.");
    destination.assertUiControl("restore");
    this.uiSnapshots.delete(captureId);
    return destination.issueUiState("restore", deliver, { protocol: uiTransferProtocol,
      source: { ...this.identity, ...capture.source }, snapshot: validateUiSnapshot(capture.snapshot) });
  }

  private assertUiControl(operation: UiStateOperation): void {
    this.owner.assertCurrent();
    if (!this.uiNegotiated || !this.uiRecoveryNegotiated || !this.uiSource || this.closed || this.uncertain || this.uiPhase === "pending"
      || this.uiTransferred && operation !== "resume"
      || !["freeze", "capture", "resume", "restore"].includes(operation)
      || operation === "capture" && this.uiSnapshots.size >= 8
      || (operation === "freeze" ? this.uiPhase !== "active" : this.uiPhase !== "frozen")
      || operation !== "resume" && [...this.publications.values()].some(record =>
        record.dialog && !record.applied || record.unsupported && !record.finiteSettled && !record.resolvedBy))
      throw new Error("UI-only control is unsupported, unissued, out of order or uncertain.");
  }

  private issueUiState(operation: UiStateOperation, deliver: (value: unknown) => void,
    transfer?: { protocol: string; source: Record<string, unknown>; snapshot: UiStateSnapshot }): Promise<Record<string, unknown>> {
    this.assertUiControl(operation);
    const challenge = randomBytes(32).toString("hex");
    const source = { ...this.uiSource! };
    const recoveryChallenge = operation === "freeze" ? randomBytes(32).toString("hex") : this.activeUiRecovery?.challenge;
    if (!recoveryChallenge) throw new Error("UI-only recovery reservation is unavailable.");
    const recovery = { protocol: uiInputRecoveryProtocol, challenge: recoveryChallenge, cleanupAfterMs: 10000 };
    let envelope: Record<string, unknown>;
    this.issuingUiControl = true;
    try { envelope = this.publication({ type: "ui-state-control", protocol: uiStateProtocol, operation, challenge, source, recovery,
      ...(transfer ? { transfer } : {}) }) as Record<string, unknown>; }
    finally { this.issuingUiControl = false; }
    if (transfer) this.uiTransferred = true;
    const record = this.publications.get(Number(envelope.sequence))!;
    const reserved = operation === "freeze" ? {
      challenge: recoveryChallenge, sequence: Number(envelope.sequence), hash: record.hash,
      lease: this.owner.enrollUiControl ? this.owner.enrollUiControl() : this.owner.enroll("resource"), consumed: false, unknown: false,
    } as UiRecovery : this.activeUiRecovery!;
    if (operation === "freeze") {
      this.activeUiRecovery = reserved;
      reserved.timer = setTimeout(() => {
        if (reserved.consumed) return;
        reserved.unknown = true; this.uncertain = true; this.uiPhase = "recovery-uncertain"; this.uiSnapshots.clear();
        try { reserved.lease.settle("unknown"); } catch { /* The prior pending journal entry remains denied. */ }
      }, 10000);
      reserved.timer.unref?.();
    }
    this.uiPhase = "pending";
    return new Promise(resolve => {
      record.ui = { challenge, operation, source, recovery: reserved, resolve, settled: false };
      record.ui.timer = setTimeout(() => {
        if (record.ui!.settled) return;
        this.uncertain = true;
        let journalFailed = false;
        try { record.lease.settle("unknown"); } catch { journalFailed = true; }
        resolve({ kind: "ui-only-control-uncertain", operation, outcome: "refused",
          ...(journalFailed ? { failure: "lifecycle-journal-remains-unconfirmed" } : {}) });
      }, 10000);
      record.ui.timer.unref?.();
      try { deliver(envelope); }
      catch (error) { clearTimeout(record.ui.timer); this.uncertain = true; record.lease.settle("unknown"); throw error; }
    });
  }

  hostDialog(requestId: string, kind: string, payload: Record<string, unknown>): Record<string, unknown> | undefined {
    if (!this.acceptsHostDialogs || !["pick", "message"].includes(kind)) return;
    if (typeof requestId !== "string" || !requestId || [...this.publications.values()].some(record => record.dialog?.requestId === requestId)
      || !Array.isArray(payload.items) || payload.items.length > (kind === "pick" ? 2000 : 20)
      || payload.items.some(item => !object(item) || typeof item.label !== "string"))
      throw new Error("Invalid issued host dialog.");
    const copied = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
    const envelope = this.publication({ type: "host-dialog", protocol: hostDialogProtocol, requestId, kind, payload: copied }) as Record<string, unknown>;
    const record = this.publications.get(Number(envelope.sequence))!;
    record.dialog = { requestId, kind, multiple: payload.multiple === true,
      choices: new Set(payload.items.flatMap((item, index) => object(item) && item.separator !== true ? [index] : [])),
      replyLease: this.owner.enroll("request"), admitted: false, settled: false };
    return { ...envelope, kind: "host-control" };
  }

  private dialogRecord(value: unknown, operation: string, fields: string[]): Publication {
    if (!object(value) || value.operation !== operation || !keys(value, [...identityKeys, "operation", "sequence", "hash", "requestId", ...fields]))
      throw new Error("Invalid receipt-only host dialog schema.");
    this.authenticate(value);
    const record = Number.isSafeInteger(value.sequence) && this.publications.get(Number(value.sequence));
    if (!this.acceptsHostDialogs || this.uncertain || !record || !record.dialog || record.dialog.requestId !== value.requestId
      || !same(value.hash, record.hash) || record.applied || record.unsupported)
      throw new Error("Host dialog receipt is unissued, stale, duplicate or uncertain.");
    return record;
  }

  async replyHostDialog(value: unknown, dispatch: (value: unknown) => Promise<void>): Promise<Record<string, unknown>> {
    const record = this.dialogRecord(value, "host-dialog-reply", ["value"]), dialog = record.dialog!;
    const result = (value as Record<string, unknown>).value;
    const indices = dialog.kind === "pick" ? result : [result];
    if (dialog.admitted || result !== null && (!Array.isArray(indices)
      || indices.some(index => !Number.isSafeInteger(index) || !dialog.choices.has(index as number))
      || new Set(indices).size !== indices.length || dialog.kind === "pick" && !dialog.multiple && indices.length !== 1))
      throw new Error("Host dialog selection is duplicate or not an issued choice.");
    dialog.admitted = true;
    try {
      const work = dispatch(result);
      if (!work || typeof work.then !== "function") throw new Error("Host dialog reply did not return an awaited owner handler.");
      await work;
      this.authenticate(value as Record<string, unknown>);
      if (this.uncertain) throw new Error("Host dialog reply became uncertain before handler settlement.");
      dialog.replyLease.settle("known");
      dialog.settled = true;
      const { sequence, hash, requestId } = value as Record<string, unknown>;
      return { ...this.identity, kind: "host-dialog-reply-handler-settled-not-task-completed", sequence, hash, requestId };
    } catch (error) {
      this.uncertain = true; dialog.replyLease.settle("unknown"); record.lease.settle("unknown");
      throw error;
    }
  }

  applyHostDialog(value: unknown): Record<string, unknown> {
    const record = this.dialogRecord(value, "host-dialog-applied", []);
    if (!record.dialog!.settled) throw new Error("Host dialog reply handler is not settled.");
    record.lease.settle("known"); record.applied = true;
    while (this.publications.get(this.appliedThrough + 1)?.applied) this.appliedThrough++;
    this.advanceResolved();
    return this.snapshot();
  }

  failHostDialog(sequence: number): void {
    const record = this.publications.get(sequence);
    if (!record?.dialog || record.applied) throw new Error("Host dialog failure is unissued or already applied.");
    this.uncertain = true; record.lease.settle("unknown");
    if (!record.dialog.settled) record.dialog.replyLease.settle("unknown");
  }

  receipt(value: unknown): Record<string, unknown> {
    if (!object(value) || typeof value.operation !== "string") throw new Error("Invalid presentation receipt.");
    const basic = [...identityKeys, "operation"];
    const expected = value.operation === "hello" ? [...basic,
      ...(value.replacementProtocol !== undefined ? ["replacementProtocol"] : []),
      ...(value.textProtocol !== undefined ? ["textProtocol"] : []),
      ...(value.terminalProtocol !== undefined ? ["terminalProtocol"] : []),
      ...(value.hostDialogProtocol !== undefined ? ["hostDialogProtocol"] : []),
      ...(value.uiStateProtocol !== undefined ? ["uiStateProtocol"] : [])]
      .concat(value.uiRecoveryProtocol !== undefined ? ["uiRecoveryProtocol"] : [],
        value.uiTransferProtocol !== undefined ? ["uiTransferProtocol"] : [])
      : value.operation === "hello" || value.operation === "barrier" ? basic
      : value.operation === "replaced" ? [...basic, "relation"]
      : value.operation === "host-dialog-applied" ? [...basic, "sequence", "hash", "requestId"]
      : value.operation === "ui-state-result" ? [...basic, "sequence", "hash", "challenge", "outcome",
        ...(value.snapshot !== undefined ? ["snapshot"] : [])]
      : value.operation === "ui-input-recovered" ? [...basic, "sequence", "hash", "challenge", "outcome", "trigger"]
      : value.operation === "ui-recovery-retired" ? [...basic, "sequence", "hash", "challenge", "outcome", "resumeSequence", "resumeHash"]
      : ["applied", "unsupported", "delivery-uncertain", "projection-settled"].includes(value.operation) ? [...basic, "sequence", "hash"] : [];
    if (!expected.length || !keys(value, expected)) throw new Error("Receipt route accepts only exact presentation receipt schemas.");
    this.authenticate(value);
    if (value.operation === "hello") {
      if (this.negotiated) throw new Error("Presentation negotiation was already accepted.");
      if (value.replacementProtocol !== undefined) {
        if (!this.supportsStateReplacement || value.replacementProtocol !== stateReplacementProtocol)
          throw new Error("State projection replacement is not supported by this owner.");
        this.replacementNegotiated = true;
      }
      if (value.textProtocol !== undefined) {
        if (!this.replacementNegotiated || !this.supportsTextCoverage || value.textProtocol !== textCoverageProtocol)
          throw new Error("Canonical text coverage is not supported by this owner.");
        this.textNegotiated = true;
      }
      if (value.terminalProtocol !== undefined) {
        if (!this.textNegotiated || !this.owner.terminalText || value.terminalProtocol !== terminalTextProtocol)
          throw new Error("Terminal text checkpoints are unsupported.");
        this.terminalNegotiated = true;
      }
      if (value.hostDialogProtocol !== undefined) {
        if (!this.supportsHostDialogs || value.hostDialogProtocol !== hostDialogProtocol) throw new Error("Host dialogs are unsupported.");
        this.dialogNegotiated = true;
      }
      if (value.uiStateProtocol !== undefined) {
        if (!this.supportsUiState || value.uiStateProtocol !== uiStateProtocol) throw new Error("UI-only state controls are unsupported.");
        this.uiNegotiated = true;
      }
      if (value.uiRecoveryProtocol !== undefined) {
        if (!this.uiNegotiated || !this.supportsUiInputRecovery || value.uiRecoveryProtocol !== uiInputRecoveryProtocol)
          throw new Error("UI-only input recovery is unsupported.");
        this.uiRecoveryNegotiated = true;
      }
      if (value.uiTransferProtocol !== undefined) {
        if (!this.uiRecoveryNegotiated || !this.supportsUiTransfer || value.uiTransferProtocol !== uiTransferProtocol)
          throw new Error("UI custody transfer is unsupported.");
        this.uiTransferNegotiated = true;
      }
      this.negotiated = true;
      return this.snapshot();
    }
    if (!this.negotiated) throw new Error("Presentation receipt protocol was not negotiated.");
    if (value.operation === "barrier") return this.snapshot();
    if (value.operation === "ui-input-recovered" || value.operation === "ui-recovery-retired") {
      const original = Number.isSafeInteger(value.sequence) && this.publications.get(Number(value.sequence));
      const recovery = original && original.ui?.operation === "freeze" && original.ui.recovery;
      if (!this.uiRecoveryNegotiated || !recovery || recovery.consumed || !same(value.hash, recovery.hash)
        || !same(value.challenge, recovery.challenge) || typeof value.outcome !== "string")
        throw new Error("UI input recovery is unissued, stale, duplicate or malformed.");
      if (value.operation === "ui-recovery-retired") {
        if (value.outcome !== "resume-acknowledged" || recovery.unknown || !recovery.resume
          || value.resumeSequence !== recovery.resume.sequence || !same(value.resumeHash, recovery.resume.hash))
          throw new Error("Normal UI recovery retirement lacks an acknowledged resume.");
      } else {
        if (value.outcome !== "input-gate-released-with-current-policy" || typeof value.trigger !== "string"
          || !["owner-rejected", "transport-uncertain", "cleanup-deadline", "document-identity-lost"].includes(value.trigger))
          throw new Error("UI input recovery result is malformed.");
        this.uncertain = true; this.uiPhase = "recovered"; this.uiSnapshots.clear();
      }
      this.owner.assertCurrent();
      if (!recovery.unknown) recovery.lease.settle("known");
      recovery.consumed = true; clearTimeout(recovery.timer);
      if (value.operation === "ui-recovery-retired") this.uiPhase = this.uiTransferred ? "restored" : "active";
      for (const observed of [...this.uiReleaseObservers]) observed();
      return { ...this.identity, kind: recovery.unknown ? "ui-input-recovery-observed-not-reconciled" : "ui-input-recovery-settled-not-task-completed",
        sequence: recovery.sequence, hash: recovery.hash, challenge: recovery.challenge, outcome: value.outcome };
    }
    if (value.operation === "ui-state-result") {
      const record = Number.isSafeInteger(value.sequence) && this.publications.get(Number(value.sequence));
      if (!record || !record.ui || record.ui.settled || !same(value.hash, record.hash)
        || !same(value.challenge, record.ui.challenge) || typeof value.outcome !== "string"
        || !["completed", "refused"].includes(value.outcome) || this.uncertain)
        throw new Error("UI-only control result is unissued, duplicate, stale or uncertain.");
      let captureId: string | undefined;
      let snapshot: UiStateSnapshot | undefined;
      if (value.outcome === "completed" && record.ui.operation !== "resume"
        && (JSON.stringify(record.ui.source) !== JSON.stringify(this.uiSource)
          || !this.publications.get(record.ui.source.sequence)?.applied))
        throw new Error("UI-only control has no current applied canonical document source.");
      if (value.outcome === "completed" && record.ui.operation === "capture") {
        if (this.uiSnapshots.size >= 8) throw new Error("Private UI capture budget exhausted.");
        snapshot = validateUiSnapshot(value.snapshot);
        if (snapshot.chat !== record.ui.source.chat) throw new Error("UI snapshot belongs to another canonical chat.");
        captureId = randomBytes(32).toString("hex");
      } else if (value.snapshot !== undefined) throw new Error("Only an issued capture may supply a private UI snapshot.");
      this.owner.assertCurrent();
      record.lease.settle("known"); record.applied = true; record.ui.settled = true;
      record.ui.outcome = value.outcome;
      if (record.ui.operation === "freeze" && value.outcome === "refused") {
        record.ui.recovery.lease.settle("known"); record.ui.recovery.consumed = true;
        clearTimeout(record.ui.recovery.timer); this.activeUiRecovery = undefined;
      }
      if (record.ui.operation === "resume" && value.outcome === "completed") {
        record.ui.recovery.resume = { sequence: Number(value.sequence), hash: record.hash };
        this.uiSnapshots.clear();
      }
      clearTimeout(record.ui.timer);
      if (captureId && snapshot) this.uiSnapshots.set(captureId, { snapshot, recovery: record.ui.recovery, source: { ...record.ui.source } });
      this.uiPhase = record.ui.operation === "resume" ? "pending"
        : record.ui.operation === "freeze" && value.outcome === "refused" ? "active" : "frozen";
      while (this.publications.get(this.appliedThrough + 1)?.applied) this.appliedThrough++;
      this.advanceResolved();
      const result = { ...this.identity, kind: "ui-only-control-settled-not-task-completed",
        sequence: value.sequence, hash: record.hash, challenge: record.ui.challenge,
        operation: record.ui.operation, outcome: value.outcome, ...(captureId ? { captureId } : {}) };
      record.ui.resolve(result);
      return result;
    }
    if (value.operation === "host-dialog-applied") {
      if (this.owner.hostDialogs !== "browser") throw new Error("Native dialog completion requires the tracked platform interaction.");
      return this.applyHostDialog(value);
    }
    if (value.operation === "replaced") {
      const relation = typeof value.relation === "string" ? this.replacements.get(value.relation) : undefined;
      const target = relation && this.publications.get(relation.replacement.sequence);
      if (!this.replacementNegotiated || !relation || this.uncertain || !target?.applied
        || this.projectionRevisions.get(relation.projection) !== relation.replacement.revision
        || relation.older.some(item => {
          const old = this.publications.get(item.sequence);
          return !old?.unsupported || !old.finiteSettled || old.applied || !!old.resolvedBy || old.hash !== item.hash
            || old.projection?.id !== relation.projection || old.projection.revision !== item.revision;
        }) || relation.text?.some(item => {
          const old = this.publications.get(item.sequence);
          return !this.textNegotiated || !old?.text || old.textInvalidated || !old.unsupported || !old.finiteSettled
            || old.applied || !!old.resolvedBy || old.hash !== item.hash || JSON.stringify(old.text) !== JSON.stringify(item.cursor);
        })) throw new Error("State replacement relation is unproven, stale, duplicate or uncertain.");
      for (const item of [...relation.older, ...(relation.text || [])]) {
        const old = this.publications.get(item.sequence)!;
        old.resolvedBy = relation.replacement.sequence;
        old.lease.settle("known");
      }
      this.advanceResolved();
      return this.snapshot();
    }
    if (!Number.isSafeInteger(value.sequence) || Number(value.sequence) < 1)
      throw new Error("Invalid publication receipt sequence.");
    const record = this.publications.get(Number(value.sequence));
    if (!record || !same(value.hash, record.hash)) throw new Error("Publication receipt was not issued to this frame.");
    if (record.dialog && value.operation === "applied") throw new Error("Host dialog application requires correlated interaction and reply settlement.");
    if (record.ui && value.operation === "applied") throw new Error("UI-only control requires its issued challenge result.");
    if (value.operation === "projection-settled") {
      if (!this.replacementNegotiated || this.uncertain || !(record.projection || this.textNegotiated && record.text && !record.textInvalidated) || !record.unsupported
        || record.applied || record.resolvedBy || record.finiteSettled)
        throw new Error("Finite projection settlement is unproven, duplicate or uncertain.");
      record.finiteSettled = true;
      return this.snapshot();
    }
    if (value.operation === "delivery-uncertain") {
      if (record.applied || record.resolvedBy) throw new Error("Publication application or replacement was already settled.");
      this.uncertain = true; record.lease.settle("unknown"); return this.snapshot();
    }
    if (record.applied || record.unsupported || this.uncertain) throw new Error("Publication receipt is duplicate or uncertain.");
    if (value.operation === "unsupported") { record.unsupported = true; return this.snapshot(); }
    if (!this.applications.includes(record.type)) throw new Error("This UI application producer is unsupported.");
    record.applied = true;
    record.lease.settle("known");
    while (this.publications.get(this.appliedThrough + 1)?.applied) this.appliedThrough++;
    this.advanceResolved();
    return this.snapshot();
  }

  private advanceResolved(): void {
    while (this.publications.get(this.resolvedThrough + 1)?.applied
      || this.publications.get(this.resolvedThrough + 1)?.resolvedBy) this.resolvedThrough++;
  }

  snapshot(): Record<string, unknown> {
    this.owner.assertCurrent();
    const outstanding = this.owner.hasOutstandingReceipts();
    return { protocol: presentationProtocol, frame: this.identity.frame,
      coverage: "frame-receipts-only-not-task-quiescence", negotiated: this.negotiated,
      applicationKinds: this.applications,
      admitted: this.commands.size, settledThrough: this.settledThrough,
      published: this.publications.size, appliedThrough: this.appliedThrough,
      resolvedThrough: this.resolvedThrough, stateReplacement: this.replacementNegotiated,
      textCoverage: this.textNegotiated,
      terminalText: this.terminalNegotiated,
      hostDialogs: this.dialogNegotiated,
      uiState: this.uiNegotiated, uiStatePhase: this.uiPhase,
      uiInputRecovery: this.uiRecoveryNegotiated,
      dialogReplies: [...this.publications].filter(([, value]) => value.dialog).map(([sequence, value]) => ({
        sequence, requestId: value.dialog!.requestId, admitted: value.dialog!.admitted, settled: value.dialog!.settled, applied: value.applied })),
      resolvedByReplacement: [...this.publications].filter(([, value]) => value.resolvedBy)
        .map(([sequence, value]) => ({ sequence, replacement: value.resolvedBy })),
      finiteProjectionSettled: [...this.publications].filter(([, value]) => value.finiteSettled).map(([sequence]) => sequence),
      unsupported: [...this.publications].filter(([, value]) => value.unsupported).map(([id]) => id),
      uncertain: this.uncertain, closed: this.closed,
      unsettledLifecycleReceipts: outstanding,
      ready: this.negotiated && !this.closed && !this.uncertain && !outstanding
        && this.commands.size === this.settledThrough && this.publications.size === this.resolvedThrough };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const observed of [...this.uiReleaseObservers]) observed();
    this.uiSnapshots.clear();
    this.readonlySource = undefined;
    for (const record of this.publications.values()) if (record.ui?.operation === "freeze" && !record.ui.recovery.consumed) {
      const recovery = record.ui.recovery;
      clearTimeout(recovery.timer); recovery.unknown = true;
      this.uncertain = true; recovery.lease.settle("unknown");
    }
    for (const record of this.commands.values()) if (!record.settled) {
      this.uncertain = true; record.lease.settle("unknown");
    }
    for (const record of this.publications.values()) if (!record.applied && !record.resolvedBy) {
      this.uncertain = true; record.lease.settle("unknown");
      if (record.dialog && !record.dialog.settled) record.dialog.replyLease.settle("unknown");
      if (record.ui && !record.ui.settled) {
        clearTimeout(record.ui.timer); record.ui.resolve({ kind: "ui-only-control-uncertain", outcome: "refused" });
      }
    }
    if (!this.uncertain) this.owner.retired?.(this);
  }

  assertSettled(): void {
    this.owner.assertCurrent();
    if (this.uncertain || this.owner.hasOutstandingReceipts() || this.commands.size !== this.settledThrough || this.publications.size !== this.resolvedThrough)
      throw new Error("Presentation command/application receipts are pending or uncertain; reconciliation is required.");
  }
}

export function presentationFrameMeta(html: string, frame: PresentationFrame): string {
  if (!html.includes("<head>")) throw new Error("Presentation frame template has no reviewed head.");
  return html.replace("<head>", `<head><meta name="pkm-presentation-frame" content="${Buffer.from(
    JSON.stringify(frame.identity)).toString("base64")}"><meta name="pkm-presentation-applications" content="${Buffer.from(
      JSON.stringify(frame.applications)).toString("base64")}">${frame.supportsStateReplacement
        ? `<meta name="pkm-state-replacement" content="${stateReplacementProtocol}">` : ""}${frame.supportsTextCoverage
        ? `<meta name="pkm-text-coverage" content="${textCoverageProtocol}">` : ""}${frame.supportsTerminalText
        ? `<meta name="pkm-terminal-text" content="${terminalTextProtocol}">` : ""}${frame.supportsHostDialogs
        ? `<meta name="pkm-host-dialog" content="${hostDialogProtocol}">` : ""}${frame.supportsUiState
        ? `<meta name="pkm-ui-state" content="${uiStateProtocol}">` : ""}${frame.supportsUiInputRecovery
        ? `<meta name="pkm-ui-input-recovery" content="${uiInputRecoveryProtocol}">` : ""}${frame.supportsUiTransfer
        ? `<meta name="pkm-ui-transfer" content="${uiTransferProtocol}">` : ""}`);
}
