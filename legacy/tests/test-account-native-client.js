"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const Module = require("node:module");
const { randomUUID, createHash } = require("node:crypto");
const ts = require("typescript");
const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
function source(name, overrides = {}) {
  const filename = path.resolve(__dirname, "../src/runtime", `${name}.ts`), loaded = { exports: {} };
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  });
  const realRequire = Module.createRequire(path.join(dist, "runtime", `${name}.js`));
  vm.runInThisContext(Module.wrap(outputText.replace(/^#![^\r\n]*/, "")), { filename })(loaded.exports,
    name => Object.hasOwn(overrides, name) ? overrides[name]
      : name === "./account-native-mcp" || name === "./account-native-navigation" ? source(name.slice(2), overrides)
      : realRequire(name), loaded, filename, path.join(dist, "runtime"));
  return loaded.exports;
}
const { createAccountNativeSurfaces } = source("account-native-surfaces");
const treePlatform = {
  EventEmitter: class {
    listeners = new Set();
    event = listener => { this.listeners.add(listener); return { dispose: () => this.listeners.delete(listener) }; };
    fire(value) { for (const listener of this.listeners) listener(value); }
    dispose() { this.listeners.clear(); }
  },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  ThemeIcon: class { constructor(id) { this.id = id; } },
};
test("account native MCP publishes only owner-issued stable definitions and preserves manual ownership, review and Root fencing", async () => {
  const root = "/reviewed/account-root", commands = new Map();
  let provider, registration, fenced = false, changeListener, mutateDuringRead = false;
  let launch = { enabled: true, command: "/reviewed/node",
    args: ["/private/pkm-mcp.cjs", "--root", root, "--read-only"], env: { ELECTRON_RUN_AS_NODE: "1" },
    version: "pkm.stable-entry/v1" };
  const executed = [], disposable = () => ({ dispose() {} });
  const native = { EventEmitter: treePlatform.EventEmitter,
    McpStdioServerDefinition: class { constructor(label, command, args, env, version) {
      Object.assign(this, { label, command, args, env, version });
    } },
    lm: { registerMcpServerDefinitionProvider(id, value) {
      assert.equal(id, "personalKnowledge.pkm"); provider = value; return disposable();
    } },
    commands: { registerCommand(id, callback) { commands.set(id, callback); return disposable(); },
      async executeCommand(...args) { executed.push(args); } },
    workspace: { onDidChangeConfiguration(listener) { changeListener = listener; return disposable(); } },
  };
  const { registerAccountNativeMcp } = source("account-native-mcp", { vscode: native,
    "../mcp/mcp-account-binding": { readAccountMcpBinding: () => registration } });
  registerAccountNativeMcp({ subscriptions: [] }, { root,
    assertCurrent() { if (fenced) throw new Error("reviewed client fenced"); },
    async definition() { if (mutateDuringRead) registration = { knowledgeRoot: root, registrationOwner: "manual-user" }; return launch; } });
  for (const access of ["--read-only", "--writable"]) {
    launch = { ...launch, args: [launch.args[0], "--root", root, access] };
    const [definition] = await provider.provideMcpServerDefinitions();
    assert.equal(definition.command, "/reviewed/node");
    assert.deepEqual(definition.args, launch.args);
    assert.equal((await provider.resolveMcpServerDefinition({ command: "untrusted-input" })).command, "/reviewed/node");
  }
  let changes = 0;
  provider.onDidChangeMcpServerDefinitions(() => { changes++; });
  changeListener({ affectsConfiguration: () => true });
  await commands.get("personalKnowledge.startPkmMcp")();
  assert.equal(changes, 2);
  assert.deepEqual(executed, [["workbench.mcp.startServer", "uone.personal-knowledge/pkm", { waitForLiveTools: true }]]);
  launch = { enabled: false, reason: "disabled" };
  assert.deepEqual(await provider.provideMcpServerDefinitions(), []);
  await assert.rejects(provider.resolveMcpServerDefinition(), /disabled or requires explicit review/);
  registration = { knowledgeRoot: root, registrationOwner: "manual-user" };
  assert.deepEqual(await provider.provideMcpServerDefinitions(), []);
  await assert.rejects(provider.resolveMcpServerDefinition(), /manual registration/);
  registration = { knowledgeRoot: "/different-root", registrationOwner: "native-provider" };
  await assert.rejects(provider.provideMcpServerDefinitions(), /another reviewed account Root/);
  registration = undefined; mutateDuringRead = true;
  await assert.rejects(provider.provideMcpServerDefinitions(), /ownership changed/);
  registration = undefined; mutateDuringRead = false; fenced = true;
  await assert.rejects(provider.provideMcpServerDefinitions(), /reviewed client fenced/);
});
test("account navigation projects nested and empty folders, all inventory pages and owner errors without filesystem fallback", async () => {
  const { createAccountNativeNavigation } = source("account-native-navigation");
  const offsets = [], rows = Array.from({ length: 1001 }, (_, index) =>
    ({ slug: `note-${index}`, title: `Title ${index}`, category: index ? "research/nested" : "" }));
  const navigation = createAccountNativeNavigation(async (command, operation, args) => {
    assert.equal(command, "knowledge");
    if (operation === "folder-list") return { folders: ["empty", "research/nested"] };
    assert.equal(operation, "note-list");
    offsets.push(args.offset);
    return { items: rows.slice(args.offset, args.offset + args.limit),
      nextOffset: args.offset === 0 ? 1000 : null };
  }, key => key);
  const notes = (await navigation.children((await navigation.children())[0])).find(node => node.tab === "notes");
  const folders = await navigation.children(notes);
  assert.deepEqual(offsets, [0, 1000]);
  assert.deepEqual(folders.map(node => [node.label, node.description]),
    [["empty", "0"], ["research", "1000"], ["(uncategorized)", "1"]]);
  assert.deepEqual(await navigation.children(folders[0]), []);
  const nested = (await navigation.children(folders[1]))[0];
  assert.equal(nested.category, "research/nested");
  assert.equal((await navigation.children(nested)).length, 1000);
  assert.equal((await navigation.children(folders[2]))[0].key, "note-0");
  const invalid = createAccountNativeNavigation(async () => ({ items: [], nextOffset: 0 }), key => key);
  await assert.rejects(invalid.children(notes), /invalid content inventory/);
  const fenced = createAccountNativeNavigation(async () => { throw new Error("owner is not accepting"); }, key => key);
  await assert.rejects(fenced.children(notes), /owner is not accepting/);
});
function fixture(t, beforeRemove) {
  const directory = fs.mkdtempSync(path.join(__dirname, ".pkm-native-client-"));
  t.after(() => { try { beforeRemove?.(); } finally { fs.rmSync(directory, { recursive: true, force: true }); } });
  const assets = path.join(directory, "assets");
  fs.mkdirSync(assets, { mode: 0o700 });
  fs.writeFileSync(path.join(assets, "test asset.js"), "native fixture");
  return { directory, assets };
}
const attach = (assets, id = randomUUID()) => ({ id, surface: "chat", cspSource: "'self' https://*.vscode-cdn.net",
  resources: [{ root: assets, uri: "https://file.vscode-resource.vscode-cdn.net/assets" }] });

test("reviewed original Chat DOM has explicit presentation-only boot, pure rendering and finite failure without granting business ports", { timeout: 45000 }, t => {
  let frames;
  const { directory } = fixture(t, () => frames?.forEach(frame => frame.close())), assets = fs.realpathSync(path.join(dist, "webview"));
  const { verifyChatRuntimePlugin } = require(path.join(dist, "chat/chat-runtime-plugin-loader"));
  const { renderChatPage } = require(path.join(dist, "host/chat-renderer"));
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const verified = verifyChatRuntimePlugin(fs.realpathSync(path.join(dist, "chat-runtime-plugin")));
  assert.equal(verified.identity.presentationOnlySupported, true);
  const uiRoot = verified.identity.uiRoot;
  const render = presentationOnly => renderChatPage({ assets, pluginUi: uiRoot, presentationOnly,
    restoreNavigation: true, template: verified.bytes.get("ui/api-chat.html"), cspSource: "https://frame.vscode-cdn.net",
    resource: filename => `https://frame.vscode-cdn.net/${filename.startsWith(uiRoot + path.sep) ? "ui" : "host"}/${path.basename(filename)}` })
    .replace("<head>", `<head><meta name="pkm-presentation-applications" content="${Buffer.from(JSON.stringify(verified.identity.presentationApplications)).toString("base64")}">`);
  assert.throws(() => renderChatPage({ assets, pluginUi: uiRoot, presentationOnly: true,
    template: Buffer.from(verified.bytes.get("ui/api-chat.html").toString().replace(/<meta name="pkm-presentation-only-producer"[^>]*>/, "")),
    cspSource: "'none'", resource: name => name }), /does not declare presentation-only/);
  const summary = { id: "render-only", groupId: "ungroup", title: "Original library row", updatedAt: new Date().toISOString() };
  const state = content => ({ type: "state", busy: false, chats: [summary],
    library: { chats: [summary], groups: [{ id: "ungroup", name: "Ungrouped" }] },
    history: { start: 0, total: 1 }, tools: [], toolGroups: [],
    chat: { id: summary.id, title: summary.title, context: [], includeHistory: true, lastResultId: "unread-result",
      permissionMode: "allow-all", permissionGrants: [],
      messages: [{ id: "reply", role: "assistant", content, createdAt: new Date().toISOString() }] },
    settings: { provider: "vscode", contextWindow: 8192, maxOutputTokens: 1024, activityCreditLimitDefault: 200,
      selectedProfile: { id: "fixture", label: "Fixture", status: "active", contextWindow: 8192, maxOutputTokens: 1024 } } });
  const journal = new PluginLifecycleJournal(fs.realpathSync(directory));
  const gate = new PluginLifecycleGate(() => true, journal);
  frames = ["presentation", "live"].map(owner => new PresentationFrame({ owner, generation: verified.identity.digest, revision: 1 },
    { assertCurrent: verified.assertCurrent, enroll: kind => gate.admit(kind),
      applicationKinds: verified.identity.presentationApplications, hasOutstandingReceipts: () => journal.hasUncertainty() }));
  frames.forEach(frame => frame.receipt({ ...frame.identity, operation: "hello" }));
  const canonical = state("Genuine original plain text");
  const publications = [
    frames[0].fullState(canonical, { id: "canonical-source", revision: 1 }),
    frames[0].fullState(state("Current canonical plain text"), { id: "canonical-source", revision: 2 }),
    frames[0].fullState(state("Uncertain render must not apply"), { id: "canonical-source", revision: 3 }),
    frames[1].fullState(canonical, { id: "canonical-source", revision: 1 }),
  ];
  const work = path.join(directory, "chromium"); fs.mkdirSync(work, { mode: 0o700 });
  const evidence = JSON.parse(require("node:child_process").execFileSync("python", ["-c", `
import hashlib, json, sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
data = json.load(sys.stdin)
with sync_playwright() as p:
    context = p.chromium.launch_persistent_context(str(Path(data["work"]) / "profile"), headless=True)
    try:
        pages, scripts = [], {}
        def asset(route):
            bits = urlparse(route.request.url).path.split("/")
            root = Path(data["ui"] if bits[1] == "ui" else data["assets"]).resolve()
            file = (root / bits[-1]).resolve()
            if not file.is_relative_to(root) or not file.is_file(): route.abort(); return
            body = file.read_bytes()
            scripts[file.name] = hashlib.sha256(body).hexdigest()
            kind = "text/css" if file.suffix == ".css" else "application/javascript" if file.suffix == ".js" else "font/ttf"
            route.fulfill(body=body, content_type=kind)
        context.route("https://frame.vscode-cdn.net/ui/**", asset)
        context.route("https://frame.vscode-cdn.net/host/**", asset)
        def page_for(mode, html_mode=None):
            page = context.new_page()
            page.on("pageerror", lambda error: None)
            page.route("https://frame.vscode-cdn.net/document", lambda route: route.fulfill(body=data["readonly" if (mode if html_mode is None else html_mode) else "live"], content_type="text/html"))
            page.add_init_script("""(() => {
              const mode = MODE;
              window.evidence = { posts:[], writes:[], violations:[], receipts:[], errors:[], initialized:0, negotiated:0 };
              const e = window.evidence;
              const forbidden = action => { e.violations.push(action); throw Error("Forbidden owner port: "+action); };
              window.PkmWebviewApi = {
                getState:()=> mode ? forbidden("getState") : ({screen:"chat",selectedChatId:"render-only"}),
                setState:value=> mode ? forbidden("setState") : e.writes.push(JSON.parse(JSON.stringify(value))),
                postMessage:value=> mode ? forbidden("postMessage") : e.posts.push(value),
                negotiatePresentation:()=>{e.negotiated++},
                presentationApplication:(publication,supported)=>{
                  if (publication.finished) throw Error("Duplicate finite application");
                  publication.finished=true;
                  e.receipts.push({sequence:publication.sequence,hash:publication.hash,supported});
                },
                ...(mode ? {presentationOnly:{
                  protocol:"pkm.presentation.render-only/v1",
                  initialState:{screen:"chat",selectedChatId:"render-only"},
                  initialize:()=>{e.initialized++},
                  reportError:message=>e.errors.push(message)
                }} : {})
              };
              window.observerJobs=[]; window.holdLayout=mode;
              const NativeObserver=window.ResizeObserver;
              window.ResizeObserver=class extends NativeObserver {
                constructor(callback) { super((entries,observer)=>{
                  const run=()=>callback(entries,observer);
                  if(window.holdLayout) window.observerJobs.push(run); else run();
                }); }
              };
              window.releaseLayout=()=>{
                window.holdLayout=false;
                for(const run of window.observerJobs.splice(0)) run();
              };
              window.deliver=publication=>{
                const event=new MessageEvent("message",{data:publication.message});
                Object.defineProperty(event,"pkmPublication",{value:{
                  sequence:publication.sequence,hash:publication.hash,kind:publication.message.type,identity:window
                }});
                window.dispatchEvent(event);
              };
            })();""".replace("MODE", "true" if mode else "false"))
            page.goto("https://frame.vscode-cdn.net/document")
            page.wait_for_load_state("networkidle")
            pages.append(page)
            return page
        page = page_for(True)
        assert page.evaluate("evidence.initialized===1 && evidence.negotiated===1")
        assert page.evaluate("typeof PkmChatLibrary==='function' && typeof document.getElementById('list-new').onclick==='function' && typeof document.getElementById('back').onclick==='function' && typeof PkmCandidateReadonly==='undefined'")
        page.evaluate("value=>deliver(value)", data["publications"][0])
        page.wait_for_function("()=>document.querySelector('#messages article[data-message-id=reply] .content')?.textContent.includes('Genuine original plain text') && observerJobs.length>0")
        assert page.evaluate("evidence.receipts.length===0 && PkmHostHealth.unavailable"), "real held layout must block application and readiness"
        page.evaluate("releaseLayout()")
        page.wait_for_function("()=>evidence.receipts.length===1 && !PkmHostHealth.unavailable")
        assert page.evaluate("evidence.receipts[0].supported && !evidence.errors.length && !evidence.violations.length")
        assert page.locator("#chat-list .chat-list-open").count() == 1, "actual library rendered its real row"
        assert page.locator("#pkm-host-warning").inner_text().startswith("Read-only presentation.")
        assert page.evaluate("document.getElementById('prompt').readOnly && document.getElementById('send').disabled && !document.querySelector('dialog[open]')")
        refusals = page.evaluate("""() => {
          const attempts=[
            ()=>PkmWebviewApi.postMessage({type:"send",text:"forbidden"}),
            ()=>PkmWebviewApi.setState({drafts:{}}),
            ()=>PkmWebviewApi.request("message"),
            ()=>PkmWebviewApi.navigate("https://example.invalid"),
            ()=>PkmWebviewApi.reload(),
            ()=>document.getElementById("list-new").onclick(),
            ()=>document.getElementById("back").onclick(),
            ()=>document.getElementById("list-task-overview").onclick({currentTarget:document.getElementById("list-task-overview")}),
            ()=>document.getElementById("composer").onsubmit({preventDefault(){}})
          ];
          return attempts.map(attempt=>{
            try { attempt(); return "unexpected-success"; }
            catch(error) { return error.code+":"+error.capability; }
          });
        }""")
        assert all(value.startswith("PKM_PRESENTATION_ONLY:") for value in refusals), refusals
        page.evaluate("""() => {
          const prompt=document.getElementById("prompt");
          prompt.value="ephemeral local draft"; prompt.focus(); prompt.setSelectionRange(2,8,"backward");
          prompt.dispatchEvent(new Event("input"));
          const panel=document.getElementById("messages"); panel.scrollTop=0;
          panel.dispatchEvent(new Event("scroll")); document.dispatchEvent(new Event("visibilitychange"));
        }""")
        caret_before = page.locator("#prompt").evaluate("(e)=>[e.value,e.selectionStart,e.selectionEnd,e.selectionDirection]")
        geometry_before = page.locator("#messages article[data-message-id=reply]").evaluate("(e)=>e.getBoundingClientRect().top-e.parentElement.getBoundingClientRect().top")
        page.evaluate("value=>deliver(value)", data["publications"][1])
        page.wait_for_function("()=>evidence.receipts.length===2")
        assert page.evaluate("evidence.receipts[1].supported && !evidence.violations.length && !evidence.posts.length && !evidence.writes.length")
        caret_after = page.locator("#prompt").evaluate("(e)=>[e.value,e.selectionStart,e.selectionEnd,e.selectionDirection]")
        assert caret_before == caret_after == ["ephemeral local draft",2,8,"backward"]
        geometry_after = page.locator("#messages article[data-message-id=reply]").evaluate("(e)=>e.getBoundingClientRect().top-e.parentElement.getBoundingClientRect().top")
        assert abs(geometry_before-geometry_after)<=1
        assert page.evaluate("document.activeElement===document.getElementById('prompt') && document.getElementById('send').disabled && !document.querySelector('dialog[open]')")
        page.evaluate("()=>{window.holdLayout=true}")
        page.evaluate("value=>deliver(value)", data["publications"][2])
        page.wait_for_function("()=>observerJobs.length>0")
        assert page.evaluate("evidence.receipts.length===2")
        page.evaluate("()=>{setTimeout(()=>{throw Error('unexpected presentation fixture')},0)}")
        page.wait_for_function("()=>evidence.errors.some(value=>value.includes('unexpected presentation fixture'))")
        page.evaluate("releaseLayout()")
        page.wait_for_function("()=>evidence.receipts.length===3")
        assert page.evaluate("!evidence.receipts[2].supported && PkmHostHealth.unavailable && !evidence.violations.length")
        readonly_evidence = page.evaluate("evidence")
        live = page_for(False)
        live.evaluate("value=>deliver(value)", data["publications"][3])
        live.wait_for_function("()=>evidence.receipts.length===1 && !PkmHostHealth.unavailable")
        live.evaluate("()=>{const p=document.getElementById('messages');p.scrollTop=p.scrollHeight;p.dispatchEvent(new Event('scroll'))}")
        live.locator("#prompt").fill("normal send preserved")
        live.locator("#send").click()
        live.wait_for_function("()=>evidence.posts.some(value=>value.type==='send')")
        live_evidence = live.evaluate("evidence")
        assert live_evidence["receipts"][0]["supported"]
        assert {"hostHealth","ready","chatVisibility","read","chatListRender","send"}.issubset({value.get("type") for value in live_evidence["posts"]})
        assert len(live_evidence["writes"])>0 and any(value.get("drafts",{}).get("render-only")=="normal send preserved" for value in live_evidence["writes"])
        for owner_mode, html_mode in [(False,True),(True,False)]:
            refused = page_for(owner_mode, html_mode)
            assert refused.evaluate("evidence.initialized===0 && evidence.negotiated===0 && !evidence.posts.length && !evidence.writes.length && !evidence.receipts.length"), "owner port and reviewed mode must both agree; never fall back to live boot"
        print(json.dumps({"readonly":readonly_evidence,"live":live_evidence,"scripts":scripts,"refusals":refusals,
                         "caret":caret_after,"anchorDelta":abs(geometry_before-geometry_after)}))
    finally:
        context.close()
`], { input: JSON.stringify({ readonly: render(true), live: render(false), publications, assets, ui: uiRoot, work }),
    env: { ...process.env, TMPDIR: work, TEMP: work, TMP: work }, encoding: "utf8", timeout: 40000 }));
  for (const [index, results] of [evidence.readonly.receipts, evidence.live.receipts].entries())
    for (const receipt of results) frames[index].receipt({ ...frames[index].identity,
      operation: receipt.supported ? "applied" : "unsupported", sequence: receipt.sequence, hash: receipt.hash });
  for (const name of ["api-chat.js", "api-chat-library.js", "api-chat.css"])
    assert.equal(evidence.scripts[name], createHash("sha256").update(verified.bytes.get(`ui/${name}`)).digest("hex"));
  assert.deepEqual(evidence.readonly.receipts.map(value => value.supported), [true, true, false]);
  assert.equal(evidence.refusals.length, 9);
  assert.equal(canonical.chat.messages[0].content, "Genuine original plain text");
  assert.equal(journal.hasUncertainty(), true, "unsupported actual render is not reconciled by successful previous applications");
  verified.assertCurrent();
});

test("native surfaces use the canonical factory and client-bound responses without transferring business ownership", async t => {
  const { assets } = fixture(t), events = [], clientId = randomUUID(), otherClient = randomUUID();
  let binding, received, disposed = 0;
  const manager = createAccountNativeSurfaces({ assertCurrent() {}, assertResource() {}, resourceRoots: [assets],
    send: event => events.push(event), async createClient(surface, value) {
      assert.equal(surface, "chat"); binding = value;
      return { html: "<html>canonical</html>", async dispatch(message) { received = message; }, dispose() { disposed++; } };
    } });
  t.after(() => manager.dispose());
  const args = attach(assets);
  assert.deepEqual(await manager.control(clientId, "attach", args), { html: "<html>canonical</html>" });
  assert.equal(binding.cspSource, args.cspSource);
  assert.match(binding.resource(path.join(assets, "test asset.js"), [assets]), /test%20asset\.js$/);
  await manager.control(clientId, "dispatch", { id: args.id, message: { type: "ready" } });
  assert.deepEqual(received, { type: "ready" });
  binding.postMessage({ type: "state", data: "canonical" });
  assert.equal(events.at(-1).clientId, clientId);
  const decision = binding.request("message", { title: "Review", items: ["Accept", "Cancel"] });
  const prompt = events.at(-1).payload;
  await assert.rejects(manager.control(otherClient, "reply", { id: args.id, requestId: prompt.requestId, value: 0 }), /not attached/);
  await manager.control(clientId, "reply", { id: args.id, requestId: prompt.requestId, value: 1 });
  assert.equal(await decision, 1);
  await assert.rejects(manager.control(clientId, "reply", { id: args.id, requestId: prompt.requestId, value: 0 }), /stale/);
  manager.detach(otherClient);
  assert.equal(disposed, 0);
  const pending = assert.rejects(binding.request("input", { title: "Credential" }), /disconnected/);
  manager.detach(clientId);
  await pending;
  assert.equal(disposed, 1);
  assert.equal(binding.postMessage({ type: "late" }), false);
});

test("verified native attachment rejects a generation change during rendering and never widens the script policy", async t => {
  const { assets } = fixture(t), clientId = randomUUID();
  const files = new Map(["api-chat.html", "api-chat.js", "api-chat.css", "api-chat-library.js"].map(name =>
    [path.join(assets, name), Buffer.from(name.endsWith(".css") ? "body{color:red}" : "/* verified owner bytes */")]));
  let generation = 0, release, disposed = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const resources = { files, assertCurrent() { if (generation !== 0) throw Error("Verified generation changed during rendering."); } };
  const create = async (_surface, binding) => {
    const css = binding.resource(path.join(assets, "api-chat.css"), [assets]);
    const main = binding.resource(path.join(assets, "api-chat.js"), [assets]);
    const library = binding.resource(path.join(assets, "api-chat-library.js"), [assets]);
    await gate;
    return { html: `<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-proof';">
      <link href="${css}"><script nonce="proof" src="${library}"></script><script nonce="proof" src="${main}"></script></head></html>`,
      async dispatch() {}, dispose() { disposed++; } };
  };
  const manager = createAccountNativeSurfaces({ assertCurrent() {}, assertResource() {}, resourceRoots: [assets],
    verifiedResources: () => resources, createClient: create, send() {} });
  t.after(() => manager.dispose());
  const args = attach(assets);
  const pending = manager.control(clientId, "attach", args);
  generation = 1; release();
  await assert.rejects(pending, /generation changed during rendering/);
  assert.equal(disposed, 1);
  await assert.rejects(manager.control(clientId, "dispatch", { id: args.id, message: { type: "ready" } }), /not attached/);
  generation = 0;
  const unsafe = createAccountNativeSurfaces({ assertCurrent() {}, assertResource() {}, resourceRoots: [assets],
    verifiedResources: () => resources, send() {}, async createClient(...args) {
      const backend = await create(...args);
      return { ...backend, html: backend.html.replace("script-src 'nonce-proof'", "script-src 'nonce-proof' 'unsafe-eval'") };
    } });
  t.after(() => unsafe.dispose());
  await assert.rejects(unsafe.control(clientId, "attach", attach(assets)), /nonce-only script policy/);
  files.set(path.join(assets, "api-chat.css"), Buffer.from('@import "unreviewed.css";'));
  await assert.rejects(manager.control(clientId, "attach", attach(assets)), /stylesheet URL\/import dependencies/);
  files.set(path.join(assets, "unreviewed.js"), Buffer.from("unreviewed caller bytes"));
  await assert.rejects(manager.control(clientId, "attach", attach(assets)), /exactly the four approved generation assets/);
});

test("reviewed native frame UI applies version-bound finite rendering but never applies errors, superseded work or unsupported scrolling", { timeout: 45000 }, async t => {
  let manager;
  const { directory } = fixture(t, () => manager?.dispose()), { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const { verifyChatRuntimePlugin } = require(path.join(dist, "chat/chat-runtime-plugin-loader"));
  const { renderChatPage } = require(path.join(dist, "host/chat-renderer"));
  const verified = verifyChatRuntimePlugin(fs.realpathSync(path.join(dist, "chat-runtime-plugin")));
  const uiRoot = verified.identity.uiRoot, assets = fs.realpathSync(path.join(dist, "webview"));
  const files = new Map(["api-chat.html", "api-chat.js", "api-chat.css", "api-chat-library.js"]
    .map(name => [path.join(uiRoot, name), Buffer.from(verified.bytes.get("ui/" + name))]));
  const journal = new PluginLifecycleJournal(fs.realpathSync(directory)), lifecycle = new PluginLifecycleGate(() => true, journal);
  const events = [], clientId = randomUUID();
  let binding;
  manager = createAccountNativeSurfaces({ assertCurrent() {}, assertResource: filename => {
    if (filename.startsWith(uiRoot + path.sep)) verified.assertCurrent();
  }, resourceRoots: [uiRoot, assets], send: event => events.push(event),
    verifiedResources: () => ({ files, assertCurrent: verified.assertCurrent }),
    createFrameSession: () => new PresentationFrame({ owner: "reviewed-native-owner", generation: verified.identity.digest, revision: 3 },
      { assertCurrent: verified.assertCurrent, enroll: kind => lifecycle.admit(kind),
        applicationKinds: verified.identity.presentationApplications,
        stateReplacement: verified.identity.stateReplacementSupported,
        textCoverage: verified.identity.textCoverageSupported,
        terminalText: verified.identity.terminalTextSupported,
        hasOutstandingReceipts: () => journal.hasUncertainty() }),
    async createClient(_surface, value) {
      binding = value;
      return { html: renderChatPage({ assets, pluginUi: uiRoot, restoreNavigation: true,
        template: value.readResource(path.join(uiRoot, "api-chat.html")), cspSource: value.cspSource,
        resource: filename => value.resource(filename, [uiRoot, assets]) }),
        async dispatch() {}, dispose() {} };
    } });
  const id = randomUUID(), result = await manager.control(clientId, "attach", { id, surface: "chat",
    frameProtocol: "pkm.presentation.receipts/v1", cspSource: "'self' https://*.vscode-cdn.net",
    resources: [{ root: assets, uri: "https://frame.vscode-cdn.net/host" }, { root: uiRoot, uri: "https://frame.vscode-cdn.net/ui" }] });
  await manager.control(clientId, "receipt", { id, receipt: { ...result.frame, operation: "hello" } });
  binding.postMessage({ type: "modelPickerClosed" });
  const stateMessage = { type: "state", busy: false, chats: [], tools: [], toolGroups: [],
    chat: { id: "render-fixture", title: "Render fixture", context: [], includeHistory: true,
      permissionMode: "allow-all", permissionGrants: [],
      messages: [{ id: "reply", role: "assistant", content: "before", createdAt: new Date().toISOString() }] },
    settings: { provider: "vscode", contextWindow: 8192, maxOutputTokens: 1024, activityCreditLimitDefault: 200,
      selectedProfile: { id: "fixture", label: "Fixture", status: "active", contextWindow: 8192, maxOutputTokens: 1024 } } };
  binding.postMessage(stateMessage);
  binding.postMessage({ type: "delta", chatId: "render-fixture", id: "reply", text: " after" });
  const richState = content => ({ ...stateMessage, chat: { ...stateMessage.chat,
    messages: [{ ...stateMessage.chat.messages[0], content }] } });
  binding.postMessage(richState("$x$\n\n```mermaid\ngraph TD; A-->B\n```"));
  binding.postMessage(richState("```mermaid\ngraph TD; C-->D\n```"));
  binding.postMessage(richState("newest content"));
  binding.postMessage({ type: "delta", chatId: "render-fixture", id: "reply", text: " coalesced" });
  binding.postMessage({ type: "delta", chatId: "render-fixture", id: "reply", text: " latest" });
  binding.postMessage(richState("```mermaid\nnot a diagram language\n```"));
  binding.postMessage(richState("observer boundary"));
  binding.postMessage(richState("```mermaid\ngraph TD; Same-->Content\n```"));
  binding.postMessage(richState("```mermaid\ngraph TD; Same-->Content\n```"));
  const activityState = richState("activity layout");
  activityState.chat.messages[0].progress = { attemptId: "finite-orbit", status: "complete", startedAt: Date.now() - 1000,
    finishedAt: Date.now(), steps: [{ kind: "model", label: "Verified response", status: "complete", at: Date.now() }] };
  binding.postMessage(activityState);
  binding.postMessage(richState("font readiness"));
  binding.postMessage(richState("failed font"));
  const imageState = richState("decoded image");
  imageState.chat.messages[0].images = [{ mimeType: "image/png", label: "Verified image",
    dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" }];
  binding.postMessage(imageState);
  binding.postMessage(richState("image replacement"));
  const brokenImage = richState("failed image");
  brokenImage.chat.messages[0].images = [{ mimeType: "image/png", label: "Broken image", dataBase64: "AA==" }];
  binding.postMessage(brokenImage);
  const retrievalState = richState("retrieval layout");
  retrievalState.chat.messages[0].retrieval = { model: "Fixture", candidates: [
    { id: "retained", kind: "note", label: "Retained evidence", selected: true, method: "lexical", score: 1,
      sourceUri: "pkm://fixture", reason: "Recorded candidate" }] };
  binding.postMessage(retrievalState);
  const smoothState = richState(Array.from({ length: 100 }, (_, i) => `Reading paragraph ${i}`).join("\n\n"));
  smoothState.chat.messages[0].progress = { ...activityState.chat.messages[0].progress,
    steps: Array.from({ length: 25 }, (_, i) => ({ kind: "model", label: `Recorded model ${i}`, status: "complete", at: Date.now() + i })) };
  smoothState.chat.messages[0].progress.steps.at(-1).status = "running";
  smoothState.chat.messages[0].progress.status = "running";
  delete smoothState.chat.messages[0].progress.finishedAt;
  binding.postMessage(smoothState);
  binding.postMessage({ type: "delta", chatId: "render-fixture", id: "reply", text: "\n\npaused reading survives" });
  binding.postMessage(imageState);
  const unsupportedScroll = richState("unsupported scroll completion");
  unsupportedScroll.chat.messages[0].progress = { ...smoothState.chat.messages[0].progress,
    steps: Array.from({ length: 50 }, (_, i) => ({ kind: "model", label: `Recorded model ${i}`, status: "complete", at: Date.now() + i })) };
  binding.postMessage(unsupportedScroll);
  binding.postMessage({ type: "delta", chatId: "render-fixture", id: "missing-reply", text: "Must not be declared rendered" });
  const publications = events.filter(value => value.event === "message").map(value => value.payload);
  const failureId = randomUUID(), failureDocument = await manager.control(clientId, "attach", { id: failureId, surface: "chat",
    frameProtocol: "pkm.presentation.receipts/v1", cspSource: "'self' https://*.vscode-cdn.net",
    resources: [{ root: assets, uri: "https://frame.vscode-cdn.net/host" }, { root: uiRoot, uri: "https://frame.vscode-cdn.net/ui" }] });
  await manager.control(clientId, "receipt", { id: failureId, receipt: { ...failureDocument.frame, operation: "hello" } });
  binding.postMessage(richState("$stylesheet failure$"));
  const failurePublication = events.at(-1).payload;
  const replacementId = randomUUID(), replacementDocument = await manager.control(clientId, "attach", { id: replacementId, surface: "chat",
    frameProtocol: "pkm.presentation.receipts/v1", cspSource: "'self' https://*.vscode-cdn.net",
    resources: [{ root: assets, uri: "https://frame.vscode-cdn.net/host" }, { root: uiRoot, uri: "https://frame.vscode-cdn.net/ui" }] });
  await manager.control(clientId, "receipt", { id: replacementId, receipt: { ...replacementDocument.frame,
    operation: "hello", replacementProtocol: "pkm.presentation.state-replacement/v1" } });
  const fullState = content => ({ ...richState(content), history: { start: 0, total: 1 }, library: { chats: [], groups: [] } });
  binding.postFullState(fullState("```mermaid\ngraph TD; Old-->Callback\n```"), { id: "business-projection", revision: 1 });
  const oldProjection = events.at(-1).payload;
  binding.postFullState(fullState("Authoritative latest projection"), { id: "business-projection", revision: 2 });
  const newProjection = events.at(-1).payload;
  const failedProjectionId = randomUUID(), failedProjectionDocument = await manager.control(clientId, "attach", { id: failedProjectionId, surface: "chat",
    frameProtocol: "pkm.presentation.receipts/v1", cspSource: "'self' https://*.vscode-cdn.net",
    resources: [{ root: assets, uri: "https://frame.vscode-cdn.net/host" }, { root: uiRoot, uri: "https://frame.vscode-cdn.net/ui" }] });
  await manager.control(clientId, "receipt", { id: failedProjectionId, receipt: { ...failedProjectionDocument.frame,
    operation: "hello", replacementProtocol: "pkm.presentation.state-replacement/v1" } });
  binding.postFullState(fullState("```mermaid\nnot a diagram language\n```"), { id: "failed-business-projection", revision: 1 });
  const failedProjection = events.at(-1).payload;
  binding.postFullState(fullState("A new snapshot cannot erase renderer failure"), { id: "failed-business-projection", revision: 2 });
  const afterFailedProjection = events.at(-1).payload;
  const { CanonicalTextProjection } = require(path.join(dist, "chat/chat-text-projection"));
  const textId = randomUUID(), textDocument = await manager.control(clientId, "attach", { id: textId, surface: "chat",
    frameProtocol: "pkm.presentation.receipts/v1", cspSource: "'self' https://*.vscode-cdn.net",
    resources: [{ root: assets, uri: "https://frame.vscode-cdn.net/host" }, { root: uiRoot, uri: "https://frame.vscode-cdn.net/ui" }] });
  await manager.control(clientId, "receipt", { id: textId, receipt: { ...textDocument.frame, operation: "hello",
    replacementProtocol: "pkm.presentation.state-replacement/v1", textProtocol: "pkm.presentation.text-coverage/v1",
    terminalProtocol: "pkm.presentation.terminal-text/v1" } });
  const textMessage = { ...stateMessage.chat.messages[0], content: "Hello",
    progress: { attemptId: "text-attempt", status: "complete", steps: [], startedAt: 1 } };
  const textInitial = { ...fullState("Hello"), chat: { ...stateMessage.chat, messages: [structuredClone(textMessage),
    { ...stateMessage.chat.messages[0], id: "rich-other", content: "Other initial content" }] }, history: { start: 0, total: 2 } };
  const textTracker = new CanonicalTextProjection("canonical-fixture-producer");
  const proof = textTracker.append("render-fixture", "text-attempt", textMessage, 0, " world🙂");
  binding.postTextAppend({ type: "delta", chatId: "render-fixture", id: "reply", text: " world🙂" }, proof.cursor, proof.prefix);
  const textDelta = events.at(-1).payload;
  textTracker.prepareTerminal("render-fixture", textMessage);
  textMessage.status = "complete"; textMessage.progress.finishedAt = 9;
  textMessage.elapsedMs = 8;
  textTracker.captureTerminal(textMessage);
  const textLatest = { ...textInitial, chat: { ...textInitial.chat, messages: [textMessage,
    { ...textInitial.chat.messages[1], content: "Other latest content" }] } };
  binding.postFullState(textLatest, { id: "canonical-fixture-producer:render-fixture", revision: 1 }, []);
  const textFinalState = events.at(-1).payload;
  const textSeal = textTracker.seal("render-fixture", textMessage);
  binding.sealTextCheckpoint(textSeal); textTracker.confirmTerminal(textSeal);
  binding.postFullState(textLatest, { id: "canonical-fixture-producer:render-fixture", revision: 2 },
    textTracker.inline("render-fixture", textLatest.chat.messages));
  const textSnapshot = events.at(-1).payload;
  const work = path.join(directory, "chromium"); fs.mkdirSync(work, { mode: 0o700 });
  const evidence = JSON.parse(require("node:child_process").execFileSync("python", ["-c", `
import json, sys
from pathlib import Path
from urllib.parse import urlparse, unquote
from playwright.sync_api import sync_playwright
data = json.load(sys.stdin)
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    try:
        page = browser.new_page()
        diagnostics = []
        page.on("console", lambda message: diagnostics.append(message.text) if message.type=="warning" else None)
        page.on("pageerror", lambda error: diagnostics.append(str(error)))
        held_styles, held_scripts = [], []
        hold_katex = False
        page.route("https://frame.vscode-cdn.net/document", lambda route: route.fulfill(body=data["html"], content_type="text/html"))
        def asset(route):
            name = unquote(urlparse(route.request.url).path.removeprefix("/host/"))
            root = Path(data["assets"]).resolve()
            file = (root / name).resolve()
            if not file.is_relative_to(root) or not file.is_file(): route.abort(); return
            kind = "text/css" if file.suffix == ".css" else "application/javascript" if file.suffix == ".js" else "font/ttf"
            if hold_katex and "katex" in name:
                if file.suffix == ".css": held_styles.append((route, file, kind)); return
                if file.suffix == ".js": held_scripts.append((route, file, kind)); return
            route.fulfill(body=file.read_bytes(), content_type=kind)
        page.route("https://frame.vscode-cdn.net/host/**", asset)
        page.add_init_script("""window.posts=[]; window.acquireVsCodeApi=()=>({
          getState:()=>({screen:"chat",selectedChatId:"render-fixture"}),setState:()=>{},postMessage:value=>window.posts.push(value)});""")
        page.add_init_script("""window.observerJobs=[]; const NativeObserver=window.ResizeObserver;
          window.ResizeObserver=class{
            constructor(callback){this.observer=new NativeObserver((entries)=>{
              const deliver=()=>callback(entries,this);
              if(window.holdObserverDelivery)window.observerJobs.push(deliver);else deliver();});}
            observe(...args){this.observer.observe(...args);}
            unobserve(...args){this.observer.unobserve(...args);}
            disconnect(){this.observer.disconnect();}
          };""")
        page.add_init_script("""window.scrollEnds=[]; const add=EventTarget.prototype.addEventListener;
          const remove=EventTarget.prototype.removeEventListener;const wrapped=new WeakMap();
          EventTarget.prototype.addEventListener=function(type,listener,...options){
            if(type==="scrollend" && typeof listener==="function"){
              if(!wrapped.has(this))wrapped.set(this,new Map());
              const invoke=event=>{if(window.holdScrollEnd && event.isTrusted)window.scrollEnds.push(()=>listener.call(this,event));else listener.call(this,event);};
              wrapped.get(this).set(listener,invoke);return add.call(this,type,invoke,...options);}
            return add.call(this,type,listener,...options);};
          EventTarget.prototype.removeEventListener=function(type,listener,...options){
            return remove.call(this,type,type==="scrollend" ? wrapped.get(this)?.get(listener)||listener : listener,...options);};""")
        page.goto("https://frame.vscode-cdn.net/document")
        page.wait_for_load_state("networkidle")
        page.wait_for_function('() => window.posts.some(value => value.receipt?.operation === "hello")')
        page.evaluate('(identity)=>window.dispatchEvent(new MessageEvent("message",{data:{type:"__pkmPresentationNegotiated",identity}}))', data["identity"])
        prime = json.loads(json.dumps(data["publications"][1]["message"]))
        prime["chat"]["messages"][0]["content"] = data["publications"][4]["message"]["chat"]["messages"][0]["content"]
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', prime)
        page.wait_for_function('() => window.mermaid && document.querySelector(".mermaid-diagram svg")')
        page.evaluate('''() => {window.diagramJobs=[]; const original=window.mermaid.render.bind(window.mermaid);
          window.mermaid.render=(...args)=>new Promise((resolve,reject)=>{
            window.diagramJobs.push(()=>original(...args).then(resolve,reject));});}''')
        page.evaluate('document.getElementById("model").setAttribute("aria-busy","true")')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][0])
        assert page.evaluate('!document.getElementById("model").hasAttribute("aria-busy")')
        assert page.evaluate('window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===1)')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][1])
        page.wait_for_function('() => document.getElementById("messages").textContent.includes("before")')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===2)')
        page.evaluate('''() => {window.savedFrameScheduler=window.requestAnimationFrame; window.heldFrames=[];
          window.requestAnimationFrame=callback=>{window.heldFrames.push(callback);return window.heldFrames.length};}''')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][2])
        assert page.evaluate('window.heldFrames.length') > 0
        assert not page.evaluate('document.getElementById("messages").textContent.includes("before after")')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===3)')
        page.evaluate('''window.requestAnimationFrame=window.savedFrameScheduler;
          const pending=window.heldFrames.splice(0);pending.forEach(callback=>callback(performance.now()));''')
        page.wait_for_function('() => document.getElementById("messages").textContent.includes("before after")')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===3)')
        hold_katex = True
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][3])
        page.wait_for_function('() => window.diagramJobs.length===1')
        page.wait_for_function('() => document.querySelector("script[src*=katex]") && document.querySelector("link[href*=katex]")')
        assert held_scripts and held_styles
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===4)')
        for route, file, kind in held_scripts: route.fulfill(body=file.read_bytes(), content_type=kind)
        page.wait_for_function('() => window.katex')
        assert not page.evaluate('document.querySelector(".chat-math .katex")')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===4)')
        for route, file, kind in held_styles: route.fulfill(body=file.read_bytes(), content_type=kind)
        page.wait_for_function('() => document.querySelector(".chat-math .katex")')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===4)')
        page.evaluate('window.diagramJobs.shift()()')
        page.wait_for_function('() => document.querySelector(".mermaid-diagram svg")')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===4)')
        assert not page.evaluate('document.querySelector("[id^=dchat-diagram-]")')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][4])
        page.wait_for_function('() => window.diagramJobs.length===1')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][5])
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===5)')
        page.evaluate('window.diagramJobs.shift()()')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="unsupported" && value.receipt.sequence===5)')
        assert page.evaluate('document.getElementById("messages").textContent.includes("newest content") && !document.querySelector(".mermaid-diagram svg")')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===6)')
        page.evaluate('''() => {window.heldFrames=[]; window.requestAnimationFrame=callback=>{
          window.heldFrames.push(callback);return window.heldFrames.length};}''')
        for publication in data["publications"][6:8]:
            page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', publication)
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===7 || value.receipt?.sequence===8)')
        page.evaluate('''window.requestAnimationFrame=window.savedFrameScheduler;
          window.heldFrames.splice(0).forEach(callback=>callback(performance.now()));''')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.sequence===7) && window.posts.some(value=>value.receipt?.sequence===8)')
        assert page.evaluate('document.getElementById("messages").textContent.includes("newest content coalesced latest")')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][8])
        page.wait_for_function('() => window.diagramJobs.length===1')
        page.evaluate('window.diagramJobs.shift()()')
        page.wait_for_function('() => document.querySelector(".rich-render-error")')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="unsupported" && value.receipt.sequence===9)')
        page.evaluate('() => new Promise(resolve=>requestAnimationFrame(resolve))')
        page.evaluate('window.holdObserverDelivery=true')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][9])
        page.wait_for_function('() => window.observerJobs.length>0')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===10)')
        page.evaluate('''() => {window.heldFrames=[]; window.requestAnimationFrame=callback=>{
          window.heldFrames.push(callback);return window.heldFrames.length};}''')
        page.evaluate('''window.holdObserverDelivery=false; window.observerJobs.splice(0).forEach(deliver=>deliver());''')
        assert page.evaluate('window.heldFrames.length>0')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===10)')
        page.evaluate('''window.requestAnimationFrame=window.savedFrameScheduler;
          window.heldFrames.splice(0).forEach(callback=>callback(performance.now()));''')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===10)')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][10])
        page.wait_for_function('() => window.diagramJobs.length===1')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][11])
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===11 || value.receipt?.sequence===12)')
        assert page.evaluate('window.diagramJobs.length===1')
        page.evaluate('window.diagramJobs.shift()()')
        page.wait_for_function('() => document.querySelector(".mermaid-diagram svg")')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.sequence===11) && window.posts.some(value=>value.receipt?.sequence===12)')
        assert page.evaluate('Boolean(document.querySelector(".mermaid-diagram svg [id*=flowchart-Same]"))')
        page.evaluate('''() => {window.heldFrames=[]; window.requestAnimationFrame=callback=>{
          window.heldFrames.push(callback);return window.heldFrames.length};}''')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][12])
        page.evaluate('document.querySelector(".workflow.activity").open=true')
        assert page.evaluate('window.heldFrames.length>0')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===13)')
        page.evaluate('''window.requestAnimationFrame=window.savedFrameScheduler;
          window.heldFrames.splice(0).forEach(callback=>callback(performance.now()));''')
        try:
            page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===13)', timeout=5000)
        except Exception:
            raise AssertionError(diagnostics)
        assert page.evaluate('Boolean(document.querySelector(".activity-orbit svg path")?.getAttribute("d"))')
        page.evaluate('''() => {window.fontJobs=[];const load=document.fonts.load.bind(document.fonts);
          window.realFontLoad=load;document.fonts.load=(...args)=>{
            const actual=load(...args);return new Promise((resolve,reject)=>window.fontJobs.push(()=>actual.then(resolve,reject)));};}''')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][13])
        page.wait_for_function('() => window.fontJobs.length>0')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===14)')
        page.evaluate('''document.fonts.load=window.realFontLoad;window.fontJobs.splice(0).forEach(release=>release());''')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===14)')
        page.evaluate('''() => {window.brokenFont=new FontFace("BrokenFixture",new Uint8Array([0,1,2,3]).buffer);
          document.fonts.add(window.brokenFont);document.body.style.fontFamily="BrokenFixture";}''')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][14])
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="unsupported" && value.receipt.sequence===15)')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===15)')
        page.evaluate('document.body.style.removeProperty("font-family");document.fonts.delete(window.brokenFont)')
        page.evaluate('''() => {window.imageJobs=[];const decode=HTMLImageElement.prototype.decode;
          window.realImageDecode=decode;HTMLImageElement.prototype.decode=function(){
            const actual=decode.call(this);return new Promise((resolve,reject)=>window.imageJobs.push(()=>actual.then(resolve,reject)));};}''')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][15])
        page.wait_for_function('() => window.imageJobs.length>0')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===16)')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][16])
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===17)')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===16)')
        page.evaluate('''HTMLImageElement.prototype.decode=window.realImageDecode;window.imageJobs.splice(0).forEach(release=>release());''')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="unsupported" && value.receipt.sequence===16)')
        assert not page.evaluate('document.querySelector("#messages img")')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][17])
        try:
            page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="unsupported" && value.receipt.sequence===18)',timeout=5000)
        except Exception:
            raise AssertionError({"diagnostics":diagnostics,"image":page.evaluate('({images:[...document.querySelectorAll("#messages img")].map(image=>({src:image.src,complete:image.complete,width:image.naturalWidth})),receipts:window.posts.filter(value=>value.receipt).map(value=>value.receipt)})')})
        assert not page.evaluate('window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===18)')
        page.evaluate('''document.getElementById("memory-panel").hidden=false;
          document.getElementById("retrieval-flow").parentElement.open=true;window.holdObserverDelivery=true;''')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][18])
        page.wait_for_function('() => window.observerJobs.length>0')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===19)')
        page.evaluate('''window.holdObserverDelivery=false;window.observerJobs.splice(0).forEach(deliver=>deliver());''')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===19)')
        assert page.evaluate('Boolean(document.querySelector("#retrieval-flow [data-retrieval-node=retained]"))')
        page.evaluate('window.holdScrollEnd=true')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][19])
        page.evaluate('document.querySelector(".workflow.activity").open=true')
        page.wait_for_function('() => window.scrollEnds.length>0')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===20)')
        page.evaluate('''window.holdScrollEnd=false;window.scrollEnds.splice(0).forEach(deliver=>deliver());''')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===20)')
        page.evaluate('''const messages=document.getElementById("messages");messages.scrollTop=messages.scrollHeight/2;
          messages.dispatchEvent(new WheelEvent("wheel",{deltaY:-100}));window.readerTop=messages.scrollTop;''')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][20])
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===21)')
        assert page.evaluate('Math.abs(document.getElementById("messages").scrollTop-window.readerTop)<1')
        page.evaluate('''() => {window.imageJobs=[];HTMLImageElement.prototype.decode=function(){
          const actual=window.realImageDecode.call(this);return new Promise((resolve,reject)=>window.imageJobs.push(()=>actual.then(resolve,reject)));};}''')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][21])
        page.wait_for_function('() => window.imageJobs.length>0')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.sequence===22)')
        page.evaluate('''HTMLImageElement.prototype.decode=window.realImageDecode;window.imageJobs.splice(0).forEach(release=>release());''')
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===22)')
        assert page.evaluate('document.querySelector("#messages img").naturalWidth>0')
        page.evaluate('''() => {let prototype=document.createElement("ol");
          while(prototype && !Object.hasOwn(prototype,"onscrollend"))prototype=Object.getPrototypeOf(prototype);
          window.scrollEndPrototype=prototype;window.scrollEndDescriptor=Object.getOwnPropertyDescriptor(prototype,"onscrollend");
          delete prototype.onscrollend;window.scrollCalls=[];const scroll=Element.prototype.scrollTo;
          window.realScrollTo=scroll;Element.prototype.scrollTo=function(options){window.scrollCalls.push(options);return scroll.call(this,options);};}''')
        assert page.evaluate('!("onscrollend" in document.createElement("ol"))')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][22])
        page.evaluate('document.querySelector(".workflow.activity").open=true')
        try:
            page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="unsupported" && value.receipt.sequence===23)',timeout=5000)
        except Exception:
            raise AssertionError({"diagnostics":diagnostics,"scroll":page.evaluate('({calls:window.scrollCalls,receipts:window.posts.filter(value=>value.receipt?.sequence===23).map(value=>value.receipt)})')})
        assert page.evaluate('window.scrollCalls.some(value=>value.behavior==="smooth")')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===23)')
        page.evaluate('''() => {Object.defineProperty(window.scrollEndPrototype,"onscrollend",window.scrollEndDescriptor);
          Element.prototype.scrollTo=window.realScrollTo;}''')
        page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["publications"][23])
        page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="unsupported" && value.receipt.sequence===24)')
        assert not page.evaluate('window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===24)')
        receipts=page.evaluate('window.posts.filter(value=>["applied","unsupported"].includes(value.receipt?.operation)).map(value=>value.receipt)')
        failure = browser.new_page()
        failure.route("https://frame.vscode-cdn.net/document", lambda route: route.fulfill(body=data["failureHtml"], content_type="text/html"))
        def failure_asset(route):
            name = unquote(urlparse(route.request.url).path.removeprefix("/host/"))
            root = Path(data["assets"]).resolve()
            file = (root / name).resolve()
            if not file.is_relative_to(root) or not file.is_file() or ("katex" in name and file.suffix==".css"): route.abort(); return
            kind = "text/css" if file.suffix==".css" else "application/javascript" if file.suffix==".js" else "font/ttf"
            route.fulfill(body=file.read_bytes(), content_type=kind)
        failure.route("https://frame.vscode-cdn.net/host/**", failure_asset)
        failure.add_init_script("""window.posts=[]; window.acquireVsCodeApi=()=>({
          getState:()=>({screen:"chat",selectedChatId:"render-fixture"}),setState:()=>{},postMessage:value=>window.posts.push(value)});""")
        failure.goto("https://frame.vscode-cdn.net/document")
        failure.wait_for_load_state("networkidle")
        failure.evaluate('(identity)=>window.dispatchEvent(new MessageEvent("message",{data:{type:"__pkmPresentationNegotiated",identity}}))', data["failureIdentity"])
        failure.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))', data["failurePublication"])
        failure.wait_for_function('() => document.querySelector(".rich-render-error")?.textContent.includes("stylesheet")')
        assert not failure.evaluate('window.posts.some(value=>value.receipt?.operation==="applied")')
        failure_receipts=failure.evaluate('window.posts.filter(value=>value.receipt?.operation==="unsupported").map(value=>value.receipt)')
        replacement = browser.new_page()
        replacement.route("https://frame.vscode-cdn.net/document", lambda route: route.fulfill(body=data["replacementHtml"], content_type="text/html"))
        replacement.route("https://frame.vscode-cdn.net/host/**", asset)
        replacement.add_init_script("""window.posts=[]; window.acquireVsCodeApi=()=>({
          getState:()=>({screen:"chat",selectedChatId:"render-fixture"}),setState:()=>{},postMessage:value=>window.posts.push(value)});""")
        replacement.goto("https://frame.vscode-cdn.net/document")
        replacement.wait_for_load_state("networkidle")
        replacement.evaluate('(identity)=>window.dispatchEvent(new MessageEvent("message",{data:{type:"__pkmPresentationNegotiated",identity}}))',data["replacementIdentity"])
        replacement_prime=json.loads(json.dumps(data["oldProjection"]["message"]))
        replacement_prime["chat"]["messages"][0]["content"]=chr(96)*3+"mermaid\\ngraph TD; Prime-->Library\\n"+chr(96)*3
        replacement.evaluate('(message)=>window.dispatchEvent(new MessageEvent("message",{data:message}))',replacement_prime)
        replacement.wait_for_function('() => window.mermaid && document.querySelector(".mermaid-diagram svg")')
        replacement.evaluate('''() => {window.oldJobs=[];window.oldDomMutations=[];
          new MutationObserver(records=>records.forEach(record=>record.addedNodes.forEach(node=>{
            if(node.id?.startsWith("dchat-diagram-"))window.oldDomMutations.push(node.id);
          }))).observe(document.body,{childList:true,subtree:true});
          const render=window.mermaid.render.bind(window.mermaid);
          window.mermaid.render=(...args)=>new Promise((resolve,reject)=>{
            window.oldJobs.push(async()=>{try{resolve(await render(...args));}catch(error){reject(error);}});
          });}''')
        replacement.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))',data["oldProjection"])
        replacement.wait_for_function('() => window.oldJobs.length===1')
        replacement.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))',data["newProjection"])
        replacement.wait_for_function('() => document.querySelector("#messages").textContent.includes("Authoritative latest projection")')
        assert not replacement.evaluate('window.posts.some(value=>["applied","replaced"].includes(value.receipt?.operation))')
        replacement.evaluate('window.oldJobs.splice(0).forEach(release=>release())')
        replacement.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="replaced")')
        assert replacement.evaluate('document.querySelector("#messages").textContent.includes("Authoritative latest projection")')
        assert not replacement.evaluate('Boolean(document.querySelector("#messages .mermaid-diagram svg"))')
        assert not replacement.evaluate('Boolean(document.querySelector("[id^=dchat-diagram-]"))')
        assert replacement.evaluate('window.oldDomMutations.length>0'), "The delayed actual Mermaid render must exercise its global temporary DOM, not only detached-target insertion"
        replacement_receipts=replacement.evaluate('window.posts.filter(value=>["applied","unsupported","projection-settled","replaced"].includes(value.receipt?.operation)).map(value=>value.receipt)')
        failed_projection_page=browser.new_page()
        failed_projection_page.route("https://frame.vscode-cdn.net/document", lambda route: route.fulfill(body=data["failedProjectionHtml"], content_type="text/html"))
        failed_projection_page.route("https://frame.vscode-cdn.net/host/**",asset)
        failed_projection_page.add_init_script("""window.posts=[];window.acquireVsCodeApi=()=>({
          getState:()=>({screen:"chat",selectedChatId:"render-fixture"}),setState:()=>{},postMessage:value=>window.posts.push(value)});""")
        failed_projection_page.goto("https://frame.vscode-cdn.net/document")
        failed_projection_page.wait_for_load_state("networkidle")
        failed_projection_page.evaluate('(identity)=>window.dispatchEvent(new MessageEvent("message",{data:{type:"__pkmPresentationNegotiated",identity}}))',data["failedProjectionIdentity"])
        failed_projection_page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))',data["failedProjection"])
        failed_projection_page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="unsupported" && value.receipt.sequence===1)')
        failed_projection_page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))',data["afterFailedProjection"])
        failed_projection_page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="applied" && value.receipt.sequence===2)')
        assert not failed_projection_page.evaluate('window.posts.some(value=>["projection-settled","replaced"].includes(value.receipt?.operation))')
        failed_projection_receipts=failed_projection_page.evaluate('window.posts.filter(value=>["applied","unsupported","projection-settled","replaced"].includes(value.receipt?.operation)).map(value=>value.receipt)')
        text_page=browser.new_page()
        text_errors=[]
        text_page.on("console", lambda message: text_errors.append(message.text) if message.type in ["warning","error"] else None)
        text_page.route("https://frame.vscode-cdn.net/document", lambda route: route.fulfill(body=data["textHtml"], content_type="text/html"))
        text_page.route("https://frame.vscode-cdn.net/host/**",asset)
        text_page.add_init_script("""window.posts=[];window.acquireVsCodeApi=()=>({
          getState:()=>({screen:"chat",selectedChatId:"render-fixture"}),setState:()=>{},postMessage:value=>window.posts.push(value)});""")
        text_page.goto("https://frame.vscode-cdn.net/document")
        text_page.wait_for_load_state("networkidle")
        text_page.evaluate('(identity)=>window.dispatchEvent(new MessageEvent("message",{data:{type:"__pkmPresentationNegotiated",identity}}))',data["textIdentity"])
        prime=json.loads(json.dumps(data["textInitial"]))
        prime["chat"]["messages"][1]["content"]=chr(96)*3+"mermaid\\ngraph TD; Prime-->Library\\n"+chr(96)*3
        text_page.evaluate('(message)=>window.dispatchEvent(new MessageEvent("message",{data:message}))',prime)
        text_page.wait_for_function('() => window.mermaid && document.querySelector(".mermaid-diagram svg")')
        text_page.evaluate('''() => {window.textJobs=[]; const render=window.mermaid.render.bind(window.mermaid);
          window.mermaid.render=(...args)=>new Promise((resolve,reject)=>window.textJobs.push(async()=>{
            try{resolve(await render(...args));}catch(error){reject(error);}
          }));}''')
        prime["chat"]["messages"][1]["content"]=chr(96)*3+"mermaid\\ngraph TD; Held-->Old\\n"+chr(96)*3
        text_page.evaluate('(message)=>window.dispatchEvent(new MessageEvent("message",{data:message}))',prime)
        text_page.wait_for_function('() => window.textJobs.length===1')
        text_page.evaluate('(data)=>window.dispatchEvent(new MessageEvent("message",{data}))',data["textDelta"])
        text_page.wait_for_function('() => document.querySelector("article[data-message-id=reply] > .content p")?.textContent==="Hello world🙂"')
        text_page.evaluate('''() => {window.terminalRafs=[];window.terminalNativeRaf=window.requestAnimationFrame.bind(window);
          window.requestAnimationFrame=callback=>window.terminalNativeRaf(time=>window.terminalRafs.push(()=>callback(time)));}''')
        text_page.evaluate('(data)=>{for(const value of [data.textFinalState,data.textSnapshot])window.dispatchEvent(new MessageEvent("message",{data:value}));}',data)
        text_page.wait_for_function('() => window.terminalRafs.length>0')
        assert not text_page.evaluate('window.posts.some(value=>value.receipt?.operation==="replaced" || value.receipt?.operation==="applied" && value.receipt.sequence===3 || value.receipt?.operation==="projection-settled" && value.receipt.sequence===1)')
        text_page.evaluate('async () => {await Promise.all(window.textJobs.splice(0).map(release=>release()));}')
        assert not text_page.evaluate('window.posts.some(value=>value.receipt?.operation==="replaced" || value.receipt?.operation==="applied" && value.receipt.sequence===3)')
        text_page.evaluate('''() => {window.requestAnimationFrame=window.terminalNativeRaf;
          window.terminalRafs.splice(0).forEach(release=>release());}''')
        try: text_page.wait_for_function('() => window.posts.some(value=>value.receipt?.operation==="replaced")')
        except Exception:
            raise Exception(json.dumps({"errors":text_errors}))
        assert text_page.evaluate('document.querySelector("article[data-message-id=reply] > .content p").textContent==="Hello world🙂"')
        assert not text_page.evaluate('Boolean(document.querySelector("#messages .mermaid-diagram svg"))')
        text_receipts=text_page.evaluate('window.posts.filter(value=>["applied","unsupported","projection-settled","replaced"].includes(value.receipt?.operation)).map(value=>value.receipt)')
        print(json.dumps({"held":True,"rendered":True,"receipts":receipts,"failureReceipts":failure_receipts,"replacementReceipts":replacement_receipts,"failedProjectionReceipts":failed_projection_receipts,"textReceipts":text_receipts}))
    finally: browser.close()
`], { input: JSON.stringify({ html: result.html, identity: result.frame, assets, publications,
    failureHtml: failureDocument.html, failureIdentity: failureDocument.frame, failurePublication,
    replacementHtml: replacementDocument.html, replacementIdentity: replacementDocument.frame, oldProjection, newProjection,
    failedProjectionHtml: failedProjectionDocument.html, failedProjectionIdentity: failedProjectionDocument.frame, failedProjection, afterFailedProjection,
    textHtml: textDocument.html, textIdentity: textDocument.frame, textInitial, textDelta, textFinalState, textSnapshot }),
    env: { ...process.env, TMPDIR: work, TEMP: work, TMP: work }, encoding: "utf8", timeout: 40000 }));
  assert.equal(evidence.held, true); assert.equal(evidence.rendered, true);
  assert.equal((await manager.control(clientId, "receipt", { id: replacementId,
    receipt: { ...replacementDocument.frame, operation: "barrier" } })).ready, false);
  for (const receipt of evidence.replacementReceipts) await manager.control(clientId, "receipt", { id: replacementId, receipt });
  const replacementBarrier = await manager.control(clientId, "receipt", { id: replacementId,
    receipt: { ...replacementDocument.frame, operation: "barrier" } });
  assert.equal(replacementBarrier.appliedThrough, 0);
  assert.equal(replacementBarrier.resolvedThrough, 2);
  assert.deepEqual(replacementBarrier.unsupported, [1]);
  assert.deepEqual(replacementBarrier.resolvedByReplacement, [{ sequence: 1, replacement: 2 }]);
  assert.equal(replacementBarrier.ready, false, "Other frames' unsettled resources must not be erased by this replacement.");
  for (const receipt of evidence.textReceipts) await manager.control(clientId, "receipt", { id: textId, receipt });
  const textBarrier = await manager.control(clientId, "receipt", { id: textId, receipt: { ...textDocument.frame, operation: "barrier" } });
  assert.equal(textBarrier.appliedThrough, 0); assert.equal(textBarrier.resolvedThrough, 3);
  assert.deepEqual(textBarrier.unsupported, [1, 2]);
  assert.deepEqual(textBarrier.resolvedByReplacement, [{ sequence: 1, replacement: 3 }, { sequence: 2, replacement: 3 }]);
  for (const receipt of evidence.failedProjectionReceipts) await manager.control(clientId, "receipt", { id: failedProjectionId, receipt });
  const failedProjectionBarrier = await manager.control(clientId, "receipt", { id: failedProjectionId,
    receipt: { ...failedProjectionDocument.frame, operation: "barrier" } });
  assert.equal(failedProjectionBarrier.resolvedThrough, 0);
  assert.deepEqual(failedProjectionBarrier.finiteProjectionSettled, []);
  assert.deepEqual(failedProjectionBarrier.unsupported, [1]);
  await assert.rejects(manager.control(clientId, "receipt", { id: failedProjectionId,
    receipt: { ...failedProjectionDocument.frame, operation: "replaced", relation: afterFailedProjection.replacement.id } }), /unproven/);
  for (const receipt of evidence.receipts) await manager.control(clientId, "receipt", { id, receipt });
  for (const receipt of evidence.failureReceipts) await manager.control(clientId, "receipt", { id: failureId, receipt });
  const barrier = await manager.control(clientId, "receipt", { id, receipt: { ...result.frame, operation: "barrier" } });
  assert.equal(barrier.appliedThrough, 4); assert.deepEqual(barrier.unsupported, [5, 9, 11, 15, 16, 18, 23, 24]); assert.equal(barrier.ready, false);
  const failedBarrier = await manager.control(clientId, "receipt", { id: failureId,
    receipt: { ...failureDocument.frame, operation: "barrier" } });
  assert.equal(failedBarrier.published, 1); assert.equal(failedBarrier.appliedThrough, 0);
  assert.equal(failedBarrier.ready, false); assert.equal(failedBarrier.unsettledLifecycleReceipts, true);
  await manager.control(clientId, "detach", { id });
  await manager.control(clientId, "detach", { id: failureId });
  await manager.control(clientId, "detach", { id: replacementId });
  await manager.control(clientId, "detach", { id: failedProjectionId });
  await manager.control(clientId, "detach", { id: textId });
  assert.equal(new PluginLifecycleJournal(fs.realpathSync(directory)).hasUncertainty(), true);
});

test("native resource mapping rejects unreviewed roots, remote URLs, traversal and symlink replacement", async t => {
  const { directory, assets } = fixture(t), clientId = randomUUID();
  let binding;
  const manager = createAccountNativeSurfaces({ assertCurrent() {}, assertResource() {}, resourceRoots: [assets], send() {},
    async createClient(surface, value) {
      binding = value;
      return { html: "canonical", async dispatch() {}, dispose() {} };
    } });
  t.after(() => manager.dispose());
  await assert.rejects(manager.control(clientId, "attach", { ...attach(assets),
    resources: [{ root: directory, uri: "https://file.vscode-resource.vscode-cdn.net/root" }] }), /reviewed resource roots/);
  await assert.rejects(manager.control(clientId, "attach", { ...attach(assets),
    resources: [{ root: assets, uri: "https://unrelated.example/assets" }] }), /native webview resource/);
  for (const cspSource of ["'self'; script-src *", "'unsafe-inline'", "https://unrelated.example"])
    await assert.rejects(manager.control(clientId, "attach", { ...attach(assets), cspSource }), /Invalid native surface/);
  await manager.control(clientId, "attach", attach(assets));
  fs.writeFileSync(path.join(directory, "outside.txt"), "not exported");
  assert.throws(() => binding.resource(path.join(assets, "../outside.txt"), [assets]), /outside/);
  fs.symlinkSync(path.join(directory, "outside.txt"), path.join(assets, "linked.txt"));
  assert.throws(() => binding.resource(path.join(assets, "linked.txt"), [assets]), /identity changed/);
});

test("detaching a loading native view disposes the late presentation and never infers a prompt response", async t => {
  const { assets } = fixture(t), clientId = randomUUID(), args = attach(assets);
  let release, disposed = 0;
  const deferred = new Promise(resolve => { release = resolve; });
  const manager = createAccountNativeSurfaces({ assertCurrent() {}, assertResource() {}, resourceRoots: [assets], send() {},
    async createClient() { await deferred; return { html: "late", async dispatch() {}, dispose() { disposed++; } }; } });
  t.after(() => manager.dispose());
  const loading = assert.rejects(manager.control(clientId, "attach", args), /detached while loading/);
  manager.detach(clientId);
  release();
  await loading;
  assert.equal(disposed, 1);
  await assert.rejects(manager.control(clientId, "dispatch", { id: args.id, message: {} }), /not attached/);
});

test("a fenced owner rejects new native dispatch but can settle a previously issued dialog and detach", async t => {
  const { assets } = fixture(t), clientId = randomUUID(), args = attach(assets), events = [];
  let binding, fenced = false, disposed = false;
  const manager = createAccountNativeSurfaces({ assertCurrent() { if (fenced) throw new Error("owner fenced"); },
    assertResource() {}, resourceRoots: [assets], send: event => events.push(event), async createClient(surface, value) {
      binding = value; return { html: "canonical", async dispatch() {}, dispose() { disposed = true; } };
    } });
  t.after(() => manager.dispose());
  await manager.control(clientId, "attach", args);
  const decision = binding.request("message", { title: "Review" });
  fenced = true;
  await assert.rejects(manager.control(clientId, "dispatch", { id: args.id, message: {} }), /owner fenced/);
  await manager.control(clientId, "reply", { id: args.id, requestId: events.at(-1).payload.requestId, value: null });
  assert.equal(await decision, null);
  await manager.control(clientId, "detach", { id: args.id });
  assert.equal(disposed, true);
});

test("native tracked selection and authenticated owner replies settle only their issued nonreplaceable control", { timeout: 15000 }, async t => {
  const { directory, assets } = fixture(t), { EventEmitter } = require("node:events");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const journal = new PluginLifecycleJournal(fs.realpathSync(directory)), lifecycle = new PluginLifecycleGate(() => true, journal);
  const root = path.join(directory, "root"); fs.mkdirSync(root);
  const child = Object.assign(new EventEmitter(), { clientId: randomUUID(), connected: true, unref() {}, disconnect() { this.connected = false; } });
  const handlers = new Map(), viewEvents = new EventEmitter(), rpc = [];
  let view, frame, binding, fenced = false, releaseInteraction, releaseBusiness, releaseMessage, interactions = 0;
  const nativeEvents = [];
  const business = new Promise(resolve => { releaseBusiness = resolve; });
  const interaction = new Promise(resolve => { releaseInteraction = resolve; });
  const messageInteraction = new Promise(resolve => { releaseMessage = resolve; });
  const uri = fsPath => ({ fsPath, toString: () => `file://${fsPath}` }), disposable = () => ({ dispose() {} });
  const manager = createAccountNativeSurfaces({ assertCurrent() { if (fenced) throw new Error("business fenced"); },
    assertReceiptAuthority() {}, assertResource() {}, resourceRoots: [directory], optionalResourceRoots: [directory],
    createFrameSession() {
      frame = new PresentationFrame({ owner: "dialog-owner", generation: "pinned-dialog", revision: 1 },
        { hostDialogs: "native", uiState: true, uiInputRecovery: true, applicationKinds: ["state"],
          assertCurrent() {}, enroll: kind => lifecycle.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
      return frame;
    },
    send: event => { nativeEvents.push(event); child.emit("message", event); },
    async createClient(_surface, value) {
      binding = value;
      return { html: "<html><head></head><body>Canonical</body></html>", async dispatch(message) {
        if (message.type === "prompt") { await binding.request("pick", { title: "Choose", items: [{ label: "A" }, { label: "B", separator: true }] }); await business; }
      }, dispose() {} };
    } });
  t.after(() => { releaseInteraction(null); releaseMessage(null); releaseBusiness(); manager.dispose(); });
  const native = { ...treePlatform, Uri: { file: uri }, QuickPickItemKind: { Default: 0, Separator: -1 }, workspace: { isTrusted: true },
    commands: { registerCommand: (id, work) => { handlers.set(id, work); return disposable(); }, executeCommand: async () => {} },
    TreeItem: class { constructor(label) { this.label = label; } },
    window: { createTreeView: () => disposable(), registerWebviewViewProvider: (_id, provider) => { handlers.set("view", provider); return disposable(); },
      showQuickPick: async () => { interactions++; return interaction; }, showInformationMessage: async () => messageInteraction } };
  const runtime = source("account-native-client", {
    vscode: native,
    "node:os": { homedir: () => directory },
    "./account-client-routing": { readAccountClientRouting: () => ({ root, workspacePaths: [root] }) },
    "./account-credential-adapter": { attachReviewedAccountCredentials() { throw new Error("unrequested"); } },
    "./extension-host-runtime": { loadedExtensionBuild: { version: "fixture" } },
    "./account-native-capability-client": { attachAccountNativeCapabilityClient() { throw new Error("unrequested"); } },
    "./account-native-capabilities": { accountNativeCapabilities: [] },
    "./account-application-client": { connectAccountApplication: async () => child, async accountApplicationRequest(_child, command, args = {}) {
      if (command === "status") return { credentialBridgeAttached: false, credentialStore: { phase: "ready" } };
      rpc.push(args);
      return manager.control(child.clientId, args.operation, args.arguments);
    } },
  });
  const context = { extensionPath: directory, globalStorageUri: { fsPath: directory },
    subscriptions: [], secrets: {}, extension: { packageJSON: {} } };
  await runtime.activateAccountApplicationClient(context, () => root, { frameProtocol: "pkm.presentation.receipts/v1" });
  view = { webview: { cspSource: "'self' https://*.vscode-cdn.net", asWebviewUri: value => ({ toString: () => `https://file.vscode-resource.vscode-cdn.net${value.fsPath}` }),
    postMessage: async () => true, onDidReceiveMessage: handler => { viewEvents.on("message", handler); return disposable(); } },
    onDidDispose: () => disposable() };
  await handlers.get("view").resolveWebviewView(view);
  const id = rpc.find(value => value.operation === "attach").arguments.id;
  viewEvents.emit("message", { type: "__pkmPresentationReceipt", receipt: { ...frame.identity, operation: "hello",
    hostDialogProtocol: "pkm.presentation.host-dialog/v1", uiStateProtocol: "pkm.presentation.ui-state/v1",
    uiRecoveryProtocol: "pkm.presentation.ui-input-recovery/v1" } });
  await new Promise(setImmediate);
  viewEvents.emit("message", { ...frame.identity, sequence: 1, message: { type: "ready" } });
  await new Promise(setImmediate);
  binding.postMessage({ type: "state", chat: { id: "native-ui" } });
  const uiSource = nativeEvents.at(-1).payload;
  viewEvents.emit("message", { type: "__pkmPresentationReceipt", receipt: { ...frame.identity,
    operation: "applied", sequence: uiSource.sequence, hash: uiSource.hash } });
  await new Promise(setImmediate);
  let releaseUiDelivery;
  const uiDelivery = new Promise(resolve => { releaseUiDelivery = resolve; });
  t.after(() => releaseUiDelivery(true));
  view.webview.postMessage = () => uiDelivery;
  const freezing = binding.requestUiState("freeze"), uiIssued = nativeEvents.at(-1).payload;
  const uiReply = publication => ({ type: "__pkmPresentationReceipt", receipt: { ...frame.identity,
    operation: "ui-state-result", sequence: publication.sequence, hash: publication.hash,
    challenge: publication.message.challenge, outcome: "completed" } });
  viewEvents.emit("message", uiReply(uiIssued));
  await new Promise(setImmediate);
  assert.equal(frame.snapshot().uiStatePhase, "pending", "A native UI result cannot substitute for a held platform delivery.");
  assert(!rpc.some(value => value.operation === "receipt" && value.arguments.receipt.operation === "ui-state-result"));
  releaseUiDelivery(true);
  assert.equal((await freezing).outcome, "completed");
  let releaseResumeAck;
  const resumeAck = new Promise(resolve => { releaseResumeAck = resolve; });
  t.after(() => releaseResumeAck());
  view.webview.postMessage = async value => {
    if (value.type === "__pkmPresentationUiStateResult" && value.receipt.operation === "resume") await resumeAck;
    return true;
  };
  let stagingReleased = false;
  const resuming = binding.resumeUiStaging().then(() => { stagingReleased = true; });
  const uiResume = nativeEvents.at(-1).payload;
  viewEvents.emit("message", uiReply(uiResume));
  await new Promise(setImmediate); await new Promise(setImmediate);
  viewEvents.emit("message", { type: "__pkmPresentationReceipt", receipt: { ...frame.identity,
    operation: "ui-recovery-retired", sequence: uiIssued.sequence, hash: uiIssued.hash,
    challenge: uiIssued.message.recovery.challenge, outcome: "resume-acknowledged",
    resumeSequence: uiResume.sequence, resumeHash: uiResume.hash } });
  await new Promise(setImmediate);
  assert.throws(() => frame.assertSettled(), /pending/, "A counterfeit acknowledgment receipt cannot retire a held actual native owner-ack delivery.");
  assert.equal(stagingReleased, false, "Staging release must await actual native owner-ack delivery and recovery retirement.");
  releaseResumeAck(); await new Promise(setImmediate); await new Promise(setImmediate);
  await resuming; assert.equal(stagingReleased, true);
  frame.assertSettled();
  view.webview.postMessage = async () => true;
  viewEvents.emit("message", { ...frame.identity, sequence: 2, message: { type: "prompt" } });
  await new Promise(setImmediate);
  assert.equal(frame.snapshot().dialogReplies[0].settled, false);
  assert(!rpc.some(value => value.operation === "reply"), "Held native API must not emit completion or reply.");
  const issued = frame.snapshot().dialogReplies[0];
  const control = nativeEvents.find(event => event.event === "dialog").payload;
  child.emit("message", nativeEvents.find(event => event.event === "dialog"));
  assert.equal(interactions, 1, "A duplicate issued event must not reopen or replay the held native interaction.");
  const bound = { ...frame.identity, sequence: control.publication.sequence, hash: control.publication.hash, requestId: control.requestId };
  await assert.rejects(manager.control(child.clientId, "receipt", { id, receipt: { ...frame.identity,
    operation: "host-dialog-applied", sequence: issued.sequence, hash: control.publication.hash, requestId: issued.requestId } }), /platform/);
  for (const changed of [{ value: [1] }, { nonce: "foreign", value: [0] }, { sequence: 2, value: [0] }])
    await assert.rejects(manager.control(child.clientId, "reply", { id, platformProof: control.platformProof,
      receipt: { ...bound, operation: "host-dialog-reply", ...changed } }), /choice|stale|unissued|not issued/);
  await assert.rejects(manager.control(child.clientId, "reply", { id, platformProof: "counterfeit",
    receipt: { ...bound, operation: "host-dialog-reply", value: [0] } }), /not issued/);
  fenced = true;
  await assert.rejects(manager.control(child.clientId, "dispatch", { id, message: {} }), /business fenced/);
  releaseInteraction({ index: 0 });
  await new Promise(setImmediate); await new Promise(setImmediate);
  assert.equal(frame.snapshot().dialogReplies[0].applied, true);
  child.emit("message", nativeEvents.find(event => event.event === "dialog"));
  assert.equal(interactions, 1, "Completed native dialog identities remain fenced against event replay.");
  assert.equal(frame.snapshot().settledThrough, 1, "The original business continuation is still independently active.");
  assert.equal(frame.snapshot().ready, false);
  const reply = rpc.find(value => value.operation === "reply" && value.arguments.receipt?.operation === "host-dialog-reply");
  assert(reply);
  await assert.rejects(manager.control(child.clientId, "reply", reply.arguments), /not issued/);
  releaseBusiness(); await new Promise(setImmediate);
  assert.equal(frame.snapshot().settledThrough, 2);
  assert.equal(frame.snapshot().ready, true);
  frame.assertSettled();
  fenced = false;
  const pending = assert.rejects(binding.request("message", { title: "Held dismissal", items: [] }), /disconnected/);
  await new Promise(setImmediate);
  assert.equal(frame.snapshot().dialogReplies.at(-1).admitted, false);
  await manager.control(child.clientId, "detach", { id });
  await pending;
  releaseMessage(null); await new Promise(setImmediate);
  assert.equal(journal.hasUncertainty(), true, "Detached held native interaction cannot be silently cancelled or declared applied.");
  assert.equal(new PluginLifecycleJournal(fs.realpathSync(directory)).hasUncertainty(), true);
});

test("native UI custody transfer awaits actual destination delivery and owner ack, rejects foreign clients and retains detach uncertainty", { timeout: 15000 }, async t => {
  const { directory } = fixture(t), { EventEmitter } = require("node:events");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const journal = new PluginLifecycleJournal(fs.realpathSync(directory)), lifecycle = new PluginLifecycleGate(() => true, journal);
  const root = path.join(directory, "root"); fs.mkdirSync(root);
  const child = Object.assign(new EventEmitter(), { clientId: randomUUID(), connected: true, unref() {}, disconnect() { this.connected = false; } });
  const handlers = new Map(), rpc = [], events = [], frames = [], bindings = [], authority = {};
  const uri = fsPath => ({ fsPath, toString: () => `file://${fsPath}` }), disposable = () => ({ dispose() {} });
  const manager = createAccountNativeSurfaces({ assertCurrent() {}, assertReceiptAuthority() {}, assertResource() {},
    resourceRoots: [directory], optionalResourceRoots: [directory],
    createFrameSession() {
      const frame = new PresentationFrame({ owner: "native-custody", generation: "pinned-custody", revision: 1 },
        { uiState: true, uiInputRecovery: true, uiTransferAuthority: authority, applicationKinds: ["state"],
          assertCurrent() {}, enroll: kind => lifecycle.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
      frames.push(frame); return frame;
    }, send: event => { events.push(event); child.emit("message", event); },
    async createClient(_surface, binding) {
      bindings.push(binding);
      return { html: "<html><head></head><body>Canonical</body></html>", async dispatch() {}, dispose() {} };
    } });
  t.after(() => manager.dispose());
  const native = { ...treePlatform, Uri: { file: uri }, workspace: { isTrusted: true }, TreeItem: class {},
    commands: { registerCommand: (id, work) => { handlers.set(id, work); return disposable(); }, executeCommand: async () => {} },
    window: { createTreeView: () => disposable(), registerWebviewViewProvider: (_id, provider) => { handlers.set("view", provider); return disposable(); } } };
  const runtime = source("account-native-client", {
    vscode: native, "node:os": { homedir: () => directory },
    "./account-client-routing": { readAccountClientRouting: () => ({ root, workspacePaths: [root] }) },
    "./account-credential-adapter": { attachReviewedAccountCredentials() { throw Error("unrequested"); } },
    "./extension-host-runtime": { loadedExtensionBuild: { version: "fixture" } },
    "./account-native-capability-client": { attachAccountNativeCapabilityClient() { throw Error("unrequested"); } },
    "./account-native-capabilities": { accountNativeCapabilities: [] },
    "./account-application-client": { connectAccountApplication: async () => child, async accountApplicationRequest(_child, command, args = {}) {
      if (command === "status") return { credentialStore: { phase: "ready" } };
      rpc.push(args); return manager.control(child.clientId, args.operation, args.arguments);
    } },
  });
  await runtime.activateAccountApplicationClient({ extensionPath: directory, globalStorageUri: { fsPath: directory },
    subscriptions: [], secrets: {}, extension: { packageJSON: {} } },
    () => root, { frameProtocol: "pkm.presentation.receipts/v1" });
  const views = [], emit = (index, receipt) => views[index].bus.emit("message",
    { type: "__pkmPresentationReceipt", receipt: { ...frames[index].identity, ...receipt } });
  for (let index = 0; index < 3; index++) {
    const bus = new EventEmitter(), disposed = new EventEmitter(), posted = [];
    const view = { bus, disposed, posted, webview: { cspSource: "'self' https://*.vscode-cdn.net",
      asWebviewUri: value => ({ toString: () => `https://file.vscode-resource.vscode-cdn.net${value.fsPath}` }),
      postMessage: async value => { posted.push(value); return true; },
      onDidReceiveMessage: handler => { bus.on("message", handler); return disposable(); } },
      onDidDispose: handler => { disposed.on("dispose", handler); return disposable(); } };
    views.push(view);
    await handlers.get("view").resolveWebviewView(view);
    emit(index, { operation: "hello", uiStateProtocol: "pkm.presentation.ui-state/v1",
      uiRecoveryProtocol: "pkm.presentation.ui-input-recovery/v1", uiTransferProtocol: "pkm.presentation.ui-transfer/v1" });
    await new Promise(setImmediate);
    bus.emit("message", { ...frames[index].identity, sequence: 1, message: { type: "ready" } });
    await new Promise(setImmediate);
    bindings[index].postMessage({ type: "state", chat: { id: "custody" } });
    const state = events.at(-1).payload;
    emit(index, { operation: "applied", sequence: state.sequence, hash: state.hash });
    await new Promise(setImmediate);
  }
  const reply = (index, issued, extra = {}) => emit(index, { operation: "ui-state-result", sequence: issued.sequence,
    hash: issued.hash, challenge: issued.message.challenge, outcome: "completed", ...extra });
  const control = async (index, operation, extra) => {
    const pending = bindings[index].requestUiState(operation), issued = events.at(-1).payload;
    reply(index, issued, extra);
    assert.equal((await pending).outcome, "completed");
    await new Promise(setImmediate); return issued;
  };
  const original = await control(0, "freeze");
  const snapshot = { chat: "custody", drafts: { custody: "native private" }, draft: "native private",
    selection: { start: 2, end: 9, direction: "backward" }, focus: "prompt",
    reading: { paused: true, scrollTop: 140, height: 500, extent: 3000, anchor: { message: "reply", offset: -7 } } };
  const capture = async () => {
    const pending = bindings[0].requestUiState("capture"), issued = events.at(-1).payload;
    reply(0, issued, { snapshot }); return (await pending).captureId;
  };
  const id = rpc.filter(value => value.operation === "attach")[1].arguments.id;
  const freeze = await control(1, "freeze");
  const captureId = await capture();
  let releaseDelivery;
  const delivery = new Promise(resolve => { releaseDelivery = resolve; });
  t.after(() => releaseDelivery(true));
  views[1].webview.postMessage = () => delivery;
  const pending = bindings[1].transferUiState(frames[0], captureId), issued = events.at(-1).payload;
  const receipt = { ...frames[1].identity, operation: "ui-state-result", sequence: issued.sequence,
    hash: issued.hash, challenge: issued.message.challenge, outcome: "completed" };
  await assert.rejects(manager.control(randomUUID(), "receipt", { id, receipt }), /not attached/);
  emit(0, receipt);
  reply(1, issued);
  await new Promise(setImmediate);
  assert.equal(frames[1].snapshot().uiStatePhase, "pending");
  assert(!rpc.some(value => value.operation === "receipt" && value.arguments.id === id
    && value.arguments.receipt.sequence === issued.sequence), "DOM application cannot replace held native delivery.");
  releaseDelivery(true);
  assert.equal((await pending).outcome, "completed");
  await new Promise(setImmediate);
  let releaseAck;
  const ack = new Promise(resolve => { releaseAck = resolve; });
  t.after(() => releaseAck());
  views[1].webview.postMessage = async value => {
    if (value.type === "__pkmPresentationUiStateResult" && value.receipt.operation === "resume") await ack;
    return true;
  };
  const resume = await control(1, "resume");
  emit(1, { operation: "ui-recovery-retired", sequence: freeze.sequence, hash: freeze.hash,
    challenge: freeze.message.recovery.challenge, outcome: "resume-acknowledged", resumeSequence: resume.sequence, resumeHash: resume.hash });
  await new Promise(setImmediate);
  assert.equal(frames[1].snapshot().uiStatePhase, "pending", "Held actual owner acknowledgment cannot be forged away.");
  releaseAck(); await new Promise(setImmediate); await new Promise(setImmediate);
  assert.equal(frames[1].snapshot().uiStatePhase, "restored");
  await control(2, "freeze");
  const secondId = await capture();
  views[2].webview.postMessage = async () => false;
  const failed = bindings[2].transferUiState(frames[0], secondId), failedIssue = events.at(-1).payload;
  reply(2, failedIssue);
  await new Promise(setImmediate); await new Promise(setImmediate);
  views[2].disposed.emit("dispose"); await new Promise(setImmediate);
  assert.equal((await failed).kind, "ui-only-control-uncertain");
  assert.equal(journal.hasUncertainty(), true);
  emit(0, { operation: "ui-input-recovered", sequence: original.sequence, hash: original.hash,
    challenge: original.message.recovery.challenge, outcome: "input-gate-released-with-current-policy", trigger: "transport-uncertain" });
  await new Promise(setImmediate);
  assert.equal(frames[0].snapshot().uiStatePhase, "recovered");
  assert.equal(journal.hasUncertainty(), true);
  for (const filename of fs.readdirSync(directory))
    if (fs.statSync(path.join(directory, filename)).isFile())
      assert.equal(fs.readFileSync(path.join(directory, filename), "utf8").includes("native private"), false);
});

test("native reserved recovery awaits actual freeze delivery after a rejected owner result and retains original uncertainty", async t => {
  const { directory } = fixture(t), { EventEmitter } = require("node:events");
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const journal = new PluginLifecycleJournal(fs.realpathSync(directory)), lifecycle = new PluginLifecycleGate(() => true, journal);
  const root = path.join(directory, "root"); fs.mkdirSync(root);
  const child = Object.assign(new EventEmitter(), { clientId: randomUUID(), connected: true, unref() {}, disconnect() { this.connected = false; } });
  const messages = new EventEmitter(), handlers = new Map(), rpc = [], posted = [], events = [];
  let frame, binding, releaseDelivery;
  const delivery = new Promise(resolve => { releaseDelivery = resolve; });
  const manager = createAccountNativeSurfaces({ assertCurrent() {}, assertReceiptAuthority() {}, assertResource() {},
    resourceRoots: [directory], optionalResourceRoots: [directory],
    createFrameSession() {
      frame = new PresentationFrame({ owner: "native-recovery", generation: "pinned-native-recovery", revision: 1 },
        { uiState: true, uiInputRecovery: true, applicationKinds: ["state"], assertCurrent() {},
          enroll: kind => lifecycle.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
      return frame;
    },
    send(event) { events.push(event); child.emit("message", event); },
    async createClient(_surface, value) { binding = value; return { html: "<html><head></head><body>Canonical</body></html>",
      async dispatch() {}, dispose() {} }; },
  });
  t.after(() => { releaseDelivery(true); manager.dispose(); });
  const disposable = () => ({ dispose() {} }), uri = fsPath => ({ fsPath, toString: () => `file://${fsPath}` });
  const native = { ...treePlatform, Uri: { file: uri }, workspace: { isTrusted: true }, TreeItem: class {},
    commands: { registerCommand: () => disposable(), executeCommand: async () => {} },
    window: { createTreeView: () => disposable(), registerWebviewViewProvider: (_id, provider) => { handlers.set("view", provider); return disposable(); } } };
  const runtime = source("account-native-client", {
    vscode: native, "node:os": { homedir: () => directory },
    "./account-client-routing": { readAccountClientRouting: () => ({ root, workspacePaths: [root] }) },
    "./account-credential-adapter": { attachReviewedAccountCredentials() { throw new Error("unrequested"); } },
    "./extension-host-runtime": { loadedExtensionBuild: { version: "fixture" } },
    "./account-native-capability-client": { attachAccountNativeCapabilityClient() { throw new Error("unrequested"); } },
    "./account-native-capabilities": { accountNativeCapabilities: [] },
    "./account-application-client": { connectAccountApplication: async () => child,
      async accountApplicationRequest(_child, command, args = {}) {
        if (command === "status") return { credentialBridgeAttached: false, credentialStore: { phase: "ready" } };
        rpc.push(args); return manager.control(child.clientId, args.operation, args.arguments);
      } },
  });
  await runtime.activateAccountApplicationClient({ extensionPath: directory, globalStorageUri: { fsPath: directory },
    subscriptions: [], secrets: {},
    extension: { packageJSON: {} } }, () => root, { frameProtocol: "pkm.presentation.receipts/v1" });
  const view = { webview: { cspSource: "'self' https://*.vscode-cdn.net",
    asWebviewUri: value => ({ toString: () => `https://file.vscode-resource.vscode-cdn.net${value.fsPath}` }),
    postMessage: async value => { posted.push(value); return true; },
    onDidReceiveMessage: handler => { messages.on("message", handler); return disposable(); } },
    onDidDispose: () => disposable() };
  await handlers.get("view").resolveWebviewView(view);
  const emit = receipt => messages.emit("message", { type: "__pkmPresentationReceipt", receipt: { ...frame.identity, ...receipt } });
  emit({ operation: "hello", uiStateProtocol: "pkm.presentation.ui-state/v1",
    uiRecoveryProtocol: "pkm.presentation.ui-input-recovery/v1" });
  await new Promise(setImmediate);
  messages.emit("message", { ...frame.identity, sequence: 1, message: { type: "ready" } });
  await new Promise(setImmediate);
  binding.postMessage({ type: "state", chat: { id: "recovery" } });
  const state = events.at(-1).payload;
  emit({ operation: "applied", sequence: state.sequence, hash: state.hash }); await new Promise(setImmediate);
  view.webview.postMessage = async value => { await delivery; posted.push(value); return true; };
  const freezing = binding.requestUiState("freeze"), issued = events.at(-1).payload;
  frame.receipt({ ...frame.identity, operation: "delivery-uncertain", sequence: issued.sequence, hash: issued.hash });
  const recovery = { operation: "ui-input-recovered", sequence: issued.sequence, hash: issued.hash,
    challenge: issued.message.recovery.challenge, outcome: "input-gate-released-with-current-policy", trigger: "transport-uncertain" };
  emit({ operation: "ui-state-result", sequence: issued.sequence, hash: issued.hash,
    challenge: issued.message.challenge, outcome: "completed" });
  emit({ ...recovery, challenge: "0".repeat(64) });
  await new Promise(setImmediate);
  emit(recovery); await new Promise(setImmediate);
  assert(!rpc.some(value => value.operation === "receipt" && value.arguments.receipt.operation === "ui-input-recovered"),
    "Even a pre-reserved recovery cannot substitute for actual platform delivery.");
  releaseDelivery(true);
  await new Promise(setImmediate); await new Promise(setImmediate); await new Promise(setImmediate);
  assert(posted.some(value => value.type === "__pkmPresentationUiStateResult" && value.receipt.kind === "ui-only-control-rejected-not-task-completed"));
  assert(posted.some(value => value.type === "__pkmPresentationUiStateResult"
    && value.receipt.kind === "ui-input-recovery-settled-not-task-completed"));
  assert.equal(frame.snapshot().uiStatePhase, "recovered");
  assert.throws(() => frame.assertSettled(), /uncertain/);
  assert.equal(journal.hasUncertainty(), true);
  const attempts = rpc.filter(value => value.operation === "receipt" && value.arguments.receipt.operation === "ui-input-recovered").length;
  emit(recovery); await new Promise(setImmediate);
  assert.equal(rpc.filter(value => value.operation === "receipt" && value.arguments.receipt.operation === "ui-input-recovered").length, attempts,
    "A consumed recovery reservation cannot be reused.");
  frame.close(); assert.equal((await freezing).kind, "ui-only-control-uncertain");
  assert.equal(new PluginLifecycleJournal(fs.realpathSync(directory)).hasUncertainty(), true);
});

test("native client routing requires actual independent profile drain and refuses a changed binding", {
  skip: process.platform !== "linux",
}, async t => {
  const { directory } = fixture(t), root = path.join(directory, "root"), application = path.join(directory, "application");
  fs.mkdirSync(root, { mode: 0o700 }); fs.mkdirSync(application, { mode: 0o700 });
  const managed = require(path.join(dist, "runtime/managed-writer-session"));
  const { HostWriterAdmission } = require(path.join(dist, "runtime/host-writer-admission"));
  const { writeAccountApplicationJson } = require(path.join(dist, "runtime/account-application-state"));
  const routing = source("account-client-routing"), sessionId = randomUUID();
  const stat = fs.lstatSync(root, { bigint: true });
  managed.provisionManagedWriterSession(root, sessionId);
  const binding = { schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`,
    sessionId, workspacePaths: [root], reviewedAt: new Date().toISOString(), payloadBuild: "a".repeat(64) };
  writeAccountApplicationJson(path.join(application, "binding.json"), binding);
  assert.equal(routing.readAccountClientRouting(application), undefined);
  const profile = managed.registerManagedProfile(root, sessionId, createHash("sha256").update("native-client").digest("hex"));
  const admission = new HostWriterAdmission(root, () => root);
  managed.bindManagedProfileHostAdmission(root, profile, admission);
  assert.throws(() => routing.reviewAccountClientRouting(application), /independent domain-drain evidence/);
  assert.equal(fs.existsSync(path.join(application, "client-routing.json")), false);
  await admission.drain();
  managed.completeManagedProfile(root, profile);
  routing.reviewAccountClientRouting(application);
  assert.equal(routing.readAccountClientRouting(application).root, root);
  const record = JSON.parse(fs.readFileSync(path.join(application, "client-routing.json"), "utf8"));
  writeAccountApplicationJson(path.join(application, "client-routing.json"), { ...record, sessionId: randomUUID() });
  assert.throws(() => routing.readAccountClientRouting(application), /no legacy business owner/);
});

test("reviewed default native activation attaches canonical presentation, buffers startup and never loads native business code", async t => {
  const { directory, assets } = fixture(t), { EventEmitter } = require("node:events");
  const root = path.join(directory, "root"), extensionPath = path.join(directory, "extension");
  fs.mkdirSync(root); fs.mkdirSync(path.join(extensionPath, "dist/webview"), { recursive: true });
  fs.symlinkSync(path.resolve(__dirname, "../resources"), path.join(extensionPath, "resources"), "dir");
  const chatAssets = path.join(directory, "retained-kernel/dist/chat-runtime-plugin/ui");
  fs.mkdirSync(chatAssets, { recursive: true });
  const commands = new Map(), providers = new Map(), treeProviders = new Map(), calls = [], panels = [], connections = [];
  const copied = [];
  let latestChild, ownerFence = false, fenceOnAttachReply = false, holdDelivery = false, finishDelivery, rejectDelivery = false;
  const { PresentationFrame } = require(path.join(dist, "runtime/presentation-frame"));
  const { PluginLifecycleGate, PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const journal = new PluginLifecycleJournal(fs.realpathSync(directory)), lifecycle = new PluginLifecycleGate(() => true, journal);
  const frames = new Map();
  const disposable = () => ({ dispose() {} });
  const uri = filename => ({ fsPath: filename, toString: () => `file://${filename}` });
  const makeView = () => {
    const messages = new EventEmitter(), disposed = new EventEmitter();
    const view = { webview: { html: "", cspSource: "'self' https://*.vscode-cdn.net", posted: [],
      asWebviewUri: resource => ({ toString: () => `https://file.vscode-resource.vscode-cdn.net${resource.fsPath}` }),
      onDidReceiveMessage: handler => { messages.on("message", handler); return { dispose: () => messages.off("message", handler) }; },
      async postMessage(value) {
        if (holdDelivery) await new Promise(resolve => { finishDelivery = resolve; });
        this.posted.push(value); return !rejectDelivery;
      },
    }, reveal() {}, onDidDispose: handler => { disposed.on("dispose", handler); return disposable(); },
    dispose() { disposed.emit("dispose"); }, receive: message => messages.emit("message", message) };
    return view;
  };
  const native = {
    ...treePlatform,
    Uri: { file: uri }, ViewColumn: { One: 1 }, QuickPickItemKind: { Separator: -1, Default: 0 },
    TreeItem: class { constructor(label, collapsibleState) { Object.assign(this, { label, collapsibleState }); } },
    workspace: { isTrusted: true, getConfiguration: () => ({ get: (_key, fallback) => fallback }) },
    env: { language: "en", clipboard: { async writeText(value) { copied.push(value); }, async readText() { return ""; } } }, commands: {
      registerCommand: (id, work) => { commands.set(id, work); return disposable(); },
      executeCommand: async (id, ...args) => {
        if (id === "personalKnowledge.apiChat.focus") {
          if (!native.chat) { native.chat = makeView(); await providers.get("personalKnowledge.apiChat").resolveWebviewView(native.chat); }
          return;
        }
        return commands.get(id)?.(...args);
      },
    }, window: {
      setStatusBarMessage: disposable,
      registerWebviewViewProvider: (id, provider) => { providers.set(id, provider); return disposable(); },
      createTreeView: (id, options) => { treeProviders.set(id, options.treeDataProvider); return disposable(); },
      createWebviewPanel: () => { const view = makeView(); panels.push(view); return view; },
    },
  };
  const runtime = source("account-native-client", {
    vscode: native,
    "./account-client-routing": { readAccountClientRouting() {
      if (ownerFence) throw new Error("reviewed binding changed");
      return { root, workspacePaths: [root] };
    } },
    "./account-credential-adapter": { attachReviewedAccountCredentials() { throw new Error("No unreviewed adapter may attach."); } },
    "./extension-host-runtime": { loadedExtensionBuild: { version: "fixture" } },
    "./account-native-capability-client": { attachAccountNativeCapabilityClient() { throw new Error("Native authority must be explicitly reviewed."); } },
    "./account-native-capabilities": { accountNativeCapabilities: ["models", "editor-context", "debug-inspection"] },
    "./account-application-client": {
      async connectAccountApplication() {
        const child = new EventEmitter();
        Object.assign(child, { clientId: randomUUID(), connected: true, disconnect() { this.connected = false; }, unref() {} });
        connections.push(child); latestChild = child; return child;
      },
      async accountApplicationRequest(child, command, args = {}) {
        calls.push({ command, ...args });
        if (command === "status") return { pid: 4242, nativeResourceRoots: [assets, chatAssets, path.join(root, "papers")],
          credentialPersistence: "linux-secret-service", credentialBridgeAttached: false,
          credentialStore: { provider: "linux-secret-service", phase: "ready", automaticReplay: false } };
        if (command === "chat") return { chats: [{ id: "owned-chat", chatUrl: "pkm://chats/owner/owned-chat" }], nextOffset: null };
        if (command === "knowledge") {
          if (ownerFence) throw new Error("owner is not accepting");
          if (args.operation === "resolve-locator") return {
            kind: "panel", type: "note", key: "owned-note", tab: "notes", title: "Owner note",
          };
          if (args.operation === "folder-list") return { folders: ["research/nested", "empty"] };
          if (args.operation === "note-list") return { items: [
            { slug: "owned-note", title: "Owner note", category: "research/nested" },
          ], nextOffset: null };
          throw new Error("Unexpected native navigation request.");
        }
        if (command === "system" && args.operation === "environment-list")
          return [{ id: "owned-environment", name: "Owner environment" }];
        if (args.operation === "receipt") return frames.get(args.arguments.id).receipt(args.arguments.receipt);
        if (args.operation === "attach") {
          frames.get(args.arguments.id)?.close();
          const frame = new PresentationFrame({ owner: "native-owner", generation: "fixture-generation", revision: 0 },
            { assertCurrent() {}, enroll: kind => lifecycle.admit(kind), hasOutstandingReceipts: () => journal.hasUncertainty() });
          frames.set(args.arguments.id, frame);
          child.emit("message", { type: "account-native-surface", clientId: child.clientId, surfaceId: args.arguments.id,
            event: "message", payload: { type: "owner-startup-state" } });
          if (fenceOnAttachReply) ownerFence = true;
          return { html: `<html>canonical ${args.arguments.surface}</html>`, frame: frame.identity };
        }
      },
    },
  });
  fs.mkdirSync(path.join(extensionPath, "github-sync"), { mode: 0o700 });
  const context = { extensionPath, globalStorageUri: { fsPath: extensionPath },
    subscriptions: [], secrets: {}, extension: { packageJSON: {} } };
  assert.equal(await runtime.activateAccountApplicationClient(context, () => root), true);
  const tree = treeProviders.get("personalKnowledge.sidebarView");
  const modules = await tree.getChildren();
  assert.deepEqual(modules.map(node => node.label), ["Knowledge", "Tools", "Automation", "Projects", "Settings"]);
  const notes = (await tree.getChildren(modules[0])).find(node => node.tab === "notes");
  const research = (await tree.getChildren(notes)).find(node => node.label === "research");
  assert.deepEqual(calls.find(call => call.command === "github-sync-source"), {
    command: "github-sync-source", directory: path.join(extensionPath, "github-sync"),
  }, "The native client must publish only its own original profile's read-only Sync status source.");
  const nested = (await tree.getChildren(research))[0], note = (await tree.getChildren(nested))[0];
  const item = tree.getTreeItem(note);
  assert.equal(item.label, "Owner note");
  assert.equal(item.collapsibleState, native.TreeItemCollapsibleState.None);
  assert.equal(tree.getTreeItem(nested).collapsibleState, native.TreeItemCollapsibleState.Collapsed);
  assert.equal(item.command.command, "personalKnowledge.openNote");
  assert(commands.has("personalKnowledge.copyNavigationPath"), "Original Copy Path command must remain available.");
  await native.commands.executeCommand("personalKnowledge.copyNavigationPath", note);
  await native.commands.executeCommand("personalKnowledge.copyNavigationPath", nested);
  assert.deepEqual(copied, ["pkm://notes/owned-note", "pkm://notes/research/nested/"]);
  const environments = (await tree.getChildren(modules[1])).find(node => node.tab === "envs");
  const environmentItem = tree.getTreeItem((await tree.getChildren(environments))[0]);
  assert.equal(environmentItem.command.command, "personalKnowledge.openEnvironments");
  assert.deepEqual(environmentItem.command.arguments, ["owned-environment"]);
  let refreshed = 0;
  tree.onDidChangeTreeData(() => { refreshed++; });
  await native.commands.executeCommand("personalKnowledge.refreshTree");
  assert.equal(refreshed, 1);
  await native.commands.executeCommand(item.command.command, ...item.command.arguments);
  await native.commands.executeCommand("personalKnowledge.openPanelTab", "recipes");
  await native.commands.executeCommand("personalKnowledge.openEnvironments", "owned-environment");
  const panel = panels[0];
  assert.match(panel.webview.html, /canonical panel/);
  assert(panel.webview.options.localResourceRoots.some(uri => uri.fsPath === assets));
  assert(!panel.webview.options.localResourceRoots.some(uri => uri.fsPath.startsWith(extensionPath + path.sep)),
    "Presentation resources come from the verified owner, not a replaceable installation.");
  assert(panel.webview.options.localResourceRoots.some(uri => uri.fsPath === path.join(root, "papers")),
    "Optional resource bases must remain mapped even before their directories exist.");
  assert.equal(fs.existsSync(path.join(root, "papers")), false, "Presenting a URI must not create business files.");
  assert.deepEqual(panel.webview.posted, []);
  panel.receive({ command: "ready" });
  await new Promise(setImmediate);
  assert.deepEqual(panel.webview.posted, [{ type: "owner-startup-state" },
    { command: "openItem", type: "note", key: "owned-note" }, { command: "openTab", tab: "recipes" },
    { command: "focusEnvironment", environmentId: "owned-environment" }]);
  assert(commands.has("personalKnowledge.goToPkmPath"), "Original Go to PKM Path command must remain available.");
  await native.commands.executeCommand("personalKnowledge.goToPkmPath", "pkm://notes/owned-note");
  assert.deepEqual(panel.webview.posted.at(-1), { command: "openItem", type: "note", key: "owned-note" });
  assert(calls.some(call => call.command === "knowledge" && call.operation === "resolve-locator"
    && call.arguments.locator === "pkm://notes/owned-note"));
  await native.commands.executeCommand("personalKnowledge.openSkill", "owned-skill");
  assert.deepEqual(panel.webview.posted.at(-1), { command: "openItem", type: "skill", key: "owned-skill" });
  ownerFence = true;
  await assert.rejects(tree.getChildren(notes), /reviewed binding changed/);
  await assert.rejects(native.commands.executeCommand("personalKnowledge.copyNavigationPath", note), /reviewed binding changed/);
  await assert.rejects(native.commands.executeCommand("personalKnowledge.goToPkmPath", "pkm://notes/owned-note"), /reviewed binding changed/);
  ownerFence = false;
  await native.commands.executeCommand("personalKnowledge.openApiChat", "pkm://chats/owner/owned-chat");
  assert(calls.some(call => call.operation === "dispatch" && call.arguments.message.type === "select"
    && call.arguments.message.id === "owned-chat"));
  const chatAttachment = calls.findLast(call => call.operation === "attach");
  assert(native.chat.webview.options.localResourceRoots.some(uri => uri.fsPath === chatAssets),
    "Native Chat must admit the verified full-runtime plugin's separate UI root.");
  assert(chatAttachment.arguments.resources.some(resource => resource.root === chatAssets
    && resource.uri === `https://file.vscode-resource.vscode-cdn.net${chatAssets}`),
  "The account owner receives the same exact plugin resource mapping as the native view.");
  latestChild.emit("message", { type: "account-native-surface", clientId: latestChild.clientId, surfaceId: chatAttachment.arguments.id, event: "reload" });
  await new Promise(setImmediate);
  assert.equal(calls.findLast(call => call.operation === "attach").arguments.surface, "chat");
  assert.equal(connections.length, 1, "All native surfaces use one connection to the same owner.");
  native.chat.receive({ type: "ready" });
  await new Promise(setImmediate);
  const callsBeforeDelivery = calls.length;
  holdDelivery = true;
  latestChild.emit("message", { type: "account-native-surface", clientId: latestChild.clientId,
    surfaceId: chatAttachment.arguments.id, event: "message", payload: { type: "pending-native-application" } });
  assert.equal(typeof finishDelivery, "function");
  assert(!native.chat.webview.posted.some(value => value.type === "pending-native-application"));
  assert.equal(calls.length, callsBeforeDelivery, "An owner event is enqueued without any UI-application acknowledgement RPC.");
  holdDelivery = false; finishDelivery();
  await new Promise(setImmediate);
  assert(native.chat.webview.posted.some(value => value.type === "pending-native-application"));
  assert.equal(calls.length, callsBeforeDelivery, "Even a completed Webview.postMessage does not acknowledge frame application to the owner.");
  const ownedFrame = frames.get(chatAttachment.arguments.id);
  ownedFrame.receipt({ ...ownedFrame.identity, operation: "hello" });
  const publication = ownedFrame.publication({ type: "modelPickerClosed" });
  holdDelivery = true; rejectDelivery = true;
  latestChild.emit("message", { type: "account-native-surface", clientId: latestChild.clientId,
    surfaceId: chatAttachment.arguments.id, event: "message", payload: publication });
  assert.equal(ownedFrame.snapshot().appliedThrough, 0);
  assert.equal(ownedFrame.snapshot().ready, false, "Held native delivery cannot settle the owner application lease.");
  native.chat.receive({ type: "__pkmPresentationReceipt", receipt: { ...ownedFrame.identity, operation: "applied",
    sequence: publication.sequence, hash: publication.hash } });
  await new Promise(setImmediate);
  assert(!calls.some(call => call.operation === "receipt" && call.arguments.receipt.operation === "applied"),
    "UI application must await actual native delivery settlement; a later rejected delivery cannot race known application.");
  holdDelivery = false; finishDelivery();
  await new Promise(setImmediate); await new Promise(setImmediate);
  assert(calls.some(call => call.operation === "receipt" && call.arguments.receipt.operation === "delivery-uncertain"));
  assert.equal(ownedFrame.snapshot().uncertain, true, "A rejected delivery is durably reported, not dropped as a fire-and-forget promise.");
  assert.equal(ownedFrame.snapshot().appliedThrough, 0);
  assert.equal(journal.hasUncertainty(), true);
  rejectDelivery = false;
  fenceOnAttachReply = true;
  latestChild.emit("message", { type: "account-native-surface", clientId: latestChild.clientId,
    surfaceId: chatAttachment.arguments.id, event: "reload" });
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.match(native.chat.webview.html, /account connection unavailable/);
  assert.equal(calls.at(-1).operation, "detach", "A changed local owner must release the delivered presentation without opening another connection.");
  assert.equal(commands.has("personalKnowledge.startServerItem"), false, "No native business command is registered.");
  ownerFence = true;
  await assert.rejects(native.commands.executeCommand("personalKnowledge.open"), /binding changed/);
  panel.dispose();
  await new Promise(setImmediate);
  assert(calls.some(call => call.operation === "detach"));
  for (const subscription of context.subscriptions.reverse()) subscription.dispose();
  await new Promise(setImmediate);
  assert.equal(latestChild.connected, false);
});

test("reviewed native SDK adapter streams before provider completion and rejects foreign clients and out-of-scope context", async t => {
  const { directory, assets } = fixture(t), { EventEmitter } = require("node:events");
  const file = path.join(assets, "test asset.js"), outside = path.join(directory, "outside.txt");
  fs.writeFileSync(outside, "OUTSIDE_PRIVATE_FIXTURE");
  const child = new EventEmitter();
  Object.assign(child, { clientId: randomUUID(), connected: true });
  const replies = new Map(), waiting = new Map(), chunks = [], reports = [], requests = [];
  let release, reviewCount = 0;
  const gate = new Promise(resolve => { release = resolve; });
  class Cancellation {
    token = { isCancellationRequested: false };
    cancel() { this.token.isCancellationRequested = true; }
    dispose() {}
  }
  class TextPart { constructor(value) { this.value = value; } }
  const nativeModel = { id: "native-fixture", vendor: "fixture", name: "Fixture", family: "fixture", version: "1",
    maxInputTokens: 32768, capabilities: { toolCalling: true },
    async countTokens(value) { return JSON.stringify(value).length; },
    async sendRequest(messages, options, token) {
      requests.push({ messages, options, token });
      return { stream: (async function* () {
        yield new TextPart("FIRST_NATIVE_PART");
        await gate;
        yield new TextPart("LAST_NATIVE_PART");
      })() };
    } };
  const native = {
    CancellationTokenSource: Cancellation, LanguageModelTextPart: TextPart,
    LanguageModelChatMessage: { User: content => ({ role: 1, content }), Assistant: content => ({ role: 2, content }) },
    workspace: { workspaceFolders: [{ uri: { scheme: "file", fsPath: assets } }] },
    window: { async showWarningMessage() { reviewCount++; return "Attach reviewed native capabilities"; },
      activeTextEditor: { document: { uri: { scheme: "file", fsPath: file }, version: 3, languageId: "javascript",
        getText: () => "REVIEWED_EDITOR_TEXT" }, selection: { start: { line: 0 }, end: { line: 0 } } } },
    debug: { activeDebugSession: { id: "debug-id", name: "Fixture", type: "node", configuration: { secret: "NEVER_EXPORTED" },
      workspaceFolder: { uri: { fsPath: assets } } } },
    lm: { async selectChatModels() { return [nativeModel, { ...nativeModel, vendor: "copilotcli" }]; } },
  };
  const root = assets, capabilities = ["models", "editor-context", "debug-inspection"];
  const runtime = source("account-native-capability-client", {
    vscode: native, "./account-native-capabilities": { accountNativeCapabilities: capabilities },
    "./account-application-client": { async accountApplicationRequest(child, command, args) {
      assert.equal(command, "native-capability");
      if (args.operation === "attach") {
        const requestId = randomUUID();
        const completion = new Promise(resolve => waiting.set(requestId, resolve));
        child.emit("message", { type: "account-native-capability", clientId: child.clientId, requestId,
          operation: "review", arguments: { root, workspacePaths: [assets], capabilities } });
        assert.equal(await completion, true);
      } else if (args.operation === "reply") {
        replies.set(args.arguments.requestId, args.arguments);
        waiting.get(args.arguments.requestId)?.(args.arguments.value);
      } else if (args.operation === "stream") chunks.push(args.arguments);
    } },
  });
  const adapter = await runtime.attachAccountNativeCapabilityClient(child, {
    root, workspacePaths: [assets], capabilities, assertCurrent() {}, report: error => reports.push(error),
  });
  t.after(() => adapter.dispose());
  const send = async (operation, args, wait = true) => {
    const requestId = randomUUID();
    child.emit("message", { type: "account-native-capability", clientId: child.clientId, requestId, operation, arguments: args });
    if (wait) {
      const end = Date.now() + 2000;
      while (!replies.has(requestId) && Date.now() < end) await new Promise(setImmediate);
      assert(replies.has(requestId), `Missing exact native reply: ${operation}`);
    } else await new Promise(setImmediate);
    return { requestId, response: replies.get(requestId) };
  };
  assert.equal(reviewCount, 1);
  const discovery = await send("models.discover", {});
  assert.deepEqual(discovery.response.value.map(model => model.vendor), ["fixture"]);
  const inference = await send("models.infer", { model: { id: "native-fixture", vendor: "fixture" }, stream: true,
    messages: [{ role: 1, content: [{ kind: "text", value: "REVIEWED_PROMPT" }] }], options: {} }, false);
  assert.equal(chunks.length, 1, "The first part must cross IPC before the provider finishes.");
  assert.equal(replies.has(inference.requestId), false);
  assert.equal(chunks[0].sequence, 0);
  assert.equal(chunks[0].parts[0].value, "FIRST_NATIVE_PART");
  child.emit("message", { type: "account-native-capability", clientId: randomUUID(), requestId: randomUUID(),
    operation: "models.infer", arguments: {} });
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  release();
  const end = Date.now() + 2000;
  while (!replies.has(inference.requestId) && Date.now() < end) await new Promise(setImmediate);
  assert.deepEqual(replies.get(inference.requestId).value, { completed: true, sequence: 2 });
  assert.deepEqual(chunks.map(chunk => chunk.sequence), [0, 1]);
  assert.equal((await send("editor.context", {})).response.value.content, "REVIEWED_EDITOR_TEXT");
  assert.equal(JSON.stringify((await send("debug.inspect", {})).response.value).includes("NEVER_EXPORTED"), false);
  native.window.activeTextEditor.document.uri.fsPath = outside;
  assert.equal((await send("editor.context", {})).response.ok, false);
  assert.equal(reports.length, 1);
  assert.equal(JSON.stringify([...replies.values()]).includes("OUTSIDE_PRIVATE_FIXTURE"), false);
  let releaseCancelled;
  const cancelledGate = new Promise(resolve => { releaseCancelled = resolve; });
  nativeModel.sendRequest = async () => ({ stream: (async function* () {
    yield new TextPart("BEFORE_CANCELLATION");
    await cancelledGate;
  })() });
  const cancelled = await send("models.infer", { model: { id: "native-fixture", vendor: "fixture" }, stream: true,
    messages: [{ role: 1, content: [{ kind: "text", value: "CANCELLED_PROMPT" }] }], options: {} }, false);
  child.emit("message", { type: "account-native-capability", clientId: child.clientId,
    requestId: cancelled.requestId, operation: "cancel", arguments: {} });
  releaseCancelled();
  const cancelledEnd = Date.now() + 2000;
  while (!replies.has(cancelled.requestId) && Date.now() < cancelledEnd) await new Promise(setImmediate);
  assert.equal(replies.get(cancelled.requestId).ok, false, "A provider ending after cancellation is not confirmed business completion.");
  assert.equal(reports.length, 2);
});

test("standalone CLI never adopts a Root, exposes credentials in status or overwrites an existing review", {
  skip: process.platform !== "linux",
}, async t => {
  const { directory } = fixture(t), root = path.join(directory, "root"), home = path.join(directory, "home");
  fs.mkdirSync(root, { mode: 0o700 }); fs.mkdirSync(home, { mode: 0o700 });
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome; });
  const protocol = source("account-application-protocol");
  const secretStore = source("account-secret-store", { "./account-application-protocol": protocol });
  const { accountApplicationCli } = source("account-application-cli", {
    "./account-application-protocol": protocol, "./account-secret-store": secretStore,
    "./account-client-routing": source("account-client-routing"),
  });
  const output = [], write = value => output.push(value);
  await accountApplicationCli(["status", "--root", root], write);
  assert.deepEqual(JSON.parse(output.pop()), { root, state: "unconfigured", started: false });
  await assert.rejects(accountApplicationCli(["configure", "--root", root], write), /explicit --review-account-host/);
  await assert.rejects(accountApplicationCli(["configure", "--root", root, "--review-account-host"], write), /No Root or session was created or adopted/);
  assert.deepEqual(fs.readdirSync(root), []);
  const managed = require(path.join(dist, "runtime/managed-writer-session"));
  const sessionId = randomUUID();
  managed.provisionManagedWriterSession(root, sessionId);
  const settings = path.join(directory, "settings.json");
  fs.writeFileSync(settings, '{"apiChatProvider":"vscode"}');
  await assert.rejects(accountApplicationCli(["configure", "--root", root, "--review-account-host", "--settings", settings], write), /no native model was silently changed/);
  await accountApplicationCli(["configure", "--root", root, "--review-account-host"], write);
  const configured = JSON.parse(output.pop());
  assert.equal(configured.started, false);
  assert.equal(configured.credentialsImported, false);
  assert.match(configured.payloadBuild, /^[a-f0-9]{64}$/);
  await assert.rejects(accountApplicationCli(["configure", "--root", root, "--review-account-host"], write), /already bound/);
  await accountApplicationCli(["status", "--root", root], write);
  const status = JSON.parse(output.pop());
  assert.equal(status.state, "stopped");
  assert.equal(status.started, false);
  assert.equal(fs.existsSync(path.join(home, ".pkm-platform/backend/endpoint.json")), false);
  await assert.rejects(accountApplicationCli(["secret-store", "--root", root, "--review-os-secret-store",
    "--key", "personalKnowledge.aiApiKey"], write), /only from explicit --read-secret-stdin/);
  const stored = [];
  const protectedCli = source("account-application-cli", {
    "./account-application-protocol": protocol, "./account-client-routing": source("account-client-routing"),
    "./account-secret-store": { ...secretStore,
      accountSecretProviderAvailability: () => ({ provider: "linux-secret-service", prerequisiteAvailable: true }),
      openAccountSecretStorage: async () => ({ store: async (key, value) => stored.push({ key, value }) }),
    },
  }).accountApplicationCli;
  const descriptor = Object.getOwnPropertyDescriptor(process, "stdin");
  try {
    for (const [bytes, rejected] of [[Buffer.from([0xff]), /valid UTF-8/], [Buffer.alloc(0), /stdin is empty/],
      [Buffer.from("SYNTHETIC_CLI_NEWLINE\n"), undefined]]) {
      Object.defineProperty(process, "stdin", { configurable: true, value: require("node:stream").Readable.from([bytes]) });
      const operation = protectedCli(["secret-store", "--root", root, "--review-os-secret-store",
        "--key", "personalKnowledge.aiApiKey", "--read-secret-stdin"], write);
      if (rejected) await assert.rejects(operation, rejected);
      else await operation;
    }
  } finally { Object.defineProperty(process, "stdin", descriptor); }
  assert.deepEqual(stored, [{ key: "personalKnowledge.aiApiKey", value: "SYNTHETIC_CLI_NEWLINE\n" }]);
  managed.registerManagedProfile(root, sessionId, createHash("sha256").update("undrained-cli-writer").digest("hex"));
  await assert.rejects(accountApplicationCli(["secrets-review", "--root", root, "--review-os-secret-store"], write),
    /all registered writers must be independently drained/);
  assert.equal(fs.existsSync(path.join(home, ".pkm-platform", "applications", createHash("sha256").update(root).digest("hex"),
    "account-secret-provider.json")), false);
});
