import { createOriginalNoteNoOverwrite, noteGet, noteWorkItemsRead, noteWorkItemUpsert } from "../knowledge/filestore";
import { noteDevelopmentTaskId } from "../chat/note-development-task-source";
import { assertChatManagerSession, type ChatManagerBackend, type ChatManagerSession } from "../chat/chat-manager-policy";
import type { DevelopmentTaskLedger, DevelopmentTaskSource } from "../chat/development-task-contract";
import type { DevelopmentTaskHarness } from "../chat/development-task-harness";
import type { createDevelopmentTaskQueue } from "../chat/development-task-queue";

/** Account-private role policy. A saved role or UI readiness flag never grants an attempt. */
export function createAccountChatManager(options: {
  assertCurrent(): void;
  projects(): Array<{ projectId: string; name: string; archivedAt?: string; deletedAt?: string }>;
  ledger: DevelopmentTaskLedger;
  source: DevelopmentTaskSource;
  harness?: DevelopmentTaskHarness;
  queue(): ReturnType<typeof createDevelopmentTaskQueue> | undefined;
}): ChatManagerBackend {
  const queue = () => {
    options.assertCurrent();
    const value = options.queue();
    if (!value || !options.harness) throw new Error("Manager requires enabled Project Tree enforcement and the real canonical worker runtime. No ordinary-mode fallback was used.");
    return value;
  };
  const projects = () => {
    options.assertCurrent();
    return options.projects().filter(project => !project.archivedAt && !project.deletedAt)
      .map(project => ({ projectId: project.projectId, name: project.name,
        enabled: !!options.harness && options.ledger.snapshot(project.projectId).enabled }));
  };
  const scope = (chatId: string, session: ChatManagerSession) => {
    assertChatManagerSession(session, chatId);
    const current = queue().manager.context(chatId).session;
    if (session.mode !== "manager" || !current || current.id !== session.id || current.revision !== session.revision
      || current.mode !== "manager" || JSON.stringify(current.binding) !== JSON.stringify(session.binding))
      throw new Error("Manager policy changed; reload the exact current session before proceeding.");
    const binding = session.binding, project = projects().find(value => value.projectId === binding?.projectId);
    if (!binding || !project?.enabled) throw new Error("Bind this Manager session to a real enabled Project Tree.");
    const definition = options.source.list(project.projectId).find(value => value.workItemId === binding.workItemId);
    if (!definition || definition.specificationDigest !== binding.specificationDigest || definition.goal !== binding.objective)
      throw new Error("The Manager coordination specification changed or disappeared; explicit replanning is required.");
    return { binding, definition, snapshot: options.ledger.snapshot(project.projectId) };
  };
  const receipts = (snapshot: ReturnType<DevelopmentTaskLedger["snapshot"]>) => [...new Set(snapshot.items
    .flatMap(item => item.attempts.filter(attempt => !!attempt.settledAt && attempt.outcome !== "unknown")
      .flatMap(attempt => attempt.evidence.filter(value => value.startsWith("queue-receipt:"))
        .map(value => value.slice("queue-receipt:".length)))))];
  const backend: ChatManagerBackend = {
    projects,
    bind(chatId, projectId) {
      const owner = queue(), session = owner.manager.context(chatId).session;
      if (session?.mode !== "manager") throw new Error("Enter /manager before binding a project.");
      const project = projects().find(value => value.projectId === projectId);
      if (!project?.enabled) throw new Error("Choose a real enabled Project Tree; this command cannot enable enforcement or clear unknown writers.");
      if (session.binding) {
        if (session.binding.projectId !== projectId) throw new Error("Use a new Manager Chat for another project; existing memory and attempts are not retargeted.");
        return { ...scope(chatId, session).binding };
      }
      const title = `Manager-${chatId}-${session.id}`, key = `Projects/${title}`;
      const goal = `Coordinate ${project.name}: maintain the authoritative development task tree, clarify requirements, dispatch actual development execution to canonical Work Item subagents, and retain scoped session memory. Do not execute development directly or claim acceptance without independent evidence.`;
      const content = "# Manager coordination\n\nThis source defines coordination, not completion of the project.\n";
      if (!noteGet(key))
        createOriginalNoteNoOverwrite({ title, category: "Projects", type: "general", tags: ["manager"], content }, options.assertCurrent);
      const sourceItems = noteWorkItemsRead(key);
      if (!sourceItems.items.some(item => item.id === "coordination")) {
        if (noteGet(key)?.content !== content) throw new Error("The coordination Note name is occupied by different content; nothing was overwritten.");
        noteWorkItemUpsert(key, sourceItems.digest, {
            id: "coordination", kind: "Task", developmentKind: "task", projectId, title: `Manage ${project.name}`,
            goal, scope: "Planning, clarification, canonical subagent dispatch and evidence handoff only.",
            acceptance: ["Record an accurate tree and memory checkpoint.", "Delegate actual development to claimed Work Items.",
              "Preserve unresolved work and independent review requirements."], state: "Planning", evidence: [],
          });
      }
      const note: { knowledgeId?: string } | undefined = noteGet(key);
      if (!note?.knowledgeId) throw new Error("The coordination Note has no stable source identity.");
      const workItemId = noteDevelopmentTaskId(note.knowledgeId, "coordination");
      const definition = options.source.read(projectId, workItemId);
      if (definition.goal !== goal || definition.parentId || definition.dependencies.length)
        throw new Error("Existing coordination source does not match this session; it was not overwritten.");
      let snapshot = options.ledger.snapshot(projectId);
      if (!snapshot.items.some(item => item.workItemId === workItemId))
        snapshot = options.ledger.register(projectId, workItemId, snapshot.revision);
      const item = snapshot.items.find(value => value.workItemId === workItemId)!;
      if (item.status === "planning") options.ledger.transition({ projectId, workItemId, expectedRevision: snapshot.revision,
        expectedVersion: item.version, status: "todo", reason: "Explicit user binding of the Manager coordination session." });
      return { projectId, projectName: project.name, workItemId, specificationDigest: definition.specificationDigest, objective: goal };
    },
    inspect(chatId, session) {
      options.assertCurrent();
      assertChatManagerSession(session, chatId);
      const project = projects().find(value => value.projectId === session.binding?.projectId);
      const definitions = project?.enabled ? options.source.list(project.projectId) : [];
      const definition = definitions.find(value => value.workItemId === session.binding?.workItemId);
      const projectTree = !!definition && definition.specificationDigest === session.binding?.specificationDigest
        && definition.goal === session.binding.objective;
      const snapshot = project?.enabled ? options.ledger.snapshot(project.projectId) : undefined;
      const availableReceipts = new Set(snapshot ? receipts(snapshot) : []);
      const sessionMemory = projectTree && !!session.memory && !!snapshot && session.memory.treeRevision <= snapshot.revision
        && session.memory.receiptIds.every(value => availableReceipts.has(value));
      const subagents = !!options.harness && !!options.queue();
      return { checkedAt: new Date().toISOString(), projectTree, sessionMemory, subagents,
        blockers: [...(!projectTree ? ["Bind a current enabled Project Tree and coordination Work Item."] : []),
          ...(!sessionMemory ? ["Persist a meaningful checkpoint scoped to this Chat, session and project."] : []),
          ...(!subagents ? ["The real canonical subagent runtime is unavailable."] : [])] };
    },
    checkpoint(chatId, session, summary) {
      const { binding, snapshot } = scope(chatId, session);
      const memory = { schema: "pkm.chat-manager-memory/v1" as const, sessionId: session.id, chatId,
        projectId: binding.projectId, workItemId: binding.workItemId, objective: binding.objective,
        revision: (session.memory?.revision || 0) + 1, treeRevision: snapshot.revision, recordedAt: new Date().toISOString(),
        summary: summary === undefined ? session.memory?.summary || `Coordination initialized for ${binding.projectName}. ${binding.objective}` : summary,
        pendingWorkItemIds: options.source.list(binding.projectId).filter(definition =>
          !snapshot.items.some(item => item.workItemId === definition.workItemId && ["done", "ignored"].includes(item.status)))
          .map(item => item.workItemId),
        reviewWorkItemIds: snapshot.items.filter(item => item.attempts.slice(-1)[0]?.outcome === "complete"
          && item.status !== "done").map(item => item.workItemId), receiptIds: receipts(snapshot) };
      assertChatManagerSession({ ...session, memory }, chatId);
      return memory;
    },
    tree(chatId, session, command = {}) {
      const { binding, snapshot } = scope(chatId, session);
      if (Object.keys(command).some(key => !["operation", "workItemId", "expectedRevision", "expectedVersion", "status", "reason"].includes(key)))
        throw new Error("Unknown Manager tree control field.");
      const operation = command.operation === undefined ? "read" : command.operation;
      if (operation !== "read") {
        backend.assertExecution(chatId, session);
        if (typeof command.workItemId !== "string" || command.workItemId === binding.workItemId
          || command.expectedRevision !== snapshot.revision)
          throw new Error("Choose another exact project Work Item and its current tree revision.");
        if (operation === "register") options.ledger.register(binding.projectId, command.workItemId, snapshot.revision);
        else if (operation === "transition") {
          if (typeof command.expectedVersion !== "number" || !Number.isSafeInteger(command.expectedVersion)
            || typeof command.reason !== "string" || !command.reason.trim()
            || command.status !== "planning" && command.status !== "todo" && command.status !== "blocked" && command.status !== "need-input")
            throw new Error("Manager tree transitions require the current Work Item version, an explicit reason and a planning/todo/blocked/need-input status.");
          options.ledger.transition({ projectId: binding.projectId, workItemId: command.workItemId,
            expectedRevision: snapshot.revision, expectedVersion: command.expectedVersion, status: command.status, reason: command.reason });
        } else throw new Error("Unsupported Manager tree operation; completion, review and unknown-outcome reconciliation are not granted.");
      } else if (Object.keys(command).some(key => key !== "operation")) throw new Error("Read-only tree queries do not accept mutation fields.");
      return queue().ready(binding.projectId);
    },
    async enqueue(chatId, session, text, submissionId) {
      const { binding, snapshot } = scope(chatId, session), owner = queue();
      const ready = backend.inspect(chatId, session);
      if (ready.blockers.length) throw new Error(`Manager mode is blocked: ${ready.blockers.join("; ")}`);
      const item = snapshot.items.find(value => value.workItemId === binding.workItemId);
      if (!item) throw new Error("Register the actual coordination Work Item before execution.");
      if (item.status === "need-input" && item.attempts.slice(-1)[0]?.outcome === "complete")
        options.ledger.transition({ projectId: binding.projectId, workItemId: binding.workItemId,
          expectedRevision: snapshot.revision, expectedVersion: item.version, status: "todo",
          reason: "Explicit next user instruction; prior coordination completion is not project acceptance." });
      const selected = owner.manager.enqueue(chatId, text, submissionId);
      const projection = await owner.manager.advance(chatId);
      const retained = projection.inputs.find(input => input.id === selected.input.id);
      if (retained) throw new Error(`Manager input remains ${retained.task?.status || "queued"}; inspect the canonical blocker before continuing. Nothing was replayed or accepted.`);
    },
    assertExecution(chatId, session) {
      const { binding } = scope(chatId, session);
      const actual = options.harness!.currentBinding(chatId);
      if (actual.projectId !== binding.projectId || actual.workItemId !== binding.workItemId
        || actual.specificationDigest !== binding.specificationDigest)
        throw new Error("Manager execution requires its exact original coordination Harness attempt.");
    },
  };
  return backend;
}
