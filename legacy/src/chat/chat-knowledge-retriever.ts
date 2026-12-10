import { randomUUID } from "crypto";
import type { RetrievalWorkerManager } from "../retrieval/retrieval-worker";
import { sanitizeRetrievalCandidatesV1, type RetrievalContentType } from "../retrieval/retrieval-contracts";
import { guardRetrievalCandidates } from "../retrieval/retrieval-provider";
import { materializeRetrievalCandidates, materializeRetrievalSource, retrievalDocumentForSource,
  retrievalDocumentContentHash, retrievalSourceContentType, retrievalSourceValidation, type RetrievalDocument, type RetrievalSnapshot } from "../retrieval/retrieval-snapshot";
import { validChatRetrievalInvocation, type ChatKnowledgeRetriever, type ChatKnowledgeResult, type ChatRetrievalCandidate } from "./chat-retrieval";
import { memoryTerms } from "./chat-memory";

const CHAT_RETRIEVAL_TOP_K = 8;
// Follow Skill routing's task-word filtering; these are function words, not topic aliases.
const TASK_STOP_WORDS = new Set(("a an and are as at be by debug debugging for from how in into is it local member members name no not of on or problem substantial that the this to use using with workspace file files src code coding task issue "
  + "please help me my we our can could would want need make create do does some "
  + "帮我 请帮 我们 一个 一下 可以 需要 使用 这个 那个").split(" "));
const RECALL_METADATA = ["category", "tags", "source_project", "recipe_hint", "related_skills"] as const;
const normalizeRecall = (value: string) => value.normalize("NFKC").replace(/([a-z0-9])([A-Z])/g, "$1 $2")
  .toLowerCase().replace(/_/g, " ").replace(/([\u3400-\u9fff])([a-z0-9])/g, "$1 $2")
  .replace(/([a-z0-9])([\u3400-\u9fff])/g, "$1 $2");
const singularRecall = (term: string) => /^[a-z]{4,}s$/.test(term) && !/(ss|us|is)$/.test(term) ? term.slice(0, -1) : term;

function recallField(text: string, terms: string[]): Set<string> {
  const normalized = normalizeRecall(text);
  const words = new Set((normalized.match(/[\p{L}\p{N}]+/gu) || []).map(singularRecall));
  // Keep Chat Memory's CJK bigram recall, but do not match English inside unrelated words.
  return new Set(terms.filter(term => /[\u3400-\u9fff]/.test(term) ? normalized.includes(term) : words.has(term)));
}

export interface LexicalKnowledgeOptions {
  kinds?: readonly RetrievalContentType[];
  topK?: number;
}

/** Pure explicit lexical ranking of the supplied current snapshot; no worker or model is invoked. */
export function rankChatKnowledgeLexically(snapshot: RetrievalSnapshot, query: string, options: LexicalKnowledgeOptions = {}):
  Array<{ document: RetrievalDocument; score: number }> {
  const topK = options.topK ?? CHAT_RETRIEVAL_TOP_K;
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > 100) throw new RangeError("Lexical topK must be an integer from 1 to 100.");
  const permitted = options.kinds && new Set(options.kinds);
  const terms = [...new Set(memoryTerms(normalizeRecall(query))
    .filter(term => !TASK_STOP_WORDS.has(term) && !/^\p{N}+$/u.test(term)).map(singularRecall))];
  if (!terms.length) return [];
  const matching = snapshot.documents.flatMap(document => {
    if (document.visibility !== "available") return [];
    const kind = retrievalSourceContentType(document);
    if (permitted && !permitted.has(kind)) return [];
    const current = kind === document.content_type ? document : { ...document, content_type: kind };
    const title = recallField(current.title, terms);
    const metadata = recallField([current.description, ...RECALL_METADATA.map(key => current.metadata[key] || "")].join("\n"), terms);
    const body = recallField(current.body, terms);
    const hits = new Set([...title, ...metadata, ...body]);
    return [{ document: current, title, metadata, body, hits }];
  });
  const frequency = new Map(terms.map(term => [term, matching.filter(item => item.hits.has(term)).length]));
  return matching.map(item => {
    const scoreField = (hits: Set<string>) => [...hits].reduce((score, term) =>
      score + term.length * (1 + Math.log((matching.length + 1) / (frequency.get(term)! + 1))), 0);
    return { document: item.document, score: scoreField(item.title) * 4 + scoreField(item.metadata) * 2 + scoreField(item.body) };
  }).filter(item => item.score > 0)
    .sort((first, second) => second.score - first.score || first.document.source_id.localeCompare(second.document.source_id))
    .slice(0, topK);
}

export function createChatKnowledgeRetriever(
  worker: () => Pick<RetrievalWorkerManager, "query" | "submitFeedback"> | undefined,
  readSnapshot: () => RetrievalSnapshot,
  options: { proactiveKinds?: readonly RetrievalContentType[] } = {},
): ChatKnowledgeRetriever {
  const validation = retrievalSourceValidation(readSnapshot);
  const expanded = !!options.proactiveKinds;
  const recallLabel = expanded ? "knowledge" : "Skill/Note";
  return Object.assign(async (query: string, signal: AbortSignal) => {
    if (signal.aborted) throw new Error("Retrieval cancelled.");
    const snapshot = readSnapshot();
    const proactive = rankChatKnowledgeLexically(snapshot, query, { kinds: options.proactiveKinds || ["skill", "note"], topK: CHAT_RETRIEVAL_TOP_K })
      .map<ChatRetrievalCandidate>(({ document, score }, index) => ({
        id: document.source_id, sourceId: document.source_id, sourceRevision: document.source_revision,
        contentHash: retrievalDocumentContentHash(document), level: "l1-source", kind: document.content_type,
        label: document.title, sourceUri: document.source_uri, score, scoreSemantics: "rank-only", rank: index + 1,
        method: expanded ? "rule:proactive-knowledge-recall" : "rule:proactive-skill-note-recall", selected: false,
        reason: `Matching prior ${recallLabel} solution; not proof of application.`,
      }));
    if (signal.aborted) throw new Error("Retrieval cancelled.");
    const current = worker();
    let result: Awaited<ReturnType<RetrievalWorkerManager["query"]>> | undefined, warning: string | undefined;
    if (current) {
      const guarded = await guardRetrievalCandidates(async querySignal => {
        result = await current.query({ schema: "pkm.retrieval.query/v1", requestId: `chat-${randomUUID()}`, text: query,
          level: "l1-source", scope: { capabilityId: "pkm-chat-context" }, topK: CHAT_RETRIEVAL_TOP_K, route: "dual",
          generation: { mode: "latest-ready" }, diagnostics: "summary", deadlineMs: 5000 }, querySignal);
        return [];
      }, signal, { deadlineMs: 4000 });
      if (guarded.status === "unavailable") {
        result = undefined;
        warning = `Optional knowledge retrieval unavailable; only local proactive ${recallLabel} recall is available. ${guarded.warning}`.slice(0, 1024);
      }
    }
    if (signal.aborted) throw new Error("Retrieval cancelled.");
    if (result && (!result.semantic_status || typeof result.model_invoked !== "boolean")) throw new Error("The retrieval worker omitted its semantic/model invocation status.");
    const currentSnapshot = readSnapshot();
    const enriched = (result?.hits || []).slice(0, CHAT_RETRIEVAL_TOP_K).map<ChatRetrievalCandidate>(hit => ({
        id: hit.sourceId, level: "l1-source", kind: hit.contentType, label: hit.title, sourceUri: hit.sourceUri, score: hit.score,
        scoreSemantics: "engine-defined", scoreComponents: { ...hit.scoreComponents },
        method: `${hit.serving?.route || hit.route}:unified-retrieval`, serving: hit.serving, selected: false,
        sourceId: hit.sourceId, sourceRevision: hit.sourceRevision, contentHash: hit.contentHash, rank: hit.rank,
        reason: "Ranked optional knowledge source.",
      }));
    const enrichedById = new Map(enriched.map(candidate => [candidate.sourceId, candidate]));
    const priorSolutions = result ? proactive.slice(0, CHAT_RETRIEVAL_TOP_K / 2) : proactive;
    const proactiveIds = new Set(priorSolutions.map(candidate => candidate.sourceId));
    const candidates = [...priorSolutions.map(candidate => enrichedById.get(candidate.sourceId) || candidate),
      ...enriched.filter(candidate => !proactiveIds.has(candidate.sourceId))].slice(0, CHAT_RETRIEVAL_TOP_K);
    for (const candidate of candidates) {
      const document = retrievalDocumentForSource(currentSnapshot, candidate.sourceId!, candidate.sourceRevision!, candidate.contentHash);
      Object.assign(candidate, materializeRetrievalSource(document));
      if (document) validation.admit(candidate, document);
    }
    const materialized = sanitizeRetrievalCandidatesV1(materializeRetrievalCandidates(candidates, currentSnapshot, query), {
      maxCandidates: 100,
      sourceIsCurrent: candidate => !!retrievalDocumentForSource(currentSnapshot, candidate.sourceId!,
        (candidate.parentRevision || candidate.sourceRevision)!, candidate.parentContentHash || candidate.contentHash),
    });
    if (materialized.incomplete) throw new Error(`Knowledge materialization rejected stale or invalid evidence: ${materialized.diagnostics.map(item => item.message).join(" ").slice(0, 768)}`);
    if (!result) {
      const local: ChatKnowledgeResult = { candidates: materialized.candidates, ...(warning ? { warning } : {
        invocation: { requestId: `chat-${randomUUID()}`, requestedRoute: "lexical", servedRoute: "lexical",
          semanticStatus: "off", modelInvoked: false, readyGeneration: 0, corpusRevision: currentSnapshot.corpus_revision,
          reason: `Local proactive ${recallLabel} recall; the optional retrieval worker is not running.` },
      }) };
      return local;
    }
    const invocation = {
      requestId: result.requestId, requestedRoute: "dual",
      servedRoute: [...new Set(result.hits.map(hit => hit.serving?.route).filter(Boolean))].join("+")
        || (result.semantic_status === "ready" ? "dual" : "lexical"),
      semanticStatus: result.semantic_status, modelInvoked: result.model_invoked,
      readyGeneration: result.readyGeneration, corpusRevision: result.corpusRevision,
      ...(result.retrieval_id ? { retrievalId: result.retrieval_id } : {}),
      ...(result.adaptive ? { adaptive: result.adaptive } : {}),
      ...(result.online_learning ? { onlineLearning:result.online_learning } : {}),
      ...(result.semantic_reason || result.learning_error ? { reason: [result.semantic_reason, result.learning_error].filter(Boolean).join("; ").slice(0, 1024) } : {}),
    };
    if (!validChatRetrievalInvocation(invocation)) throw new Error("The retrieval worker returned invalid Chat invocation metadata.");
    return { candidates: materialized.candidates, invocation };
  }, {
    ...validation, readSnapshot,
    feedback: async (retrievalId: string, relevantSourceIds: string[], provenance: "user" | "model" = "user", judgedSourceIds?: string[]) => {
      const current = worker();
      if (!current) throw new Error("The unified retrieval worker is not ready.");
      return current.submitFeedback(retrievalId, relevantSourceIds, provenance, judgedSourceIds);
    },
  });
}
