const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
const account = require(path.join(dist, "runtime/account-backend"));

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const queueFixtureContext = root => {
  const state = { get: (_key, fallback) => fallback, update: async () => {} };
  return { extensionPath: path.dirname(dist), globalStorageUri: { fsPath: root }, subscriptions: [],
    workspaceState: state, globalState: state, secrets: {} };
};
async function until(check, label) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(25);
  }
  throw new Error(`Timed out: ${label}`);
}

if (process.argv[2] === "--portable-account-host") {
  const portable = require(path.join(dist, "chat/portable-api-chat"));
  const prepareStaging = portable.preparePortableUiStaging;
  let privateRetirement;
  portable.preparePortableUiStaging = (controller, scope) => {
    const preparation = prepareStaging(controller, scope);
    privateRetirement = { controller, preparation, scope };
    return preparation;
  };
  const { startPortableChatBrowser } = require(path.join(dist, "runtime/portable-chat-browser"));
  const { HostWriterAdmission } = require(path.join(dist, "runtime/host-writer-admission"));
  const { createChatKnowledgeRetriever } = require(path.join(dist, "chat/chat-knowledge-retriever"));
  const { createRetrievalSnapshot } = require(path.join(dist, "retrieval/retrieval-snapshot"));
  const store = require(path.join(dist, "knowledge/filestore"));
  const root = process.argv[3], endpoint = process.argv[4], storage = path.join(root, "private-host-state");
  const pluginRoot = process.env.PKM_UI_CENSUS_PLUGIN || path.join(dist, "chat-runtime-plugin");
  let heldPanel, releasePanel, heldWriter, releaseWriter, writerEntered = false;
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 });
  const entries = () => {
    const values = new Map(process.env.PKM_UI_CENSUS_CHAT ? [["apiChat.active", process.env.PKM_UI_CENSUS_CHAT]] : []);
    return { get: (name, fallback) => values.has(name) ? values.get(name) : fallback,
      update: async (name, value) => { values.set(name, value); } };
  };
  const admission = new HostWriterAdmission(root, () => root);
  const subscriptions = [];
  store.setStorePath(root);
  if (!store.noteList().length) store.noteUpsert({ slug: "prior-table", title: "prior-table", content: "For table design use NODE_PRIOR_SOLUTION_SENTINEL." });
  const configuration = {
    aiModel: "gpt-4o-mini", apiChatProvider: "openai-compatible", aiEndpoint: endpoint,
    apiChatCapabilityProfile: "legacy", apiChatActivityCreditLimit: -1,
    apiChatModelProfiles: [{ id: "gpt-4o-mini", model: "gpt-4o-mini", status: "active",
      contextWindow: 128_000, maxOutputTokens: 4096 }],
  };
  const reply = message => { if (process.connected) process.send(message); };
  const dialogs = Object.fromEntries(["showQuickPick", "showWarningMessage", "showInformationMessage", "showErrorMessage", "showInputBox"]
    .map(name => [name, async () => undefined]));
  const starting = startPortableChatBrowser({
    assertActivationAuthority: () => {
      admission.assertCurrentRoot(root);
      if (admission.status().inFlight || admission.status().detail) throw Error("Stable owner has unsettled admissions.");
    },
    runtimePlugin: { directory: pluginRoot },
    assets: path.join(dist, "webview"),
    context: { extensionPath: path.resolve(__dirname, ".."), globalStorageUri: { fsPath: storage },
      workspaceState: entries(), globalState: entries(), subscriptions,
      secrets: { get: async () => "synthetic-only-http-key", store: async () => {}, delete: async () => {} } },
    authorization: { root, assertCurrent: () => admission.assertCurrentRoot(root) },
    workspacePaths: [root], isTrusted: () => true,
    configuration: () => ({ get: (name, fallback) => name in configuration ? configuration[name] : fallback,
      update: async (name, value) => { configuration[name] = value; } }),
    dialogs,
    retrieval: createChatKnowledgeRetriever(() => undefined, () => createRetrievalSnapshot({
      skills: [], notes: store.noteList(undefined, Number.MAX_SAFE_INTEGER, true),
      papers: [], scripts: [], recipes: [], subscriptionGroups: [], readSubscription: () => undefined,
    })),
    observeWriter: async (work, cancellation) => {
      if (heldWriter) { writerEntered = true; await heldWriter; }
      return cancellation ? admission.observeCancellation(work) : admission.run("chat", work);
    },
    createSurface: async () => { if (heldPanel) await heldPanel; return { html: "<html><head></head><body>Legacy panel</body></html>", async dispatch() {}, dispose() {} }; },
    report: error => reply({ report: error.message }),
  });
  const canonicalRuntime = {
    authorize() {}, authorizeEvent() { return true; }, requestInput() { return {}; },
    reconcile() {}, checkpoint() {}, validateRestore() {}, async dispatch() {},
  };
  let canonicalPort, nativePresentations, stagingReceipt, candidatePresentation;
  const nativeClientId = randomUUID();
  process.on("message", async message => {
      try {
        const host = await starting;
        nativePresentations ||= require(path.join(dist, "runtime/account-native-surfaces")).createAccountNativeSurfaces({
          assertCurrent: () => admission.assertCurrentRoot(root), assertResource: host.assertResource,
          verifiedResources: surface => surface === "chat" ? host.nativeChatResources() : undefined,
          createClient: host.createClient,
          createFrameSession: surface => host.createFrameSession(surface, "native"),
          resourceRoots: [path.join(dist, "webview"), path.join(pluginRoot, "ui")],
          send: event => reply({ nativeEvent: event }),
        });
        canonicalPort ||= host.canonicalQueue;
        const value = message.command === "status" ? { ...host.connection, busy: host.isBusy, queuePortStable: canonicalPort === host.canonicalQueue }
          : message.command === "panel-hold" ? (heldPanel = new Promise(resolve => { releasePanel = resolve; }), undefined)
          : message.command === "panel-release" ? (releasePanel(), heldPanel = undefined)
          : message.command === "writer-hold" ? (writerEntered = false, heldWriter = new Promise(resolve => { releaseWriter = resolve; }), undefined)
          : message.command === "writer-entered" ? writerEntered
          : message.command === "writer-release" ? (releaseWriter(), heldWriter = undefined)
          : message.command === "ui-stage" ? await (async () => {
            stagingReceipt = await host.stagePresentations();
            return { protocol: stagingReceipt.protocol, id: stagingReceipt.id };
          })()
          : message.command === "ui-stage-take" ? stagingReceipt.take()
          : message.command === "ui-retirement-probe" ? (() => {
            const { controller, preparation, scope } = privateRetirement;
            try {
              const retirement = portable.transferPortableUiRetirement(controller, preparation, scope);
              retirement.release();
              return { accepted: true };
            } catch (error) {
              const { PluginLifecycleBlockedError } = require(path.join(dist, "runtime/plugin-lifecycle"));
              if (!(error instanceof PluginLifecycleBlockedError)) throw error;
              return { accepted: false, reason: error.reason, counts: error.snapshot.counts };
            }
          })()
          : message.command === "ui-stage-release" ? await stagingReceipt.release()
          : message.command === "candidate-stage" ? await (async () => {
            candidatePresentation = await host[message.dom ? "stageCandidateDomPresentation" : "stageCandidatePresentation"](message.foreign ? {} : stagingReceipt,
              message.digest, message.sourceFrame);
            return { connection: candidatePresentation.connection, identity: candidatePresentation.identity };
          })()
          : message.command === "candidate-take" ? await candidatePresentation.take()
          : message.command === "candidate-restore-ui" ? await candidatePresentation.restoreUi()
          : message.command === "candidate-discard" ? await candidatePresentation.discard()
          : message.command === "candidate-await-close" ? await candidatePresentation.whenClosed()
          : message.command === "queue-attach" ? await host.canonicalQueue.attach(canonicalRuntime)
          : message.command === "queue-projection" ? await host.canonicalQueue.projection(message.chatId)
          : message.command === "native-attach" ? await nativePresentations.control(nativeClientId, "attach", {
            id: message.surfaceId, surface: message.surface || "chat", cspSource: "'self'", resources: [
              { root: path.join(dist, "webview"), uri: "https://fixture.vscode-cdn.net/host" },
              { root: path.join(pluginRoot, "ui"), uri: "https://fixture.vscode-cdn.net/ui" },
            ],
            ...(message.receipts ? { frameProtocol: "pkm.presentation.receipts/v1" } : {}),
          })
          : message.command === "native-receipt" ? await nativePresentations.control(nativeClientId, "receipt",
            { id: message.surfaceId, receipt: message.receipt })
          : message.command === "native-dispatch" ? await nativePresentations.control(nativeClientId, "dispatch",
            { id: message.surfaceId, message: message.message })
          : message.command === "native-detach" ? await nativePresentations.control(nativeClientId, "detach", { id: message.surfaceId })
          : message.command === "close" ? await host.close()
          : await host.control(message.operation, message.arguments || {});
        reply({ id: message.id, value });
        if (message.command === "close") {
          nativePresentations.dispose();
          for (const subscription of subscriptions) subscription.dispose();
          process.disconnect();
        }
      } catch (error) { reply({ id: message.id, error: error.message }); }
  });
  void starting.then(host => reply({ ready: host.connection }),
    error => { console.error(error); process.exitCode = 1; process.disconnect(); });
} else {
  async function stagingFixture(t, seed = false) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, ".pkm-ui-census-")));
    let seeded;
    if (seed) {
      const { ApiChatStore } = require(path.join(dist, "chat/api-chat-store"));
      const store = new ApiChatStore(path.join(root, ".pkm", "state"),
        require("node:crypto").createHash("sha256").update(require("node:url").pathToFileURL(root).href).digest("hex").slice(0, 16));
      const chat = store.create(); chat.title = "Native staging fixture";
      chat.builtinTools = []; chat.toolSelection = { disabledTools: [], disabledSources: ["builtin"] };
      chat.messages = Array.from({ length: 8 }, (_, index) => ({ id: randomUUID(), role: "assistant", status: "complete",
        content: `Canonical approved paragraph ${index}. ` + "Genuine original Chat presentation keeps this recorded message unchanged. ".repeat(10),
        createdAt: new Date().toISOString() }));
      store.save(chat, true, chat.title); seeded = chat.id;
    }
    const plugin = path.join(root, "reviewed-plugin");
    fs.cpSync(path.join(dist, "chat-runtime-plugin"), plugin, { recursive: true });
    for (const directory of [plugin, path.join(plugin, "ui")]) fs.chmodSync(directory, 0o700);
    const { fork } = require("node:child_process");
    const child = fork(__filename, ["--portable-account-host", root, "http://127.0.0.1:1/no-inference"],
      { env: { ...process.env, PKM_UI_CENSUS_PLUGIN: plugin, ...(seeded ? { PKM_UI_CENSUS_CHAT: seeded } : {}),
        TMPDIR: root, TMP: root, TEMP: root }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    let errors = "";
    child.stderr.on("data", data => { errors += data; });
    child.stdout.on("data", () => {});
    const pending = new Map(), native = new Map();
    const call = request => new Promise((resolve, reject) => {
      const id = randomUUID(), timer = setTimeout(() => { pending.delete(id); reject(new Error("Staging fixture response timeout: " + request.command + errors)); }, 25000);
      pending.set(id, { resolve, reject, timer }); child.send({ ...request, id });
    });
    let connection;
    const ready = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.on("message", message => {
        if (message.report) errors += "Owner: " + message.report + "\n";
        if (message.ready) { connection = message.ready; resolve(); }
        const request = pending.get(message.id);
        if (request) {
          clearTimeout(request.timer); pending.delete(message.id);
          if (message.error) request.reject(new Error(message.error)); else request.resolve(message.value);
        }
        const event = message.nativeEvent, view = event && native.get(event.surfaceId);
        if (!view || event.event !== "message" || event.payload?.kind !== "publication") return;
        const publication = event.payload;
        if (["error", "initializationError"].includes(publication.message.type))
          view.failure = new Error(publication.message.message);
        view.tail = view.tail.then(async () => {
          if (publication.message.type === "ui-state-control") {
            const control = publication.message;
            await view.beforeControl?.(publication);
            if (control.operation === "freeze") view.freeze = publication;
            const receipt = await call({ command: "native-receipt", surfaceId: event.surfaceId,
              receipt: { ...view.frame, operation: "ui-state-result", sequence: publication.sequence, hash: publication.hash,
                challenge: control.challenge, outcome: "completed", ...(control.operation === "capture" ? { snapshot: {
                  chat: view.chat, drafts: { [view.chat]: "native controlled draft" }, draft: "native controlled draft",
                  selection: { start: 2, end: 9, direction: "backward" }, focus: "prompt",
                  reading: { paused: false, scrollTop: 0, height: 0, extent: 0, anchor: null },
                } } : {}) } });
            assert.equal(receipt.outcome, "completed");
            if (control.operation === "resume") {
              await view.beforeRetirement?.();
              await call({ command: "native-receipt", surfaceId: event.surfaceId, receipt: { ...view.frame,
                operation: "ui-recovery-retired", sequence: view.freeze.sequence, hash: view.freeze.hash,
                challenge: view.freeze.message.recovery.challenge, outcome: "resume-acknowledged",
                resumeSequence: publication.sequence, resumeHash: publication.hash } });
            }
          } else {
            if (publication.message.type === "state") view.chat = publication.message.chat.id;
            await call({ command: "native-receipt", surfaceId: event.surfaceId, receipt: { ...view.frame,
              operation: "applied", sequence: publication.sequence, hash: publication.hash } });
          }
        }).catch(error => { view.failure = new Error(publication.message.type + ": " + error.message); });
      });
      child.once("exit", code => reject(new Error("Staging fixture exited: " + code + errors)));
    });
    t.after(async () => {
      for (const request of pending.values()) { clearTimeout(request.timer); request.resolve(undefined); }
      if (child.exitCode === null) {
        const exited = new Promise(resolve => child.once("exit", resolve));
        child.kill("SIGTERM"); await exited;
      }
      fs.rmSync(root, { recursive: true, force: true });
    });
    await ready;
    const attachNative = async (receipts = true) => {
      const id = randomUUID(), view = { id, tail: Promise.resolve(), sequence: 0 };
      native.set(id, view);
      const attached = await call({ command: "native-attach", surfaceId: id, receipts });
      if (!receipts) return view;
      view.frame = attached.frame;
      await call({ command: "native-receipt", surfaceId: id, receipt: { ...view.frame, operation: "hello",
        replacementProtocol: "pkm.presentation.state-replacement/v1", uiStateProtocol: "pkm.presentation.ui-state/v1",
        uiRecoveryProtocol: "pkm.presentation.ui-input-recovery/v1" } });
      const created = await call({ command: "control", operation: "create", arguments: { title: "Native staging fixture" } });
      await call({ command: "native-dispatch", surfaceId: id, message: { ...view.frame, sequence: ++view.sequence,
        message: { type: "ready", chatId: seeded || created.chatId } } });
      await until(() => { assert.ifError(view.failure); return view.chat; }, "native canonical source"); await view.tail; assert.ifError(view.failure);
      return view;
    };
    return { root, plugin, call, attachNative, get connection() { return connection; }, get errors() { return errors; } };
  }

  async function reviewedCandidate(f, held = false, resources = false, startup = false) {
    const directory = path.join(f.root, resources ? "resource-candidate" : held ? "held-candidate" : "candidate");
    fs.cpSync(f.plugin, directory, { recursive: true });
    for (const entry of [directory, path.join(directory, "ui")]) fs.chmodSync(entry, 0o700);
    const script = path.join(directory, "ui/api-chat.js");
    fs.writeFileSync(script, fs.readFileSync(script, "utf8")
      + "\nglobalThis.reviewedCandidateExecution='actual-candidate-js';\n");
    fs.appendFileSync(path.join(directory, "ui/api-chat.css"), "\nbody { --reviewed-candidate-proof: actual-candidate-css; }\n");
    fs.appendFileSync(path.join(directory, "ui/api-chat-library.js"), "\nglobalThis.reviewedCandidateLibrary='actual-candidate-library';\n"
      + (startup ? "document.querySelector('meta[name=pkm-presentation-only]')?.remove();\n" : ""));
    const template = path.join(directory, "ui/api-chat.html");
    fs.writeFileSync(template, fs.readFileSync(template, "utf8").replace('<body spellcheck="true">', '<body spellcheck="true" data-reviewed-candidate-template="actual-html">'));
    if (resources) fs.appendFileSync(path.join(directory, "ui/api-chat.css"), "\nbody { background-image:url(data:image/png;base64,AAAA); }\n");
    fs.writeFileSync(path.join(directory, "controller.cjs"), "throw new Error('CANDIDATE_CONTROLLER_MUST_NOT_EXECUTE');\n"
      + fs.readFileSync(path.join(directory, "controller.cjs"), "utf8"));
    const manifestFile = path.join(directory, "manifest.json"), manifest = JSON.parse(fs.readFileSync(manifestFile));
    const { createHash } = require("node:crypto");
    const hash = value => createHash("sha256").update(value).digest("hex");
    for (const name of Object.keys(manifest.files)) manifest.files[name] = hash(fs.readFileSync(path.join(directory, name)));
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    const digest = hash(fs.readFileSync(manifestFile));
    await f.call({ command: "control", operation: "runtime-plugin", arguments: { operation: "stage", directory, digest } });
    return digest;
  }

  async function candidateBrowserProof(t, mode, dom = false, custody = false) {
    const f = await stagingFixture(t, dom), native = await f.attachNative(), digest = await reviewedCandidate(f, mode === "held", false, dom && mode === "startup");
    const unsupported = mode === "clean" ? await reviewedCandidate(f, false, true) : undefined;
    const original = await f.call({ command: "control", operation: "runtime-plugin", arguments: { operation: "status" } });
    const signIn = await fetch(f.connection.origin + "/pkm/sign-in", { method: "POST",
      headers: { Origin: f.connection.origin, "Content-Type": "application/json" }, body: JSON.stringify({ token: f.connection.token }) });
    const cookie = signIn.headers.get("set-cookie").split(";")[0];
    const { spawn } = require("node:child_process");
    const python = spawn("python3", ["-c", `
import json,sys
from playwright.sync_api import sync_playwright
d=json.loads(sys.stdin.readline())
with sync_playwright() as p:
    browser=p.chromium.launch_persistent_context(d["profile"],headless=True) if d["dom"] else p.chromium.launch(headless=True)
    try:
        context=browser if d["dom"] else browser.new_context()
        if d["dom"]:
            context.add_init_script("""if(location.href==='about:srcdoc'){
              window.heldCandidateLayout=true;window.candidateLayoutJobs=[];
              const RealObserver=ResizeObserver;
              window.ResizeObserver=class extends RealObserver{constructor(callback){super((...args)=>{
                if(window.heldCandidateLayout)candidateLayoutJobs.push(()=>callback(...args));else callback(...args);
              });}};
              window.releaseCandidateLayout=()=>{heldCandidateLayout=false;candidateLayoutJobs.splice(0).forEach(run=>run());};
            }""")
        if d["mode"]=="held" and not d["dom"]:context.add_init_script("if(location.href==='about:srcdoc')globalThis.ResizeObserver=class {observe(){} disconnect(){}};")
        name,value=d["cookie"].split("=",1)
        context.add_cookies([{"name":name,"value":value,"url":d["origin"]}])
        context.add_init_script("if(location.pathname.startsWith('/pkm/view/'))sessionStorage.setItem('pkm:'+location.origin+':'+location.pathname.replace('/pkm/view/','/pkm/')+':view-state',JSON.stringify({screen:'chat',selectedChatId:"+json.dumps(d["chat"])+"}));")
        old=context.new_page();old.set_default_timeout(15000)
        old.goto(d["origin"]+"/pkm/view/chat/receipts")
        old.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().supported && PkmWebviewApi.presentationLocalWork().pending===0 && !document.body.classList.contains('chat-navigating')")
        old.locator("#prompt").press_sequentially("Original private draft")
        old.evaluate("()=>document.querySelector('#prompt').setSelectionRange(2,9,'backward')")
        if d["dom"]:
            old.evaluate("()=>{const m=document.querySelector('#messages');m.dispatchEvent(new WheelEvent('wheel',{deltaY:-1}));m.scrollTop=Math.floor(m.scrollHeight/3);m.dispatchEvent(new Event('scroll'));}")
        before=old.evaluate("()=>{const p=document.querySelector('#prompt'),m=document.querySelector('#messages');return [p.value,p.selectionStart,p.selectionEnd,p.selectionDirection,document.activeElement===p,m.scrollTop,m.clientHeight,m.scrollHeight]}")
        if d["dom"]:
            reading_before=old.evaluate("""()=>{
              const panel=document.querySelector('#messages'),top=panel.getBoundingClientRect().top;
              const article=[...panel.querySelectorAll('article[data-message-id]')].find(item=>item.getBoundingClientRect().bottom>top+1);
              return [article.dataset.messageId,article.getBoundingClientRect().top-top];
            }""")
        identity=old.evaluate("()=>JSON.parse(atob(document.querySelector('meta[name=pkm-presentation-frame]').content))")
        print(json.dumps({"prepared":identity}),flush=True)
        c=json.loads(sys.stdin.readline())
        if d["dom"]:
            from urllib.parse import urlparse
            assert urlparse(c["origin"]).hostname!=urlparse(d["origin"]).hostname
            assert not any(cookie["value"]==value for cookie in context.cookies(c["origin"]))
        response=context.request.post(c["origin"]+"/sign-in",headers={"Origin":c["origin"],"Content-Type":"application/json"},data=json.dumps({"token":c["token"]}))
        assert response.ok
        page=context.new_page();page.set_default_timeout(15000)
        candidate_headers=[]
        if d["dom"]:page.on("request",lambda request:candidate_headers.append(request.all_headers().get("cookie","")) if request.url.startswith(c["origin"]+"/") else None)
        page.on("pageerror",lambda error:print("Candidate error: "+str(error),flush=True))
        page.on("console",lambda message:print("Candidate console: "+message.text[:500],flush=True) if message.type=="error" else None)
        if d["dom"] and d["mode"]=="source":
            page.add_init_script("""if(location.pathname==='/document'){
              const original=fetch.bind(window);
              window.fetch=async(...args)=>{
                const response=await original(...args);
                if(args[0]==='/receipt'){
                  const value=await response.clone().json();
                  if(value.publication){
                    value.publication.message.chat.messages[0].content='CHANGED_UNAUTHORIZED_SOURCE';
                    return new Response(JSON.stringify(value),{status:response.status,headers:{'Content-Type':'application/json'}});
                  }
                }
                return response;
              };
            }""")
        if d["dom"] and d["mode"]=="reporter":
            page.add_init_script("""if(location.pathname==='/document'){
              const original=fetch.bind(window);
              window.fetch=(...args)=>{
                if(args[0]==='/receipt' && JSON.parse(args[1].body).operation==='error')
                  return Promise.reject(Error('Controlled presentation reporter transport failure'));
                return original(...args);
              };
            }""")
        if d["dom"] and d["mode"]=="discard":
            page.add_init_script("""if(location.pathname==='/document'){
              const original=fetch.bind(window);
              window.fetch=(url,options)=>{
                if(url==='/receipt'){
                  const body=JSON.parse(options.body);
                  if(body.operation==='discarded'){
                    delete body.kind;delete body.challenge;body.removed=true;
                    options={...options,body:JSON.stringify(body)};
                  }
                }
                return original(url,options);
              };
            }""")
        if d["dom"] and d["mode"] in ["identity","malformed"]:
            page.add_init_script("""if(location.pathname==='/document'){
              const original=fetch.bind(window);
              window.fetch=(url,options)=>{
                if(url==='/receipt'){
                  const body=JSON.parse(options.body);
                  body.candidate.generation='0'.repeat(64);
                  options={...options,body:FAULT};
                }
                return original(url,options);
              };
            }""".replace("FAULT","'PRIVATE_ERROR_TEXT_MUST_NOT_LEAVE_CANDIDATE'" if d["mode"]=="malformed" else "JSON.stringify(body)"))
        if d["custody"] and d["mode"]=="ui-wrong-source":
            page.add_init_script("""if(location.pathname==='/document'){
              const RealSource=EventSource;
              window.EventSource=class extends RealSource{
                set onmessage(handler){super.onmessage=event=>{
                  const value=JSON.parse(event.data);
                  if(value.operation==='ui-custody')value.source.hash='0'.repeat(64);
                  handler(new MessageEvent('message',{data:JSON.stringify(value)}));
                }}
              };
            }""")
        if d["custody"] and d["mode"]=="ui-wrong-receipt":
            page.add_init_script("""if(location.pathname==='/document'){
              const original=fetch.bind(window);
              window.fetch=(url,options)=>{
                if(url==='/receipt'){
                  const body=JSON.parse(options.body);
                  if(body.operation==='ui-custody-applied'){
                    body.challenge='0'.repeat(64);options={...options,body:JSON.stringify(body)};
                  }
                }
                return original(url,options);
              };
            }""")
        document_response=page.goto(c["origin"]+"/document")
        assert document_response.status==200,document_response.text()
        child=page.frame_locator("iframe")
        if d["dom"]:
            if d["mode"] in ["source","startup","identity","malformed"]:
                page.wait_for_function("()=>document.body.dataset.candidateCustody==='unknown'")
            else:
                child.locator("body[data-reviewed-candidate-template=actual-html] #messages article[data-message-id] .content").first.wait_for()
                assert child.locator("body").evaluate("()=>reviewedCandidateExecution==='actual-candidate-js' && reviewedCandidateLibrary==='actual-candidate-library' && typeof PkmChatLibrary==='function'")
                assert child.locator("#messages article[data-message-id]").count()==8
                assert "Canonical approved paragraph 0" in child.locator("#messages").inner_text()
                assert child.locator("#chat-list .chat-list-open").count()>=1
                assert child.locator("body").evaluate("e=>getComputedStyle(e).getPropertyValue('--reviewed-candidate-proof').trim()")=="actual-candidate-css"
                assert child.locator("#list-new").evaluate("e=>typeof e.onclick==='function' && e.disabled")
                assert child.locator("#prompt").evaluate("e=>e.value==='' && e.readOnly")
                assert "Original private draft" not in child.locator("body").inner_text()
                refusal=child.locator("body").evaluate("""(_body,custody)=>{
                  const attempts=[()=>PkmWebviewApi.postMessage({type:'send'}),()=>PkmWebviewApi.setState({draft:'NO'}),
                    ()=>PkmWebviewApi.request('dialog'),()=>PkmWebviewApi.navigate('chat'),()=>PkmWebviewApi.reload(),
                    ...(!custody?[()=>document.getElementById('list-new').onclick(),()=>document.getElementById('back').onclick(),
                    ()=>document.getElementById('list-task-overview').onclick({currentTarget:document.getElementById('list-task-overview')})]:[])];
                  return attempts.map(run=>{try{run();return 'ESCAPED'}catch(error){return error.code}});
                }""",d["custody"])
                assert refusal==["PKM_PRESENTATION_ONLY"]*(5 if d["custody"] else 8),refusal
                assert child.locator("body").evaluate("()=>{try{localStorage.setItem('NO','NO');return false}catch(error){return error.name==='SecurityError'}}")
                assert child.locator("body").evaluate("()=>typeof acquireVsCodeApi==='undefined' && !document.querySelector('meta[name=pkm-ui-state],meta[name=pkm-ui-input-recovery]') && candidateLayoutJobs.length>0")
                if d["mode"]=="clean":
                    print("dom-held",flush=True);assert sys.stdin.readline().strip()=="release-layout"
                if d["mode"]!="held":
                    child.locator("body").evaluate("()=>releaseCandidateLayout()")
                    child.locator("body").evaluate("()=>new Promise(resolve=>{const check=()=>{if(!PkmHostHealth.unavailable)resolve();else requestAnimationFrame(check)};check();})")
                if d["mode"]=="reinit":
                    child.locator("body").evaluate("()=>{try{PkmWebviewApi.presentationOnly.initialize()}catch(error){if(error.code!=='PKM_CANDIDATE_READ_ONLY')throw error}}")
                elif d["mode"] in ["error","reporter"]:
                    child.locator("body").evaluate("()=>setTimeout(()=>{throw Error('PRIVATE_ERROR_TEXT_MUST_NOT_LEAVE_CANDIDATE')},0)")
                elif d["mode"]=="navigation":
                    child.locator("body").evaluate("()=>{location.hash='observed-navigation'}")
                if d["mode"] in ["reinit","error","reporter","navigation"]:
                    page.wait_for_function("()=>document.body.dataset.candidateCustody==='unknown'")
                if d["custody"]:
                    child.locator("body").evaluate("""()=>{
                      heldCandidateLayout=true;candidateLayoutJobs=[];
                    }""")
                    if d["mode"]=="ui-edited":
                        child.locator("#prompt").evaluate("e=>{e.value='Destination local edit';e.dispatchEvent(new Event('input',{bubbles:true}))}")
                    elif d["mode"]=="ui-focus":child.locator("#prompt").focus()
                    elif d["mode"]=="ui-policy":child.locator("#prompt").evaluate("e=>e.disabled=true")
                    if d["mode"] in ["ui-edited","ui-focus","ui-policy","ui-partial"]:
                        page.evaluate("""()=>addEventListener('message',event=>{
                          if(event.data?.pkmTestUiWrite)window.candidateTestUiWrite=true;
                        })""")
                        child.locator("#prompt").evaluate("""(e,partial)=>{
                          const descriptor=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value');
                          Object.defineProperty(e,'value',{get(){return descriptor.get.call(this)},set(value){
                            parent.postMessage({pkmTestUiWrite:true},'*');descriptor.set.call(this,value);
                          }});
                          if(partial)e.setSelectionRange=()=>{throw Error('Controlled caret failure after the actual local draft write')};
                        }""",d["mode"]=="ui-partial")
        else:
          child.locator("body[data-pkm-candidate-readonly=true]").wait_for()
          worker=page.workers[0]
          assert worker.evaluate("globalThis.reviewedCandidateExecution")=="actual-candidate-js"
          assert child.locator("body").evaluate("e=>getComputedStyle(e).getPropertyValue('--reviewed-candidate-proof').trim()")=="actual-candidate-css"
          assert child.locator("#messages h1").inner_text()=="Native staging fixture"
          assert "Original private draft" not in child.locator("body").inner_text()
          refusal=worker.evaluate("""()=>{const actions=[()=>PkmWebviewApi.postMessage({type:'send',text:'MUST_NOT_RUN'}),()=>PkmWebviewApi.setState({draft:'MUST_NOT_SAVE'}),()=>PkmWebviewApi.navigate('chat'),()=>PkmWebviewApi.request('dialog'),()=>fetch('http://127.0.0.1:1/leak'),()=>localStorage.setItem('x','y'),()=>alert('dialog'),()=>new WebSocket('ws://127.0.0.1:1/'),()=>location.assign('http://127.0.0.1:1/MUST_NOT_ESCAPE'),()=>postMessage({operation:'discarded',removed:true})];return actions.map(action=>{try{action();return 'ESCAPED'}catch(error){return error.code}})}""")
          assert refusal==["PKM_CANDIDATE_READ_ONLY"]*10,refusal
          leaks=[]
          context.route("**/MUST_NOT_ESCAPE",lambda route:(leaks.append(route.request.url),route.fulfill(status=200,body="ESCAPED")))
          try:worker.evaluate("(url)=>location.assign(url)",d["origin"]+"/MUST_NOT_ESCAPE")
          except Exception:pass
          assert worker.evaluate("""async url=>{let base=Object.getPrototypeOf(self);while(base&&!Object.prototype.hasOwnProperty.call(base,"fetch"))base=Object.getPrototypeOf(base);if(!base)return true;try{await base.fetch.call(self,url);return false}catch(error){return true}}""",d["origin"]+"/MUST_NOT_ESCAPE")
          assert worker.evaluate("typeof document==='undefined' && typeof parent==='undefined'")
          assert child.locator("#messages h1").inner_text()=="Native staging fixture"
          assert not leaks,leaks
        if not d["dom"] or d["mode"] in ["clean","held","mutated","detached"]:
            assert page.evaluate("""async()=>{const r=await fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json','X-Candidate-CSRF':'foreign'},body:'{}'});return r.status}""")==403
        if d["mode"]=="foreign":
            assert page.evaluate("""async()=>{const r=await fetch('/receipt',{method:'POST',headers:{'Content-Type':'application/json','X-Candidate-CSRF':csrf},body:JSON.stringify({candidate:{...identity,nonce:'foreign'},operation:'applied',sequence:1,hash:'foreign'})});return r.status}""")==403
        assert old.locator("#prompt").evaluate("e=>e.readOnly")
        if d["mode"]=="detached":page.close()
        print("rendered",flush=True)
        if d["custody"] and d["mode"] not in ["ui-edited","ui-focus","ui-policy","ui-wrong-source","ui-stale","ui-partial"]:
            assert sys.stdin.readline().strip()=="restore-inspect"
            child.locator("#prompt").evaluate("e=>new Promise(resolve=>{const check=()=>e.value==='Original private draft' && candidateLayoutJobs.length?resolve():requestAnimationFrame(check);check()})")
            assert child.locator("#prompt").evaluate("e=>e.readOnly && !e.disabled && e.selectionStart===2 && e.selectionEnd===9 && e.selectionDirection==='backward'")
            print("ui-held",flush=True)
            instruction=sys.stdin.readline().strip()
            if d["mode"] in ["ui-held","ui-detached"]:
                if d["mode"]=="ui-detached":
                    assert instruction=="detach-ui";page.close();print("ui-lost",flush=True)
                    instruction=sys.stdin.readline().strip()
                assert instruction=="finished"
            else:
                assert instruction=="release-ui"
                child.locator("body").evaluate("()=>releaseCandidateLayout()")
                print("ui-ready",flush=True)
                instruction=sys.stdin.readline().strip()
                if d["mode"]=="ui-wrong-receipt":assert instruction=="finished"
                else:
                    assert instruction=="ui-known"
                    actual=child.locator("#prompt").evaluate("e=>[e.value,e.selectionStart,e.selectionEnd,e.selectionDirection,document.activeElement===e,e.readOnly,e.disabled]")
                    assert actual==["Original private draft",2,9,"backward",True,True,False],actual
                    offset=child.locator("#messages").evaluate("""(panel,id)=>{
                      const article=[...panel.querySelectorAll('article[data-message-id]')].find(item=>item.dataset.messageId===id);
                      return article.getBoundingClientRect().top-panel.getBoundingClientRect().top;
                    }""",reading_before[0])
                    assert abs(offset-reading_before[1])<=1,(offset,reading_before)
                    assert child.locator("body").evaluate("""()=>{
                      const actions=[()=>PkmWebviewApi.postMessage({type:'send'}),()=>PkmWebviewApi.setState({draft:'NO'}),
                        ()=>document.getElementById('list-new').onclick()];
                      return actions.every(run=>{try{run();return false}catch(error){return error.code==='PKM_PRESENTATION_ONLY'}})
                        && !document.querySelector('button:not(:disabled),input:not(:disabled),select:not(:disabled)')
                        && !('drafts' in PkmWebviewApi.getState())
                        && !('presentationUiState' in PkmWebviewApi) && !('presentationUiRecovery' in PkmWebviewApi);
                    }""")
                    print("ui-observed",flush=True)
                    assert sys.stdin.readline().strip()=="finished"
        else:
            assert sys.stdin.readline().strip()=="finished"
        if d["mode"] in ["ui-edited","ui-focus","ui-policy","ui-partial"]:
            assert bool(page.evaluate("()=>window.candidateTestUiWrite"))==(d["mode"]=="ui-partial")
        if d["dom"]:assert all(d["cookie"] not in headers for headers in candidate_headers)
        if not page.is_closed():page.wait_for_function("()=>!document.querySelector('iframe')")
        old.wait_for_function("()=>!document.querySelector('#prompt').readOnly")
        if d["dom"]:
            reading_after=old.evaluate("""id=>{
              const panel=document.querySelector('#messages'),article=[...panel.querySelectorAll('article[data-message-id]')].find(item=>item.dataset.messageId===id);
              return article.getBoundingClientRect().top-panel.getBoundingClientRect().top;
            }""",reading_before[0])
            assert abs(reading_before[1]-reading_after)<=1,(reading_before,reading_after)
        if d["mode"]=="clean":
            old.wait_for_function("()=>!document.querySelector('#prompt').readOnly")
            after=old.evaluate("()=>{const p=document.querySelector('#prompt'),m=document.querySelector('#messages');return [p.value,p.selectionStart,p.selectionEnd,p.selectionDirection,document.activeElement===p,m.scrollTop,m.clientHeight,m.scrollHeight]}")
            assert before[:5]==after[:5],(before,after)
            assert all(abs(a-b)<=1 for a,b in zip(before[5:],after[5:])),(before,after)
            old.locator("#prompt").press("x")
        else:
            assert old.locator("#prompt").input_value()=="Original private draft"
            old.locator("#prompt").press("x")
        print("done",flush=True)
    finally:browser.close()
`], { env: { ...process.env, TMPDIR: f.root, TMP: f.root, TEMP: f.root }, stdio: ["pipe", "pipe", "pipe"] });
    t.after(() => { if (python.exitCode === null) python.kill("SIGTERM"); });
    python.stdin.write(JSON.stringify({ origin: f.connection.origin, cookie, chat: native.chat, mode, dom, custody, profile: path.join(f.root, "browser-profile") }) + "\n");
    let output = "", errors = "", failure, handling = Promise.resolve(), taking, taken = false, restoring, restored = false;
    const assertPrivate = value => assert(!JSON.stringify(value).includes("Original private draft"), "Private UI state must not enter owner receipts or status.");
    const finishUnknownUi = async () => {
      const result = await restoring; assert(result.error, "Uncertain UI custody cannot complete successfully.");
      assert(!result.error.message.includes("Original private draft"));
      await assert.rejects(f.call({ command: "candidate-restore-ui" }), /one-use/);
      await assert.rejects(f.call({ command: "candidate-discard" }), /unknown/);
      await assert.rejects(f.call({ command: "ui-stage-release" }), /unknown|uncertain|busy/);
      await assert.rejects(f.call({ command: "control", operation: "list" }), /staging fences/);
      python.stdin.write("finished\n");
    };
    python.stderr.on("data", data => { errors += data; });
    require("node:readline").createInterface({ input: python.stdout }).on("line", line => {
      output += line + "\n";
      handling = handling.then(async () => {
        if (line.startsWith('{"prepared":')) {
          const identity = JSON.parse(line).prepared;
          await until(async () => {
            await native.tail; assert.ifError(native.failure);
            try { await f.call({ command: "ui-stage" }); return true; }
            catch (error) { if (/lifecycle busy|fully applied idle|scheduled work/i.test(error.message)) return false; throw error; }
          }, "actual settled source barrier");
          await assert.rejects(f.call({ command: "candidate-stage", digest, sourceFrame: identity.frame, foreign: true, dom }), /owner-private/);
          await assert.rejects(f.call({ command: "candidate-stage", digest: "0".repeat(64), sourceFrame: identity.frame, dom }), /approved/);
          await assert.rejects(f.call({ command: "candidate-stage", digest, sourceFrame: randomUUID(), dom }), /source frame/);
          if (unsupported) await assert.rejects(f.call({ command: "candidate-stage", digest: unsupported, sourceFrame: identity.frame }), /untracked CSS resources/);
          const candidate = await f.call({ command: "candidate-stage", digest, sourceFrame: identity.frame, dom });
          assert.equal(candidate.identity.generation, digest); assert.notEqual(candidate.identity.generation, identity.generation);
          assert.notEqual(candidate.identity.frame, identity.frame); assert.notEqual(candidate.identity.nonce, identity.nonce);
          assert.equal((await fetch(candidate.connection.origin + "/document")).status, 403);
          await assert.rejects(f.call({ command: "ui-stage-release" }), /Discard/);
          python.stdin.write(JSON.stringify(candidate.connection) + "\n");
        } else if (line === "dom-held") {
          taking = f.call({ command: "candidate-take" }).then(value => { taken = true; return { value }; }, error => ({ error }));
          await f.call({ command: "status" });
          assert.equal(taken, false, "Actual held candidate layout must block the owner finite application receipt.");
          python.stdin.write("release-layout\n");
        } else if (line === "rendered") {
          if (custody) {
            const initial = taking ? await taking : { value: await f.call({ command: "candidate-take" }) };
            assert.ifError(initial.error);
            if (mode === "ui-stale")
              fs.appendFileSync(path.join(f.root, "private-host-state/chat-runtime-generations", digest, "ui/api-chat.js"), "\n/* changed UI custody artifact */");
            restoring = f.call({ command: "candidate-restore-ui" }).then(value => { restored = true; return { value }; }, error => ({ error }));
            if (["ui-edited", "ui-focus", "ui-policy", "ui-wrong-source", "ui-stale", "ui-partial"].includes(mode))
              await finishUnknownUi();
            else python.stdin.write("restore-inspect\n");
            return;
          }
          if (["held", "foreign", "detached", "source", "startup", "identity", "malformed", "reinit", "error", "reporter", "navigation"].includes(mode)) {
            if (mode !== "held" && mode !== "foreign") await f.call({ command: "candidate-await-close" });
            await assert.rejects(f.call({ command: "candidate-take" }), error => {
              assert.match(error.message, /deadline|uncertain|detached|closed|PKM_CANDIDATE_DOM|foreign/);
              assert(!error.message.includes("PRIVATE"), "Candidate payload text must not escape through owner errors.");
              return true;
            });
            await assert.rejects(f.call({ command: "candidate-discard" }), /unknown/);
            await assert.rejects(f.call({ command: "ui-stage-release" }), /unknown|uncertain|busy/);
            await assert.rejects(f.call({ command: "control", operation: "list" }), /staging fences/);
          } else {
            const result = taking ? await taking : { value: await f.call({ command: "candidate-take" }) };
            assert.ifError(result.error);
            const receipt = result.value;
            if (dom) assert.equal(receipt.protocol, "pkm.presentation.candidate-dom/v1");
            assert.equal(receipt.outcome, "read-only-applied-not-activated"); assert.equal(receipt.identity.generation, digest);
            await assert.rejects(f.call({ command: "candidate-take" }), /one-use/);
            if (mode === "mutated" || mode === "discard") {
              if (mode === "mutated")
                fs.appendFileSync(path.join(f.root, "private-host-state/chat-runtime-generations", digest, "ui/api-chat.js"), "\n/* changed artifact */");
              await assert.rejects(f.call({ command: "candidate-discard" }), /digest|changed|observed/);
              await assert.rejects(f.call({ command: "ui-stage-release" }), /unknown|uncertain|busy/);
            } else {
              await f.call({ command: "candidate-discard" });
              await assert.rejects(f.call({ command: "candidate-stage", digest, sourceFrame: receipt.source.identity.frame, dom }), /one-use/);
              await f.call({ command: "ui-stage-release" });
              const status = await f.call({ command: "control", operation: "runtime-plugin", arguments: { operation: "status" } });
              assert.equal(status.digest, original.digest); assert.equal(status.revision, original.revision);
              assert.equal((await f.call({ command: "status" })).queuePortStable, true);
            }
          }
          python.stdin.write("finished\n");
        } else if (line === "ui-held") {
          const status = await f.call({ command: "status" }); assertPrivate(status);
          assert.equal(restored, false, "Actual held UI layout cannot establish known custody.");
          const receipts = path.join(f.root, "private-host-state/lifecycle-receipts");
          for (const name of fs.readdirSync(receipts)) assertPrivate(fs.readFileSync(path.join(receipts, name), "utf8"));
          if (mode === "ui-held") await finishUnknownUi();
          else python.stdin.write(mode === "ui-detached" ? "detach-ui\n" : "release-ui\n");
        } else if (line === "ui-lost") {
          await finishUnknownUi();
        } else if (line === "ui-ready") {
          if (mode === "ui-wrong-receipt") { await finishUnknownUi(); return; }
          const result = await restoring; assert.ifError(result.error); assertPrivate(result.value);
          assert.equal(result.value.protocol, "pkm.presentation.candidate-ui-custody/v1");
          assert.equal(result.value.outcome, "ui-restored-disabled");
          assert.equal(result.value.identity.generation, digest);
          await assert.rejects(f.call({ command: "candidate-restore-ui" }), /one-use/);
          python.stdin.write("ui-known\n");
        } else if (line === "ui-observed") {
          await f.call({ command: "candidate-discard" }); await f.call({ command: "ui-stage-release" });
          const status = await f.call({ command: "control", operation: "runtime-plugin", arguments: { operation: "status" } });
          assert.equal(status.digest, original.digest); assert.equal(status.revision, original.revision);
          assert.equal((await f.call({ command: "status" })).queuePortStable, true);
          python.stdin.write("finished\n");
        }
      }).catch(error => { failure = error; python.stdin.end(); });
    });
    const code = await new Promise(resolve => python.once("exit", resolve));
    await handling; assert.ifError(failure); assert.equal(code, 0, output + errors + f.errors); assert.match(output, /done/);
    if (dom) assert(!f.errors.includes("PRIVATE_ERROR_TEXT_MUST_NOT_LEAVE_CANDIDATE"), "Owner diagnostics must contain fixed codes, not candidate error text.");
    if (mode !== "clean") {
      const { PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
      assert.equal(new PluginLifecycleJournal(path.join(f.root, "private-host-state", "presentation-custody")).hasUncertainty(), true);
      assert.equal(new PluginLifecycleJournal(path.join(f.root, "private-host-state")).hasUncertainty(), false);
    }
  }

  test("read-only candidate renders distinct approved JS/CSS in an authenticated opaque document without publishing controller or queue", { timeout: 45000 }, async t => {
    await candidateBrowserProof(t, "clean");
  });
  test("read-only candidate held layout, foreign receipts, artifact mutation and detach preserve input recovery and durable denial", { timeout: 75000 }, async t => {
    await candidateBrowserProof(t, "held");
    await candidateBrowserProof(t, "mutated");
    await candidateBrowserProof(t, "foreign");
    await candidateBrowserProof(t, "detached");
  });
  test("genuine reviewed candidate HTML main library and finite DOM apply through independent authenticated read-only custody", { timeout: 45000 }, async t => {
    await candidateBrowserProof(t, "clean", true);
  });
  test("genuine candidate source startup reinit errors navigation detach and pin uncertainty never release old business custody", { timeout: 90000 }, async t => {
    for (const mode of ["source", "startup", "identity", "malformed", "reinit", "error", "reporter", "navigation", "detached", "mutated", "discard", "held"]) {
      await candidateBrowserProof(t, mode, true);
    }
  });
  test("genuine candidate receive-only UI custody restores private draft backward caret and paused reading under permanent read-only policy", { timeout: 45000 }, async t => {
    await candidateBrowserProof(t, "clean", true, true);
  });
  test("candidate UI custody refuses edits focus policy stale bindings and retains unknown after partial held or detached application", { timeout: 90000 }, async t => {
    for (const mode of ["ui-edited", "ui-focus", "ui-policy", "ui-wrong-source", "ui-stale", "ui-partial", "ui-wrong-receipt", "ui-detached", "ui-held"])
      await candidateBrowserProof(t, mode, true, true);
  });

  test("closed-world staging includes loading legacy registrations, refuses enrolled handlers, and retains durable denial after pin drift/detach", { timeout: 30000 }, async t => {
    const f = await stagingFixture(t), native = await f.attachNative();
    await f.call({ command: "panel-hold" });
    const id = randomUUID();
    const loading = f.call({ command: "native-attach", surfaceId: id, surface: "panel" });
    await until(async () => (await f.call({ command: "control", operation: "runtime-plugin", arguments: { operation: "status" } })).pendingPresentations === 1,
      "actual loading panel registration");
    await assert.rejects(f.call({ command: "ui-stage" }), /all attached|legacy|unsupported/i);
    await f.call({ command: "panel-release" }); await loading;
    await assert.rejects(f.call({ command: "ui-stage" }), /all attached|legacy|unsupported/i);
    await f.call({ command: "native-detach", surfaceId: id });
    const idleAttach = await f.attachNative(false);
    await f.call({ command: "native-detach", surfaceId: idleAttach.id });
    await f.call({ command: "writer-hold" });
    const handler = f.call({ command: "control", operation: "list" });
    await until(() => f.call({ command: "writer-entered" }), "real enrolled handler");
    await assert.rejects(f.call({ command: "ui-stage" }), /lifecycle busy|admitted work|callbacks/i);
    await f.call({ command: "writer-release" }); await handler;
    await f.call({ command: "ui-stage" });
    fs.appendFileSync(path.join(f.plugin, "controller.cjs"), "\n/* fixture pinned-byte drift, never executed */\n");
    await assert.rejects(f.call({ command: "ui-stage-take" }), /generation changed/);
    await assert.rejects(f.call({ command: "ui-stage-take" }), /one-use/);
    await f.call({ command: "native-detach", surfaceId: native.id });
    await assert.rejects(f.call({ command: "ui-stage-release" }), /drifted|uncertain|generation changed/);
    await assert.rejects(f.call({ command: "control", operation: "list" }), /staging fences/);
    await assert.rejects(f.call({ command: "native-attach", surfaceId: randomUUID(), receipts: true }), /staging fences/);
    const { PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
    assert.equal(new PluginLifecycleJournal(path.join(f.root, "private-host-state", "presentation-custody")).hasUncertainty(), true);
    assert.equal(new PluginLifecycleJournal(path.join(f.root, "private-host-state")).hasUncertainty(), false);
  });

  test("closed-world staging covers two real browser documents plus native custody, fences racing attach/business and waits actual retirement", { timeout: 45000 }, async t => {
    const f = await stagingFixture(t), native = await f.attachNative();
    const legacy = await f.attachNative(false);
    await assert.rejects(f.call({ command: "ui-stage" }), /all attached|legacy|unsupported/i);
    await f.call({ command: "native-detach", surfaceId: legacy.id });
    const signIn = await fetch(f.connection.origin + "/pkm/sign-in", { method: "POST",
      headers: { Origin: f.connection.origin, "Content-Type": "application/json" }, body: JSON.stringify({ token: f.connection.token }) });
    const cookie = signIn.headers.get("set-cookie").split(";")[0];
    const { spawn } = require("node:child_process");
    const python = spawn("python3", ["-c", `
import json,sys
from playwright.sync_api import sync_playwright
d=json.loads(sys.stdin.readline())
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    try:
        context=browser.new_context()
        name,value=d["cookie"].split("=",1)
        context.add_cookies([{"name":name,"value":value,"url":d["origin"]}])
        context.add_init_script("sessionStorage.setItem('pkm:'+location.origin+':'+location.pathname.replace('/pkm/view/','/pkm/')+':view-state',JSON.stringify({screen:'chat',selectedChatId:"+json.dumps(d["chat"])+"}));")
        pages=[];before=[]
        def snapshot(page):
            return page.evaluate("()=>{const p=document.querySelector('#prompt'),m=document.querySelector('#messages');return {draft:p.value,start:p.selectionStart,end:p.selectionEnd,direction:p.selectionDirection,focus:document.activeElement===p,top:m.scrollTop,height:m.clientHeight,extent:m.scrollHeight};}")
        for i in range(2):
            page=context.new_page();page.set_default_timeout(10000)
            page.on("pageerror",lambda error:print("UI error: "+str(error),flush=True))
            page.goto(d["origin"]+"/pkm/view/chat/receipts")
            try:page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().supported && PkmWebviewApi.presentationLocalWork().pending===0 && !document.body.classList.contains('chat-navigating')")
            except:
                print(page.evaluate("()=>({work:PkmWebviewApi.presentationLocalWork(),error:document.querySelector('#error')?.textContent,warning:document.querySelector('#pkm-browser-connection')?.textContent})"),flush=True)
                raise
            page.locator("#prompt").press_sequentially("All-frame draft "+str(i))
            page.evaluate("()=>document.querySelector('#prompt').setSelectionRange(2,9,'backward')")
            pages.append(page);before.append(snapshot(page))
        ids=[page.evaluate("()=>JSON.parse(atob(document.querySelector('meta[name=pkm-presentation-frame]').content)).frame") for page in pages]
        assert ids[0]!=ids[1]
        print("prepared",flush=True);assert sys.stdin.readline().strip()=="staged"
        assert all(page.evaluate("()=>document.querySelector('#prompt').readOnly") for page in pages)
        assert [snapshot(page) for page in pages]==before
        print("release",flush=True);assert sys.stdin.readline().strip()=="released"
        for i,page in enumerate(pages):
            page.wait_for_function("()=>!document.querySelector('#prompt').readOnly && PkmWebviewApi.presentationLocalWork().pending===0")
            after=snapshot(page)
            assert all(after[k]==before[i][k] for k in ["draft","start","end","direction","focus"])
            assert all(abs(after[k]-before[i][k])<=1 for k in ["top","height","extent"])
            page.locator("#prompt").press("x")
        print("done",flush=True)
    finally:browser.close()
`], { env: { ...process.env, TMPDIR: f.root, TMP: f.root, TEMP: f.root }, stdio: ["pipe", "pipe", "pipe"] });
    t.after(() => { if (python.exitCode === null) python.kill("SIGTERM"); });
    python.stdin.write(JSON.stringify({ origin: f.connection.origin, cookie, chat: native.chat }) + "\n");
    let output = "", errors = "", failure, handling = Promise.resolve();
    python.stderr.on("data", data => { errors += data; });
    require("node:readline").createInterface({ input: python.stdout }).on("line", line => {
      output += line + "\n";
      handling = handling.then(async () => {
        if (line === "prepared") {
          await until(async () => {
            await native.tail; assert.ifError(native.failure);
            const receipt = await f.call({ command: "native-receipt", surfaceId: native.id,
              receipt: { ...native.frame, operation: "barrier" } });
            return receipt.ready;
          }, "actual owner receipt settlement before staging");
          let releaseFreeze, frozen;
          const held = new Promise(resolve => { releaseFreeze = resolve; });
          native.beforeControl = async publication => { if (publication.message.operation === "freeze") { frozen = publication; await held; } };
          const stage = f.call({ command: "ui-stage" });
          await Promise.race([until(() => frozen, "actual owner freeze issuance"), stage]);
          assert(frozen, "Staging cannot complete before the actual held native freeze.");
          await assert.rejects(f.call({ command: "native-attach", surfaceId: randomUUID(), receipts: true }), /staging fences/);
          await assert.rejects(f.call({ command: "control", operation: "list" }), /staging fences/);
          assert.notEqual((await fetch(f.connection.origin + "/pkm/view/chat/receipts", { headers: { Cookie: cookie } })).status, 200);
          releaseFreeze();
          assert.equal((await stage).protocol, "pkm.presentation.ui-staging/v1");
          assert.deepEqual(await f.call({ command: "ui-retirement-probe" }), {
            accepted: true,
          });
          const evidence = await f.call({ command: "ui-stage-take" });
          assert.equal(evidence.census.length, 3);
          assert.deepEqual(evidence.census.map(entry => entry.transport).sort(), ["browser", "browser", "native"]);
          assert.equal(new Set(evidence.census.map(entry => entry.identity.frame)).size, 3);
          for (const entry of evidence.census) {
            assert.equal(entry.freeze.outcome, "completed"); assert.equal(entry.capture.outcome, "completed");
            assert.match(entry.capture.captureId, /^[a-f0-9]{64}$/); assert(entry.source.hash);
          }
          assert(!JSON.stringify(evidence).includes("controlled draft"));
          await assert.rejects(f.call({ command: "ui-retirement-probe" }), /original unconsumed source barrier/);
          await assert.rejects(f.call({ command: "ui-stage-take" }), /one-use/);
          python.stdin.write("staged\n");
        } else if (line === "release") {
          let releaseRetirement, retiring = false, done = false;
          const held = new Promise(resolve => { releaseRetirement = resolve; });
          native.beforeRetirement = async () => { retiring = true; await held; };
          const released = f.call({ command: "ui-stage-release" }).then(() => { done = true; });
          await until(() => retiring, "native actual recovery retirement");
          assert.equal(done, false);
          await assert.rejects(f.call({ command: "control", operation: "list" }), /staging fences/);
          releaseRetirement(); await released; await native.tail; assert.ifError(native.failure);
          assert(await f.call({ command: "control", operation: "list" }));
          python.stdin.write("released\n");
        }
      }).catch(error => { failure = error; python.stdin.end(); });
    });
    const code = await new Promise(resolve => python.once("exit", resolve));
    await handling; assert.ifError(failure); assert.equal(code, 0, output + errors + f.errors); assert.match(output, /done/);
    const status = await f.call({ command: "control", operation: "runtime-plugin", arguments: { operation: "status" } });
    assert.equal(status.attachedPresentationHandoff, "disabled:full-presentation-handoff-unavailable");
  });

  test("private generation approval and durable publication uncertainty survive reconstructed selection without executing code", async t => {
    const { createHash } = require("node:crypto");
    const { ChatRuntimeGenerations } = require(path.join(dist, "chat/chat-runtime-generations"));
    const { HostWriterAdmission } = require(path.join(dist, "runtime/host-writer-admission"));
    const root = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, ".pkm-publication-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const admission = new HostWriterAdmission(root, () => root);
    const authorize = () => admission.assertCurrentRoot(root);
    const source = path.join(root, "reviewed-source"), executed = path.join(root, "unexpected-execution");
    fs.cpSync(path.join(dist, "chat-runtime-plugin"), source, { recursive: true });
    for (const folder of [source, path.join(source, "ui")]) fs.chmodSync(folder, 0o700);
    fs.appendFileSync(path.join(source, "controller.cjs"), `require("node:fs").writeFileSync(${JSON.stringify(executed)}, "not during staging");`);
    const hash = filename => createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
    const manifestPath = path.join(source, "manifest.json"), manifest = JSON.parse(fs.readFileSync(manifestPath));
    manifest.files["controller.cjs"] = hash(path.join(source, "controller.cjs"));
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const digest = hash(manifestPath);
    const store = new ChatRuntimeGenerations(root, root, authorize);
    const unreviewed = path.join(store.directory, digest);
    fs.cpSync(source, unreviewed, { recursive: true });
    for (const folder of [unreviewed, path.join(unreviewed, "ui")]) fs.chmodSync(folder, 0o700);
    assert.throws(() => store.resolve(digest), /not been separately staged and approved/);
    store.stage(source, digest);
    assert.equal(fs.existsSync(executed), false);
    assert.throws(() => store.publish(digest, 7, () => assert.fail("stale revision must not commit")), /revision changed/);
    assert.equal(store.publication.hasUncertainty(), false);
    assert.throws(() => store.publish(digest, 0, () => { throw Error("cutover completion was not verified"); }), /not verified/);
    assert.equal(store.publication.hasUncertainty(), true);
    const reconstructed = new ChatRuntimeGenerations(root, root, authorize);
    assert.throws(() => reconstructed.selection(), /publication is uncertain/);
    assert.throws(() => reconstructed.publish(digest, 1, () => assert.fail("unknown publication must not retry")), /uncertain/);
    assert.equal(fs.existsSync(executed), false);
    assert.equal(admission.status().state, "accepting");
  });
  test("published generation remains durably pending until one-use finalization and preserves unknown after pin or finalization failure", async t => {
    const { createHash } = require("node:crypto");
    const { ChatRuntimeGenerations } = require(path.join(dist, "chat/chat-runtime-generations"));
    for (const mode of ["finalize", "abandon", "mutated", "ack-failure", "probe-failure", "async-commit"]) {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, ".pkm-publication-finalize-")));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const source = path.join(root, "reviewed-source");
      fs.cpSync(path.join(dist, "chat-runtime-plugin"), source, { recursive: true });
      for (const folder of [source, path.join(source, "ui")]) fs.chmodSync(folder, 0o700);
      const digest = createHash("sha256").update(fs.readFileSync(path.join(source, "manifest.json"))).digest("hex");
      const store = new ChatRuntimeGenerations(root, root, () => {});
      store.stage(source, digest);
      let commits = 0;
      if (mode === "async-commit") {
        assert.throws(() => store.publishPending(digest, 0, () => { commits++; return Promise.resolve(); }), /must be synchronous/);
        assert.equal(commits, 1);
        assert.throws(() => new ChatRuntimeGenerations(root, root, () => {}).selection(), /publication is uncertain/);
        continue;
      }
      const pending = store.publishPending(digest, 0, () => { commits++; });
      assert.equal(pending.phase, "published-pending-finalization");
      assert.equal(commits, 1);
      assert.throws(() => store.selection(), /publication is uncertain/);
      assert.throws(() => new ChatRuntimeGenerations(root, root, () => {}).selection(), /publication is uncertain/);
      assert.throws(() => store.publish(digest, 1, () => assert.fail("Pending publication must not repeat.")), /uncertain/);
      const selectedPath = path.join(store.directory, "current.json"), published = fs.readFileSync(selectedPath, "utf8");
      assert.equal(JSON.parse(published).revision, 1);
      if (mode === "finalize") {
        pending.finalize();
        assert.equal(pending.phase, "finalized");
        assert.equal(store.selection().digest, digest);
        assert.throws(() => pending.finalize(), /one-use/);
        assert.throws(() => pending.fail(), /one-use/);
        store.publish(digest, 1, () => { commits++; });
        assert.equal(store.selection().revision, 2);
        assert.equal(commits, 2);
        continue;
      }
      if (mode === "abandon") pending.fail();
      else if (mode === "mutated") {
        fs.appendFileSync(path.join(store.directory, digest, "ui/api-chat.js"), "\n/* changed before finalization */");
        assert.throws(() => pending.finalize(), /changed|digest|hash/i);
      } else {
        const actual = store.publication.hasUncertainty.bind(store.publication);
        let armed = true;
        store.publication.hasUncertainty = () => {
          const uncertainty = actual();
          if (mode === "probe-failure" || armed && !uncertainty) { armed = false; throw Error("Controlled finalization acknowledgement failure"); }
          return uncertainty;
        };
        assert.throws(() => pending.finalize(), /acknowledgement failure/);
        store.publication.hasUncertainty = actual;
      }
      assert.equal(pending.phase, "unknown");
      assert.equal(fs.readFileSync(selectedPath, "utf8"), published, "A published controller selection must never silently roll back.");
      assert.equal(store.publication.hasUncertainty(), true);
      assert.throws(() => new ChatRuntimeGenerations(root, root, () => {}).selection(), /publication is uncertain/);
      assert.throws(() => pending.finalize(), /one-use/);
      assert.equal(commits, 1);
    }
  });
  test("account queue port admits real terminal events while dispatch is still settling", { timeout: 10_000 }, async t => {
    const Module = require("node:module");
    const { ApiChatStore } = require(path.join(dist, "chat/api-chat-store"));
    const { CanonicalAgentQueue } = require(path.join(dist, "chat/agent-control"));
    const { captureExecutionContext } = require(path.join(dist, "chat/execution-context"));
    const { HostWriterAdmission } = require(path.join(dist, "runtime/host-writer-admission"));
    const root = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, ".pkm-owner-port-")));
    const store = new ApiChatStore(path.join(root, ".pkm", "state"), "0123456789abcdef");
    const chat = store.create(), id = randomUUID();
    store.enqueueInput(chat, { id, text: "synthetic canonical task", mode: "task",
      executionContext: captureExecutionContext(randomUUID(), [], root, true, "ask") });
    const admission = new HostWriterAdmission(root, () => root);
    const filename = require.resolve(path.join(dist, "runtime/portable-chat-browser"));
    const original = Module._load;
    let observe, release, host, pending, dispatches = 0;
    const gate = new Promise(resolve => { release = resolve; });
    const controller = {
      isBusy: false,
      agentControl() {},
      setHostWriterObserver(callback) { observe = callback; },
      runHostWriter(work, cancellation) { return observe(work, cancellation); },
      createCanonicalQueueController(runtime) { return new CanonicalAgentQueue(store, runtime); },
      async drainManagedWriter() { await admission.drain(); }, dispose() {},
    };
    delete require.cache[filename];
    Module._load = function(name, ...args) {
      if (name === "../chat/portable-api-chat") return { createPortableApiChat: () => controller };
      if (name === "./shared-browser-host") return { SharedBrowserHost: class {
        async start() {} async close() {} async stop() {}
      } };
      return original.call(this, name, ...args);
    };
    let start;
    try { ({ startPortableChatBrowser: start } = require(filename)); }
    finally { Module._load = original; }
    t.after(async () => {
      release();
      try { if (pending) await pending; if (host) await host.close(); }
      finally { delete require.cache[filename]; fs.rmSync(root, { recursive: true, force: true }); }
    });
    host = await start({
      assets: root, workspacePaths: [root],
      context: queueFixtureContext(root), retrieval: async () => "", dialogs: {},
      authorization: { root, assertCurrent: () => admission.assertCurrentRoot(root) },
      isTrusted: () => true,
      observeWriter: (work, cancellation) => cancellation ? admission.observeCancellation(work) : admission.run("chat", work),
      report(error) { throw error; },
    });
    await host.canonicalQueue.attach({
      authorize() {}, authorizeEvent() { return true; }, requestInput() { return {}; },
      reconcile() { throw Error("unexpected reconciliation"); }, checkpoint() {},
      validateRestore() { throw Error("unexpected restore"); },
      async dispatch() { dispatches++; await gate; },
    });
    pending = host.canonicalQueue.advance(chat.id);
    assert.equal(dispatches, 1);
    assert.equal(admission.status().inFlight, 1);
    const projection = await host.canonicalQueue.projection(chat.id);
    const source = { agent: projection.active.agent, chatId: chat.id, taskId: id,
      attemptId: projection.active.attemptId, workerVersion: projection.active.workerVersion };
    await host.canonicalQueue.finish({
      schema: "pkm.chat.task-event/v1", eventId: randomUUID(), source, target: source,
      receiptId: "synthetic-terminal", outcome: "complete", createdAt: new Date().toISOString(), delivery: "pending",
    });
    assert.equal((await host.canonicalQueue.projection(chat.id)).active, undefined);
    assert.equal(store.load(chat.id, false).taskHistory.at(-1).status, "complete");
    await host.canonicalQueue.advance(chat.id);
    assert.equal(dispatches, 1, "a terminal event must not replay the still-settling dispatch");
    await assert.rejects(host.close(), /active or uncertain/);
    release(); await pending;
    assert.equal(admission.status().inFlight, 0);
    await host.close();
  });

  test("account queue port reuses its controller and rejects revoked, replaced and closed ownership", async t => {
    const Module = require("node:module");
    const filename = path.join(dist, "runtime/portable-chat-browser");
    const original = Module._load;
    let authorized = true, trusted = true, observe, deferred, unblock;
    let constructions = 0, operations = 0, guarded, releaseSurface;
    const controls = [];
    const surfaceReady = new Promise(resolve => { releaseSurface = resolve; });
    const controller = {
      isBusy:false,
      agentControl() {},
      setHostWriterObserver(callback) { observe = callback; },
      runHostWriter(work, cancellation) { return observe(work, cancellation); },
      createCanonicalQueueController(runtime) {
        constructions++; guarded = runtime;
        return {
          projection(id) { operations++; return { chatId:id }; },
          control(id, command) { controls.push([id, command]); return { changed:true }; },
          async advance() { await guarded.dispatch({}, {}); },
          isAdmissionDenied() { return false; },
          recoverOutbox() {}, apply() {}, reconcileAndApply() {}, finish() {},
        };
      },
      async drainManagedWriter() {}, dispose() {},
    };
    delete require.cache[require.resolve(filename)];
    Module._load = function(name, ...args) {
      if (name === "../chat/portable-api-chat") return { createPortableApiChat:() => controller };
      if (name === "./shared-browser-host") return { SharedBrowserHost:class {
        async start() {} async close() {} async stop() {}
      } };
      return original.call(this, name, ...args);
    };
    let start;
    try { ({ startPortableChatBrowser:start } = require(filename)); }
    finally { Module._load = original; }
    const storage = fs.mkdtempSync(path.join(__dirname, ".pkm-queue-binding-"));
    t.after(() => { delete require.cache[require.resolve(filename)]; fs.rmSync(storage, { recursive: true, force: true }); });
    const host = await start({
      assets:__dirname, workspacePaths:[__dirname],
      context: queueFixtureContext(storage), retrieval: async () => "", dialogs: {},
      createSurface: () => surfaceReady,
      authorization:{ root:__dirname, assertCurrent() { if (!authorized) throw Error("Custody revoked"); } },
      isTrusted:() => trusted,
      async observeWriter(work, cancellation) {
        assert.equal(cancellation, false);
        if (deferred) await new Promise(resolve => { unblock = resolve; });
        return work();
      }, report() {},
    });
    await assert.rejects(host.canonicalQueue.projection("chat"), /not attached/);
    await assert.rejects(host.canonicalQueue.control("chat", { operation:"pause", expectedRevision:0 }), /not attached/);
    let dispatches = 0;
    const runtime = {
      authorize() {}, authorizeEvent() { return true; }, requestInput() { return {}; },
      reconcile() { return {}; }, checkpoint() {}, validateRestore() {},
      async dispatch() { dispatches++; },
    };
    await host.canonicalQueue.attach(runtime);
    await host.canonicalQueue.attach(runtime);
    assert.equal(constructions, 1);
    await assert.rejects(host.canonicalQueue.attach({ ...runtime }), /replacement is not permitted/);
    assert.deepEqual(await host.canonicalQueue.projection("chat"), { chatId:"chat" });
    const command = { operation:"priority", expectedRevision:0, taskId:"task", expectedVersion:0, priority:1 };
    assert.deepEqual(await host.canonicalQueue.control("chat", command), { changed:true });
    assert.deepEqual(controls, [["chat", command]]);
    await host.canonicalQueue.advance("chat");
    assert.equal(dispatches, 1);
    deferred = true;
    const pending = host.canonicalQueue.control("chat", { operation:"pause", expectedRevision:0 });
    assert.equal(host.isBusy, true);
    await assert.rejects(host.close(), /active or uncertain/);
    authorized = false; unblock();
    await assert.rejects(pending, /Custody revoked/);
    assert.equal(operations, 1, "revocation while admission waits must reject before touching the queue");
    assert.equal(controls.length, 1, "revocation while admission waits must not apply a queued control");
    assert.throws(() => guarded.authorizeEvent({}), /Custody revoked/);
    assert.throws(() => guarded.dispatch({}, {}), /Custody revoked/);
    authorized = true; deferred = false; trusted = false;
    assert.throws(() => host.canonicalQueue.advance("chat"), /trust was revoked/);
    trusted = true;
    await host.stopBrowser();
    assert.deepEqual(await host.canonicalQueue.projection("chat"), { chatId:"chat" },
      "browser detach does not detach the account owner");
    const pendingSurface = host.createSurface("panel", {});
    assert.equal(host.runtimePluginStatus().pendingPresentations, 1);
    await assert.rejects(host.close(), /active or uncertain work/);
    await assert.rejects(host.control("runtime-plugin", { operation: "activate", digest: "0".repeat(64), revision: 0 }), /Detach all presentations/);
    releaseSurface({ html: "<html>owner presentation</html>", async dispatch() {}, dispose() {} });
    const surface = await pendingSurface;
    assert.equal(host.runtimePluginStatus().pendingPresentations, 0);
    await assert.rejects(host.control("runtime-plugin", { operation: "activate", digest: "0".repeat(64), revision: 0 }), /Detach all presentations/);
    surface.dispose();
    await host.close();
    assert.throws(() => host.canonicalQueue.projection("chat"), /closing/);
    assert.throws(() => host.canonicalQueue.control("chat", { operation:"resume", expectedRevision:0 }), /closing/);
  });

  test("account-owned canonical Node Chat survives all client detaches, reattaches to the same process, and reloads without replay", { timeout: 90_000 }, async t => {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(__dirname, ".test-portable-account-")));
    const root = path.join(base, "root");
    t.diagnostic(`Synthetic independent Host fixture: ${base}`);
    fs.mkdirSync(root, { mode: 0o700 });
    const oldDirectory = process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
    const oldExtension = process.env.PKM_SERVICE_TEST_EXTENSION_ROOT;
    process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(base, "backend");
    process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = path.resolve(__dirname, "..");
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const requests = [];
    const inference = http.createServer(async (request, response) => {
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const input = JSON.parse(raw);
      requests.push(input);
      await gate;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(`data: ${JSON.stringify({ id: "node-owned-completion", model: input.model,
        choices: [{ index: 0, delta: { role: "assistant", content: "NODE_ACCOUNT_DURABLE_REPLY" }, finish_reason: null }] })}\n\n`
        + `data: ${JSON.stringify({ id: "node-owned-completion", model: input.model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
    await new Promise(resolve => inference.listen(0, "127.0.0.1", resolve));
    let current, createdChatId, verified = false;
    const failures = [];
    const track = child => {
      child.on("error", error => failures.push(error.message));
      child.on("message", message => { if (message.report) failures.push(message.report); });
      current = child;
      return child;
    };
    const rpc = (child, request) => new Promise((resolve, reject) => {
      if (child.exitCode !== null) { reject(new Error(`Fixture Host already exited (${child.exitCode}).`)); return; }
      const id = randomUUID();
      let timer;
      const finish = (error, value) => {
        clearTimeout(timer);
        child.off("message", receive); child.off("exit", exited); child.off("error", failed);
        if (error) reject(error); else resolve(value);
      };
      const exited = code => finish(new Error(`Fixture Host exited before acknowledgement (${code}).`));
      const failed = error => finish(error);
      const receive = message => {
        if (message.id !== id) return;
        finish(message.error ? new Error(message.error) : undefined, message.value);
      };
      timer = setTimeout(() => finish(new Error("Fixture Host response timed out.")), 15_000);
      child.on("message", receive);
      child.once("exit", exited); child.once("error", failed);
      child.send({ ...request, id }, error => {
        if (error) finish(error);
      });
    });
    const attachment = (backend, record) => ({
      backendId: backend.id, backendPid: backend.pid, root: record.root,
      identity: record.identity, requestId: record.requestId, pid: record.pid,
    });
    const launch = async () => {
      const child = track(await account.launchAccountBackendChild({
        root, subsystem: "application-host", command: fs.realpathSync(process.execPath),
        args: [fs.realpathSync(__filename), "--portable-account-host", root, `http://127.0.0.1:${inference.address().port}/v1`],
        cwd: root, env: process.env, log: path.join(root, "host.log"),
      }));
      return { child, connection: await rpc(child, { command: "status" }) };
    };
    t.after(async () => {
      release();
      try {
        const backend = await account.inspectAccountBackend();
        const live = backend?.roots.find(record => record.root === root && record.state === "running");
        if (live) {
          if (!current?.connected || current.detached) track(await account.attachAccountApplicationHost(attachment(backend, live)));
          if (!verified && createdChatId && (await rpc(current, { command: "status" })).busy) {
            t.diagnostic("Cancelling only this fixture's synthetic request before cleanup.");
            await rpc(current, { command: "control", operation: "cancel", arguments: { chatId: createdChatId } });
          }
          await until(async () => !(await rpc(current, { command: "status" })).busy, "owned Host idle before cleanup");
          await rpc(current, { command: "close" });
        }
        await until(async () => {
          const backend = await account.inspectAccountBackend();
          return !backend || backend.roots.every(record => record.state === "stopped");
        }, "owned application process clean exit");
        await account.inspectAccountBackend(true);
        await until(() => !fs.existsSync(path.join(base, "backend/endpoint.json")), "account coordinator clean stop");
        if (verified) fs.rmSync(base, { recursive: true, force: true });
        else console.error(`Portable fixture evidence retained: ${base}`);
      } finally {
        await new Promise(resolve => inference.close(resolve));
        if (oldDirectory === undefined) delete process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
        else process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = oldDirectory;
        if (oldExtension === undefined) delete process.env.PKM_SERVICE_TEST_EXTENSION_ROOT;
        else process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = oldExtension;
      }
    });

    const first = await launch();
    const connection = first.connection;
    const signIn = await fetch(connection.origin + "/pkm/sign-in", { method: "POST",
      headers: { Origin: connection.origin, "Content-Type": "application/json" }, body: JSON.stringify({ token: connection.token }) });
    assert.equal(signIn.status, 200);
    const cookie = signIn.headers.get("set-cookie").split(";")[0];
    const response = await fetch(connection.origin + "/pkm/view/chat", { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /pkm-chat-loading/);
    assert.match(html, /api-chat\.js/);
    const view = /name="pkm-browser-client" content="([^"]+)"/.exec(html)[1];
    const csrf = /name="pkm-browser-csrf" content="([^"]+)"/.exec(html)[1];
    const created = await rpc(first.child, { command: "control", operation: "create", arguments: { title: "Independent Node table task" } });
    createdChatId = created.chatId;
    const headers = { Cookie: cookie, Origin: connection.origin, "X-PKM-CSRF": csrf, "Content-Type": "application/json" };
    const configure = message => fetch(`${connection.origin}/pkm/client/${view}/message`, { method: "POST", headers,
      body: JSON.stringify(message) });
    assert.equal((await configure({ type: "permissionMode", value: "read-only" })).status, 202);
    await until(async () => (await rpc(first.child, { command: "control", operation: "get",
      arguments: { chatId: created.chatId } })).permissionMode === "read-only", "explicit read-only permission selection");
    assert.equal((await configure({ type: "history", value: false })).status, 202);
    const accepted = await fetch(`${connection.origin}/pkm/client/${view}/message`, { method: "POST", headers,
      body: JSON.stringify({ type: "send", chatId: created.chatId, text: "Make a table using our prior design.", submissionId: randomUUID() }) });
    assert.equal(accepted.status, 202);
    await until(() => requests.length === 1, "actual Node-owned first inference");
    assert.match(JSON.stringify(requests[0].messages), /NODE_PRIOR_SOLUTION_SENTINEL/, "proactive prior knowledge precedes actual HTTP inference");
    await assert.rejects(rpc(first.child, { command: "close" }), /active or uncertain work/);
    assert.equal((await fetch(`${connection.origin}/pkm/client/${view}/close`, { method: "POST", headers })).status, 200);
    first.child.disconnect(); first.child.unref();
    const backend = await account.inspectAccountBackend();
    const record = backend.roots.find(record => record.root === root);
    const reviewed = attachment(backend, record);
    await assert.rejects(account.attachAccountApplicationHost({ ...reviewed, requestId: randomUUID() }), /same live owned launch/);
    await assert.rejects(account.attachAccountApplicationHost({ ...reviewed, pid: record.pid + 1 }), /same live owned launch/);
    const attached = track(await account.attachAccountApplicationHost(reviewed));
    assert.equal(attached.pid, first.child.pid);
    assert.equal(attached.backendPid, first.child.backendPid);
    assert.equal((await rpc(attached, { command: "status" })).origin, connection.origin);
    assert.equal(requests.length, 1, "reattachment starts neither a new service nor another inference");
    release();
    await until(async () => {
      const result = await rpc(attached, { command: "control", operation: "get", arguments: { chatId: created.chatId } });
      return result.reply?.status === "complete" && result.reply.content === "NODE_ACCOUNT_DURABLE_REPLY";
    }, "accepted work completes without any browser or launch client");
    await until(async () => !(await rpc(attached, { command: "status" })).busy, "canonical background work settled");
    await rpc(attached, { command: "close" });
    await until(async () => (await account.inspectAccountBackend()).roots.every(record => record.state === "stopped"), "first independent process exit");
    const fresh = await launch();
    assert.notEqual(fresh.child.pid, first.child.pid);
    const persisted = await rpc(fresh.child, { command: "control", operation: "get", arguments: { chatId: created.chatId } });
    assert.equal(persisted.reply.content, "NODE_ACCOUNT_DURABLE_REPLY");
    assert.equal(requests.length, 1, "fresh-process reload never replays inference");
    await rpc(fresh.child, { command: "queue-attach" });
    const beforeQueue = await rpc(fresh.child, { command: "queue-projection", chatId: created.chatId });
    const staged = path.join(base, "independent-queue-v2");
    fs.cpSync(path.join(dist, "chat-runtime-plugin"), staged, { recursive: true });
    for (const folder of [staged, path.join(staged, "ui")]) fs.chmodSync(folder, 0o700);
    fs.appendFileSync(path.join(staged, "controller.cjs"), `
      const queueCreate = module.exports.create;
      module.exports = { ...module.exports, create: ports => {
        const controller = queueCreate(ports), control = controller.agentControl.bind(controller);
        controller.agentControl = (op, args) => control(op, op === "create"
          ? { ...args, title: args.title + " [queue-bound V2]" } : args);
        return controller;
      } };
    `);
    const { createHash } = require("node:crypto");
    const hash = filename => createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
    const manifestPath = path.join(staged, "manifest.json"), manifest = JSON.parse(fs.readFileSync(manifestPath));
    manifest.version = "2.5.1"; manifest.files["controller.cjs"] = hash(path.join(staged, "controller.cjs"));
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const generation = hash(manifestPath);
    const runtimeControl = arguments => rpc(fresh.child, { command: "control", operation: "runtime-plugin", arguments });
    await runtimeControl({ operation: "stage", directory: staged, digest: generation });
    await delay(500);
    const selected = await runtimeControl({ operation: "activate", digest: generation, revision: 0 });
    assert.equal(selected.pid, fresh.child.pid);
    await rpc(fresh.child, { command: "queue-attach" });
    assert.equal((await rpc(fresh.child, { command: "status" })).queuePortStable, true);
    assert.deepEqual(await rpc(fresh.child, { command: "queue-projection", chatId: created.chatId }), beforeQueue,
      "The same canonical owner port rebinds to V2's real store without losing queue history.");
    const v2Chat = await rpc(fresh.child, { command: "control", operation: "create", arguments: { title: "Persisted queue pilot" } });
    assert.equal((await rpc(fresh.child, { command: "control", operation: "get", arguments: { chatId: v2Chat.chatId } })).title,
      "Persisted queue pilot [queue-bound V2]");
    assert.equal(requests.length, 1, "Controller and canonical queue cutover must not replay inference.");
    for (let attempt = 0; attempt < 2; attempt++) {
      const surfaceId = randomUUID();
      const native = await rpc(fresh.child, { command: "native-attach", surfaceId });
      assert(!native.html.includes("pkm-reviewed-native:"));
      await assert.rejects(runtimeControl({ operation: "activate", digest: generation, revision: 1 }), /Detach all presentations/);
      await rpc(fresh.child, { command: "native-detach", surfaceId });
      assert.equal((await rpc(fresh.child, { command: "status" })).queuePortStable, true);
      assert.deepEqual(await rpc(fresh.child, { command: "queue-projection", chatId: created.chatId }), beforeQueue);
      assert.equal((await runtimeControl({ operation: "status" })).digest, generation);
    }
    assert.deepEqual(failures, []);
    verified = true;
  });
}
