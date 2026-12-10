import * as fs from "node:fs";
import * as path from "node:path";
import { readAccountApplicationJson, writeAccountApplicationJson } from "./account-application-state";

type Json = Record<string, any>;

/** Exact reviewed transport to the canonical Recipe runtime, bound to the real managed account session. */
export function createAccountRecipeExecution(options: {
  directory: string; extensionPath: string; root: string; sessionId: string;
  python(): string; assertCurrent(): void; markUncertain(detail: string): void;
  execute(program: string, args: string[], input: string, timeout: number): Promise<string>;
}) {
  const indexPath = path.join(options.directory, "recipe-session-runs.json");
  const registry = path.join(options.directory, "environments", "registry.json");
  const index = (): Record<string, { sessionId: string }> => {
    try { return readAccountApplicationJson(indexPath); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
  };
  const readCanonical = (filename: string): Json => {
    const stat = fs.lstatSync(filename), actual = fs.realpathSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024
      || !actual.startsWith(path.join(options.root, ".pkm/state/recipe-runs") + path.sep))
      throw new Error("Canonical Recipe state must be a bounded regular file inside this Root.");
    return JSON.parse(fs.readFileSync(filename, "utf8"));
  };
  const snapshot = (runId: string): Json => {
    options.assertCurrent();
    if (!/^recipe_run_[A-Za-z0-9_-]+$/.test(runId) || index()[runId]?.sessionId !== options.sessionId)
      throw new Error("Recipe Run is not bound to this managed account session.");
    return readCanonical(path.join(options.root, ".pkm/state/recipe-runs", `${runId}.json`));
  };
  const invoke = async (method: string, params: Json, inspect: boolean, snapshotHash?: string) => {
    options.assertCurrent();
    const stdout = await options.execute(options.python(), [
      path.join(options.extensionPath, "resources/account_recipe_service.py"), options.root, registry,
    ], JSON.stringify({ method, params, inspect, snapshotHash }), 360000);
    let response: Json;
    try { response = JSON.parse(stdout); } catch { throw new Error("Canonical Recipe service returned invalid JSON."); }
    if (response.ok === false) {
      const error = new Error(response.error?.message || "Canonical Recipe request failed.") as Error & { preflight?: boolean };
      error.preflight = response.error?.code === "account-recipe-rejected";
      throw error;
    }
    return response;
  };
  return {
    snapshot,
    list() {
      options.assertCurrent();
      return Object.entries(index()).filter(([, value]) => value.sessionId === options.sessionId)
        .map(([runId]) => snapshot(runId));
    },
    async prepare(method: string, params: Json) {
      if (params.chatId || params.chat_id || params.sessionId)
        throw new Error("A real Chat-session adapter is required to associate this Recipe; no Chat identity was inferred.");
      if (method !== "recipe_run_start") snapshot(String(params.run_id || ""));
      const reviewed = await invoke(method, params, true);
      return {
        inspection: { ...reviewed.inspection, sessionId: options.sessionId, root: options.root,
          snapshotHash: reviewed.snapshotHash },
        async execute() {
          options.assertCurrent();
          let result: Json;
          try { result = await invoke(method, params, false, reviewed.snapshotHash); }
          catch (error) {
            if (!(error as Error & { preflight?: boolean }).preflight)
              options.markUncertain("Canonical Recipe dispatch failed after admission; its effects require reconciliation, not replay.");
            throw error;
          }
          const runId = String(reviewed.inspection.runId);
          if (method === "recipe_run_start") {
            try {
              const entries = index();
              if (entries[runId]) throw new Error("Recipe account-session binding changed during execution.");
              entries[runId] = { sessionId: options.sessionId };
              writeAccountApplicationJson(indexPath, entries);
            } catch (error) {
              options.markUncertain("Canonical Recipe started but its account-session binding was not confirmed; no replay is safe.");
              throw error;
            }
          }
          // Read the persisted engine record without calling mutating recipe_run_get.
          const run = snapshot(runId);
          const workerResults: Record<string, Json> = {};
          for (const [nodeId, record] of Object.entries(run.nodes || {}) as [string, Json][]) {
            if (record.background?.state === "running") {
              const resultPath = record.background.resultPath;
              if (!resultPath || !fs.existsSync(resultPath)) {
                options.markUncertain("Canonical Recipe child family drained without a terminal result; do not replay this Run.");
                throw new Error("Canonical Recipe command outcome is unknown.");
              }
              const plan = reviewed.inspection.plans.find((item: Json) => item.nodeId === nodeId);
              if (!plan || plan.resultPath !== resultPath) {
                options.markUncertain("Canonical Recipe result identity differs from the exact reviewed command.");
                throw new Error("Canonical Recipe result identity changed.");
              }
              const outcome = readCanonical(resultPath);
              workerResults[nodeId] = outcome;
              if (outcome.timed_out || outcome.cancelled || outcome.outcome_unknown) {
                options.markUncertain("Canonical Recipe command timed out or has an unknown outcome; fresh ownership cannot drain.");
                throw new Error("Canonical Recipe command outcome requires reconciliation.");
              }
            }
          }
          return { ...result, accountSessionId: options.sessionId, persistedRun: run, workerResults,
            ...(Object.keys(workerResults).length ? {
              execution_ok: Object.values(workerResults).every(outcome => outcome.ok === true),
              synchronizationRequired: true,
            } : {}) };
        },
      };
    },
  };
}
