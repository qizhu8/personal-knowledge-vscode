import type {
  DevelopmentTaskDefinition, DevelopmentTaskRecord, DevelopmentTaskSnapshot, DevelopmentTaskView,
} from "./development-task-contract";

export interface DevelopmentTaskProjection {
  projectId: string;
  revision: number;
  enabled: boolean;
  view: DevelopmentTaskView;
  nodes: Array<{
    definition: DevelopmentTaskDefinition;
    execution?: DevelopmentTaskRecord;
    source: "current" | "changed" | "unregistered";
    contextOnly: boolean;
  }>;
  counts: { definitions: number; registered: number; matched: number; context: number; changed: number; unregistered: number };
}

/** Source definitions and execution facts stay separate; ancestor context never implies acceptance. */
export function projectDevelopmentTasks(snapshot: DevelopmentTaskSnapshot, definitions: DevelopmentTaskDefinition[],
  view: DevelopmentTaskView): DevelopmentTaskProjection {
  if (!["all", "active-todo", "failed", "planning"].includes(view))
    throw new Error("Unsupported development task view.");
  const byId = new Map(definitions.map(item => [item.workItemId, item]));
  const execution = new Map(snapshot.items.map(item => [item.workItemId, item]));
  if (byId.size !== definitions.length || execution.size !== snapshot.items.length
    || definitions.some(item => item.projectId !== snapshot.projectId)
    || snapshot.items.some(item => !byId.has(item.workItemId)))
    throw new Error("Incomplete or conflicting development task source census; no partial tree was projected.");
  for (const definition of definitions) {
    const seen = new Set([definition.workItemId]);
    let parentId = definition.parentId;
    while (parentId) {
      if (seen.has(parentId) || !byId.has(parentId))
        throw new Error("Development task hierarchy has a missing or cyclic parent.");
      seen.add(parentId);
      parentId = byId.get(parentId)!.parentId;
    }
  }
  const matched = new Set<string>();
  for (const definition of definitions) {
    const record = execution.get(definition.workItemId);
    if (view === "all" || view === "planning" && (!record || record.status === "planning")
      || view === "active-todo" && record && ["todo", "working", "blocked", "need-input"].includes(record.status)
      || view === "failed" && record && (record.status === "failed" || record.attempts.some(attempt => attempt.outcome === "failed")))
      matched.add(definition.workItemId);
  }
  const visible = new Set(matched);
  for (const id of matched) {
    let parentId = byId.get(id)!.parentId;
    while (parentId) {
      visible.add(parentId);
      parentId = byId.get(parentId)!.parentId;
    }
  }
  const nodes = definitions.filter(item => visible.has(item.workItemId)).map(definition => {
    const record = execution.get(definition.workItemId);
    return {
      definition: structuredClone(definition),
      ...(record ? { execution: structuredClone(record) } : {}),
      source: !record ? "unregistered" as const : record.specificationDigest === definition.specificationDigest
        ? "current" as const : "changed" as const,
      contextOnly: !matched.has(definition.workItemId),
    };
  });
  return {
    projectId: snapshot.projectId, revision: snapshot.revision, enabled: snapshot.enabled, view, nodes,
    counts: { definitions: definitions.length, registered: snapshot.items.length, matched: matched.size,
      context: visible.size - matched.size,
      changed: snapshot.items.filter(item => item.specificationDigest !== byId.get(item.workItemId)!.specificationDigest).length,
      unregistered: definitions.length - snapshot.items.length },
  };
}
