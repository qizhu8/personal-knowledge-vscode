const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const sourceModules = new Map();
function retrievalModule(name) {
  if (process.env.PKM_CHAT_RETRIEVAL_SOURCE !== "1") return require(`../dist/${name}`);
  return sourceModule(path.resolve(__dirname, "../src", `${name}.ts`));
}
function sourceModule(filename) {
  if (sourceModules.has(filename)) return sourceModules.get(filename).exports;
  const ts = require("typescript"), module = { exports: {} }, nativeRequire = createRequire(filename);
  sourceModules.set(filename, module);
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "module", "exports", "__filename", "__dirname", code)(name => {
    const dependency = path.resolve(path.dirname(filename), `${name.replace(/\.js$/, "")}.ts`);
    return name.startsWith(".") && fs.existsSync(dependency) ? sourceModule(dependency) : nativeRequire(name);
  }, module, module.exports, filename, path.dirname(filename));
  return module.exports;
}
const { createChatKnowledgeRetriever, rankChatKnowledgeLexically } = retrievalModule("chat/chat-knowledge-retriever");
const { RetrievalWorkerManager } = retrievalModule("retrieval/retrieval-worker");
const { retrievalDocumentContentHash, retrievalDocumentForSource, createRetrievalSnapshot } = retrievalModule("retrieval/retrieval-snapshot");
const { validChatRetrievalReceipt } = retrievalModule("chat/chat-retrieval");

test("proactive recall finds prior table Skills and Plotly Notes without the optional worker and excludes private or optional app sources", async () => {
  const snapshot = createRetrievalSnapshot({
    skills: [{ name: "table-design", content: "Proven table solution: preserve sticky headers and explicit column units.", revision: 1 }],
    notes: [{ slug: "plot-guidance", title: "Plot guidance", content: "Proven plot solution: use Plotly with responsive sizing.", revision: 1 },
      { slug: "private-table", title: "Table", content: "PRIVATE_TABLE_SENTINEL", visibility: "private" }],
    scripts: [{ path: "table-script", file: "table", content: "OPTIONAL_SCRIPT_SENTINEL" }],
    subscriptionGroups: [], readSubscription: () => assert.fail("This fixture must not read subscriptions"),
  });
  const retrieve = createChatKnowledgeRetriever(() => undefined, () => snapshot);
  for (const [query, kind, expected] of [["make a table", "skill", "sticky headers"], ["draw a plot", "note", "Plotly"]]) {
    const result = await retrieve(query, new AbortController().signal);
    assert.equal(result.invocation.modelInvoked, false);
    assert.equal(result.invocation.servedRoute, "lexical");
    const candidate = result.candidates.find(item => item.kind === kind && item.content?.includes(expected));
    assert(candidate, `${query} must retrieve its prior solution without being asked to search`);
    assert(candidate.sourceRevision && candidate.contentHash && candidate.sourceUri.startsWith("pkm://"));
    assert(result.candidates.every(item => item.kind === "skill" || item.kind === "note"));
    assert(!JSON.stringify(result).includes("PRIVATE_TABLE_SENTINEL"));
    retrieve.refreshSourceValidation();
    assert.equal(retrieve.sourceIsCurrent(candidate), true);
    const source = snapshot.documents.find(item => item.source_id === candidate.sourceId);
    source.visibility = "private";
    retrieve.refreshSourceValidation();
    assert.equal(retrieve.sourceIsCurrent(candidate), false, "revoked sources must not reach inference");
    source.visibility = "available";
  }
});

test("proactive multilingual task paraphrases recall source-authored vocabulary without topic aliases or a model", async t => {
  const snapshot = createRetrievalSnapshot({
    skills: [{ name: "resultTable", description: "Tabular summaries with explicit column units",
      tags: ["表格", "数据整理", "tabular report"], content: "Preserve sticky headers; summarize results in readable tables." },
    { name: "request-helper", content: "Please help me with this task. Use the existing code in the local workspace." }],
    notes: [{ slug: "visualization", title: "Trend visualization",
      tags: ["趋势图", "可视化", "绘图", "plot"], content: "Compare measurements over time using Plotly; label both axes." },
    { slug: "stable-vegetables", title: "Stable vegetables", content: "A stable vegetable supply remains plentiful." }],
    scripts: [], subscriptionGroups: [], readSubscription: () => assert.fail("Synthetic local recall never reads subscriptions"),
  });
  const retrieve = createChatKnowledgeRetriever(() => undefined, () => snapshot);
  const cases = [
    ["make a table", "resultTable"],
    ["Please arrange the results into tables", "resultTable"],
    ["Prepare a tabular report of the results", "resultTable"],
    ["result_table", "resultTable"],
    ["Use ResultTable for the output", "resultTable"],
    ["ＴＡＢＬＥ", "resultTable"],
    ["请帮我把结果整理成表格", "resultTable"],
    ["这些数据需要数据整理，方便对照", "resultTable"],
    ["draw a plot", "Trend visualization"],
    ["Compare the measurements over time", "Trend visualization"],
    ["Show a trend visualization of measurements", "Trend visualization"],
    ["PLOT", "Trend visualization"],
    ["请画趋势图并标注坐标轴", "Trend visualization"],
    ["把测量结果可视化", "Trend visualization"],
    ["帮我绘图对比测量结果", "Trend visualization"],
    ["请使用 Plotly 绘图", "Trend visualization"],
    ["请用Plotly画出来", "Trend visualization"],
    ["请用resultTable整理输出", "resultTable"],
  ];
  let hits = 0;
  for (const [query, label] of cases) {
    const result = await retrieve(query, new AbortController().signal);
    assert.equal(result.invocation.modelInvoked, false);
    const candidate = result.candidates.find(item => item.label === label);
    assert(candidate, `Expected source-authored lexical evidence for ${JSON.stringify(query)}`);
    assert.equal(result.candidates[0].label, label, `Task evidence must outrank request boilerplate for ${query}`);
    assert(candidate.sourceRevision && candidate.contentHash && candidate.content);
    assert(result.candidates.every(item => !item.selected));
    hits++;
  }
  const negatives = ["please help me with this task", "请帮我一下", "category metadata revision priority",
    "normal false", "pkm skills notes", "legacy_uri", "17 42", "quantum entanglement", "量子纠缠", "", "🍎"];
  for (const query of negatives) {
    const result = await retrieve(query, new AbortController().signal);
    assert.deepEqual(result.candidates, [], `No topic evidence for ${JSON.stringify(query)}`);
  }
  const table = await retrieve("table", new AbortController().signal);
  assert(!table.candidates.some(item => item.label === "Stable vegetables"), "English matches require word boundaries");
  t.diagnostic(`Synthetic bilingual task Recall@8 and top-1: ${hits}/${cases.length}; all-negative queries: ${negatives.length}/${negatives.length}`);
});

test("proactive task scoring considers late source evidence and cannot inspect unavailable source bodies", async () => {
  const snapshot = createRetrievalSnapshot({
    skills: [{ name: "reference", content: `${"unrelated ".repeat(120)}\nUse Plotly with responsive sizing.` }],
    notes: [], scripts: [], subscriptionGroups: [], readSubscription: () => assert.fail("No subscription reads"),
  });
  snapshot.documents.push({
    ...snapshot.documents[0], source_id: "private-fixture", visibility: "private",
    get body() { assert.fail("Private source content must not be read for scoring"); },
  }, {
    ...snapshot.documents[0], source_id: "unavailable-fixture", visibility: "unavailable",
    get body() { assert.fail("Unavailable source content must not be read for scoring"); },
  });
  const result = await createChatKnowledgeRetriever(() => undefined, () => snapshot)("请用Plotly画出来", new AbortController().signal);
  assert.equal(result.candidates.length, 1);
  assert.match(result.candidates[0].content, /responsive sizing/);
});

test("explicit lexical snapshot ranking includes Scripts and Research with current provenance and permitted-kind privacy", () => {
  const snapshot = createRetrievalSnapshot({
    skills: [], notes: [{ slug: "calibration", title: "Calibration reference", content: "Sensor alignment." }],
    scripts: [{ path: "calibration.py", file: "calibration.py", content: "calibration = 1", revision: 3 }],
    papers: [{ slug: "calibration-study", knowledgeId: `knowledge_${"a".repeat(24)}`,
      title: "Calibration study", content: "Calibration measurements.", revision: 4 }],
    subscriptionGroups: [], readSubscription: () => assert.fail("Lexical ranking must not load other sources"),
  });
  const script = snapshot.documents.find(item => item.content_type === "script");
  snapshot.documents.push({ ...script, source_id: "private-script", visibility: "private",
    get body() { assert.fail("Private Script body was inspected"); },
  }, { ...script, source_id: "unavailable-script", visibility: "unavailable",
    get body() { assert.fail("Unavailable Script body was inspected"); },
  });
  const ranked = rankChatKnowledgeLexically(snapshot, "ＣＡＬＩＢＲＡＴＩＯＮ", { topK: 100 });
  assert.deepEqual(new Set(ranked.map(item => item.document.content_type)), new Set(["note", "script", "research"]));
  assert.equal(ranked.length, 3);
  for (const { document, score } of ranked) {
    assert(Number.isFinite(score) && score > 0);
    assert(document.source_uri.startsWith("pkm://") && document.source_revision && document.provenance.provider);
    assert.equal(retrievalDocumentForSource(snapshot, document.source_id, document.source_revision,
      retrievalDocumentContentHash(document)), document, "Ranked evidence must retain current snapshot identity and hash");
  }
  assert.deepEqual(rankChatKnowledgeLexically(snapshot, "calibration", { kinds: ["research"] })
    .map(item => item.document.content_type), ["research"]);
  assert.deepEqual(rankChatKnowledgeLexically(snapshot, "calibration", { kinds: [] }), []);
});

test("explicit lexical snapshot ranking bounds topK and deterministically ranks ties without mutating sources", () => {
  const source = createRetrievalSnapshot({
    skills: [], notes: [{ slug: "calibration", title: "Calibration", content: "Sensor alignment." }],
    scripts: [], subscriptionGroups: [], readSubscription: () => assert.fail("No subscription reads"),
  }).documents[0];
  const snapshot = { corpus_revision: "synthetic-many", documents: Array.from({ length: 105 }, (_, index) =>
    ({ ...source, source_id: `source-${String(index).padStart(3, "0")}` })).reverse() };
  const ranked = rankChatKnowledgeLexically(snapshot, "calibration", { topK: 100 });
  assert.equal(ranked.length, 100);
  assert.equal(ranked[0].document.source_id, "source-000");
  assert.equal(ranked.at(-1).document.source_id, "source-099");
  assert.equal(snapshot.documents[0].source_id, "source-104", "Ranking must not reorder the supplied snapshot");
  assert.equal(rankChatKnowledgeLexically(snapshot, "calibration").length, 8);
  for (const topK of [0, 101, 1.5, NaN, Infinity]) {
    assert.throws(() => rankChatKnowledgeLexically(snapshot, "calibration", { topK }), /topK.*1 to 100/);
  }
});

test("optional provider failure keeps explicit local recall without fabricating model invocation; cancellation still aborts", async () => {
  const snapshot = createRetrievalSnapshot({ skills: [{ name: "table-design", content: "Keep table column units." }], notes: [],
    scripts: [], subscriptionGroups: [], readSubscription: () => assert.fail("This fixture must not read subscriptions") });
  const retrieve = createChatKnowledgeRetriever(() => ({
    query: async () => { throw new Error("synthetic optional provider outage"); },
  }), () => snapshot);
  const result = await retrieve("table", new AbortController().signal);
  assert(result.candidates.some(item => item.content.includes("column units")));
  assert.match(result.warning, /optional.*unavailable.*synthetic optional provider outage/i);
  assert.equal(result.invocation, undefined, "a failed optional request has unknown model-invocation status");
  const controller = new AbortController();
  const hanging = createChatKnowledgeRetriever(() => ({ query: async () => new Promise(() => {}) }), () => snapshot);
  const pending = hanging("table", controller.signal);
  controller.abort();
  await assert.rejects(pending, /abort|cancel/i);
});

test("proactive prior solutions and optional knowledge share the eight-source budget without crowding each other out", async () => {
  const documents = Array.from({ length: 20 }, (_, index) => ({
    skill_id: `fixture:${index}`, source_id: `source-${index}`, source_revision: "1", title: `Table source ${index}`,
    description: "", body: `Table evidence ${index}`, content_type: index < 12 ? "skill" : "script",
    source_uri: `pkm://fixture/${index}`, metadata: {}, provenance: {}, read_only: false, visibility: "available", links: [],
  }));
  const retrieve = createChatKnowledgeRetriever(() => ({
    query: async () => ({ requestId: "enrichment", semantic_status: "off", model_invoked: false,
      readyGeneration: 0, corpusRevision: "fixture", hits: documents.slice(12).map(document => ({
        sourceId: document.source_id, sourceRevision: "1", contentHash: retrievalDocumentContentHash(document),
        contentType: "script", title: document.title, sourceUri: document.source_uri, score: 1, scoreComponents: {}, route: "lexical",
      })) }),
  }), () => ({ corpus_revision: "fixture", documents }));
  const result = await retrieve("table", new AbortController().signal);
  assert.equal(result.candidates.length, 8);
  assert.equal(result.candidates.filter(item => item.kind === "skill").length, 4);
  assert.equal(result.candidates.filter(item => item.kind === "script").length, 4);
  assert(result.candidates.every(item => item.selected === false), "recall is not context selection or application");
});

test("feedback manager validates explicit labels and requires positive worker acknowledgement",async()=>{
  const manager=Object.create(RetrievalWorkerManager.prototype);
  manager.ensure=async()=>({});
  let response={ok:false,error:"Feedback rejected."};
  manager.request=async(_endpoint,route,method,body)=>{
    assert.equal(route,"/retrieval-feedback");assert.equal(method,"POST");
    assert.deepEqual(body,{retrieval_id:"receipt",relevant_source_ids:[],complete:true,provenance:"user"});
    return response;
  };
  await assert.rejects(manager.submitFeedback("",[]),/Invalid explicit/);
  await assert.rejects(manager.submitFeedback("receipt",[""]),/Invalid explicit/);
  await assert.rejects(manager.submitFeedback("receipt",[]),/Feedback rejected/);
  response={};await assert.rejects(manager.submitFeedback("receipt",[]),/not acknowledged/);
  response={ok:true};assert.equal((await manager.submitFeedback("receipt",[])).ok,true);
});

test("Chat dual requests do not enable a model; off/invalid/cancelled status stays explicit", async()=>{
  const documents=Array.from({length:20},(_,index)=>({
    skill_id:`skill:source-${index}`,source_id:`source-${index}`,source_revision:"1",title:`Source ${index}`,
    description:"",body:"guidance",content_type:"skill",source_uri:`pkm://skills/source-${index}`,
    metadata:{},provenance:{},read_only:false,visibility:"available",links:[],
  }));
  const snapshot={corpus_revision:"off",documents};
  let response={requestId:"off-query",hits:Array.from({length:20},(_,index)=>({
    sourceId:`source-${index}`,sourceRevision:"1",contentHash:retrievalDocumentContentHash(documents[index]),contentType:"skill",
    sourceUri:`pkm://skills/source-${index}`,title:`Source ${index}`,description:"",score:20-index,
    scoreComponents:{lexical:20-index,semantic:0,graph:0,priority:0},route:"lexical",metadata:{},provenance:{},
  })),semantic_status:"off",model_invoked:false,readyGeneration:0,corpusRevision:"off"};
  const adapter=createChatKnowledgeRetriever(()=>({
    query:async(query,signal)=>{
      assert.equal(query.route,"dual");assert.equal(query.scope.capabilityId,"pkm-chat-context");
      assert.equal(query.generation.mode,"latest-ready");assert.equal(query.deadlineMs,5000);assert.equal(query.topK,8);
      return response;
    },submitFeedback:async()=>{throw new Error("Feedback must not be called automatically");},
  }),()=>snapshot);
  const result=await adapter("query",new AbortController().signal);
  assert.equal(result.invocation.modelInvoked,false);assert.equal(result.invocation.semanticStatus,"off");
  assert.equal(result.invocation.servedRoute,"lexical");assert.equal(result.invocation.retrievalId,undefined);
  assert.equal(result.candidates.length,8,"Chat keeps only the eight highest-ranked retrieval candidates");
  assert.deepEqual(result.candidates.map(item=>item.sourceId),Array.from({length:8},(_,index)=>`source-${index}`));
  response={...response,semantic_status:undefined};
  await assert.rejects(adapter("query",new AbortController().signal),/omitted.*status/);
  const cancellation=new AbortController();cancellation.abort();
  await assert.rejects(adapter("query",cancellation.signal),/cancelled/);
});

test("production Chat adapter uses real worker dual routing, retains feedback identity, trains only explicit judgments and reports fallback", {timeout:60000}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pkm-chat-retrieval-chain-"));
  const resources = path.resolve(__dirname, "../resources");
  const fixtureResources = path.join(root, "resources"), state = path.join(root, "state");
  fs.mkdirSync(fixtureResources); fs.mkdirSync(state);
  for (const name of fs.readdirSync(resources).filter(name => /^retrieval.*\.py$/.test(name) || name === "retrieval-default-model.json")) {
    fs.copyFileSync(path.join(resources,name), path.join(fixtureResources,name));
  }
  fs.mkdirSync(path.join(fixtureResources,"vendor"));
  for (const name of fs.readdirSync(path.join(resources,"vendor")).filter(name=>/^adaptive_skill_retrieval-.*\.whl$/.test(name))) {
    fs.copyFileSync(path.join(resources,"vendor",name),path.join(fixtureResources,"vendor",name));
  }
  const pythonFixture = fs.readFileSync(path.join(__dirname,"test-retrieval-learning.py"),"utf8");
  const serving = pythonFixture.match(/FAKE_SERVING = """([\s\S]*?)"""/);
  assert(serving, "reuse the existing synthetic encoder, not real model downloads");
  fs.writeFileSync(path.join(fixtureResources,"retrieval_serving.py"),serving[1]);
  fs.writeFileSync(path.join(state,"serving-release.json"),"{}");
  const snapshot = {corpus_revision:"chat-integration-corpus",documents:Array.from({length:10},(_,index)=>({
    skill_id:`skill:doc-${index}`,source_id:`source-${index}`,source_revision:"1",title:`doc-${index}`,description:"",
    body:"guidance",content_type:"skill",source_uri:`pkm://skills/doc-${index}`,metadata:{},provenance:{provider:"fixture"},
    read_only:false,visibility:"available",links:[],
  }))};
  const manager = new RetrievalWorkerManager(state,path.join(fixtureResources,"retrieval_worker.py"),
    process.env.PKM_RETRIEVAL_TEST_PYTHON || process.env.PYTHON || "python", "0.3.0.dev2026100504");
  t.after(async()=>{
    try {
      if(fs.existsSync(path.join(state,"worker.json"))){
        const endpoint=JSON.parse(fs.readFileSync(path.join(state,"worker.json"),"utf8"));
        await fetch(`http://127.0.0.1:${endpoint.port}/shutdown`,{method:"POST",headers:{"X-PKM-Retrieval-Token":endpoint.token}});
        for(let attempt=0;attempt<200&&fs.existsSync(path.join(state,"worker.json"));attempt++)await new Promise(resolve=>setTimeout(resolve,25));
        assert(!fs.existsSync(path.join(state,"worker.json")),"fixture worker stopped before cleanup");
      }
    }finally{fs.rmSync(root,{recursive:true,force:true});}
  });
  await manager.sync(snapshot);
  let status;
  for(let attempt=0;attempt<200;attempt++){
    status=await manager.status();
    if(status.ready && status.semantic_status === "ready")break;
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  assert.equal(status.semantic_status,"ready");
  assert.equal((await manager.observeLearning()).enabled, false, "new stores require explicit opt-in");
  await manager.setAdaptiveResultCount(true);
  const retrieve = createChatKnowledgeRetriever(()=>manager,()=>snapshot);
  const result = await retrieve("guidance",new AbortController().signal);
  assert.equal(result.invocation.requestedRoute,"dual");
  assert.equal(result.invocation.modelInvoked,true);
  assert.equal(result.invocation.semanticStatus,"ready");
  assert(result.invocation.retrievalId);
  assert(result.candidates.length > 0 && result.candidates.every(item=>item.sourceRevision && item.contentHash));
  assert(result.candidates.some(item=>item.serving.route.includes("semantic")));
  assert(validChatRetrievalReceipt({schema:"pkm.chat.retrieval/v1",chatId:"chat",model:"fixture",query:"guidance",
    selectedCount:0,candidates:result.candidates.map(({content,...item})=>item),invocation:result.invocation},"chat"));
  assert((await manager.observeLearning()).calls.every(call=>call.recall == null),"selection is not a relevance judgment");
  const judged = [...new Set(result.candidates.map(item => item.sourceId))];
  const selfEvaluation = await retrieve.feedback(result.invocation.retrievalId,[judged[0]],"model",judged);
  assert(selfEvaluation.ranker_revision > 0 && selfEvaluation.calibrator_revision > 0);
  assert.equal(selfEvaluation.provenance,"model");
  const partialCall = (await manager.observeLearning()).calls.at(-1);
  assert.equal(partialCall.partial, true);
  assert.equal(partialCall.judged_count, judged.length);
  assert.equal(partialCall.recall, null);
  const feedback = await retrieve.feedback(result.invocation.retrievalId,["source-0","source-9","missed-relevant-source"]);
  assert.equal(feedback.ok,true);
  assert.equal(feedback.superseded,true, "explicit user correction replaces the model label for the same query");
  assert(feedback.revision > selfEvaluation.revision);
  assert((await manager.observeLearning()).calls.some(call=>call.recall !== null));
  const negative=await retrieve("guidance",new AbortController().signal);
  assert.equal(negative.invocation.onlineLearning.ranker_revision,feedback.ranker_revision);
  assert.equal(negative.invocation.onlineLearning.calibrator_revision,feedback.calibrator_revision);
  assert.equal(negative.invocation.onlineLearning.applied,true);
  assert.equal(negative.invocation.onlineLearning.embedding_updated,false);
  const negativeFeedback=await retrieve.feedback(negative.invocation.retrievalId,[]);
  assert.equal(negativeFeedback.ok,true,
    "explicit complete all-negative judgments are valid and not inferred from an empty selection");
  assert.equal(negativeFeedback.recall,null,"zero relevant sources makes Recall undefined, not a fabricated zero");
  await assert.rejects(retrieve.feedback("expired",["source-0"]), /retrieval_id|expired|receipt|Invalid/);
  const failed = await retrieve("explode",new AbortController().signal);
  assert.equal(failed.invocation.semanticStatus,"fallback");
  assert.equal(failed.invocation.modelInvoked,true);
  assert.match(failed.invocation.reason,/synthetic inference failure/);
  assert(!failed.invocation.servedRoute.includes("semantic"));
});
