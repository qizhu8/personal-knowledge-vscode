import * as fs from "node:fs";
import * as path from "node:path";
import { createChatKnowledgeRetriever } from "../chat/chat-knowledge-retriever";
import { createRetrievalSnapshot } from "../retrieval/retrieval-snapshot";
import * as store from "../knowledge/filestore";
import * as scripts from "../knowledge/storage";
import { RecipeFilesystemStore } from "../workflows/recipe-filesystem-store";
import { createKnowledgeApplicationRuntimes } from "./application-runtime";
import { configureApplicationDistribution, configureApplicationPolicy, initialApplicationSelection, loadApplicationDistribution } from "./application-policy";
import type { HostWriterAdmission } from "./host-writer-admission";
import type { RetrievalWorkerManager } from "../retrieval/retrieval-worker";

/** Reuses optional application admission and the canonical worker, never native window state. */
export function createAccountChatRetrieval(options: {
  directory: string; extensionPath: string; root: string;
  applications: unknown;
  assertCurrent(): void;
  python(): string;
  admission: HostWriterAdmission;
}) {
  configureApplicationDistribution(loadApplicationDistribution(options.extensionPath));
  configureApplicationPolicy(initialApplicationSelection(options.applications, true));
  const runtimes = createKnowledgeApplicationRuntimes();
  const recipes = new RecipeFilesystemStore(path.join(options.root, ".pkm/state"));
  let worker: RetrievalWorkerManager | undefined, runtimePython: string | undefined, closing = false, unavailableReason: string | undefined;
  const assertCurrent = () => {
    options.assertCurrent();
    if (closing) throw new Error("Account retrieval is draining.");
  };
  const snapshot = () => {
    assertCurrent();
    const skills = store.skillList().flatMap(row => {
      const detail = store.skillGet(row.name);
      if (!detail) throw new Error("Skill changed during account retrieval.");
      return [{ ...row, ...detail }];
    });
    const papers = runtimes.research.available() ? runtimes.research.get().paperList().flatMap(row => {
      const detail = runtimes.research.get().paperGet(row.slug);
      return detail ? [{ ...row, ...detail }] : [];
    }) : [];
    return createRetrievalSnapshot({ skills, notes: store.noteList(undefined, Number.MAX_SAFE_INTEGER, true), papers,
      scripts: scripts.scriptList().flatMap(row => {
        const detail = scripts.scriptRead(row.path);
        return detail ? [{ ...row, ...detail, extension: path.extname(row.path) }] : [];
      }), recipes: recipes.list().recipes, subscriptionGroups: [],
      readSubscription: () => { throw new Error("An account-owned subscription cache has not been attached."); } });
  };
  const workerSnapshot = () => {
    return runtimes.retrievalScope() === "skills"
      ? createRetrievalSnapshot({ skills: store.skillList().map(row => ({ ...row, ...store.skillGet(row.name) })),
        notes: [], scripts: [], subscriptionGroups: [],
        readSubscription: () => { throw new Error("Skills-only retrieval cannot read subscriptions."); } })
      : snapshot();
  };
  const ensure = () => {
    assertCurrent();
    if (runtimes.retrievalScope() === "off") return undefined;
    const python = options.python();
    if (worker) {
      if (runtimePython !== python) throw new Error("Account retrieval Python changed; drain and restart the account owner before switching runtimes.");
      return worker;
    }
    const { RetrievalWorkerManager } = (runtimes.retrieval.available() ? runtimes.retrieval : runtimes.skillRouter).get();
    const script = path.join(options.extensionPath, "resources/retrieval_worker.py");
    const engine = /^ENGINE_VERSION = "([^"]+)"$/m.exec(fs.readFileSync(script, "utf8"))?.[1];
    if (!engine) throw new Error("Installed retrieval runtime has no pinned engine identity.");
    const owner = options.admission.status();
    if (!owner.startTimeTicks) throw new Error("Account retrieval requires a verifiable process owner.");
    runtimePython = python;
    worker = new RetrievalWorkerManager(path.join(options.directory, "retrieval"), script, python, engine,
      "exact-bm25-fuzzy-dual-rrf-v1", path.join(options.directory, "retrieval-model-environment"),
      { hostId: owner.ownerId, pid: owner.pid, startTimeTicks: owner.startTimeTicks }, undefined,
      work => options.admission.run("chat", async () => { assertCurrent(); options.python(); return work(); }),
      () => workerSnapshot().corpus_revision);
    return worker;
  };
  const retrieval = createChatKnowledgeRetriever(() => {
    // Missing explicitly reviewed Python leaves honest local recall available.
    let current: RetrievalWorkerManager | undefined;
    try { current = ensure(); unavailableReason = undefined; }
    catch (error) {
      unavailableReason = error instanceof Error ? error.message : "Account retrieval runtime is unavailable.";
      if (!worker) return undefined;
      return { query: async () => { throw error; }, submitFeedback: async () => { throw error; } };
    }
    if (!current) return undefined;
    return {
      query: async (request, signal) => {
        const data = workerSnapshot();
        if (runtimes.retrievalScope() === "skills") await current.syncSkills(data);
        else await current.sync(data);
        return current.query(request, signal);
      },
      submitFeedback: (...args) => current.submitFeedback(...args),
    };
  }, snapshot, { proactiveKinds: ["skill", "note", "research", "script", "recipe", "subscription"] });
  return {
    retrieval,
    snapshot,
    status: () => ({ scope: runtimes.retrievalScope(), workerCreated: !!worker,
      research: runtimes.research.available(), subscriptionCacheAttached: false, unavailableReason }),
    async refresh() {
      const current = ensure();
      if (!current) throw new Error("Optional Retrieval and Skill Router applications are disabled.");
      return runtimes.retrievalScope() === "skills" ? current.syncSkills(workerSnapshot()) : current.sync(workerSnapshot());
    },
    async close() { closing = true; if (worker) await worker.closeOwned(30_000); },
  };
}
