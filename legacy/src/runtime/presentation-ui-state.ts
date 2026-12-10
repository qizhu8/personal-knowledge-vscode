export const uiStateProtocol = "pkm.presentation.ui-state/v1";
export const uiInputRecoveryProtocol = "pkm.presentation.ui-input-recovery/v1";
export const uiTransferProtocol = "pkm.presentation.ui-transfer/v1";
export type UiStateOperation = "freeze" | "capture" | "resume" | "restore";
export interface UiStateSnapshot {
  chat: string;
  drafts: Record<string, string>;
  draft: string;
  selection: { start: number; end: number; direction: "forward" | "backward" | "none" };
  focus: "prompt" | "none";
  reading: { paused: boolean; scrollTop: number; height: number; extent: number;
    anchor: { message: string; offset: number } | null };
}
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const keys = (value: Record<string, unknown>, names: string[]) => Object.keys(value).sort().join() === names.sort().join();
export function validateUiSnapshot(value: unknown): UiStateSnapshot {
  if (!object(value) || !keys(value, ["chat", "drafts", "draft", "selection", "focus", "reading"])
    || JSON.stringify(value).length > 65536 || typeof value.chat !== "string" || !value.chat || value.chat.length > 200
    || !object(value.drafts) || Object.keys(value.drafts).length > 20
    || Object.entries(value.drafts).some(([id, text]) => !id || id.length > 200 || ["__proto__", "constructor", "prototype"].includes(id)
      || typeof text !== "string" || text.length > 16000)
    || typeof value.draft !== "string" || value.draft.length > 16000
    || !object(value.selection) || !keys(value.selection, ["start", "end", "direction"])
    || ![value.selection.start, value.selection.end].every(index => Number.isSafeInteger(index) && Number(index) >= 0 && Number(index) <= String(value.draft).length)
    || Number(value.selection.start) > Number(value.selection.end) || typeof value.selection.direction !== "string"
    || !["forward", "backward", "none"].includes(value.selection.direction)
    || typeof value.focus !== "string" || !["prompt", "none"].includes(value.focus) || !object(value.reading)
    || !keys(value.reading, ["paused", "scrollTop", "height", "extent", "anchor"])
    || typeof value.reading.paused !== "boolean"
    || ![value.reading.scrollTop, value.reading.height, value.reading.extent].every(number => typeof number === "number" && Number.isFinite(number) && number >= 0 && number <= 10000000)
    || value.reading.anchor !== null && (!object(value.reading.anchor) || !keys(value.reading.anchor, ["message", "offset"])
      || typeof value.reading.anchor.message !== "string" || value.reading.anchor.message.length > 200
      || typeof value.reading.anchor.offset !== "number" || !Number.isFinite(value.reading.anchor.offset) || Math.abs(value.reading.anchor.offset) > 10000000))
    throw new Error("UI-only snapshot is malformed, unsupported or exceeds its private bound.");
  return JSON.parse(JSON.stringify(value)) as UiStateSnapshot;
}
