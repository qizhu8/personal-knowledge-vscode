import * as fs from "node:fs";
import { createHash } from "node:crypto";
import { getStorePath, noteGet, noteWorkItemNotes, noteWorkItemsRead } from "../knowledge/filestore";
import { withMarkdownAssetLock } from "../knowledge/markdown-assets";
import { NoteWorkItem, validateDevelopmentHierarchy } from "../knowledge/note-work-items";
import { canonicalJson } from "../workflows/workflow-contracts";
import type { DevelopmentTaskDefinition, DevelopmentTaskSource } from "./development-task-contract";

export function noteDevelopmentTaskId(knowledgeId: string, itemId: string): string {
  if (!/^knowledge_[a-f0-9]{24}$/.test(knowledgeId) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(itemId))
    throw new Error("Development task source requires stable Note and Work Item identities.");
  return createHash("sha256").update(canonicalJson([knowledgeId, itemId])).digest("hex");
}

/** Reuses exact Note definitions; legacy board status is not a live execution observation. */
export function createNoteDevelopmentTaskSource(options: {
  root: string;
  assertCurrent(): void;
}): DevelopmentTaskSource {
  options.assertCurrent();
  const root = fs.realpathSync(options.root), original = fs.lstatSync(root, { bigint: true });
  if (root !== options.root || !original.isDirectory() || original.isSymbolicLink())
    throw new Error("Development task definitions require the canonical authorized Root.");
  const assertCurrent = () => {
    options.assertCurrent();
    const current = fs.lstatSync(root, { bigint: true });
    if (!current.isDirectory() || current.isSymbolicLink() || fs.realpathSync(root) !== root
      || current.dev !== original.dev || current.ino !== original.ino
      || fs.realpathSync(getStorePath()) !== root)
      throw new Error("Development task source Root changed; no definition was retargeted.");
  };
  const scan = (projectId: string): DevelopmentTaskDefinition[] => {
    assertCurrent();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(projectId))
      throw new Error("Choose a stable project identity for the development task tree.");
    // Enumerate under the operation's existing Markdown lock, not the progress
    // projection's non-reentrant lock, so exclusion can extend through persistence.
    const found = noteWorkItemNotes("", Number.MAX_SAFE_INTEGER);
    if (found.truncated) throw new Error("Too many Work Item Notes for a complete development task census.");
    if (found.notes.some(note => note.error))
      throw new Error("A Work Item Note could not be read. Repair it before loading a complete development task census.");
    const records: Array<{ slug: string; knowledgeId?: string; item: NoteWorkItem }> = [];
    for (const note of found.notes) {
      const snapshot = noteWorkItemsRead(note.slug);
      validateDevelopmentHierarchy(snapshot.items);
      const live = snapshot.items.filter(item => !item.deletedAt);
      const assigned = new Set(live.filter(item => item.projectId === projectId));
      const byId = new Map(live.map(item => [item.id, item]));
      const included = new Set([...assigned].map(item => item.id)), pending = [...assigned];
      for (let index = 0; index < pending.length; index++) {
        const parent = byId.get(pending[index].parentId ?? "");
        if (parent && !included.has(parent.id)) { included.add(parent.id); pending.push(parent); }
      }
      const identity = noteGet(note.slug)?.knowledgeId;
      const knowledgeId = typeof identity === "string" ? identity : undefined;
      for (const item of live) if (included.has(item.id)) {
        records.push({ slug: note.slug, knowledgeId, item });
        if (records.length > 5000) throw new Error("Project Work Item view exceeds 5000 records. Narrow the project before loading.");
      }
    }
    const notes = new Map<string, string>();
    for (const record of records) {
      if (record.item.projectId !== projectId)
        throw new Error("Every executable development task, including its parents, must explicitly belong to this project.");
      if (!record.knowledgeId) throw new Error("Unversioned Note cannot enroll development task execution.");
      const previous = notes.get(record.knowledgeId);
      if (previous !== undefined && previous !== record.slug)
        throw new Error("Duplicate Note identity prevents an authoritative development task census.");
      notes.set(record.knowledgeId, record.slug);
    }
    const byNoteItem = new Map<string, string>();
    for (const record of records) {
      const key = canonicalJson([record.knowledgeId, record.item.id]);
      if (byNoteItem.has(key)) throw new Error("Duplicate development Work Item source identity.");
      byNoteItem.set(key, noteDevelopmentTaskId(record.knowledgeId!, record.item.id));
    }
    const definitions = records.map(record => {
      const resolve = (id: string) => {
        const found = byNoteItem.get(canonicalJson([record.knowledgeId, id]));
        if (!found) throw new Error("Development task references a missing or cross-project Note Work Item.");
        return found;
      };
      const item: NoteWorkItem = record.item;
      const definition = {
        projectId,
        workItemId: noteDevelopmentTaskId(record.knowledgeId!, item.id),
        kind: item.developmentKind ?? (item.kind === "UserStory" ? "feature" as const : "task" as const),
        ...(item.parentId ? { parentId: resolve(item.parentId) } : {}),
        dependencies: (item.dependsOn || []).map(resolve),
        title: item.title,
        goal: item.goal,
        acceptance: [...item.acceptance],
      };
      // Bind executable scope and owner/reviewer changes, not unrelated prose or sibling audit.
      const specificationDigest = createHash("sha256").update(canonicalJson({
        definition, scope: item.scope, sourceProjectId: item.projectId ?? null,
        ownerId: item.ownerId ?? null, reviewerIds: item.reviewerIds ?? [],
        collaboratorIds: item.collaboratorIds ?? [], monitoring: item.monitoring ?? null,
        state: item.state, outcome: item.outcome ?? null, acceptanceDecision: item.acceptanceDecision ?? null,
        storyStatus: item.storyStatus ?? null, sourceKind: item.kind ?? null,
        developmentKind: item.developmentKind ?? null, description: item.description ?? null,
        plannedStart: item.plannedStart ?? null, plannedEnd: item.plannedEnd ?? null, links: item.links ?? [],
      })).digest("hex");
      return { ...definition, specificationDigest };
    });
    assertCurrent();
    return definitions;
  };
  let census: { projectId: string; definitions?: DevelopmentTaskDefinition[]; byId?: Map<string, DevelopmentTaskDefinition> } | undefined;
  const currentCensus = (projectId: string) => {
    assertCurrent();
    if (!census || census.projectId !== projectId)
      throw new Error("Development task census is outside its exact project operation.");
    if (!census.definitions) {
      census.definitions = scan(projectId);
      census.byId = new Map(census.definitions.map(definition => [definition.workItemId, definition]));
      if (census.byId.size !== census.definitions.length)
        throw new Error("Duplicate development Work Item source identity.");
    }
    return census;
  };
  const list = (projectId: string) => {
    assertCurrent();
    return structuredClone(census ? currentCensus(projectId).definitions!
      : withMarkdownAssetLock(root, () => scan(projectId)));
  };
  return {
    list,
    read(projectId, workItemId) {
      assertCurrent();
      const definition = census ? currentCensus(projectId).byId!.get(workItemId)
        : withMarkdownAssetLock(root, () => scan(projectId).find(item => item.workItemId === workItemId));
      if (!definition) throw new Error("Development Work Item source is unavailable in this exact project.");
      return structuredClone(definition);
    },
    withCensus(projectId, action) {
      assertCurrent();
      if (census) throw new Error("Development task census operations cannot be nested.");
      return withMarkdownAssetLock(root, () => {
        assertCurrent();
        census = { projectId };
        try {
          const result = action();
          if (result && typeof (result as { then?: unknown }).then === "function")
            throw new Error("Development task census operations must be synchronous.");
          assertCurrent();
          return result;
        } finally { census = undefined; }
      });
    },
  };
}
