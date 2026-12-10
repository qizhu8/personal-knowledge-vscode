import { textHash, textMetadata, purePublicText, literalInlineText, inlineTextSection,
  terminalTextProtocol, type TerminalTextSeal, type TextIdentity, type TextCursor, type InlineTextCoverage } from "../runtime/presentation-text";
export * from "../runtime/presentation-text";

/** Canonical business consumer only. Cursor units are UTF-16 code units; hashes are SHA-256 UTF-16LE. */
export class CanonicalTextProjection {
  private revision = 0;
  private readonly records = new Map<string, { identity: TextIdentity; cursor: TextCursor; text: string; pending?: boolean;
    providerSettled?: boolean; finalMetadata?: string; sealed?: TerminalTextSeal }>();
  private readonly closed = new Set<string>();
  constructor(private readonly producer: string) {}
  append(chat: string, attempt: string, message: Record<string, unknown>, section: number, chunk: string):
    { cursor: TextCursor; prefix: string } | undefined {
    const prefix = String(message.content || ""), metadata = textMetadata(message), id = String(message.id || "");
    message.content = prefix + chunk;
    if (this.closed.size >= 1024) { this.records.delete(id); return; }
    if (this.closed.has(id) || this.records.get(id)?.providerSettled) {
      this.records.delete(id); this.closed.add(id); return;
    }
    if (!id || !attempt || !chunk || !purePublicText(prefix + chunk) || !inlineTextSection(message, String(section))) {
      this.records.delete(id); return;
    }
    const previous = this.records.get(id);
    const identity = previous && previous.text === prefix && previous.identity.metadata === metadata
      && previous.identity.attempt === attempt && previous.identity.chat === chat && previous.identity.section === String(section)
      ? previous.identity : Object.freeze({ producer: this.producer, attempt, chat, message: id, section: String(section),
        revision: ++this.revision, policy: "markdown-single-literal/v1" as const, metadata });
    if (this.records.size >= 1024 && !this.records.has(id)) this.records.delete(this.records.keys().next().value!);
    const cursor = Object.freeze({ identity, start: prefix.length, end: prefix.length + chunk.length,
      before: textHash(prefix), after: textHash(prefix + chunk) });
    this.records.set(id, { identity, cursor, text: prefix + chunk });
    return { prefix, cursor };
  }
  reserveTerminal(message: Record<string, unknown>): void {
    const record = this.records.get(String(message.id));
    if (record && record.text === message.content) record.pending = true;
  }
  prepareTerminal(chat: string, message: Record<string, unknown>): void {
    const record = this.records.get(String(message.id));
    if (record?.identity.chat === chat && record.text === message.content && literalInlineText(record.text)
      && record.identity.attempt === (message.progress as { attemptId?: string } | undefined)?.attemptId) {
      record.pending = true; record.providerSettled = true;
    }
  }
  captureTerminal(message: Record<string, unknown>): void {
    const record = this.records.get(String(message.id));
    if (record?.providerSettled && this.matchesFinal(record, message)) record.finalMetadata = textMetadata(message);
  }
  seal(chat: string, message: Record<string, unknown>): TerminalTextSeal | undefined {
    const record = this.records.get(String(message.id));
    if (this.closed.size >= 1024 || !record?.providerSettled || record.sealed || record.identity.chat !== chat || !this.matchesFinal(record, message)
      || record.finalMetadata !== textMetadata(message)) return;
    const seal: TerminalTextSeal = Object.freeze({ protocol: terminalTextProtocol, identity: record.identity,
      cursor: record.cursor, end: record.text.length, hash: textHash(record.text), finalMetadata: record.finalMetadata,
      settlement: "http-stop-and-canonical-handler/v1" });
    return seal;
  }
  confirmTerminal(seal: TerminalTextSeal): void {
    const record = this.records.get(seal.identity.message);
    if (!record?.providerSettled || record.sealed || JSON.stringify(record.identity) !== JSON.stringify(seal.identity)
      || JSON.stringify(record.cursor) !== JSON.stringify(seal.cursor)
      || record.finalMetadata !== seal.finalMetadata || record.text.length !== seal.end || textHash(record.text) !== seal.hash)
      throw new Error("Terminal text source changed before owner confirmation.");
    record.sealed = seal; record.pending = false; this.closed.add(record.identity.message);
  }
  invalidateChat(chat: string): void {
    for (const [id, record] of this.records) if (record.identity.chat === chat) this.records.delete(id);
  }
  private matchesFinal(record: { identity: TextIdentity; text: string }, message: Record<string, unknown>): boolean {
    const progress = message.progress as { attemptId?: string; status?: string; finishedAt?: number } | undefined;
    return record.text === message.content && message.role === "assistant" && message.status === "complete"
      && progress?.attemptId === record.identity.attempt && progress.status === "complete"
      && Number.isFinite(progress.finishedAt) && !message.error && !message.toolRoundLimit
      && !(message.toolCalls as unknown[] | undefined)?.length && literalInlineText(record.text)
      && inlineTextSection(message, record.identity.section);
  }
  inline(chat: string, messages: readonly Record<string, unknown>[]): InlineTextCoverage[] {
    const result: InlineTextCoverage[] = [];
    for (const message of messages) {
      const record = this.records.get(String(message.id || ""));
      if (!record || record.identity.chat !== chat) continue;
      if (record.pending && record.identity.metadata !== textMetadata(message) && record.text === message.content
        && record.identity.attempt === (message.progress as { attemptId?: string } | undefined)?.attemptId
        && message.role === "assistant" && inlineTextSection(message, record.identity.section)) continue;
      if (record.text !== message.content || record.identity.metadata !== textMetadata(message)
        && record.sealed?.finalMetadata !== textMetadata(message)
        || record.identity.attempt !== (message.progress as { attemptId?: string } | undefined)?.attemptId
        || !inlineTextSection(message, record.identity.section)) {
        this.records.delete(record.identity.message); continue;
      }
      if (literalInlineText(record.text)) result.push({ identity: record.identity, end: record.text.length, hash: textHash(record.text),
        ...(record.sealed ? { terminal: record.sealed } : {}) });
    }
    return result;
  }
}
