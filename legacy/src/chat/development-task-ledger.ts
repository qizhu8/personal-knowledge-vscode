import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { withCrossProcessLockSync } from "../runtime/cross-process-lock";
import { readAccountApplicationJson, writeAccountApplicationJson } from "../runtime/account-application-state";
import { ownedServicePath, privateServiceDirectory, privateServiceFile } from "../runtime/service-private-state";
import {
  DevelopmentTaskAttempt, DevelopmentTaskBinding, DevelopmentTaskDefinition, DevelopmentTaskLedger,
  DevelopmentTaskRecord, DevelopmentTaskSnapshot, DevelopmentTaskSource, DevelopmentTaskVersion,
} from "./development-task-contract";

type Transition = Parameters<DevelopmentTaskLedger["transition"]>[0];
type Settlement = Parameters<DevelopmentTaskLedger["settle"]>[1];
type Review = Parameters<DevelopmentTaskLedger["review"]>[0];
type Action = "enable" | "register" | "transition" | "claim" | "settle" | "review";
interface Entry {
  projectId: string;
  sequence: number;
  at: string;
  action: Action;
  workItemId?: string;
  specificationDigest?: string;
  status?: Transition["status"];
  reason?: string;
  binding?: DevelopmentTaskBinding;
  previousAttemptId?: string;
  outcome?: Settlement["outcome"];
  evidence?: string[];
  decision?: Review["decision"];
  scope?: "attempt" | "aggregate";
  closure?: Array<{ workItemId: string; specificationDigest: string }>;
}
interface State {
  schema: "pkm.development-task-execution/v1";
  root: string;
  rootIdentity: string;
  events: Entry[];
}
interface Materialized { projects: Map<string, DevelopmentTaskSnapshot>; }
const MAX_EVENTS = 2000, MAX_PROJECTS = 100, MAX_ITEMS = 500, MAX_ATTEMPTS = 64;
const statuses = ["planning", "todo", "blocked", "need-input", "ignored"];
const bindingKeys = ["projectId", "workItemId", "attemptId", "chatId", "agentId", "specificationDigest", "inputDigest"];

function requireThat(value: unknown, message: string): asserts value {
  if (!value) throw new Error(`Development task ledger: ${message}.`);
}
function object(value: unknown): asserts value is Record<string, unknown> {
  requireThat(value && typeof value === "object" && !Array.isArray(value), "invalid object");
}
function keys(value: object, allowed: string[], required: string[]): void {
  requireThat(Object.keys(value).every(key => allowed.includes(key))
    && required.every(key => Object.prototype.hasOwnProperty.call(value, key)), "invalid schema fields");
}
function text(value: unknown, max = 4096): asserts value is string {
  requireThat(typeof value === "string" && value.trim().length > 0 && value.length <= max
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value), "invalid bounded text");
}
function id(value: unknown): asserts value is string {
  requireThat(typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value), "invalid project/work item ID");
}
function integer(value: unknown): asserts value is number {
  requireThat(Number.isSafeInteger(value) && (value as number) >= 0, "invalid revision/version");
}
function evidence(value: unknown, nonempty = false): asserts value is string[] {
  requireThat(Array.isArray(value) && value.length <= 32 && (!nonempty || value.length > 0), "invalid evidence");
  value.forEach(item => text(item));
}
function binding(value: unknown): asserts value is DevelopmentTaskBinding {
  object(value); keys(value, bindingKeys, bindingKeys);
  id(value.projectId); id(value.workItemId);
  requireThat(typeof value.attemptId === "string"
    && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.attemptId), "invalid attempt UUID");
  for (const key of ["chatId", "agentId", "specificationDigest", "inputDigest"]) text(value[key], 256);
}
function sameBinding(left: DevelopmentTaskBinding, right: DevelopmentTaskBinding): boolean {
  return bindingKeys.every(key => left[key as keyof DevelopmentTaskBinding] === right[key as keyof DevelopmentTaskBinding]);
}
function unresolved(attempt: DevelopmentTaskAttempt | undefined): boolean {
  return !!attempt && (!attempt.outcome || attempt.outcome === "unknown");
}
function empty(projectId: string): DevelopmentTaskSnapshot {
  return { schema: "pkm.development-task-ledger/v1", projectId, revision: 0, enabled: false, items: [], events: [] };
}
function item(project: DevelopmentTaskSnapshot, workItemId: string): DevelopmentTaskRecord {
  const found = project.items.find(value => value.workItemId === workItemId);
  requireThat(found, "work item is not registered"); return found;
}
function latest(record: DevelopmentTaskRecord): DevelopmentTaskAttempt | undefined {
  return record.attempts[record.attempts.length - 1];
}
function publicEvent(event: Entry): DevelopmentTaskSnapshot["events"][number] {
  return { sequence: event.sequence, action: event.action, at: event.at,
    ...(event.workItemId === undefined ? {} : { workItemId: event.workItemId }),
    ...(event.binding === undefined ? {} : { attemptId: event.binding.attemptId }),
    ...(event.reason === undefined ? {} : { reason: event.reason }) };
}

/** Replaying execution events preserves prior attempts and reviews without storing source plans. */
function replay(state: State): Materialized {
  const projects = new Map<string, DevelopmentTaskSnapshot>();
  const attemptIds = new Set<string>();
  for (const event of state.events) {
    object(event);
    const fields: Record<Action, string[]> = {
      enable: [], register: ["workItemId", "specificationDigest"],
      transition: ["workItemId", "specificationDigest", "status", "reason"],
      claim: ["workItemId", "binding", "previousAttemptId"], settle: ["workItemId", "binding", "outcome", "evidence", "reason"],
      review: ["workItemId", "decision", "evidence", "scope", "closure"],
    };
    requireThat(Object.prototype.hasOwnProperty.call(fields, event.action), "invalid event action");
    const required: Record<Action, string[]> = {
      enable: [], register: ["workItemId", "specificationDigest"],
      transition: ["workItemId", "specificationDigest", "status"],
      claim: ["workItemId", "binding"], settle: ["workItemId", "binding", "outcome", "evidence"],
      review: ["workItemId", "decision", "evidence", "scope"],
    };
    keys(event, ["projectId", "sequence", "at", "action", ...fields[event.action]],
      ["projectId", "sequence", "at", "action", ...required[event.action]]);
    id(event.projectId); integer(event.sequence);
    requireThat(typeof event.at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(event.at)
      && Number.isFinite(Date.parse(event.at)), "invalid event timestamp");
    if (event.reason !== undefined) text(event.reason);
    let project = projects.get(event.projectId);
    if (!project) {
      requireThat(projects.size < MAX_PROJECTS, "project budget exhausted");
      project = empty(event.projectId); projects.set(event.projectId, project);
    }
    requireThat(event.sequence === project.revision + 1, "noncausal event sequence");
    if (event.action === "enable") {
      requireThat(!project.enabled, "duplicate enable event"); project.enabled = true;
    } else {
      id(event.workItemId);
      if (event.action === "register") {
        text(event.specificationDigest, 256);
        requireThat(project.items.length < MAX_ITEMS && !project.items.some(value => value.workItemId === event.workItemId),
          "duplicate work item or item budget exhausted");
        project.items.push({ workItemId: event.workItemId, specificationDigest: event.specificationDigest,
          version: 1, status: "planning", attempts: [] });
      } else {
        const record = item(project, event.workItemId), attempt = latest(record);
        requireThat(record.version < Number.MAX_SAFE_INTEGER, "version budget exhausted");
        if (event.action === "transition") {
          text(event.specificationDigest, 256);
          requireThat(statuses.includes(event.status!) && !unresolved(attempt), "unresolved attempt blocks transition");
          requireThat(["planning", "todo"].includes(event.status!) || event.specificationDigest === record.specificationDigest,
            "specification refresh requires planning/todo");
          if (["blocked", "need-input", "ignored"].includes(event.status!)) text(event.reason);
          if (record.status === "failed" || record.status === "done"
            || attempt?.outcome === "complete" && record.status === "need-input") {
            requireThat(["planning", "todo", "ignored"].includes(event.status!), "failed attempt requires explicit replanning");
            requireThat(record.status !== "done" || event.status !== "ignored", "accepted work requires explicit replanning");
            requireThat(record.status !== "need-input" || event.status !== "ignored", "unreviewed completion requires explicit replanning");
            text(event.reason);
          }
          if (record.status === "ignored") {
            requireThat(["planning", "todo"].includes(event.status!), "ignored work requires explicit replanning");
            text(event.reason);
          }
          record.status = event.status!; record.specificationDigest = event.specificationDigest;
          delete record.review; delete record.reason;
          if (event.reason !== undefined) record.reason = event.reason;
        } else if (event.action === "claim") {
          binding(event.binding);
          if (event.previousAttemptId !== undefined) {
            requireThat(record.status === "need-input" && attempt?.outcome === "cancelled"
              && event.previousAttemptId === attempt.binding.attemptId
              && ["projectId", "workItemId", "chatId", "agentId", "specificationDigest", "inputDigest"]
                .every(key => event.binding![key as keyof DevelopmentTaskBinding] === attempt.binding[key as keyof DevelopmentTaskBinding]),
            "linked restore requires the latest cancelled attempt and unchanged input binding");
          }
          requireThat(project.enabled && (event.previousAttemptId !== undefined || record.status === "todo") && !unresolved(attempt)
            && record.attempts.length < MAX_ATTEMPTS, "claim not ready or attempt budget exhausted");
          requireThat(event.binding.projectId === project.projectId && event.binding.workItemId === record.workItemId
            && event.binding.specificationDigest === record.specificationDigest && !attemptIds.has(event.binding.attemptId),
          "claim binding does not match record");
          for (const other of projects.values()) for (const value of other.items) {
            const live = latest(value);
            requireThat(!live || !unresolved(live) || live.binding.chatId !== event.binding.chatId,
              "Chat already has an unresolved attempt");
          }
          attemptIds.add(event.binding.attemptId);
          record.attempts.push({ binding: event.binding, startedAt: event.at, evidence: [],
            ...(event.previousAttemptId === undefined ? {} : { previousAttemptId: event.previousAttemptId }) });
          record.status = "working"; delete record.reason; delete record.review;
        } else if (event.action === "settle") {
          binding(event.binding); evidence(event.evidence, event.outcome === "complete");
          requireThat(["complete", "failed", "cancelled", "unknown"].includes(event.outcome!)
            && record.status === "working" && attempt && !attempt.outcome
            && sameBinding(attempt.binding, event.binding), "stale or conflicting settlement");
          if (event.outcome !== "complete") text(event.reason);
          requireThat(Date.parse(event.at) >= Date.parse(attempt.startedAt), "settlement predates claim");
          attempt.outcome = event.outcome; attempt.evidence = event.evidence;
          attempt.settledAt = event.at;
          if (event.reason !== undefined) attempt.reason = event.reason;
          record.status = event.outcome === "failed" ? "failed" : event.outcome === "unknown" ? "blocked" : "need-input";
          record.reason = event.reason ?? "Execution complete; independent review required";
        } else {
          evidence(event.evidence, true);
          requireThat(project.enabled && ["accept", "reject"].includes(event.decision!) && !record.review
            && !unresolved(attempt) && record.status !== "done" && record.status !== "ignored", "review is not admissible");
          requireThat(event.scope === "attempt" || event.scope === "aggregate", "invalid review scope");
          if (event.scope === "attempt") {
            requireThat(event.closure === undefined && record.status === "need-input"
              && attempt?.outcome === "complete", "review requires latest known complete attempt");
            requireThat(event.evidence.some(value => !attempt.evidence.includes(value)), "independent reviewer evidence required");
            requireThat(Date.parse(event.at) >= Date.parse(attempt.settledAt!), "review predates settlement");
          } else {
            requireThat(Array.isArray(event.closure) && event.closure.length > 0 && event.closure.length <= MAX_ITEMS
              && new Set(event.closure.map(value => value.workItemId)).size === event.closure.length
              && attempt?.outcome !== "complete", "aggregate review requires an explicit completion closure");
            const workerEvidence = new Set<string>();
            for (const member of event.closure) {
              object(member); keys(member, ["workItemId", "specificationDigest"], ["workItemId", "specificationDigest"]);
              id(member.workItemId); text(member.specificationDigest, 256);
              requireThat(member.workItemId !== record.workItemId, "aggregate cannot review itself");
              const child = item(project, member.workItemId);
              requireThat(child.specificationDigest === member.specificationDigest && !unresolved(latest(child))
                && (child.status === "done" && child.review?.decision === "accept" || child.status === "ignored" && !!child.reason),
              "aggregate closure is not accepted or explicitly ignored");
              for (const childAttempt of child.attempts) childAttempt.evidence.forEach(value => workerEvidence.add(value));
            }
            requireThat(event.evidence.some(value => !workerEvidence.has(value)), "independent aggregate reviewer evidence required");
          }
          record.review = { scope: event.scope,
            ...(event.scope === "attempt" ? { attemptId: attempt!.binding.attemptId } : {}),
            decision: event.decision!, evidence: event.evidence, at: event.at };
          record.status = event.decision === "accept" ? "done" : "failed";
          record.reason = event.decision === "accept" ? undefined : "Independent review rejected execution";
        }
        record.version++;
      }
    }
    project.revision = event.sequence; project.events.push(publicEvent(event));
  }
  return { projects };
}

export class DevelopmentTaskStore implements DevelopmentTaskLedger {
  private readonly directory: string;
  private readonly filename: string;
  private readonly ownerIdentity: string;
  private readonly directoryIdentity: string;
  private readonly rootIdentity: string;
  constructor(private readonly options: {
    directory: string; root: string; assertCurrent(): void; source: DevelopmentTaskSource;
  }) {
    options.assertCurrent();
    this.ownerIdentity = this.identity(options.directory, true);
    requireThat(path.isAbsolute(options.root) && fs.realpathSync(options.root) === options.root, "canonical authorized Root required");
    this.rootIdentity = this.identity(options.root, false);
    this.directory = path.join(options.directory, "development-task-ledger");
    try { this.identity(this.directory, true); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      privateServiceDirectory(this.directory);
    }
    this.directoryIdentity = this.identity(this.directory, true);
    this.filename = path.join(this.directory, "state.json");
    this.current();
  }

  snapshot(projectId: string): DevelopmentTaskSnapshot {
    id(projectId);
    return this.transaction((_state, materialized) => structuredClone(materialized.projects.get(projectId) ?? empty(projectId)));
  }
  /** Owner composition must restore opt-in gating before admitting any unbound Chat. */
  hasEnabledProjects(): boolean {
    return this.transaction((_state, materialized) => [...materialized.projects.values()].some(project => project.enabled));
  }
  enable(projectId: string, expectedRevision: number): DevelopmentTaskSnapshot {
    return this.change(projectId, expectedRevision, undefined, (_project, _state, materialized) => {
      requireThat(![...materialized.projects.values()].some(project => project.items.some(record => unresolved(latest(record)))),
        "unresolved attempt blocks development tree activation");
      return { action: "enable" };
    });
  }
  register(projectId: string, workItemId: string, expectedRevision: number): DevelopmentTaskSnapshot {
    id(workItemId);
    return this.change(projectId, expectedRevision, undefined, project => {
      const definitions = this.graph(project, workItemId), definition = definitions.get(workItemId)!;
      if (definition.parentId) {
        const parent = item(project, definition.parentId);
        requireThat(!["working", "done", "ignored"].includes(parent.status) && !unresolved(latest(parent)),
          "cannot add a child to an executing or terminal parent");
        this.currentChain(project, definitions, definition.parentId);
      }
      return { action: "register", workItemId, specificationDigest: definition.specificationDigest };
    });
  }
  transition(command: Transition): DevelopmentTaskSnapshot {
    return this.change(command.projectId, command.expectedRevision, command, project => {
      const definitions = this.graph(project), definition = definitions.get(command.workItemId)!;
      requireThat(definition, "source work item missing");
      const record = item(project, command.workItemId);
      const refreshing = definition.specificationDigest !== record.specificationDigest;
      requireThat(!refreshing || ["planning", "todo"].includes(command.status), "specification drift requires explicit replanning");
      this.currentChain(project, definitions, command.workItemId, refreshing);
      const descendants = new Set([command.workItemId]);
      for (let size = -1; size !== descendants.size;) {
        size = descendants.size;
        for (const definition of definitions.values()) if (definition.parentId && descendants.has(definition.parentId))
          descendants.add(definition.workItemId);
      }
      requireThat(!project.items.some(value => value.workItemId !== command.workItemId
        && descendants.has(value.workItemId) && unresolved(latest(value))), "descendant attempt is unresolved");
      return { action: "transition", workItemId: command.workItemId, status: command.status,
        specificationDigest: definition.specificationDigest, ...(command.reason === undefined ? {} : { reason: command.reason }) };
    });
  }
  claim(command: DevelopmentTaskVersion & {
    chatId: string; agentId: string; inputDigest: string; previousAttemptId?: string;
  }): DevelopmentTaskBinding {
    let result!: DevelopmentTaskBinding;
    this.change(command.projectId, command.expectedRevision, command, project => {
      const definitions = this.graph(project);
      this.admit(project, definitions, command.workItemId, true);
      result = { projectId: command.projectId, workItemId: command.workItemId, attemptId: randomUUID(),
        chatId: command.chatId, agentId: command.agentId, inputDigest: command.inputDigest,
        specificationDigest: item(project, command.workItemId).specificationDigest };
      binding(result);
      return { action: "claim", workItemId: command.workItemId, binding: result,
        ...(command.previousAttemptId === undefined ? {} : { previousAttemptId: command.previousAttemptId }) };
    });
    return structuredClone(result);
  }
  assertAttempt(value: DevelopmentTaskBinding): void {
    binding(value);
    this.transaction((_state, materialized) => {
      const project = materialized.projects.get(value.projectId);
      requireThat(project?.enabled, "development execution not enabled");
      const record = item(project, value.workItemId), attempt = latest(record);
      requireThat(record.status === "working" && attempt && !attempt.outcome && sameBinding(attempt.binding, value),
        "attempt binding is not current and open");
      this.admit(project, this.graph(project), value.workItemId, true);
    }, value.projectId);
  }
  settle(value: DevelopmentTaskBinding, result: Settlement): DevelopmentTaskSnapshot {
    binding(value); object(result);
    keys(result, ["outcome", "evidence", "reason"], ["outcome", "evidence"]);
    return this.transaction((state, materialized) => {
      const project = materialized.projects.get(value.projectId);
      requireThat(project?.enabled, "development execution not enabled");
      const record = item(project, value.workItemId), attempt = latest(record);
      requireThat(attempt && sameBinding(attempt.binding, value)
        && record.specificationDigest === value.specificationDigest, "stale attempt binding");
      this.currentChain(project, this.graph(project), value.workItemId, false, true);
      if (attempt.outcome) {
        requireThat(attempt.outcome === result.outcome && attempt.reason === result.reason
          && JSON.stringify(attempt.evidence) === JSON.stringify(result.evidence), "conflicting terminal settlement");
        return structuredClone(project);
      }
      return this.append(state, project, { action: "settle", workItemId: value.workItemId, binding: value,
        outcome: result.outcome, evidence: result.evidence, ...(result.reason === undefined ? {} : { reason: result.reason }) });
    }, value.projectId);
  }
  review(command: Review): DevelopmentTaskSnapshot {
    return this.change(command.projectId, command.expectedRevision, command, project => {
      const definitions = this.graph(project);
      this.admit(project, definitions, command.workItemId, false);
      const children = [...definitions.values()].filter(value => value.parentId === command.workItemId);
      const aggregate = children.length > 0;
      const closure = new Map<string, { workItemId: string; specificationDigest: string }>();
      const include = (workItemId: string) => {
        if (closure.has(workItemId)) return;
        const definition = definitions.get(workItemId)!;
        const record = item(project, workItemId);
        requireThat(record.specificationDigest === definition.specificationDigest && !unresolved(latest(record))
          && (record.status === "done" && record.review?.decision === "accept" || record.status === "ignored" && !!record.reason),
        "aggregate closure is not current and accepted/ignored");
        closure.set(workItemId, { workItemId, specificationDigest: definition.specificationDigest });
        definition.dependencies.forEach(include);
        for (const child of definitions.values()) if (child.parentId === workItemId) include(child.workItemId);
      };
      if (aggregate) {
        children.forEach(child => include(child.workItemId));
        definitions.get(command.workItemId)!.dependencies.forEach(include);
      }
      return { action: "review", workItemId: command.workItemId, decision: command.decision, evidence: command.evidence,
        scope: aggregate ? "aggregate" : "attempt", ...(aggregate ? { closure: [...closure.values()] } : {}) };
    });
  }

  private identity(directory: string, privateDirectory: boolean): string {
    requireThat(path.isAbsolute(directory) && fs.realpathSync(directory) === directory, "canonical directory required");
    ownedServicePath(directory, true);
    const stat = fs.lstatSync(directory, { bigint: true });
    requireThat(stat.isDirectory() && !stat.isSymbolicLink() && (!process.getuid || stat.uid === BigInt(process.getuid())),
      "directory ownership changed");
    if (privateDirectory) requireThat(process.platform === "win32" || !(stat.mode & 0o077n), "private owner directory required");
    return `${stat.dev}:${stat.ino}:${stat.uid}`;
  }
  private current(): void {
    this.options.assertCurrent();
    requireThat(this.identity(this.options.directory, true) === this.ownerIdentity
      && this.identity(this.directory, true) === this.directoryIdentity
      && this.identity(this.options.root, false) === this.rootIdentity, "owner directory or Root identity changed");
  }
  private transaction<T>(action: (state: State, materialized: Materialized) => T, projectId?: string): T {
    this.current();
    const run = () => withCrossProcessLockSync(path.join(this.directory, "ledger.lock"), "Development task ledger", () => {
      this.current();
      const state = this.read(), materialized = replay(state);
      const result = action(state, materialized);
      this.current(); return result;
    });
    // Source exclusion precedes the ledger lock and ends before any asynchronous dispatch.
    return projectId !== undefined && this.options.source.withCensus
      ? this.options.source.withCensus(projectId, run) : run();
  }
  private read(): State {
    let stat: fs.BigIntStats;
    try { stat = fs.lstatSync(this.filename, { bigint: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.current();
      return { schema: "pkm.development-task-execution/v1", root: this.options.root, rootIdentity: this.rootIdentity, events: [] };
    }
    privateServiceFile(this.filename);
    requireThat(stat.nlink === 1n, "state hard-link substitution refused");
    const state = readAccountApplicationJson<State>(this.filename);
    const after = fs.lstatSync(this.filename, { bigint: true });
    requireThat(stat.dev === after.dev && stat.ino === after.ino && stat.size === after.size
      && stat.ctimeNs === after.ctimeNs && stat.mode === after.mode && stat.uid === after.uid && stat.gid === after.gid,
    "state replaced during read");
    object(state); keys(state, ["schema", "root", "rootIdentity", "events"], ["schema", "root", "rootIdentity", "events"]);
    requireThat(state.schema === "pkm.development-task-execution/v1" && state.root === this.options.root
      && state.rootIdentity === this.rootIdentity && Array.isArray(state.events) && state.events.length <= MAX_EVENTS,
    "invalid state schema, Root binding or event budget");
    return state;
  }
  private change(projectId: string, expectedRevision: number, version: DevelopmentTaskVersion | undefined,
    prepare: (project: DevelopmentTaskSnapshot, state: State, materialized: Materialized) => Omit<Entry, "projectId" | "sequence" | "at">): DevelopmentTaskSnapshot {
    id(projectId); integer(expectedRevision);
    if (version) { id(version.workItemId); integer(version.expectedVersion); }
    return this.transaction((state, materialized) => {
      const project = materialized.projects.get(projectId) ?? empty(projectId);
      requireThat(project.revision === expectedRevision, "revision conflict");
      if (version) requireThat(item(project, version.workItemId).version === version.expectedVersion, "version conflict");
      return this.append(state, project, prepare(project, state, materialized));
    }, projectId);
  }
  private append(state: State, project: DevelopmentTaskSnapshot,
    event: Omit<Entry, "projectId" | "sequence" | "at">): DevelopmentTaskSnapshot {
    requireThat(state.events.length < MAX_EVENTS && project.revision < Number.MAX_SAFE_INTEGER, "event/revision budget exhausted");
    state.events.push(structuredClone({ ...event, projectId: project.projectId, sequence: project.revision + 1,
      at: new Date().toISOString() }));
    const result = replay(state).projects.get(project.projectId)!;
    this.current();
    writeAccountApplicationJson(this.filename, state);
    this.current();
    return structuredClone(result);
  }

  private definition(projectId: string, workItemId: string, candidate?: DevelopmentTaskDefinition): DevelopmentTaskDefinition {
    id(projectId); id(workItemId);
    const value = structuredClone(candidate ?? this.options.source.read(projectId, workItemId));
    object(value);
    keys(value, ["projectId", "workItemId", "kind", "parentId", "dependencies", "title", "goal", "acceptance", "specificationDigest"],
      ["projectId", "workItemId", "kind", "dependencies", "title", "goal", "acceptance", "specificationDigest"]);
    requireThat(value.projectId === projectId && value.workItemId === workItemId, "source identity mismatch");
    requireThat(["direction", "feature", "idea", "task"].includes(value.kind), "invalid source kind");
    if (value.parentId !== undefined) { id(value.parentId); requireThat(value.parentId !== workItemId, "self parent"); }
    requireThat(Array.isArray(value.dependencies) && value.dependencies.length <= 80
      && new Set(value.dependencies).size === value.dependencies.length, "invalid source dependencies");
    value.dependencies.forEach(dependency => { id(dependency); requireThat(dependency !== workItemId, "self dependency"); });
    text(value.title, 1024); text(value.goal); text(value.specificationDigest, 256); evidence(value.acceptance, true);
    return value;
  }
  private graph(project: DevelopmentTaskSnapshot, additional?: string): Map<string, DevelopmentTaskDefinition> {
    const definitions = new Map<string, DevelopmentTaskDefinition>(), visiting = new Set<string>(), visited = new Set<string>();
    requireThat(typeof this.options.source.list === "function", "complete source census required");
    const census = this.options.source.list(project.projectId);
    requireThat(Array.isArray(census) && census.length <= MAX_ITEMS, "invalid or over-budget source census");
    const comparable = (value: DevelopmentTaskDefinition) => JSON.stringify([value.projectId, value.workItemId, value.kind,
      value.parentId, value.dependencies, value.title, value.goal, value.acceptance, value.specificationDigest]);
    for (const candidate of census) {
      object(candidate); id(candidate.workItemId);
      const definition = this.definition(project.projectId, candidate.workItemId, candidate);
      requireThat(!definitions.has(definition.workItemId), "duplicate source census identity");
      requireThat(comparable(definition) === comparable(this.definition(project.projectId, definition.workItemId)),
        "source census/read changed or inconsistent");
      definitions.set(definition.workItemId, definition);
    }
    const visit = (workItemId: string, depth: number) => {
      requireThat(depth <= 128 && !visiting.has(workItemId), "source graph cycle or depth budget");
      if (visited.has(workItemId)) return;
      visiting.add(workItemId);
      const definition = definitions.get(workItemId);
      requireThat(definition, "source prerequisite missing from complete census");
      for (const related of [...(definition.parentId ? [definition.parentId] : []), ...definition.dependencies]) visit(related, depth + 1);
      visiting.delete(workItemId); visited.add(workItemId);
    };
    definitions.forEach(definition => visit(definition.workItemId, 0));
    project.items.forEach(record => requireThat(definitions.has(record.workItemId), "registered source item missing"));
    if (additional) visit(additional, 0);
    return definitions;
  }
  private currentChain(project: DevelopmentTaskSnapshot, definitions: Map<string, DevelopmentTaskDefinition>,
    workItemId: string, refreshSelf = false, allowTerminalParents = false): void {
    let cursor: string | undefined = workItemId;
    while (cursor) {
      const record = item(project, cursor), definition = definitions.get(cursor);
      requireThat(definition && (cursor === workItemId && refreshSelf || record.specificationDigest === definition.specificationDigest),
        "source specification drift requires explicit planning/todo refresh");
      if (cursor !== workItemId && !allowTerminalParents)
        requireThat(!["done", "ignored", "failed"].includes(record.status), "parent is terminal");
      cursor = definition.parentId;
    }
  }
  private admit(project: DevelopmentTaskSnapshot, definitions: Map<string, DevelopmentTaskDefinition>,
    workItemId: string, leaf: boolean): void {
    requireThat(project.enabled, "development execution not enabled");
    this.currentChain(project, definitions, workItemId);
    const accepted = (dependency: string, allowIgnored = false, visited = new Set<string>()) => {
      const record = item(project, dependency), definition = definitions.get(dependency);
      requireThat(definition && record.specificationDigest === definition.specificationDigest && !unresolved(latest(record))
        && (allowIgnored && record.status === "ignored" && !!record.reason
          || record.status === "done" && record.review?.decision === "accept"
            && (record.review.scope === "aggregate" || latest(record)?.outcome === "complete"
              && record.review.attemptId === latest(record)!.binding.attemptId)),
      "dependency requires current accepted completion and evidence");
      if (visited.has(dependency)) return;
      visited.add(dependency);
      definition.dependencies.forEach(value => accepted(value, false, visited));
      for (const childDefinition of definitions.values()) if (childDefinition.parentId === dependency) {
        accepted(childDefinition.workItemId, true, visited);
      }
    };
    let cursor: string | undefined = workItemId;
    while (cursor) {
      const definition: DevelopmentTaskDefinition = definitions.get(cursor)!;
      definition.dependencies.forEach(value => accepted(value));
      cursor = definition.parentId;
    }
    const children = [...definitions.values()].filter(definition => definition.parentId === workItemId);
    if (leaf) requireThat(children.length === 0,
      "only executable leaves may be dispatched");
    else for (const childDefinition of children) accepted(childDefinition.workItemId, true);
  }
}
