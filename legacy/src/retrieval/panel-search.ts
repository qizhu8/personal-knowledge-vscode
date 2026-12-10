import { PkmLocatorInventoryEntry, PkmLocatorSubscriptionGroup, resolvePkmLocator } from "../knowledge/knowledge-locator";
import { rankChatKnowledgeLexically } from "../chat/chat-knowledge-retriever";
import { retrievalDocumentContentHash, retrievalSourceContentType, type RetrievalSnapshot } from "./retrieval-snapshot";
import type { RetrievalContentType, RetrievalResultHitV1 } from "./retrieval-contracts";

export function lexicalPanelSearch(snapshot: RetrievalSnapshot, query: string, kind: RetrievalContentType, requestId: string): {
  provider: "pkm.core.lexical/v1"; ok: true; requestId: string; corpusRevision: string;
  search_mode: "lexical"; route: "lexical"; semantic_status: "off"; semantic_reason: string;
  model_invoked: false; hits: RetrievalResultHitV1[]; incomplete: boolean;
} {
  if (!query.trim() || query.length > 8192 || !requestId || requestId.length > 256)
    throw new Error("Provide a bounded keyword query and request identity.");
  const ranked = rankChatKnowledgeLexically(snapshot, query, { kinds: [kind], topK: 100 });
  return {
    provider: "pkm.core.lexical/v1", ok: true, requestId, corpusRevision: snapshot.corpus_revision,
    search_mode: "lexical", route: "lexical", semantic_status: "off", model_invoked: false,
    semantic_reason: "Core lexical source ranking; full Retrieval is disabled. No indexed generation or semantic model was used.",
    incomplete: ranked.length === 100,
    hits: ranked.map(({ document, score }, index) => ({
      sourceId: document.source_id, sourceRevision: document.source_revision, sourceUri: document.source_uri,
      contentHash: retrievalDocumentContentHash(document), contentType: retrievalSourceContentType(document),
      title: document.title, description: document.description, metadata: document.metadata,
      provenance: document.provenance, readOnly: document.read_only,
      rank: index + 1, score, score_semantics: "engine-defined",
      scoreComponents: { lexical: score, semantic: 0, graph: 0, priority: 1 },
      route: "lexical", sources: ["lexical"], source_label: "from keyword search",
      path_evidence: [{ path: "lexical", rank: index + 1, score, matched_field: "current source text",
        matched_path: document.source_uri, match: "keyword" }],
    })),
  };
}

export function panelSearchTarget(
  sourceUri: string,
  inventory: readonly (PkmLocatorInventoryEntry & { name?: string })[],
  subscriptions: readonly (PkmLocatorSubscriptionGroup & { alias?: string })[] = [],
): { openTarget: { type: string; key: string }; category: string; displayPath: string } {
  // Legacy retrieval URIs omit .md; Quick Open's physical-file contract requires it.
  const locator = /^pkm:\/\/(?:skills|notes|papers)\//.test(sourceUri) && !sourceUri.endsWith(".md")
    ? `${sourceUri}.md` : sourceUri;
  const target = resolvePkmLocator(locator, inventory.map(entry =>
    entry.area === "skills" ? { ...entry, slug: entry.name || entry.title } : entry), subscriptions);
  if (target.kind !== "panel") throw new Error("This search result cannot be opened in the knowledge panel.");
  if (target.type === "subscriptionItem") {
    const group = subscriptions.find(group => group.items.some(item => item.key === target.key));
    const item = group?.items.find(item => item.key === target.key);
    if (!group || !item) throw new Error("Subscribed search result is no longer cached.");
    const parent = item.path.split("/").slice(0, -1).join("/");
    return { openTarget: { type: target.type, key: target.key },
      category: ["Subscriptions", group.alias || group.shareId, parent].filter(Boolean).join("/"), displayPath: item.path };
  }
  if (target.type === "packageFile") throw new Error("Package files are outside this search collection.");
  const area = { skill: "skills", note: "notes", paper: "papers", script: "scripts" }[target.type];
  const matches = inventory.filter(entry => entry.area === area
    && (target.type === "skill" ? (entry.name || entry.title) === target.key : entry.slug === target.key || entry.relativePath === target.key));
  if (matches.length !== 1) throw new Error("Search result has no unique target in the current knowledge inventory.");
  const entry = matches[0];
  return { openTarget: { type: target.type, key: target.key },
    category: entry.relativePath.split("/").slice(0, -1).join("/"), displayPath: entry.relativePath };
}
