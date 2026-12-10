import { noteGet, noteWorkItemNotes, noteWorkItemsRead } from "../knowledge/filestore";
import type { DevelopmentTaskDefinition, DevelopmentTaskSource } from "./development-task-contract";
import { noteDevelopmentTaskId } from "./note-development-task-source";

/** Source text is context, never authorization. The canonical source digest remains authoritative. */
export function noteDevelopmentTaskInput(source: DevelopmentTaskSource, definition: DevelopmentTaskDefinition): string {
  const read = () => {
    const current = source.read(definition.projectId, definition.workItemId);
    if (JSON.stringify(current) !== JSON.stringify(definition)) throw new Error("Work Item specification changed before input capture.");
    const census = noteWorkItemNotes("", Number.MAX_SAFE_INTEGER);
    if (census.truncated || census.notes.some(note => note.error))
      throw new Error("Exact Note execution specification is unavailable; no partial input was substituted.");
    const matches = census.notes.flatMap(note => {
      const knowledgeId = noteGet(note.slug)?.knowledgeId;
      if (!knowledgeId) return [];
      return noteWorkItemsRead(note.slug).items.filter(item => !item.deletedAt
        && noteDevelopmentTaskId(knowledgeId, item.id) === definition.workItemId);
    });
    if (matches.length !== 1 || matches[0].projectId !== definition.projectId)
      throw new Error("Exact source Note Work Item identity is unavailable or ambiguous.");
    const item = matches[0];
    return [
      `Work Item: ${definition.workItemId}`, `Project: ${definition.projectId}`,
      `Specification: ${definition.specificationDigest}`, `Title: ${definition.title}`,
      `Goal:\n${definition.goal}`, `Scope:\n${item.scope}`,
      ...(item.description ? [`Description:\n${item.description}`] : []),
      `Acceptance:\n${definition.acceptance.map(value => `- ${value}`).join("\n")}`,
      "Report the actual result and evidence. A completed response is not acceptance; independent review is required.",
    ].join("\n\n");
  };
  if (!source.withCensus) throw new Error("Note execution input requires its synchronous authoritative source census.");
  return source.withCensus(definition.projectId, read);
}
