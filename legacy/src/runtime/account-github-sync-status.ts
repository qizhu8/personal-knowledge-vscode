import * as fs from "node:fs";
import * as path from "node:path";
import { normalizeGitHubSyncTarget, GITHUB_SYNC_CONTENT_TYPES } from "../sync/github-sync";
import { githubSyncCoordinatorDirectory } from "../sync/github-sync-coordinator";
import { redactDiagnosticLine } from "../chat/chat-diagnostic-logs";
import { readAccountApplicationJson } from "./account-application-state";

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** Observes original persisted Sync metadata; never creates a scheduler or adopts its work. */
export function createAccountGitHubSyncStatus(options: { root: string; assertCurrent(): void }) {
  const sources = new Map<string, { directory: string; identity: string }>();
  const identity = (directory: string) => {
    const stat = fs.lstatSync(directory, { bigint: true });
    if (!path.isAbsolute(directory) || path.basename(directory) !== "github-sync"
      || fs.realpathSync(directory) !== directory || !stat.isDirectory() || stat.isSymbolicLink()
      || process.getuid && stat.uid !== BigInt(process.getuid()))
      throw new Error("Sync status requires this native client's canonical owner-controlled github-sync directory.");
    return `${stat.dev}:${stat.ino}`;
  };
  return {
    attach(clientId: string, directory: unknown) {
      options.assertCurrent();
      if (!/^[a-f0-9-]{36}$/.test(clientId) || typeof directory !== "string" || directory.length > 4096)
        throw new Error("Invalid native Sync status source.");
      const pin = identity(directory);
      if ([...sources.values()].some(source => source.directory !== directory || source.identity !== pin))
        throw new Error("Native clients disagree on the Sync status source; no source was selected.");
      sources.set(clientId, { directory, identity: pin });
    },
    detach(clientId: string) { sources.delete(clientId); },
    read() {
      options.assertCurrent();
      const source = sources.values().next().value;
      if (!source) return { readOnly: true, availability: { status: "unavailable",
        reason: "No native Sync status source is attached. Open PKM in the original trusted VS Code profile; no empty Sync state was substituted." } } as const;
      if (identity(source.directory) !== source.identity) throw new Error("The native Sync status directory changed; reconnect explicitly.");
      const raw = readAccountApplicationJson<unknown>(path.join(source.directory, "targets.json"));
      if (!object(raw) || raw.schema !== 1 || !Array.isArray(raw.targets) || raw.targets.length > 1000)
        throw new Error("Unsupported or oversized original GitHub Sync target metadata.");
      const targets = raw.targets.map(value => {
        if (!object(value) || typeof value.id !== "string" || !value.id)
          throw new Error("Original GitHub Sync target identity is missing.");
        const target = normalizeGitHubSyncTarget(value);
        const repository = target.repository;
        for (const address of [repository, target.lastSync?.repository])
          if (address && /^https?:/i.test(address)) {
            const url = new URL(address);
            if (url.username || url.password || url.search || url.hash)
              throw new Error("Original GitHub Sync repository contains credentials or unsupported URL fields.");
          }
        return { id: target.id, name: target.name, repository, branch: target.branch,
          automation: target.automation, selection: target.selection,
          ...(target.lastSync ? { lastSync: target.lastSync } : {}),
          ...(target.lastFailure ? { lastFailure: { ...target.lastFailure,
            error: redactDiagnosticLine(target.lastFailure.error) } } : {}) };
      });
      if (new Set(targets.map(target => target.id)).size !== targets.length)
        throw new Error("Original GitHub Sync target identities are duplicated.");
      const coordinatorPath = path.join(githubSyncCoordinatorDirectory(path.dirname(source.directory), options.root), "coordinator.json");
      let coordinator: unknown;
      try { coordinator = readAccountApplicationJson<unknown>(coordinatorPath); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (coordinator !== undefined && (!object(coordinator) || coordinator.schema !== 1 || !object(coordinator.runtime)))
        throw new Error("Unsupported original GitHub Sync coordinator metadata.");
      const records = object(coordinator) && object(coordinator.runtime) ? coordinator.runtime : {};
      const runtime = Object.fromEntries(targets.map(target => {
        const saved = records[target.id];
        if (saved === undefined) return [target.id, { status: "blocked",
          detail: "No persisted coordinator status exists for this target and Knowledge Root." }];
        if (!object(saved) || !["paused", "scheduled", "queued", "syncing", "blocked", "error", "needs-attention", "partial"].includes(String(saved.status)))
          throw new Error("Invalid original GitHub Sync runtime status.");
        const entry: Record<string, unknown> = { status: saved.status };
        for (const key of ["phase", "reason", "activityAt", "lastAttemptAt", "lastSuccessAt", "lastErrorCode", "lastErrorPhase", "nextSyncAt"])
          if (typeof saved[key] === "string") entry[key] = saved[key];
        for (const key of ["detail", "lastError"])
          if (typeof saved[key] === "string") entry[key] = redactDiagnosticLine(saved[key]);
        return [target.id, entry];
      }));
      options.assertCurrent();
      if (identity(source.directory) !== source.identity) throw new Error("The native Sync status source changed during inspection.");
      return { readOnly: true, observedAt: new Date().toISOString(), statusSource: "original-persisted-metadata",
        targets, runtime, catalog: Object.fromEntries(GITHUB_SYNC_CONTENT_TYPES.map(type => [type, []])),
        fingerprintsDeferred: false, connected: {}, authenticationOptions: { accounts: [], identities: [] } };
    },
  };
}

export type AccountGitHubSyncSnapshot = ReturnType<ReturnType<typeof createAccountGitHubSyncStatus>["read"]>;
