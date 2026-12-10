import { applicationEnabled, assertApplicationEnabled, type OptionalApplicationId } from "./application-policy";

export interface LazyApplicationRuntime<T> {
  available(): boolean;
  get(): T;
  peek(): T | undefined;
}

export function createApplicationRuntime<T>(id: OptionalApplicationId, load: () => T,
  enabled: (id: OptionalApplicationId) => boolean = applicationEnabled): LazyApplicationRuntime<T> {
  let loaded = false;
  let loading = false;
  let runtime: T;
  return {
    available: () => enabled(id),
    get() {
      if (!enabled(id)) {
        // Use the same actionable error for production and injected policies.
        if (enabled === applicationEnabled) assertApplicationEnabled(id);
        throw new Error(`PKM application "${id}" is disabled. No application was started.`);
      }
      if (!loaded) {
        if (loading) throw new Error(`PKM application "${id}" has a circular runtime factory.`);
        loading = true;
        try {
          runtime = load();
          loaded = true;
        } finally { loading = false; }
      }
      return runtime;
    },
    peek: () => loaded ? runtime : undefined,
  };
}

type Filestore = typeof import("../knowledge/filestore");
export type ResearchApplicationRuntime = Pick<Filestore,
  "paperList" | "paperSearch" | "paperGet" | "paperUpsert" | "paperDelete" | "paperMoveAllToTrash"
  | "paperFacets" | "paperGraph" | "savePaperFile" | "paperGroups" | "paperSetGroup"
  | "paperGroupRename" | "paperGroupDelete" | "paperSetPinned" | "paperSetTopic">;

export interface RetrievalApplicationRuntime {
  RetrievalWorkerManager: typeof import("../retrieval/retrieval-worker").RetrievalWorkerManager;
}

export interface KnowledgeApplicationLoaders {
  research(): ResearchApplicationRuntime;
  retrieval(): RetrievalApplicationRuntime;
}

const defaultLoaders: KnowledgeApplicationLoaders = {
  research: () => {
    const store: Filestore = require("../knowledge/filestore");
    const { paperList, paperSearch, paperGet, paperUpsert, paperDelete, paperMoveAllToTrash,
      paperFacets, paperGraph, savePaperFile, paperGroups, paperSetGroup, paperGroupRename,
      paperGroupDelete, paperSetPinned, paperSetTopic } = store;
    return { paperList, paperSearch, paperGet, paperUpsert, paperDelete, paperMoveAllToTrash,
      paperFacets, paperGraph, savePaperFile, paperGroups, paperSetGroup, paperGroupRename,
      paperGroupDelete, paperSetPinned, paperSetTopic };
  },
  retrieval: () => ({
    RetrievalWorkerManager: require("../retrieval/retrieval-worker").RetrievalWorkerManager,
  }),
};

/**
 * Admission/composition only: the host retains worker drain, Root fencing and authorization.
 * The legacy package retains its original factories. The explicit base distribution
 * splits Research's filestore implementation and omits the model-backed worker;
 * admission checks installed application integrity before evaluating either factory.
 */
export function createKnowledgeApplicationRuntimes(loaders: KnowledgeApplicationLoaders = defaultLoaders,
  enabled: (id: OptionalApplicationId) => boolean = applicationEnabled) {
  let retrieval: RetrievalApplicationRuntime | undefined;
  const loadRetrieval = () => retrieval ||= loaders.retrieval();
  return {
    research: createApplicationRuntime("research", loaders.research, enabled),
    retrieval: createApplicationRuntime("retrieval", loadRetrieval, enabled),
    skillRouter: createApplicationRuntime("skill-router", loadRetrieval, enabled),
    retrievalScope(): "full" | "skills" | "off" {
      return enabled("retrieval") ? "full" : enabled("skill-router") ? "skills" : "off";
    },
  };
}
