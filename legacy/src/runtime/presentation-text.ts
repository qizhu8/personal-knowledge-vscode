import { createHash } from "node:crypto";

export const textCoverageProtocol = "pkm.presentation.text-coverage/v1";
export const terminalTextProtocol = "pkm.presentation.terminal-text/v1";
export interface TextIdentity {
  producer: string; attempt: string; chat: string; message: string; section: string;
  revision: number; policy: "markdown-single-literal/v1"; metadata: string;
}
export interface TextCursor {
  identity: TextIdentity; start: number; end: number; before: string; after: string;
}
export interface TerminalTextSeal {
  protocol: typeof terminalTextProtocol; identity: TextIdentity; end: number; hash: string;
  cursor: TextCursor;
  finalMetadata: string; settlement: "http-stop-and-canonical-handler/v1";
}
export interface InlineTextCoverage { identity: TextIdentity; end: number; hash: string; terminal?: TerminalTextSeal; }
export const textHash = (text: string): string =>
  createHash("sha256").update(Buffer.from(text, "utf16le")).digest("hex");
export function textMetadata(message: Record<string, unknown>): string {
  const { content, publicOutputSegments, ...metadata } = message;
  return createHash("sha256").update(JSON.stringify(metadata)).digest("hex");
}
export function purePublicText(text: string): boolean {
  return !/[\\`*_~#$<>\[\]\r\n\t&\u0000-\u001f]/.test(text);
}
export function literalInlineText(text: string): boolean {
  return !!text && purePublicText(text) && !/^ | $| {2}/.test(text)
    && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(text);
}
export function inlineTextSection(message: Record<string, unknown>, section: string): boolean {
  if (!/^(0|[1-9]\d*)$/.test(section) || !Number.isSafeInteger(Number(section))) return false;
  if (message.publicOutputSegments === undefined) return section === "0";
  const segments = message.publicOutputSegments;
  if (!Array.isArray(segments) || segments.length !== 1) return false;
  const segment = segments[0];
  return !!segment && segment.round === Number(section) && segment.start === 0
    && typeof message.content === "string" && segment.end === message.content.length;
}
