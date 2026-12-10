"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
const extensionPath = path.dirname(dist);
const account = require(path.join(dist, "runtime/account-backend"));
const { connectAccountApplication, accountApplicationRequest: rpc } = require(path.join(dist, "runtime/account-application-client"));
const { provisionManagedWriterSession } = require(path.join(dist, "runtime/managed-writer-session"));
const { writeAccountApplicationJson } = require(path.join(dist, "runtime/account-application-state"));
const { reviewAccountApplicationPayload } = require(path.join(dist, "runtime/account-application-payload"));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) { if (await check()) return; await delay(25); }
  throw new Error("Production owner fixture timed out.");
}

test("production account singleton cutover adopts the final authenticated production document without reset and selects its real controller and queue", {
  timeout: 300000, skip: process.platform !== "linux",
}, async t => {
  const { fork, spawn } = require("node:child_process"), { createHash } = require("node:crypto");
  const { ApiChatStore } = require(path.join(dist, "chat/api-chat-store"));
  const { buildChatRuntimePlugin } = require("../scripts/build-chat-runtime-plugin");
  const { verifyChatRuntimePlugin } = require(path.join(dist, "chat/chat-runtime-plugin-loader"));
  const hash = filename => createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
  for (const mode of ["known", "restart", "reload-first", "repeat", "repeat-direct", "dirty-close", "abrupt-close", "held-render-ack", "held-layout", "held-restore-ack", "held-admit-ack", "before-publication", "after-selection", "after-role", "after-retirement", "reused-control"]) {
  if (process.env.PKM_SINGLETON_CASE && !process.env.PKM_SINGLETON_CASE.split(",").includes(mode)) continue;
  t.diagnostic("Singleton boundary: " + mode);
  const base = path.resolve(__dirname, `.test-singleton-cutover-${randomUUID()}`);
  const root = path.join(base, "root"), directory = path.join(base, "application"), candidate = path.join(base, "candidate");
  for (const name of [root, directory]) fs.mkdirSync(name, { recursive: true, mode: 0o700 });
  let child, python;
  t.after(async () => {
    for (const process of [python, child]) if (process?.exitCode === null && process.signalCode === null) {
      const exited = new Promise(resolve => process.once("exit", resolve)); process.kill("SIGTERM"); await exited;
    }
    if (child?.connected) child.disconnect();
    fs.rmSync(base, { recursive: true, force: true });
  });
  await buildChatRuntimePlugin(candidate, "2.9.0");
  const controllerFile = path.join(candidate, "controller.cjs"), cssFile = path.join(candidate, "ui/api-chat.css");
  fs.appendFileSync(path.join(candidate, "ui/api-chat.js"), '\ndocument.querySelector("#messages").dataset.singletonReviewedMain="290";\n');
  if (mode === "held-layout") fs.appendFileSync(path.join(candidate, "ui/api-chat.js"), `
{const stylesheet=document.querySelector('meta[name="pkm-katex-styles"]');
const font=new FontFace("PkmSingletonFiniteLayout","url("+JSON.stringify(new URL("fonts/KaTeX_Main-Regular.woff2",new URL(stylesheet.content,location.href)).href)+")");
document.fonts.add(font);font.load().catch(()=>{throw Error("PKM_SINGLETON_FONT_FAILED");});}
`);
  fs.appendFileSync(path.join(candidate, "ui/api-chat-library.js"), '\ndocument.querySelector("#chat-list").dataset.singletonReviewedLibrary="290";\n');
  const htmlFile = path.join(candidate, "ui/api-chat.html");
  fs.writeFileSync(htmlFile, fs.readFileSync(htmlFile, "utf8").replace("<head>", '<head><meta name="pkm-singleton-reviewed-html" content="290">'));
  fs.appendFileSync(controllerFile, `
{const create=module.exports.create;module.exports={...module.exports,create:ports=>{
 const controller=create(ports),prepare=controller.prepareBrowserAdoption.bind(controller),queue=controller.prepareBrowserQueueAdoption.bind(controller),attach=controller.attachBrowserView.bind(controller);
 const record=async message=>{if(message.type==="history")await ports.context.workspaceState.update("cutover.authorized",ports.context.workspaceState.get("cutover.authorized",0)+1);};
 controller.attachBrowserView=(...args)=>{const receive=attach(...args);return async message=>{await record(message);return receive(message);};};
 globalThis.singletonRetirementProbe=()=>{const permit=controller.prepareRetirement();permit.release();return true;};
 controller.prepareBrowserAdoption=(...args)=>{const receiver=prepare(...args);return {...receiver,async dispatch(message){
  await record(message);
  if(message.type==="history"&&["dirty-close","abrupt-close"].includes(${JSON.stringify(mode)}))await new Promise(resolve=>{globalThis.singletonHandlerRelease=resolve;});
  return receiver.dispatch(message);
 }};};
 controller.prepareBrowserQueueAdoption=(runtime)=>{const result=queue(runtime),projection=result.projection.bind(result);
  result.projection=(...args)=>({...projection(...args),approvedGeneration:"singleton-2.9.0"});return result;};
 return controller;
}};}
`);
  fs.appendFileSync(cssFile, "\nbody{--singleton-reviewed-generation:290;}\n");
  const manifestFile = path.join(candidate, "manifest.json"), manifest = JSON.parse(fs.readFileSync(manifestFile));
  manifest.files["controller.cjs"] = hash(controllerFile); manifest.files["ui/api-chat.css"] = hash(cssFile);
  for (const name of ["api-chat.html", "api-chat.js", "api-chat-library.js"]) manifest.files["ui/" + name] = hash(path.join(candidate, "ui", name));
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const digest = verifyChatRuntimePlugin(candidate).identity.digest;
  let successor, successorDigest;
  if (mode.startsWith("repeat")) {
    successor = path.join(base, "successor"); await buildChatRuntimePlugin(successor, "2.10.0");
    for (const name of ["controller.cjs", "ui/api-chat.html", "ui/api-chat.js", "ui/api-chat.css", "ui/api-chat-library.js"]) {
      const file = path.join(successor, name);
      fs.writeFileSync(file, fs.readFileSync(path.join(candidate, name), "utf8").replaceAll("singleton-2.9.0", "singleton-2.10.0")
        .replaceAll("cutover.authorized", "cutover.authorizedC").replaceAll('"290"', '"2100"').replaceAll(":290", ":2100"));
    }
    const nextManifest = { ...manifest, version: "2.10.0", files: { ...manifest.files } };
    for (const name of Object.keys(nextManifest.files)) nextManifest.files[name] = hash(path.join(successor, name));
    fs.writeFileSync(path.join(successor, "manifest.json"), JSON.stringify(nextManifest));
    successorDigest = verifyChatRuntimePlugin(successor).identity.digest;
  }
  const sessionId = randomUUID(), stat = fs.lstatSync(root, { bigint: true });
  provisionManagedWriterSession(root, sessionId);
  const payload = reviewAccountApplicationPayload(directory, extensionPath);
  writeAccountApplicationJson(path.join(directory, "binding.json"), {
    schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`, sessionId,
    workspacePaths: [root], reviewedAt: new Date().toISOString(), payloadBuild: payload.build,
  });
  writeAccountApplicationJson(path.join(directory, "configuration.json"), {
    apiChatProvider: "openai-compatible", aiModel: "fixture-model", aiEndpoint: "http://127.0.0.1:1/no-model",
    apiChatCapabilityProfile: "legacy", apiChatActivityCreditLimit: -1,
  });
  const namespace = createHash("sha256").update(require("node:url").pathToFileURL(root).href).digest("hex").slice(0, 16);
  const store = new ApiChatStore(path.join(root, ".pkm/state"), namespace), chat = store.create();
  chat.title = "Singleton canonical history"; chat.builtinTools = [];
  chat.messages = Array.from({ length: 8 }, (_, index) => ({ id: randomUUID(), role: "assistant", status: "complete",
    content: `Canonical singleton paragraph ${index}. ` + "The real account history remains unchanged during adoption. ".repeat(20),
    createdAt: new Date().toISOString() }));
  store.save(chat, true, chat.title);
  writeAccountApplicationJson(path.join(directory, "application-state.json"), { "apiChat.active": chat.id });
  const preload = path.join(base, "owner.cjs");
  fs.writeFileSync(preload, `
const owner=require(${JSON.stringify(path.join(dist, "runtime/account-application-host"))}),start=owner.startAccountApplicationHost;
const mode=${JSON.stringify(mode)};
if(mode==="before-publication"||mode==="after-selection"){
 const Generation=require(${JSON.stringify(path.join(dist, "chat/chat-runtime-generations"))}).ChatRuntimeGenerations,publish=Generation.prototype.publishPending;
 Generation.prototype.publishPending=function(digest,revision,commit){
  if(mode==="before-publication")throw Error("INJECT_BEFORE_PUBLICATION");
  return publish.call(this,digest,revision,()=>{commit();throw Error("INJECT_AFTER_SELECTION");});
 };
}
if(mode==="after-retirement"){
 const Frame=require(${JSON.stringify(path.join(dist, "runtime/presentation-frame"))}).PresentationFrame,prepare=Frame.prototype.prepareUiRetirement;
 Frame.prototype.prepareUiRetirement=function(...args){const port=prepare.apply(this,args);return {...port,async retire(deliver){
  await port.retire(deliver);throw Error("INJECT_AFTER_ACTUAL_RETIREMENT");
 }};};
}
if(mode==="after-role"){
 const production=require(${JSON.stringify(path.join(dist, "runtime/production-browser-destination"))}),startProduction=production.startProductionBrowserDestination;
 production.startProductionBrowserDestination=async options=>{
  const destination=await startProduction(options),descriptors=Object.getOwnPropertyDescriptors(destination);
  descriptors.role={value:async()=>{await destination.role();throw Error("INJECT_AFTER_ACTUAL_ROLE_ACK");}};
  return Object.freeze(Object.defineProperties({},descriptors));
 };
}
owner.startAccountApplicationHost=async(...args)=>{
 const application=await start(...args);let cutover;
 const runtime={authorize(){},authorizeEvent(){return true},requestInput(){return{}},reconcile(){return{}},checkpoint(){},validateRestore(){},async dispatch(){}};
 await application.canonicalQueue.attach(runtime);
 process.on("message",async message=>{if(!message.probeId)return;try{
 const value=message.probe==="start"?(cutover=await application.startSingletonBrowserCutover(message.digest||${JSON.stringify(digest)},message.revision||0),cutover.connection)
 :message.probe==="complete"?await cutover.complete()
 :message.probe==="queue"?await application.canonicalQueue.projection(${JSON.stringify(chat.id)})
 :message.probe==="retirement-ready"?globalThis.singletonRetirementProbe()
 :message.probe==="release-handler"?(globalThis.singletonHandlerRelease(),true)
 :(()=>{throw Error("Unknown singleton probe")})();
 process.send({probeId:message.probeId,value});
 }catch(error){process.send({probeId:message.probeId,error:error.message});}});
 return application;
};
`);
  child = fork(path.join(dist, "runtime/account-application-entry.js"), ["--account-application", directory, extensionPath], {
    execArgv: ["--require", preload], stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", TMPDIR: base, TMP: base, TEMP: base },
  });
  let errors = "";
  child.stderr.on("data", data => { errors += data; }); child.stdout.on("data", () => {});
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Singleton account startup timed out: " + errors)), 20000);
    child.on("message", value => { if (value.type === "account-application-ready") { clearTimeout(timer); resolve(); } });
    child.once("exit", () => { clearTimeout(timer); reject(Error("Singleton account startup failed: " + errors)); });
  });
  const privateCall = (probe, args = {}) => new Promise((resolve, reject) => {
    const probeId = randomUUID(), timer = setTimeout(() => { child.off("message", receive); reject(Error("Singleton probe timed out: " + probe)); }, 20000);
    const receive = message => {
      if (message.probeId !== probeId) return;
      clearTimeout(timer); child.off("message", receive); message.error ? reject(Error(message.error)) : resolve(message.value);
    };
    child.on("message", receive); child.send({ probeId, probe, ...args });
  });
  const startWhenIdle = async (args = {}) => {
    let connection;
    await until(async () => {
      try { connection = await privateCall("start", args); return true; }
      catch (error) {
        if (/^(Controller retirement blocked|Plugin lifecycle busy:)/.test(error.message)) return false;
        throw error;
      }
    });
    return connection;
  };
  const before = await rpc(child, "status"), bundled = path.join(dist, "chat-runtime-plugin");
  const bundlePins = () => ["manifest.json", "controller.cjs", "ui/api-chat.html", "ui/api-chat.js", "ui/api-chat.css", "ui/api-chat-library.js"]
    .map(name => [name, hash(path.join(bundled, name))]);
  const bundledPin = bundlePins();
  await rpc(child, "chat", { operation: "runtime-plugin", arguments: { operation: "stage", directory: candidate, digest } });
  if (successor) await rpc(child, "chat", { operation: "runtime-plugin", arguments: {
    operation: "stage", directory: successor, digest: successorDigest,
  } });
  const signed = await fetch(before.connection.origin + "/pkm/sign-in", { method: "POST",
    headers: { Origin: before.connection.origin, "Content-Type": "application/json" }, body: JSON.stringify({ token: before.connection.token }) });
  const cookie = signed.headers.get("set-cookie").split(";")[0];
  python = spawn("python3", ["-c", `
import json,sys
from playwright.sync_api import sync_playwright,TimeoutError
d=json.loads(sys.stdin.readline())
with sync_playwright() as p:
    browser=p.chromium.launch_persistent_context(d["profile"],headless=True)
    try:
        name,value=d["cookie"].split("=",1);browser.add_cookies([{"name":name,"value":value,"url":d["origin"]}])
        browser.add_init_script("if(location.hostname==='127.0.0.1')sessionStorage.setItem('pkm:'+location.origin+':'+location.pathname.replace('/pkm/view/','/pkm/')+':view-state',JSON.stringify({screen:'chat',selectedChatId:"+json.dumps(d["chat"])+"}));")
        target=browser.new_page()
        old=browser.new_page();old.set_default_timeout(12000);old.goto(d["origin"]+"/pkm/view/chat/receipts")
        try:old.wait_for_load_state("networkidle",timeout=1000)
        except TimeoutError:pass
        old.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().supported&&PkmWebviewApi.presentationLocalWork().pending===0&&document.querySelectorAll('#messages article').length===8")
        if d["mode"].startswith("repeat"):
            old.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().render.ready")
            old.evaluate("()=>{PkmWebviewApi.postMessage({type:'history',value:false});}")
            old.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0&&PkmWebviewApi.presentationLocalWork().render.ready")
            print("generation-a-command",flush=True);assert sys.stdin.readline().strip()=="generation-a-known"
        old.locator("#prompt").press_sequentially("Private singleton draft")
        old.evaluate("()=>document.querySelector('#prompt').setSelectionRange(2,9,'backward')")
        old.locator("#messages").hover();old.mouse.wheel(0,-250)
        old.wait_for_function("()=>{const m=document.querySelector('#messages');return m.scrollHeight-m.scrollTop-m.clientHeight>10}")
        old.locator("#prompt").focus()
        snapshot="()=>{const p=document.querySelector('#prompt'),m=document.querySelector('#messages');return [p.value,p.selectionStart,p.selectionEnd,p.selectionDirection,document.activeElement===p,m.scrollTop,m.clientHeight,m.scrollHeight]}"
        original=old.evaluate(snapshot)
        old_client=old.locator('meta[name="pkm-browser-client"]').get_attribute("content")
        old_csrf=old.locator('meta[name="pkm-browser-csrf"]').get_attribute("content")
        print("prepared",flush=True);connection=json.loads(sys.stdin.readline())
        assert connection["origin"].split(":")[1]!=d["origin"].split(":")[1]
        assert browser.request.get(connection["origin"]+"/pkm/view/chat/receipts",headers={"Cookie":d["cookie"]}).status==401
        response=browser.request.post(connection["origin"]+"/pkm/sign-in",headers={"Origin":connection["origin"]},data={"token":connection["token"]})
        assert response.status==200
        target.set_default_timeout(15000)
        if d["mode"]=="held-layout":
            def hold_font(route):
                response=route.fetch()
                assert target.evaluate("()=>document.fonts.status==='loading'&&PkmWebviewApi.productionBoot.phase==='held'&&!document.querySelector('#prompt').value")
                assert target.evaluate("()=>{try{PkmWebviewApi.postMessage({type:'history',value:false});return false}catch(e){return e.code==='PKM_PRODUCTION_HELD'}}")
                print("held-layout",flush=True);assert sys.stdin.readline().strip()=="release-layout"
                route.fulfill(response=response)
            target.route("**/fonts/KaTeX_Main-Regular.woff2",hold_font)
        def repeat_cutover(instruction):
            assert instruction=="reload"
            previous_client=target.locator('meta[name="pkm-browser-client"]').get_attribute("content")
            previous_csrf=target.locator('meta[name="pkm-browser-csrf"]').get_attribute("content")
            previous_frame=target.locator('meta[name="pkm-presentation-frame"]').get_attribute("content")
            if d["mode"]=="repeat":
                target.reload()
                try:target.wait_for_load_state("networkidle",timeout=1000)
                except TimeoutError:pass
                target.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0&&document.querySelectorAll('#messages article').length===8")
                target.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().render.ready")
                assert not target.evaluate("()=>!!PkmWebviewApi.productionBoot")
                assert target.locator("#prompt").input_value()=="Private singleton draft","Reload lost existing browser-local draft"
                assert target.locator('meta[name="pkm-browser-client"]').get_attribute("content")!=previous_client
                assert target.locator('meta[name="pkm-presentation-frame"]').get_attribute("content")!=previous_frame
                assert browser.request.post(connection["origin"]+"/pkm/client/"+previous_client+"/message",
                    headers={"Origin":connection["origin"],"X-PKM-CSRF":previous_csrf},data={"type":"history","value":True}).status==404
            next_target=browser.new_page()
            target.locator("#prompt").press_sequentially(" after reload")
            target.evaluate("()=>document.querySelector('#prompt').setSelectionRange(1,12,'backward')")
            previous_scroll=target.locator("#messages").evaluate("(m)=>m.scrollTop")
            target.locator("#messages").hover();target.mouse.wheel(0,-250)
            target.wait_for_function("(before)=>{const m=document.querySelector('#messages');return m.scrollTop<before-1&&m.scrollHeight-m.scrollTop-m.clientHeight>10}",arg=previous_scroll)
            target.locator("#prompt").focus();second=target.evaluate(snapshot)
            print("repeat-prepared",flush=True);next_connection=json.loads(sys.stdin.readline())
            assert browser.request.post(next_connection["origin"]+"/pkm/sign-in",headers={"Origin":next_connection["origin"]},
                data={"token":next_connection["token"]}).status==200
            next_target.set_default_timeout(15000);next_target.goto(next_connection["origin"]+"/pkm/view/chat/receipts")
            next_target.wait_for_function("()=>PkmWebviewApi.productionBoot.phase==='active'&&PkmWebviewApi.presentationLocalWork().pending===0")
            next_state=next_target.evaluate(snapshot)
            assert next_state[:5]==second[:5],"Second production handoff reset local draft/caret/focus"
            assert all(abs(a-b)<=1 for a,b in zip(next_state[5:],second[5:])),"Second production handoff changed reading geometry: "+repr(next_state[5:])+" != "+repr(second[5:])
            assert next_target.locator('meta[name="pkm-singleton-reviewed-html"]').get_attribute("content")=="2100"
            assert next_target.locator("#messages").get_attribute("data-singleton-reviewed-main")=="2100"
            target.wait_for_url("**/retirement/**")
            print("repeat-adopted",flush=True);assert sys.stdin.readline().strip()=="command"
            next_target.evaluate("()=>PkmWebviewApi.postMessage({type:'history',value:true})")
            next_target.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0")
            next_target.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().render.ready")
            print("repeat-command-complete",flush=True);assert sys.stdin.readline().strip()=="finished"
            assert next_target.evaluate("""async()=>{const c=document.querySelector('meta[name="pkm-browser-client"]').content,s=document.querySelector('meta[name="pkm-browser-csrf"]').content;
return (await fetch('/pkm/client/'+c+'/close',{method:'POST',headers:{'Content-Type':'application/json','X-PKM-CSRF':s},body:'{}'})).status}""")==200
        replay=[]
        if d["mode"]=="reused-control":
            def remember_control(route):
                if route.request.method=="POST" and route.request.post_data_json.get("operation")=="restore-consumed":
                    replay.append(route.request.post_data_json)
                route.continue_()
            target.route("**/production",remember_control)
        if d["mode"] in ("held-restore-ack","held-admit-ack"):
            def hold_restore(route):
                expected="restore-applied" if d["mode"]=="held-restore-ack" else "admit-applied"
                if route.request.method=="POST" and route.request.post_data_json.get("operation")==expected:
                    response=route.fetch()
                    assert target.evaluate("()=>['held','admitting'].includes(PkmWebviewApi.productionBoot.phase)&&PkmWebviewApi.presentationLocalWork().pending>0")
                    assert target.evaluate("()=>{try{PkmWebviewApi.postMessage({type:'history',value:false});return false}catch(e){return e.code==='PKM_PRODUCTION_HELD'}}")
                    assert browser.request.get(d["origin"]+"/pkm/view/chat/receipts").status==400
                    print("held-restore",flush=True);assert sys.stdin.readline().strip()=="release-restore"
                    route.fulfill(response=response)
                else:route.continue_()
            target.route("**/production",hold_restore)
        target.goto(connection["origin"]+"/pkm/view/chat/receipts")
        try:target.wait_for_load_state("networkidle",timeout=1000)
        except TimeoutError:pass
        if d["mode"]=="before-publication":
            target.wait_for_url("**/production/*")
            old.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().uiControl?.ready&&PkmWebviewApi.presentationLocalWork().pending===0&&!document.querySelector('#prompt').readOnly")
            assert old.evaluate(snapshot)[:5]==original[:5]
            assert target.locator("#prompt,#messages").count()==0
            print("recovered",flush=True);assert sys.stdin.readline().strip()=="finished"
            browser.close();sys.exit(0)
        if d["mode"] in ("after-selection","after-role","after-retirement"):
            assert sys.stdin.readline().strip()=="publication-failed"
            assert target.evaluate("()=>PkmWebviewApi.productionBoot.phase!=='active'")
            assert target.locator("#prompt").input_value()=="Private singleton draft"
            assert target.evaluate("()=>{try{PkmWebviewApi.postMessage({type:'history',value:false});return false}catch(e){return e.code==='PKM_PRODUCTION_HELD'}}")
            if d["mode"]=="after-retirement":
                old.wait_for_url("**/retirement/**");assert old.locator("#prompt,#messages").count()==0
            print("failure-verified",flush=True);assert sys.stdin.readline().strip()=="finished"
            browser.close();sys.exit(0)
        try:target.wait_for_function("()=>PkmWebviewApi.productionBoot.phase==='active'&&PkmWebviewApi.presentationLocalWork().pending===0")
        except TimeoutError:
            print("diagnostic:"+json.dumps(target.evaluate("()=>({phase:globalThis.PkmWebviewApi?.productionBoot?.phase,work:globalThis.PkmWebviewApi?.presentationLocalWork?.(),articles:document.querySelectorAll('#messages article').length,error:document.querySelector('#error')?.textContent})")),flush=True);raise
        actual=target.evaluate(snapshot)
        assert actual[:5]==original[:5],"Production draft/caret/focus reset"
        assert all(abs(a-b)<=1 for a,b in zip(actual[5:],original[5:])),"Production reading geometry changed"
        assert target.evaluate("getComputedStyle(document.body).getPropertyValue('--singleton-reviewed-generation').trim()")== "290"
        assert target.locator('meta[name="pkm-singleton-reviewed-html"]').get_attribute("content")=="290"
        assert target.locator("#messages").get_attribute("data-singleton-reviewed-main")=="290"
        assert target.locator("#chat-list").get_attribute("data-singleton-reviewed-library")=="290"
        assert not target.locator("#prompt").evaluate("(p)=>p.readOnly")
        old.wait_for_url("**/retirement/**")
        assert old.locator("#prompt,#messages").count()==0
        refused=browser.request.post(d["origin"]+"/pkm/client/"+old_client+"/message",headers={"Origin":d["origin"],"X-PKM-CSRF":old_csrf},data={"type":"history","value":False})
        assert refused.status==404
        print("adopted",flush=True);assert sys.stdin.readline().strip()=="command"
        if d["mode"]=="reload-first":
            target.reload()
            try:target.wait_for_load_state("networkidle",timeout=1000)
            except TimeoutError:pass
            target.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0&&document.querySelectorAll('#messages article').length===8")
            target.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().render.ready")
            assert not target.evaluate("()=>!!PkmWebviewApi.productionBoot")
            assert target.locator("#prompt").input_value()=="Private singleton draft","Clean immediate reload lost adopted browser-local draft"
        if d["mode"]=="held-render-ack":
            def hold_application(route):
                if route.request.method=="POST" and route.request.post_data_json.get("operation")=="applied":
                    response=route.fetch()
                    assert target.evaluate("()=>{const r=PkmWebviewApi.presentationLocalWork().render;return r.pending>0&&!r.ready}")
                    print("held-render",flush=True);assert sys.stdin.readline().strip()=="release-render"
                    route.fulfill(response=response)
                else:route.continue_()
            target.route("**/receipt",hold_application)
        target.evaluate("()=>{window.cutoverCommand=PkmWebviewApi.postMessage({type:'history',value:false});}")
        if d["mode"] in ("dirty-close","abrupt-close"):
            target.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending>0")
            print("held-handler",flush=True);assert sys.stdin.readline().strip()=="close-dirty"
            if d["mode"]=="abrupt-close":
                cdp=browser.new_cdp_session(target);cdp.send("Network.enable")
                cdp.send("Network.emulateNetworkConditions",{"offline":True,"latency":0,"downloadThroughput":0,"uploadThroughput":0})
                target.wait_for_function("()=>!PkmWebviewApi.presentationLocalWork().supported")
                print("abrupt-closed",flush=True);assert sys.stdin.readline().strip()=="finished"
                browser.close();sys.exit(0)
            assert target.evaluate("""async()=>{const c=document.querySelector('meta[name="pkm-browser-client"]').content,s=document.querySelector('meta[name="pkm-browser-csrf"]').content;
return (await fetch('/pkm/client/'+c+'/close',{method:'POST',headers:{'Content-Type':'application/json','X-PKM-CSRF':s},body:'{}'})).status}""")==200
            print("dirty-closed",flush=True);assert sys.stdin.readline().strip()=="finished"
            browser.close();sys.exit(0)
        target.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0")
        target.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().render.ready")
        print("command-complete",flush=True);instruction=sys.stdin.readline().strip()
        if d["mode"].startswith("repeat"):
            repeat_cutover(instruction)
        elif d["mode"]=="reused-control":
            assert instruction=="replay" and len(replay)==1
            client=target.locator('meta[name="pkm-browser-client"]').get_attribute("content")
            csrf=target.locator('meta[name="pkm-browser-csrf"]').get_attribute("content")
            denied=browser.request.post(connection["origin"]+"/pkm/client/"+client+"/production",
                headers={"Origin":connection["origin"],"X-PKM-CSRF":csrf},data=replay[0])
            assert denied.status==400
            print("replay-denied",flush=True);assert sys.stdin.readline().strip()=="finished"
        else:
            assert instruction=="finished"
            if d["mode"] in ("known","restart","reload-first"):
                assert target.evaluate("""async()=>{
                  const client=document.querySelector('meta[name="pkm-browser-client"]').content;
                  const csrf=document.querySelector('meta[name="pkm-browser-csrf"]').content;
                  return (await fetch('/pkm/client/'+client+'/close',{method:'POST',
                    headers:{'Content-Type':'application/json','X-PKM-CSRF':csrf},body:'{}'})).status;
                }""")==200
    finally:browser.close()
`], { env: { ...process.env, TMPDIR: base, TMP: base, TEMP: base }, stdio: ["pipe", "pipe", "pipe"] });
  python.stdin.write(JSON.stringify({ origin: before.connection.origin, cookie, chat: chat.id, mode, profile: path.join(base, "profile") }) + "\n");
  let output = "", browserErrors = "", failure, handling = Promise.resolve(), completed, successorHistory;
  const history = path.join(root, ".pkm/state/api-chats", namespace, `${chat.id}.json`);
  let historyPin = hash(history);
  python.stderr.on("data", data => { browserErrors += data; });
  require("node:readline").createInterface({ input: python.stdout }).on("line", line => {
    output += line + "\n";
    handling = handling.then(async () => {
      if (line === "generation-a-command") {
        assert.equal(JSON.parse(fs.readFileSync(history)).includeHistory, false);
        historyPin = hash(history);
        python.stdin.write("generation-a-known\n");
      } else if (line === "prepared") {
        const connection = await startWhenIdle();
        completed = privateCall("complete"); completed.catch(error => {
          output += "completion:" + error.message + "\n";
          if (mode.startsWith("after-")) python.stdin.write("publication-failed\n");
        });
        python.stdin.write(JSON.stringify(connection) + "\n");
      } else if (line === "held-restore" || line === "held-layout") {
        const held = await rpc(child, "status");
        assert.equal(held.runtimePlugin.revision, mode === "held-admit-ack" ? 1 : 0); assert(held.runtimePlugin.uiCustody.deny);
        assert.equal(held.runtimePlugin.publicationPending, mode === "held-admit-ack");
        assert.equal(hash(history), historyPin); assert.deepEqual(bundlePins(), bundledPin);
        assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "application-state.json")))["cutover.authorized"], undefined);
        await assert.rejects(rpc(child, "chat", { operation: "runtime-plugin", arguments: { operation: "activate", digest, revision: 0 } }));
        python.stdin.write(line === "held-layout" ? "release-layout\n" : "release-restore\n");
      } else if (line === "recovered") {
        await assert.rejects(completed, /INJECT_BEFORE_PUBLICATION/);
        const recovered = await rpc(child, "status");
        assert.equal(recovered.runtimePlugin.revision, 0); assert.equal(recovered.runtimePlugin.digest, before.runtimePlugin.digest);
        assert.equal(recovered.runtimePlugin.uiCustody.deny, false);
        assert.equal(recovered.runtimePlugin.publicationUncertain, false);
        assert.equal(hash(history), historyPin); assert.deepEqual(bundlePins(), bundledPin);
        python.stdin.write("finished\n");
      } else if (line === "replay-denied") {
        const denied = await rpc(child, "status");
        assert.equal(denied.runtimePlugin.revision, 1); assert.equal(denied.runtimePlugin.digest, digest);
        assert.equal(denied.runtimePlugin.publicationUncertain, false);
        assert.equal(denied.runtimePlugin.uiCustody.deny, true); assert.equal(denied.runtimePlugin.uiCustody.unknown, true);
        assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "application-state.json")))["cutover.authorized"], 1);
        python.stdin.write("finished\n");
      } else if (line === "failure-verified") {
        await assert.rejects(completed, /publication remains pending\/unknown/);
        const failed = await rpc(child, "status");
        assert.equal(failed.runtimePlugin.revision, 1); assert.equal(failed.runtimePlugin.digest, digest);
        assert.equal(failed.runtimePlugin.publicationUncertain, true); assert(failed.runtimePlugin.uiCustody.deny);
        assert.equal(failed.runtimePlugin.publicationPending, true);
        assert.equal(failed.pid, before.pid); assert.equal(failed.admission.ownerId, before.admission.ownerId);
        assert.equal(hash(history), historyPin); assert.deepEqual(bundlePins(), bundledPin);
        const selected = JSON.parse(fs.readFileSync(path.join(directory, "chat-runtime-generations/current.json")));
        assert.equal(selected.digest, digest); assert.equal(selected.revision, 1);
        assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "application-state.json")))["cutover.authorized"], undefined);
        const custody = path.join(directory, "presentation-custody");
        assert(fs.readdirSync(custody).some(name => name.startsWith("cutover-")));
        assert(!fs.readdirSync(custody).filter(name => name.endsWith(".json")).map(name => fs.readFileSync(path.join(custody, name), "utf8")).join("").includes("Private singleton draft"));
        python.stdin.write("finished\n");
      } else if (line === "adopted") {
        const result = await completed, after = await rpc(child, "status");
        assert.equal(result.kind, "singleton-browser-cutover-finalized");
        assert.equal(after.runtimePlugin.digest, digest); assert.equal(after.runtimePlugin.revision, 1);
        assert.equal(after.pid, before.pid); assert.equal(after.admission.ownerId, before.admission.ownerId);
        assert.deepEqual(bundlePins(), bundledPin); assert.equal(hash(history), historyPin);
        assert.equal(after.runtimePlugin.publicationPending, false);
        assert.equal((await privateCall("queue")).approvedGeneration, "singleton-2.9.0");
        assert(!JSON.stringify(after).includes("Private singleton draft"));
        python.stdin.write("command\n");
      } else if (line === "command-complete") {
        await until(() => JSON.parse(fs.readFileSync(path.join(directory, "application-state.json")))["cutover.authorized"] === 1);
        assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "application-state.json")))["cutover.authorized"], 1);
        assert.equal((await rpc(child, "status")).runtimePlugin.publicationUncertain, false);
        python.stdin.write(mode === "reused-control" ? "replay\n" : mode.startsWith("repeat") ? "reload\n" : "finished\n");
      } else if (line === "held-render") {
        const state = await rpc(child, "status");
        assert.equal(state.runtimePlugin.digest, digest); assert.equal(state.runtimePlugin.revision, 1);
        assert.equal(state.runtimePlugin.publicationUncertain, false);
        python.stdin.write("release-render\n");
      } else if (line === "held-handler") {
        await until(() => JSON.parse(fs.readFileSync(path.join(directory, "application-state.json")))["cutover.authorized"] === 1);
        await assert.rejects(privateCall("retirement-ready"), /retirement blocked|Plugin lifecycle busy/i);
        await assert.rejects(rpc(child, "close"), /active or uncertain|receipts|closing/);
        python.stdin.write("close-dirty\n");
      } else if (line === "dirty-closed") {
        await until(async () => (await rpc(child, "status")).runtimePlugin.uiCustody.unknown);
        const denied = await rpc(child, "status");
        assert.equal(denied.runtimePlugin.uiCustody.deny, true);
        assert.equal(denied.runtimePlugin.digest, digest); assert.equal(denied.runtimePlugin.revision, 1);
        assert.equal(denied.runtimePlugin.publicationUncertain, false);
        await privateCall("release-handler");
        await assert.rejects(rpc(child, "close"), /active or uncertain|receipts|closing/);
        python.stdin.write("finished\n");
      } else if (line === "abrupt-closed") {
        await assert.rejects(rpc(child, "close"), /active or uncertain|receipts|closing/);
        await assert.rejects(privateCall("retirement-ready"), /retirement blocked|Plugin lifecycle busy/i);
        const state = await rpc(child, "status");
        assert.equal(state.runtimePlugin.digest, digest); assert.equal(state.runtimePlugin.revision, 1);
        assert.equal(state.runtimePlugin.publicationUncertain, false);
        const exited = new Promise(resolve => child.once("exit", resolve)); child.kill("SIGTERM"); await exited;
        python.stdin.write("finished\n");
      } else if (line === "repeat-prepared") {
        successorHistory = hash(history);
        const connection = await startWhenIdle({ digest: successorDigest, revision: 1 });
        completed = privateCall("complete"); completed.catch(error => { output += "repeat-completion:" + error.message + "\n"; });
        python.stdin.write(JSON.stringify(connection) + "\n");
      } else if (line === "repeat-adopted") {
        await completed;
        const state = await rpc(child, "status");
        assert.equal(state.runtimePlugin.digest, successorDigest); assert.equal(state.runtimePlugin.revision, 2);
        assert.equal(state.pid, before.pid); assert.equal(state.admission.ownerId, before.admission.ownerId);
        assert.equal(state.runtimePlugin.publicationUncertain, false); assert.equal(state.runtimePlugin.publicationPending, false);
        assert.equal((await privateCall("queue")).approvedGeneration, "singleton-2.10.0");
        assert.equal(hash(history), successorHistory); assert.deepEqual(bundlePins(), bundledPin);
        python.stdin.write("command\n");
      } else if (line === "repeat-command-complete") {
        await until(() => JSON.parse(fs.readFileSync(path.join(directory, "application-state.json")))["cutover.authorizedC"] === 1);
        const values = JSON.parse(fs.readFileSync(path.join(directory, "application-state.json")));
        assert.equal(values["cutover.authorized"], 1); assert.equal(values["cutover.authorizedC"], 1);
        python.stdin.write("finished\n");
      }
    }).catch(error => { failure = error; python.stdin.end(); });
  });
  const code = await new Promise(resolve => python.once("exit", resolve));
  await handling; if (failure) failure.message += "\n" + output; assert.ifError(failure); assert.equal(code, 0, output + browserErrors + errors);
  if (mode.startsWith("repeat") || mode === "reload-first") {
    await until(async () => {
      const state = await rpc(child, "status");
      return state.runtimePlugin.attachedPresentations === 0 && !state.runtimePlugin.uiCustody.deny;
    });
  }
  if (mode === "known" || mode === "restart") {
    await until(async () => {
      const state = await rpc(child, "status");
      return state.runtimePlugin.attachedPresentations === 0 && !state.runtimePlugin.uiCustody.deny;
    });
    await until(async () => {
      try { return await privateCall("retirement-ready"); }
      catch (error) { if (/Controller retirement blocked/.test(error.message)) return false; throw error; }
    });
    if (mode === "restart") {
      const savedHistory = hash(history);
      const exited = new Promise(resolve => child.once("exit", resolve));
      await rpc(child, "close"); await exited;
      child = fork(path.join(dist, "runtime/account-application-entry.js"), ["--account-application", directory, extensionPath], {
        execArgv: ["--require", preload], stdio: ["ignore", "pipe", "pipe", "ipc"],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", TMPDIR: base, TMP: base, TEMP: base },
      });
      let restartError = ""; child.stderr.on("data", data => { restartError += data; }); child.stdout.on("data", () => {});
      await new Promise((resolve, reject) => {
        child.on("message", value => { if (value.type === "account-application-ready") resolve(); });
        child.once("exit", () => reject(Error("Known cutover restart failed: " + restartError)));
      });
      const restarted = await rpc(child, "status");
      assert.notEqual(restarted.pid, before.pid);
      assert.notEqual(restarted.admission.ownerId, before.admission.ownerId);
      assert.equal(restarted.connection.origin, before.connection.origin);
      assert.notEqual(restarted.connection.token, before.connection.token);
      assert.equal(restarted.runtimePlugin.digest, digest); assert.equal(restarted.runtimePlugin.revision, 1);
      assert.equal(restarted.runtimePlugin.uiCustody.deny, false);
      assert.equal(restarted.runtimePlugin.publicationUncertain, false);
      assert.equal(hash(history), savedHistory); assert.deepEqual(bundlePins(), bundledPin);
      assert.equal((await privateCall("queue")).approvedGeneration, undefined,
        "Ordinary restart constructs the selected controller's normal canonical queue, not its staged adoption.");
      assert.equal((await fetch(before.connection.origin + "/pkm/chat", { redirect: "manual", headers: { Cookie: cookie } })).status, 303);
      assert.equal((await fetch(before.connection.origin + "/pkm/sign-in", { method: "POST",
        headers: { Origin: before.connection.origin, "Content-Type": "application/json" },
        body: JSON.stringify({ token: before.connection.token }) })).status, 401);
      python = spawn("python3", ["-c", `
import json,sys
from playwright.sync_api import sync_playwright,TimeoutError
d=json.loads(sys.stdin.readline())
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    try:
        context=browser.new_context()
        assert context.request.post(d["origin"]+"/pkm/sign-in",headers={"Origin":d["origin"]},data={"token":d["token"]}).status==200
        page=context.new_page()
        page.add_init_script("sessionStorage.setItem('pkm:'+location.origin+':/pkm/chat/receipts:view-state',JSON.stringify({screen:'chat',selectedChatId:"+json.dumps(d["chat"])+"}));")
        page.goto(d["origin"]+"/pkm/view/chat/receipts")
        try:page.wait_for_load_state("networkidle",timeout=1000)
        except TimeoutError:pass
        page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0&&document.querySelectorAll('#messages article').length===8")
        page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().render.ready")
        assert page.locator('meta[name="pkm-singleton-reviewed-html"]').get_attribute("content")=="290"
        assert page.locator("#messages").get_attribute("data-singleton-reviewed-main")=="290"
        assert page.locator("#chat-list").get_attribute("data-singleton-reviewed-library")=="290"
        assert page.locator("#prompt").input_value()==""
        assert page.evaluate("()=>!PkmWebviewApi.productionBoot")
        page.evaluate("()=>PkmWebviewApi.postMessage({type:'history',value:true})")
        page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().pending===0")
        page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().render.ready")
        assert page.evaluate("""async()=>{const c=document.querySelector('meta[name="pkm-browser-client"]').content,s=document.querySelector('meta[name="pkm-browser-csrf"]').content;
return (await fetch('/pkm/client/'+c+'/close',{method:'POST',headers:{'Content-Type':'application/json','X-PKM-CSRF':s},body:'{}'})).status}""")==200
    finally:browser.close()
`], { env: { ...process.env, TMPDIR: base, TMP: base, TEMP: base }, stdio: ["pipe", "pipe", "pipe"] });
      python.stdin.end(JSON.stringify({ origin: restarted.connection.origin, token: restarted.connection.token, chat: chat.id }) + "\n");
      let freshErrors = ""; python.stderr.on("data", data => { freshErrors += data; }); python.stdout.on("data", () => {});
      assert.equal(await new Promise(resolve => python.once("exit", resolve)), 0, freshErrors);
      await until(() => JSON.parse(fs.readFileSync(path.join(directory, "application-state.json")))["cutover.authorized"] === 2);
      assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "application-state.json")))["cutover.authorized"], 2);
      continue;
    }
    await rpc(child, "chat", { operation: "runtime-plugin", arguments: {
      operation: "stage", directory: bundled, digest: before.runtimePlugin.digest,
    } });
    await rpc(child, "chat", { operation: "runtime-plugin", arguments: {
      operation: "activate", digest: before.runtimePlugin.digest, revision: 1,
    } });
    const detached = await rpc(child, "status");
    assert.equal(detached.runtimePlugin.digest, before.runtimePlugin.digest);
    assert.equal(detached.runtimePlugin.revision, 2);
    assert.equal(detached.runtimePlugin.publicationUncertain, false);
    assert.deepEqual(bundlePins(), bundledPin);
  }
  if (mode.startsWith("after-") || mode === "reused-control" || mode === "dirty-close" || mode === "abrupt-close") {
    const receipts = path.join(directory, "presentation-custody/lifecycle-receipts");
    const pins = fs.readdirSync(receipts).sort().map(name => [name, hash(path.join(receipts, name))]);
    const businessReceipts = path.join(directory, "lifecycle-receipts");
    const businessPins = fs.readdirSync(businessReceipts).sort().map(name => [name, hash(path.join(businessReceipts, name))]);
    if (mode === "abrupt-close") assert(businessPins.length, "A lost held handler must retain its actual business lifecycle reservations.");
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve)); child.kill("SIGTERM"); await exited;
    }
    child = fork(path.join(dist, "runtime/account-application-entry.js"), ["--account-application", directory, extensionPath], {
      execArgv: ["--require", preload], stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", TMPDIR: base, TMP: base, TEMP: base },
    });
    let restartError = ""; child.stderr.on("data", data => { restartError += data; }); child.stdout.on("data", () => {});
    assert.notEqual(await new Promise(resolve => child.once("exit", resolve)), 0);
    assert.match(restartError, /PKM_ACCOUNT_APPLICATION_START_FAILED/);
    assert.deepEqual(fs.readdirSync(receipts).sort().map(name => [name, hash(path.join(receipts, name))]), pins);
    assert.deepEqual(fs.readdirSync(businessReceipts).sort().map(name => [name, hash(path.join(businessReceipts, name))]), businessPins);
  }
  }
});

test("production account retains stable UI custody across business retirement and observes real browser retirement or durable unknown", {
  timeout: 90000, skip: process.platform !== "linux",
}, async t => {
  const { fork, spawn } = require("node:child_process");
  const { createHash } = require("node:crypto");
  const { ApiChatStore } = require(path.join(dist, "chat/api-chat-store"));
  const { PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  const { createPresentationLifecycle } = require(path.join(dist, "runtime/presentation-lifecycle"));
  const hash = filename => createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
  for (const mode of ["known", "abort", "detach", "historical-pending", "historical-unknown", "stable-pending", "stable-unknown"]) {
    const base = path.resolve(__dirname, `.test-account-ui-retirement-${randomUUID()}`);
    const root = path.join(base, "root"), directory = path.join(base, "application");
    for (const name of [root, directory]) fs.mkdirSync(name, { recursive: true, mode: 0o700 });
    const sessionId = randomUUID(), stat = fs.lstatSync(root, { bigint: true });
    provisionManagedWriterSession(root, sessionId);
    const payload = reviewAccountApplicationPayload(directory, extensionPath);
    writeAccountApplicationJson(path.join(directory, "binding.json"), {
      schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`, sessionId,
      workspacePaths: [root], reviewedAt: new Date().toISOString(), payloadBuild: payload.build,
    });
    writeAccountApplicationJson(path.join(directory, "configuration.json"), {
      apiChatProvider: "openai-compatible", aiModel: "fixture-model", aiEndpoint: "http://127.0.0.1:1/no-inference",
      apiChatCapabilityProfile: "legacy", apiChatActivityCreditLimit: -1,
      apiChatModelProfiles: [{ id: "fixture-model", model: "fixture-model", status: "active", contextWindow: 8192, maxOutputTokens: 1024 }],
    });
    const namespace = createHash("sha256").update(require("node:url").pathToFileURL(root).href).digest("hex").slice(0, 16);
    const store = new ApiChatStore(path.join(root, ".pkm/state"), namespace), chat = store.create();
    chat.title = "Original finite account source";
    chat.builtinTools = []; chat.toolSelection = { disabledTools: [], disabledSources: ["builtin"] };
    chat.messages = Array.from({ length: 8 }, (_, index) => ({ id: randomUUID(), role: "assistant", status: "complete",
      content: `Finite source paragraph ${index}. ` + "The account source remains canonical and unchanged. ".repeat(20),
      createdAt: new Date().toISOString() }));
    store.save(chat, true, chat.title);
    writeAccountApplicationJson(path.join(directory, "application-state.json"), { "apiChat.active": chat.id });
    const startupDenial = /^(historical|stable)-/.test(mode);
    let receiptPins;
    if (startupDenial) {
      const owner = mode.startsWith("historical") ? new PluginLifecycleJournal(directory)
        : createPresentationLifecycle(directory, root, () => {});
      const lease = mode.startsWith("historical") ? owner.enroll("resource") : owner.enroll();
      if (mode.endsWith("unknown")) lease.settle("unknown");
      const receipts = path.join(directory, ...(mode.startsWith("stable") ? ["presentation-custody"] : []), "lifecycle-receipts");
      receiptPins = () => fs.readdirSync(receipts).sort().map(name => [name, hash(path.join(receipts, name))]);
    }
    const originalReceipts = receiptPins?.();
    const preload = path.join(base, "private-owner.cjs");
    fs.writeFileSync(preload, `
      const owner=require(${JSON.stringify(path.join(dist, "runtime/account-application-host"))});
      const {PresentationFrame}=require(${JSON.stringify(path.join(dist, "runtime/presentation-frame"))});
      const frames=new Set(),publication=PresentationFrame.prototype.publication;
      PresentationFrame.prototype.publication=function(...args){frames.add(this);return publication.apply(this,args);};
      const start=owner.startAccountApplicationHost;
      owner.startAccountApplicationHost=async(...args)=>{
        let application;try{application=await start(...args);}catch(error){process.send({probeStartupDenied:error.message});throw error;}
        let barrier,retirement;
        process.on("message",async message=>{
          if(!message.probeId)return;
          try{
            const value=message.probe==="stage"?(barrier=await application.stagePresentations(),true)
              :message.probe==="prepare"?(retirement=application.preparePresentationRetirement(barrier),true)
              :message.probe==="commit"?(retirement.commitBusinessRetirement(),true)
              :message.probe==="retire"?await retirement.retire()
              :message.probe==="abort"?(await retirement.abort(),true)
              :(()=>{throw Error("Unknown private owner probe");})();
            process.send({probeId:message.probeId,value});
          }catch(error){process.send({probeId:message.probeId,error:error.message,counts:error.snapshot?.counts,
            frames:[...frames].map(frame=>frame.snapshot())});}
        });return application;
      };
    `);
    const child = fork(path.join(dist, "runtime/account-application-entry.js"), ["--account-application", directory, extensionPath], {
      execArgv: ["--require", preload], stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", TMPDIR: base, TMP: base, TEMP: base },
    });
    let errors = "", startupError = "", python;
    child.on("message", message => { if (message.probeStartupDenied) startupError = message.probeStartupDenied; });
    child.stderr.on("data", data => { errors += data; }); child.stdout.on("data", () => {});
    const privateCall = probe => new Promise((resolve, reject) => {
      const probeId = randomUUID();
      const timer = setTimeout(() => { child.off("message", receive); reject(Error("Private account probe timed out: " + probe)); }, 20000);
      const receive = message => {
        if (message.probeId !== probeId) return;
        clearTimeout(timer); child.off("message", receive);
        message.error ? reject(Error(message.error + (message.counts ? " " + JSON.stringify({ counts: message.counts, frames: message.frames }) : ""))) : resolve(message.value);
      };
      child.on("message", receive); child.send({ probeId, probe });
    });
    try {
      if (startupDenial) {
        const code = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error("Account startup failed to deny unresolved custody.")), 15000);
          child.once("exit", code => { clearTimeout(timer); resolve(code); });
        });
        assert.notEqual(code, 0);
        assert.match(startupError, mode.startsWith("historical") ? /Historical business lifecycle receipts/ : /Stable presentation custody has unresolved receipts/);
        assert.deepEqual(receiptPins(), originalReceipts, "Startup denial must not rewrite, settle or reparent historical receipts.");
        continue;
      }
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("Account startup timed out: " + errors)), 20000);
        child.on("message", message => { if (message.type === "account-application-ready") { clearTimeout(timer); resolve(); } });
        child.once("exit", () => { clearTimeout(timer); reject(Error("Account startup failed: " + errors)); });
      });
      const before = await rpc(child, "status"), bundled = path.join(dist, "chat-runtime-plugin/controller.cjs"), bundledPin = hash(bundled);
      assert.equal((await rpc(child, "chat", { operation: "get", arguments: { chatId: chat.id } })).title, chat.title);
      const signed = await fetch(before.connection.origin + "/pkm/sign-in", { method: "POST",
        headers: { Origin: before.connection.origin, "Content-Type": "application/json" },
        body: JSON.stringify({ token: before.connection.token }) });
      const cookie = signed.headers.get("set-cookie").split(";")[0];
      python = spawn("python3", ["-c", `
import json,sys
from playwright.sync_api import sync_playwright,TimeoutError
d=json.loads(sys.stdin.readline())
with sync_playwright() as p:
    browser=p.chromium.launch_persistent_context(d["profile"],headless=True)
    try:
        name,value=d["cookie"].split("=",1)
        browser.add_cookies([{"name":name,"value":value,"url":d["origin"]}])
        browser.add_init_script("""if(location.pathname.includes('/retirement/')){
          const real=fetch.bind(window);window.retirementProof=[];window.realRetirementFetch=real;
          window.fetch=(url,options)=>new Promise((resolve,reject)=>window.retirementProof.push({url,options,release:()=>real(url,options).then(resolve,reject)}));
        }else{sessionStorage.setItem('pkm:'+location.origin+':'+location.pathname.replace('/pkm/view/','/pkm/')+':view-state',JSON.stringify({screen:'chat',selectedChatId:""" + json.dumps(d["chat"]) + """}));}""")
        page=browser.new_page();page.set_default_timeout(12000)
        page.goto(d["origin"]+"/pkm/view/chat/receipts")
        try:page.wait_for_load_state("networkidle",timeout=1000)
        except TimeoutError:pass
        try:page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().supported&&PkmWebviewApi.presentationLocalWork().pending===0&&document.querySelectorAll('#messages article').length===8")
        except TimeoutError:
            print(page.evaluate("()=>({screen:document.body.dataset.screen,articles:document.querySelectorAll('#messages article').length,work:globalThis.PkmWebviewApi?.presentationLocalWork?.(),error:document.querySelector('#error')?.textContent})"),flush=True);raise
        page.locator("#prompt").press_sequentially("Private stable UI draft")
        page.evaluate("()=>document.querySelector('#prompt').setSelectionRange(2,9,'backward')")
        page.locator("#messages").hover();page.mouse.wheel(0,-250)
        page.wait_for_function("()=>{const m=document.querySelector('#messages');return m.scrollHeight-m.scrollTop-m.clientHeight>10}")
        page.locator("#prompt").focus()
        def snapshot():
            return page.evaluate("()=>{const p=document.querySelector('#prompt'),m=document.querySelector('#messages');return [p.value,p.selectionStart,p.selectionEnd,p.selectionDirection,document.activeElement===p,m.scrollTop,m.clientHeight,m.scrollHeight]}")
        original=snapshot()
        print("prepared",flush=True);assert sys.stdin.readline().strip()=="staged"
        assert page.locator("#prompt").evaluate("(p)=>p.readOnly")
        after=snapshot()
        assert after[:5]==original[:5],"Source draft/caret/focus changed during staging"
        assert all(abs(a-b)<=1 for a,b in zip(after[5:],original[5:])),"Source reading geometry changed during staging"
        if d["mode"]=="abort":
            print("abort",flush=True);assert sys.stdin.readline().strip()=="aborted"
            page.wait_for_function("()=>PkmWebviewApi.presentationLocalWork().uiControl.ready&&!document.querySelector('#prompt').readOnly")
            assert snapshot()==original
            page.locator("#prompt").press("x")
            print("done",flush=True)
        else:
            print("retire",flush=True)
            page.wait_for_url("**/retirement/**")
            page.wait_for_function("()=>window.retirementProof?.length===1")
            assert page.locator("#pkm-retired-document").count()==1
            assert page.locator("#prompt,#messages").count()==0
            assert page.evaluate("()=>typeof PkmWebviewApi==='undefined'")
            print("held-dom-proof",flush=True);assert sys.stdin.readline().strip()=="release"
            if d["mode"]=="detach":
                page.close()
            else:
                for bad in ["token","frame","client"]:
                    status=page.evaluate("""async bad=>{
                      const p=retirementProof[0],value=JSON.parse(p.options.body);
                      if(bad==='token')value.documentToken='wrong';
                      if(bad==='frame')value.envelope.identity.frame=crypto.randomUUID();
                      const url=bad==='client'?p.url.replace(/client\\/[a-f0-9-]+/,'client/'+crypto.randomUUID()):p.url;
                      return (await realRetirementFetch(url,{...p.options,body:JSON.stringify(value)})).status;
                    }""",bad)
                    assert status!=200,(bad,status)
                page.evaluate("()=>retirementProof[0].release()")
                page.wait_for_function("()=>document.querySelector('#pkm-retired-document').dataset.acknowledged==='true'")
                replay=page.evaluate("async()=>{const p=retirementProof[0];return (await realRetirementFetch(p.url,p.options)).status}")
                assert replay!=200
            print("retired",flush=True);assert sys.stdin.readline().strip()=="finished"
            print("done",flush=True)
    finally:browser.close()
`], { env: { ...process.env, TMPDIR: base, TMP: base, TEMP: base }, stdio: ["pipe", "pipe", "pipe"] });
      python.stdin.write(JSON.stringify({ origin: before.connection.origin, cookie, chat: chat.id, mode, profile: path.join(base, "profile") }) + "\n");
      let output = "", browserErrors = "", failure, handling = Promise.resolve(), retiring, settled = false, historyPin;
      const history = path.join(root, ".pkm/state/api-chats", namespace, `${chat.id}.json`);
      python.stderr.on("data", data => { browserErrors += data; });
      require("node:readline").createInterface({ input: python.stdout }).on("line", line => {
        output += line + "\n";
        handling = handling.then(async () => {
          if (line === "prepared") {
            let lastStageError;
            await until(async () => {
              try { await privateCall("stage"); return true; }
              catch (error) { lastStageError = error.message; if (/lifecycle busy|scheduled work|fully applied idle/.test(error.message)) return false; throw error; }
            }).catch(() => { throw Error("Actual account stage did not settle: " + lastStageError); });
            historyPin = hash(history);
            assert.equal(new PluginLifecycleJournal(directory).hasUncertainty(), false);
            await privateCall("prepare");
            const status = await rpc(child, "status");
            assert.equal(status.runtimePlugin.uiCustody.resources, 2);
            assert.equal(status.runtimePlugin.uiCustody.deny, true);
            assert.throws(() => createPresentationLifecycle(directory, root, () => {}), /unresolved receipts/);
            python.stdin.write("staged\n");
          } else if (line === "abort") {
            await privateCall("abort");
            assert.equal((await rpc(child, "chat", { operation: "get", arguments: { chatId: chat.id } })).title, chat.title);
            python.stdin.write("aborted\n");
          } else if (line === "retire") {
            await privateCall("commit");
            assert.equal(new PluginLifecycleJournal(directory).hasUncertainty(), false);
            assert.equal((await rpc(child, "status")).runtimePlugin.uiCustody.resources, 2);
            retiring = privateCall("retire").then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
          } else if (line === "held-dom-proof") {
            assert.equal(settled, false);
            assert.equal((await rpc(child, "status")).runtimePlugin.uiCustody.resources, 2);
            await assert.rejects(rpc(child, "chat", { operation: "list", arguments: {} }), /staging fences/);
            python.stdin.write("release\n");
          } else if (line === "retired") {
            const outcome = await retiring;
            const status = await rpc(child, "status");
            if (mode === "detach") {
              assert(outcome.error);
              assert.equal(status.runtimePlugin.uiCustody.deny, true);
              assert.throws(() => createPresentationLifecycle(directory, root, () => {}), /unresolved receipts/);
            } else {
              assert.ifError(outcome.error);
              assert.equal(outcome.value.kind, "source-document-retired-not-controller-published");
              assert.equal(status.runtimePlugin.uiCustody.pending, false);
              assert.equal(status.runtimePlugin.uiCustody.resources, 0);
              createPresentationLifecycle(directory, root, () => {}).assertSettled();
            }
            assert.equal(status.pid, before.pid); assert.equal(status.admission.ownerId, before.admission.ownerId);
            assert.equal(status.payloadBuild, before.payloadBuild); assert.equal(hash(bundled), bundledPin); assert.equal(hash(history), historyPin);
            assert(!JSON.stringify(status).includes("Private stable UI draft"));
            await assert.rejects(rpc(child, "chat", { operation: "list", arguments: {} }), /staging fences/);
            python.stdin.write("finished\n");
          }
        }).catch(error => { failure = error; python.stdin.end(); });
      });
      const code = await new Promise(resolve => python.once("exit", resolve));
      await handling; assert.ifError(failure); assert.equal(code, 0, output + browserErrors + errors);
    } finally {
      if (python?.exitCode === null && python.signalCode === null) python.kill("SIGTERM");
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise(resolve => child.once("exit", resolve)); child.kill("SIGTERM"); await exited;
      }
      if (child.connected) child.disconnect();
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
});

test("production account entry keeps the old owner usable before publication and durably denies after unfinalized controller publication", {
  timeout: 60000, skip: process.platform !== "linux",
}, async t => {
  const { createHash } = require("node:crypto");
  const { fork } = require("node:child_process");
  const { ChatRuntimeGenerations } = require(path.join(dist, "chat/chat-runtime-generations"));
  const hash = filename => createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
  for (const phase of ["before", "after", "journal-unavailable"]) {
    const base = path.resolve(__dirname, `.test-account-publication-finalize-${randomUUID()}`);
    const root = path.join(base, "root"), directory = path.join(base, "application"), source = path.join(base, "candidate");
    for (const folder of [root, directory]) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const sessionId = randomUUID(), stat = fs.lstatSync(root, { bigint: true });
    provisionManagedWriterSession(root, sessionId);
    const payload = reviewAccountApplicationPayload(directory, extensionPath);
    writeAccountApplicationJson(path.join(directory, "binding.json"), {
      schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`, sessionId,
      workspacePaths: [root], reviewedAt: new Date().toISOString(), payloadBuild: payload.build,
    });
    writeAccountApplicationJson(path.join(directory, "configuration.json"), {});
    const bundled = path.join(dist, "chat-runtime-plugin"), bundledPin = hash(path.join(bundled, "controller.cjs"));
    fs.cpSync(bundled, source, { recursive: true });
    for (const folder of [source, path.join(source, "ui")]) fs.chmodSync(folder, 0o700);
    fs.appendFileSync(path.join(source, "controller.cjs"), "\n/* separately reviewed finalization fixture */\n");
    const manifestPath = path.join(source, "manifest.json"), manifest = JSON.parse(fs.readFileSync(manifestPath));
    manifest.files["controller.cjs"] = hash(path.join(source, "controller.cjs"));
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const digest = hash(manifestPath);
    const fault = path.join(base, "publication-fault.cjs");
    fs.writeFileSync(fault, `
      const { ChatRuntimeGenerations } = require(${JSON.stringify(path.join(dist, "chat/chat-runtime-generations"))});
      const original = ChatRuntimeGenerations.prototype.publishPending;
      ChatRuntimeGenerations.prototype.publishPending = function(...args) {
        if (${JSON.stringify(phase)} === "before") throw Error("Controlled failure before durable publication");
        const pending = original.apply(this, args);
        if (${JSON.stringify(phase)} === "journal-unavailable")
          this.publication.hasUncertainty = () => { throw Error("Controlled unavailable publication journal"); };
        return { ...pending, finalize() { throw Error("Controlled failure after durable publication"); } };
      };
    `);
    const child = fork(path.join(dist, "runtime/account-application-entry.js"), ["--account-application", directory, extensionPath], {
      execArgv: ["--require", fault], stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    let errors = "";
    child.stderr.on("data", data => { errors += data; });
    child.on("error", () => {});
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("Production account entry startup timed out: " + errors)), 20000);
        const onMessage = value => {
          if (value.type !== "account-application-ready") return;
          clearTimeout(timer); child.off("message", onMessage); resolve();
        };
        child.on("message", onMessage);
        child.once("exit", () => { clearTimeout(timer); reject(Error("Production account entry exited: " + errors)); });
      });
      const before = await rpc(child, "status");
      const chat = await rpc(child, "chat", { operation: "create", arguments: { title: "Original retained history" } });
      const namespace = createHash("sha256").update(require("node:url").pathToFileURL(root).href).digest("hex").slice(0, 16);
      const history = path.join(root, ".pkm/state/api-chats", namespace, `${chat.chatId}.json`), historyPin = hash(history);
      await rpc(child, "chat", { operation: "runtime-plugin", arguments: { operation: "stage", directory: source, digest } });
      await delay(500);
      await assert.rejects(rpc(child, "chat", { operation: "runtime-plugin", arguments: { operation: "activate", digest, revision: 0 } }),
        phase === "before" ? /before durable publication/ : /after durable publication/);
      const after = await rpc(child, "status");
      assert.equal(after.pid, before.pid);
      assert.equal(after.admission.ownerId, before.admission.ownerId);
      assert.equal(after.payloadBuild, before.payloadBuild);
      assert.equal(hash(path.join(bundled, "controller.cjs")), bundledPin);
      assert.equal(hash(history), historyPin);
      const generations = new ChatRuntimeGenerations(directory, root, () => {});
      if (phase === "before") {
        assert.equal(after.runtimePlugin.digest, before.runtimePlugin.digest);
        assert.equal(after.runtimePlugin.revision, 0);
        assert.equal(generations.selection(), undefined);
        assert.equal((await rpc(child, "chat", { operation: "get", arguments: { chatId: chat.chatId } })).title, "Original retained history");
        await rpc(child, "close");
      } else {
        assert.equal(after.runtimePlugin.digest, digest);
        assert.equal(after.runtimePlugin.revision, 1);
        assert.equal(after.runtimePlugin.publicationUncertain, true);
        assert.equal(generations.publication.hasUncertainty(), true);
        assert.throws(() => generations.selection(), /publication is uncertain/);
        await assert.rejects(rpc(child, "chat", { operation: "list", arguments: {} }), /publication.*fencing/);
        await assert.rejects(rpc(child, "close"), /uncertain|closing/);
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise(resolve => child.once("exit", resolve));
        child.kill("SIGTERM"); await exited;
      }
      if (child.connected) child.disconnect();
      child.unref();
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
});

test("production Node entry owns real canonical Chat and knowledge after client detach; private state reloads without replay", {
  timeout: 300000, skip: process.platform !== "linux",
}, async t => {
  const base = path.resolve(__dirname, `.test-account-application-${randomUUID()}`);
  const root = path.join(base, "root"), directory = path.join(base, "application"), sessionId = randomUUID();
  for (const name of [root, directory]) fs.mkdirSync(name, { recursive: true, mode: 0o700 });
  const old = { ...process.env };
  process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(base, "backend");
  process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = extensionPath;
  const requests = [];
  let release;
  let gate = new Promise(resolve => { release = resolve; });
  let releaseText;
  const textGate = new Promise(resolve => { releaseText = resolve; });
  const inference = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const input = JSON.parse(raw);
    if (input.messages.some(value => value.role === "user" && String(value.content).includes("Canonical public text coverage fixture"))) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const content of ["Account ", "text 🙂"])
        response.write(`data: ${JSON.stringify({ id: "account-text", choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`);
      await textGate;
      response.end(`data: ${JSON.stringify({ id: "account-text", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    requests.push({ input, authorization: request.headers.authorization });
    await gate;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ id: "production-owner", model: "fixture-model",
      choices: [{ index: 0, delta: { role: "assistant", content: "PRODUCTION_NODE_OWNER_REPLY" }, finish_reason: null }] })}\n\n`
      + `data: ${JSON.stringify({ id: "production-owner", model: "fixture-model",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });

  await t.test("operator RPC publishes an immutable Chat generation in the same accepting owner and routes only its verified assets", {
    timeout: 90000, skip: process.platform !== "linux",
  }, async t => {
    const { createHash } = require("node:crypto");
    const base = path.resolve(__dirname, `.test-chat-generation-${randomUUID()}`);
    const root = path.join(base, "root"), home = path.join(base, "operator-home");
    const directory = path.join(home, ".pkm-platform/applications", createHash("sha256").update(root).digest("hex"));
    for (const name of [root, directory]) fs.mkdirSync(name, { recursive: true, mode: 0o700 });
    const savedEnv = { ...process.env };
    process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(base, "backend");
    process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = extensionPath;
    const hash = filename => createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
    const bundled = path.join(dist, "chat-runtime-plugin");
    const bundledPin = hash(path.join(bundled, "controller.cjs"));
    const packagePin = hash(path.join(extensionPath, "package.json"));
    const candidate = (name, patch) => {
      const source = path.join(base, name);
      fs.cpSync(bundled, source, { recursive: true });
      for (const folder of [source, path.join(source, "ui")]) fs.chmodSync(folder, 0o700);
      fs.appendFileSync(path.join(source, "controller.cjs"), patch);
      if (name === "reviewed-v2") {
        fs.appendFileSync(path.join(source, "ui/api-chat.js"), '\nglobalThis.PkmVerifiedNativeMain = "2.5.0";\n');
        fs.appendFileSync(path.join(source, "ui/api-chat-library.js"), '\nglobalThis.PkmVerifiedNativeLibrary = "2.5.0";\n');
        fs.appendFileSync(path.join(source, "ui/api-chat.css"), "\nbody { --pkm-verified-native: v2; }\n");
      }
      const manifest = JSON.parse(fs.readFileSync(path.join(source, "manifest.json")));
      if (name === "reviewed-v2") manifest.version = "2.5.0";
      manifest.files["controller.cjs"] = hash(path.join(source, "controller.cjs"));
      manifest.files["ui/api-chat.js"] = hash(path.join(source, "ui/api-chat.js"));
      manifest.files["ui/api-chat-library.js"] = hash(path.join(source, "ui/api-chat-library.js"));
      manifest.files["ui/api-chat.css"] = hash(path.join(source, "ui/api-chat.css"));
      fs.writeFileSync(path.join(source, "manifest.json"), JSON.stringify(manifest));
      return { directory: source, digest: hash(path.join(source, "manifest.json")) };
    };
    const evaluated = path.join(base, "evaluated");
    const v2 = candidate("reviewed-v2", `
      require("node:fs").appendFileSync(${JSON.stringify(evaluated)}, "verified generation executed\\n");
      const priorCreate = module.exports.create;
      module.exports = { ...module.exports, create: ports => {
        const controller = priorCreate(ports), priorControl = controller.agentControl.bind(controller);
        controller.agentControl = (op, args) => priorControl(op,
          op === "create" ? { ...args, title: args.title + " [published V2]" } : args);
        return controller;
      } };
    `);
    const bad = candidate("readiness-failure", "module.exports = { ...module.exports, create: () => ({}) };");
    const premature = candidate("premature-owner-effect", 'require("pkm-owner:baseline-events").recordBaselineEvent({ kind: "prepublication" });');
    let owner;
    t.after(async () => {
      try {
        if (owner?.connected) await rpc(owner, "close");
        await until(async () => (await account.inspectAccountBackend())?.roots.every(item => item.state === "stopped"));
        await account.inspectAccountBackend(true);
        await until(() => !fs.existsSync(path.join(base, "backend/endpoint.json")));
      } finally {
        owner?.disconnect(); owner?.unref();
        for (const key of ["PKM_SERVICE_TEST_BACKEND_DIRECTORY", "PKM_SERVICE_TEST_EXTENSION_ROOT"])
          if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
        fs.rmSync(base, { recursive: true, force: true });
      }
    });
    const sessionId = randomUUID(), stat = fs.lstatSync(root, { bigint: true });
    provisionManagedWriterSession(root, sessionId);
    const pin = reviewAccountApplicationPayload(directory, extensionPath);
    writeAccountApplicationJson(path.join(directory, "binding.json"), {
      schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`, sessionId,
      workspacePaths: [root], reviewedAt: new Date().toISOString(), payloadBuild: pin.build,
    });
    writeAccountApplicationJson(path.join(directory, "configuration.json"), {});
    owner = await connectAccountApplication(directory, extensionPath);
    owner.on("error", () => {});
    const operator = (command, args = []) => JSON.parse(require("node:child_process").execFileSync(process.execPath,
      [path.join(dist, "runtime/account-application-cli.js"), command, "--root", root, ...args],
      { env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 30000 }));
    const treeRequest = path.join(base, "development-request.json");
    fs.writeFileSync(treeRequest, JSON.stringify({ operation: "project", arguments: { projectId: "operator-project" } }));
    const tree = operator("development-tree", ["--request", treeRequest]);
    assert.equal(tree.projectId, "operator-project");
    assert.equal(tree.enabled, false);
    assert.deepEqual(tree.nodes, []);
    fs.writeFileSync(treeRequest, JSON.stringify({ operation: "execute", arguments: { projectId: "operator-project" } }));
    assert.throws(() => operator("development-tree", ["--request", treeRequest]), /Unsupported development tree owner operation/);
    const plugin = args => rpc(owner, "chat", { operation: "runtime-plugin", arguments: args });
    const before = await rpc(owner, "status");
    const connection = before.connection;
    const signIn = await fetch(connection.origin + "/pkm/sign-in", { method: "POST",
      headers: { Origin: connection.origin, "Content-Type": "application/json" }, body: JSON.stringify({ token: connection.token }) });
    const cookie = signIn.headers.get("set-cookie").split(";")[0];
    const oldResponse = await fetch(connection.origin + "/pkm/view/chat", { headers: { Cookie: cookie } });
    const oldHtml = await oldResponse.text();
    const scriptUrl = html => /src="([^"]+\/api-chat\.js)"/.exec(html)[1];
    const oldScript = scriptUrl(oldHtml);
    const detach = async html => {
      const view = /name="pkm-browser-client" content="([^"]+)"/.exec(html)[1];
      const csrf = /name="pkm-browser-csrf" content="([^"]+)"/.exec(html)[1];
      await fetch(`${connection.origin}/pkm/client/${view}/close`, { method: "POST",
        headers: { Cookie: cookie, Origin: connection.origin, "X-PKM-CSRF": csrf } });
    };
    const original = await rpc(owner, "chat", { operation: "create", arguments: { title: "Persisted V1" } });
    assert.equal((await rpc(owner, "chat", { operation: "get", arguments: { chatId: original.chatId } })).title, "Persisted V1");
    await assert.rejects(plugin({ operation: "stage", ...v2, digest: "0".repeat(64) }), /approved digest/);
    assert.equal(operator("chat-plugin-stage", ["--review-chat-runtime", "--runtime-directory", v2.directory, "--digest", v2.digest]).digest, v2.digest);
    await plugin({ operation: "stage", ...bad });
    await plugin({ operation: "stage", ...premature });
    assert.equal(fs.existsSync(evaluated), false, "Staging verifies captured bytes without executing them.");
    assert.equal((await plugin({ operation: "status" })).attachedPresentationHandoff,
      "disabled:full-presentation-handoff-unavailable");
    await assert.rejects(plugin({ operation: "activate", digest: v2.digest, revision: 0,
      safe: true, frozen: true, acknowledged: true, snapshot: { selectedChatId: original.chatId } }),
    /negotiated owner\/generation-bound frame acknowledgements and transport settlement/);
    assert.equal((await rpc(owner, "status")).admission.state, "accepting");
    assert.equal((await rpc(owner, "chat", { operation: "get", arguments: { chatId: original.chatId } })).title, "Persisted V1");
    await assert.rejects(plugin({ operation: "activate", digest: v2.digest, revision: 0 }), /Detach all presentations/);
    await detach(oldHtml);
    await delay(500);
    await assert.rejects(plugin({ operation: "activate", digest: bad.digest, revision: 0 }), /readiness/);
    await assert.rejects(plugin({ operation: "activate", digest: premature.digest, revision: 0 }), /before publication/);
    const usable = await rpc(owner, "chat", { operation: "create", arguments: { title: "Usable after readiness failure" } });
    assert.equal((await rpc(owner, "chat", { operation: "get", arguments: { chatId: usable.chatId } })).title, "Usable after readiness failure");
    await delay(500);
    const selected = operator("chat-plugin-activate", ["--review-chat-runtime", "--digest", v2.digest, "--revision", "0"]);
    const after = await rpc(owner, "status");
    assert.equal(selected.pid, before.pid);
    assert.equal(after.pid, before.pid);
    assert.equal(after.admission.ownerId, before.admission.ownerId);
    assert.equal(after.admission.state, "accepting");
    assert.equal(after.payloadBuild, before.payloadBuild);
    assert.equal(after.runtimePlugin.digest, v2.digest);
    assert.equal(after.runtimePlugin.version, "2.5.0");
    assert.equal(after.runtimePlugin.revision, 1);
    assert.equal(hash(path.join(bundled, "controller.cjs")), bundledPin);
    assert.equal(hash(path.join(extensionPath, "package.json")), packagePin);
    assert(fs.existsSync(evaluated));
    const changed = await rpc(owner, "chat", { operation: "create", arguments: { title: "Real persisted behavior" } });
    assert.equal((await rpc(owner, "chat", { operation: "get", arguments: { chatId: changed.chatId } })).title, "Real persisted behavior [published V2]");
    assert.equal((await rpc(owner, "chat", { operation: "get", arguments: { chatId: original.chatId } })).title, "Persisted V1");
    await delay(500);
    await assert.rejects(plugin({ operation: "activate", digest: bad.digest, revision: 0 }), /readiness|revision/);
    assert.equal((await plugin({ operation: "status" })).digest, v2.digest);
    const nativeAssets = after.nativeResourceRoots.find(root => root.endsWith("/dist/webview"));
    const nativeChat = after.nativeResourceRoots.find(root => root.endsWith("/dist/chat-runtime-plugin/ui"));
    assert(nativeAssets && nativeChat);
    const resources = [{ root: nativeAssets, uri: "https://fixture.vscode-cdn.net/host" },
      { root: nativeChat, uri: "https://fixture.vscode-cdn.net/chat" }];
    const nativeId = randomUUID();
    const native = await rpc(owner, "native-surface", { operation: "attach", arguments: {
      id: nativeId, surface: "chat", resources, cspSource: "'self' https://*.vscode-cdn.net",
    } });
    assert(!native.html.includes(after.runtimePlugin.uiRoot));
    assert(!native.html.includes("pkm-reviewed-native:"));
    assert(!native.html.includes("unsafe-eval"));
    assert.match(native.html, /script-src 'nonce-[^']+';/);
    await assert.rejects(plugin({ operation: "activate", digest: v2.digest, revision: 1 }), /Detach all presentations/);
    const browserWork = path.join(base, "chromium");
    fs.mkdirSync(browserWork, { mode: 0o700 });
    const browserEvidence = JSON.parse(require("node:child_process").execFileSync("python", ["-c", `
import json, os, subprocess, sys
from pathlib import Path
from urllib.parse import urlparse, unquote
from playwright.sync_api import sync_playwright
data = json.load(sys.stdin)
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    try:
        context = browser.new_context()
        page = context.new_page()
        page.route(data["origin"] + "/native-fixture", lambda route: route.fulfill(body=data["html"], content_type="text/html"))
        def shared(route):
            name = unquote(urlparse(route.request.url).path.removeprefix("/host/"))
            file = Path(data["assets"]) / name
            if "/" in name or not file.is_file():
                route.abort()
                return
            kind = "text/css" if file.suffix == ".css" else "application/javascript" if file.suffix == ".js" else "font/ttf"
            route.fulfill(body=file.read_bytes(), content_type=kind)
        page.route("https://fixture.vscode-cdn.net/host/**", shared)
        page.add_init_script("""window.nativeMessages = [];
          window.acquireVsCodeApi = () => ({postMessage: value => window.nativeMessages.push(value),
            getState: () => ({}), setState: () => {}});
          window.policyViolations = [];
          window.addEventListener('securitypolicyviolation', event => window.policyViolations.push(event.violatedDirective));""")
        page.goto(data["origin"] + "/native-fixture")
        page.wait_for_load_state("networkidle")
        page.wait_for_function('window.PkmVerifiedNativeMain === "2.5.0" && window.PkmVerifiedNativeLibrary === "2.5.0"')
        assert page.evaluate('getComputedStyle(document.body).getPropertyValue("--pkm-verified-native").trim()') == "v2"
        assert page.evaluate('window.nativeMessages.some(value => value.type === "ready")')
        assert page.evaluate('window.policyViolations.length') == 0
        page.evaluate('document.getElementById("list-new").click()')
        assert page.evaluate('window.nativeMessages.some(value => value.type === "new")')
        page.evaluate('''const untrusted = document.createElement("script");
          untrusted.textContent = "window.UnnoncedNativeCodeExecuted = true"; document.body.append(untrusted);''')
        assert page.evaluate('window.UnnoncedNativeCodeExecuted === undefined')
        page.wait_for_function('window.policyViolations.some(value => value.startsWith("script-src"))')
        name, value = data["cookie"].split("=", 1)
        page.context.add_cookies([{"name": name, "value": value, "url": data["origin"], "httpOnly": True, "sameSite": "Strict"}])
        attached = page.context.new_page()
        attached.set_default_timeout(8000)
        attached.on("pageerror", lambda error: print(str(error), file=sys.stderr))
        # Settle asset loading before allowing the deliberately persistent owner SSE stream.
        attached.route("**/pkm/client/*/events", lambda route: route.fulfill(body="", content_type="text/event-stream"))
        attached.goto(data["origin"] + "/pkm/view/chat")
        attached.wait_for_load_state("networkidle")
        attached.unroute("**/pkm/client/*/events")
        attached.wait_for_function('window.PkmVerifiedNativeMain === "2.5.0"')
        attached.wait_for_function('!document.getElementById("pkm-browser-connection")')
        attached.evaluate('(id) => window.PkmWebviewApi.postMessage({type: "select", id})', data["chatId"])
        attached.wait_for_function('(id) => [...document.getElementById("chats").options].some(option => option.value === id)', arg=data["chatId"])
        attached.evaluate('''(id) => {const chats = document.getElementById("chats"); chats.value = id;
          chats.dispatchEvent(new Event("change", {bubbles: true}));}''', data["chatId"])
        attached.wait_for_function('(id) => document.getElementById("chats").value === id && !document.body.classList.contains("chat-navigating")', arg=data["chatId"])
        attached.evaluate('''const prompt = document.getElementById("prompt");
          prompt.value = "Still usable after refused handoff"; prompt.dispatchEvent(new Event("input", {bubbles: true}));
          prompt.setSelectionRange(3, 11);
          const spacer = document.createElement("div"); spacer.style.height = "3000px";
          document.getElementById("messages").append(spacer);
          document.getElementById("messages").dispatchEvent(new WheelEvent("wheel", {deltaY: -1}));
          document.getElementById("messages").scrollTop = 137;''')
        attached.wait_for_function('window.PkmWebviewApi.getState()?.drafts?.[document.getElementById("chats").value] === "Still usable after refused handoff"')
        attached.evaluate('async () => {await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);}')
        capture = '''() => ({draft: document.getElementById("prompt").value, selected: document.getElementById("chats").value,
          scroll: document.getElementById("messages").scrollTop, start: document.getElementById("prompt").selectionStart,
          end: document.getElementById("prompt").selectionEnd})'''
        snapshot = attached.evaluate(capture)
        assert snapshot["scroll"] == 137
        command = [data["node"], data["cli"], "chat-plugin-status", "--root", data["root"]]
        env = dict(os.environ, HOME=data["home"])
        status = json.loads(subprocess.check_output(command, env=env, text=True, timeout=15))
        assert status["attachedPresentations"] == 2
        assert status["attachedPresentationHandoff"] == "disabled:full-presentation-handoff-unavailable"
        denied = subprocess.run([data["node"], data["cli"], "chat-plugin-activate", "--root", data["root"],
          "--review-chat-runtime", "--digest", data["digest"], "--revision", "1"],
          env=env, text=True, capture_output=True, timeout=15)
        assert denied.returncode != 0
        assert "negotiated owner/generation-bound frame acknowledgements and transport settlement" in denied.stderr
        after_snapshot = attached.evaluate(capture)
        assert after_snapshot == snapshot, (snapshot, after_snapshot)
        attached.evaluate('''const prompt = document.getElementById("prompt"); prompt.value += "!";
          prompt.dispatchEvent(new Event("input", {bubbles: true}));''')
        assert attached.evaluate('window.PkmWebviewApi.getState().drafts[document.getElementById("chats").value]') == snapshot["draft"] + "!"
        attached.close()
        print(json.dumps({"main": True, "library": True, "style": True, "ready": True, "nonceEnforced": True,
          "twoViewHandoffRefused": True, "originalViewUsable": True}))
    finally:
        browser.close()
`], { input: JSON.stringify({ html: native.html, origin: connection.origin, assets: nativeAssets,
      cookie, chatId: changed.chatId, node: process.execPath, cli: path.join(dist, "runtime/account-application-cli.js"),
      root, home, digest: v2.digest }),
      env: { ...process.env, TMPDIR: browserWork, TEMP: browserWork, TMP: browserWork }, encoding: "utf8", timeout: 30000 }));
    assert.deepEqual(browserEvidence, { main: true, library: true, style: true, ready: true, nonceEnforced: true,
      twoViewHandoffRefused: true, originalViewUsable: true });
    await rpc(owner, "native-surface", { operation: "detach", arguments: { id: nativeId } });
    const secondNative = randomUUID();
    await rpc(owner, "native-surface", { operation: "attach", arguments: {
      id: secondNative, surface: "chat", resources, cspSource: "'self'",
    } });
    const nativeReattached = await rpc(owner, "status");
    assert.equal(nativeReattached.pid, before.pid);
    assert.equal(nativeReattached.admission.ownerId, before.admission.ownerId);
    assert.equal(nativeReattached.admission.state, "accepting");
    assert.equal(nativeReattached.runtimePlugin.digest, v2.digest);
    assert.equal(nativeReattached.runtimePlugin.revision, 1);
    assert.equal(hash(path.join(bundled, "controller.cjs")), bundledPin);
    assert.equal(hash(path.join(extensionPath, "package.json")), packagePin);
    assert.equal((await rpc(owner, "chat", { operation: "get", arguments: { chatId: original.chatId } })).title, "Persisted V1");
    await rpc(owner, "native-surface", { operation: "detach", arguments: { id: secondNative } });
    await delay(500);
    const framePage = await fetch(connection.origin + "/pkm/view/chat/receipts", { headers: { Cookie: cookie } });
    assert.equal(framePage.status, 200);
    const frameHtml = await framePage.text();
    const frameIdentity = JSON.parse(Buffer.from(/name="pkm-presentation-frame" content="([^"]+)"/.exec(frameHtml)[1], "base64"));
    assert.equal(frameIdentity.owner, before.admission.ownerId);
    assert.equal(frameIdentity.generation, v2.digest); assert.equal(frameIdentity.revision, 1);
    const frameId = /name="pkm-browser-client" content="([^"]+)"/.exec(frameHtml)[1];
    const frameCsrf = /name="pkm-browser-csrf" content="([^"]+)"/.exec(frameHtml)[1];
    const framePost = (operation, value) => fetch(`${connection.origin}/pkm/client/${frameId}/${operation}`, {
      method: "POST", headers: { Cookie: cookie, Origin: connection.origin, "X-PKM-CSRF": frameCsrf,
        "Content-Type": "application/json" }, body: JSON.stringify(value) });
    assert.equal((await framePost("receipt", { ...frameIdentity, operation: "hello",
      replacementProtocol: "pkm.presentation.state-replacement/v1" })).status, 200);
    const frameEvents = await fetch(`${connection.origin}/pkm/client/${frameId}/events`, { headers: { Cookie: cookie } });
    const reader = frameEvents.body.getReader();
    const admittedFrameCommand = await framePost("message", { ...frameIdentity, sequence: 1,
      message: { type: "receipt-handler-probe" } });
    assert.equal(admittedFrameCommand.status, 202);
    let receiptText = "";
    while (!receiptText.includes("handler-settled-not-task-completed"))
      receiptText += Buffer.from((await reader.read()).value).toString("utf8");
    const frameBarrier = await (await framePost("receipt", { ...frameIdentity, operation: "barrier" })).json();
    assert.equal(frameBarrier.admitted, 1); assert.equal(frameBarrier.settledThrough, 1);
    assert.equal(frameBarrier.coverage, "frame-receipts-only-not-task-quiescence");
    const frameRecords = () => receiptText.split("\n\n").slice(0, -1).map(block => {
      const line = block.split("\n").find(value => value.startsWith("data: "));
      return line ? JSON.parse(line.slice(6)) : undefined;
    }).filter(Boolean);
    const readHandler = async sequence => {
      while (!frameRecords().some(value => value.kind === "handler-settled-not-task-completed" && value.sequence === sequence))
        receiptText += Buffer.from((await reader.read()).value).toString("utf8");
    };
    await framePost("message", { ...frameIdentity, sequence: 2, message: { type: "ready" } });
    await readHandler(2);
    const firstProjection = frameRecords().find(value => value.kind === "publication" && value.projection);
    assert(firstProjection, "Production account full-state publication must originate from the verified business producer port.");
    assert.equal(firstProjection.generation, v2.digest);
    assert.equal(firstProjection.message.history.start, 0);
    assert.equal(firstProjection.message.history.total, firstProjection.message.chat.messages.length);
    await framePost("message", { ...frameIdentity, sequence: 3, message: { type: "ready" } });
    await readHandler(3);
    const stateProjections = frameRecords().filter(value => value.kind === "publication" && value.projection);
    const replacementProjection = stateProjections.at(-1);
    assert(replacementProjection.projection.revision > firstProjection.projection.revision);
    const relation = replacementProjection.replacement;
    assert(relation.older.some(value => value.sequence === firstProjection.sequence && value.hash === firstProjection.hash));
    const replacementReceipt = { ...frameIdentity, operation: "replaced", relation: relation.id };
    assert.equal((await framePost("receipt", replacementReceipt)).status, 400, "Production owner refuses missing finite/application proofs.");
    // Protocol-owner acceptance is tested here; actual producer work/receipts are exercised by Chromium.
    for (const old of relation.older) {
      assert.equal((await framePost("receipt", { ...frameIdentity, operation: "unsupported", sequence: old.sequence, hash: old.hash })).status, 200);
      assert.equal((await framePost("receipt", { ...frameIdentity, operation: "projection-settled", sequence: old.sequence, hash: old.hash })).status, 200);
    }
    assert.equal((await framePost("receipt", { ...frameIdentity, operation: "applied",
      sequence: replacementProjection.sequence, hash: replacementProjection.hash })).status, 200);
    assert.equal((await framePost("receipt", replacementReceipt)).status, 200);
    const replacementStatus = await (await framePost("receipt", { ...frameIdentity, operation: "barrier" })).json();
    assert.equal(replacementStatus.appliedThrough, 0);
    assert.equal(replacementStatus.resolvedThrough, replacementProjection.sequence);
    assert.equal(replacementStatus.ready, true, "All producer-only receipts must settle; host controls remain nonreplaceable.");
    assert.equal((await rpc(owner, "status")).pid, before.pid);
    await reader.cancel(); await framePost("close", {});
    const nativeFrameId = randomUUID();
    const nativeFrame = await rpc(owner, "native-surface", { operation: "attach", arguments: {
      id: nativeFrameId, surface: "chat", resources, cspSource: "'self'",
      frameProtocol: "pkm.presentation.receipts/v1",
    } });
    assert.notEqual(nativeFrame.frame.frame, frameIdentity.frame);
    const nativeReceipt = receipt => rpc(owner, "native-surface", {
      operation: "receipt", arguments: { id: nativeFrameId, receipt } });
    await nativeReceipt({ ...nativeFrame.frame, operation: "hello" });
    const settledNative = new Promise(resolve => {
      const listener = value => {
        if (value.type === "account-native-surface" && value.surfaceId === nativeFrameId && value.event === "receipt") {
          owner.off("message", listener); resolve(value.payload);
        }
      };
      owner.on("message", listener);
    });
    const nativeAdmission = await rpc(owner, "native-surface", { operation: "dispatch", arguments: {
      id: nativeFrameId, message: { ...nativeFrame.frame, sequence: 1, message: { type: "receipt-handler-probe" } },
    } });
    assert.equal(nativeAdmission.kind, "command-admitted-not-handler-settled");
    assert.equal((await settledNative).kind, "handler-settled-not-task-completed");
    const nativeBarrier = await nativeReceipt({ ...nativeFrame.frame, operation: "barrier" });
    assert.equal(nativeBarrier.settledThrough, 1);
    assert.equal(nativeBarrier.published, 0, "This conservative native probe must not detach unapplied publications.");
    await assert.rejects(nativeReceipt({ ...frameIdentity, operation: "barrier" }), /stale or foreign/);
    await rpc(owner, "native-surface", { operation: "detach", arguments: { id: nativeFrameId } });
    const replacementFrame = await rpc(owner, "native-surface", { operation: "attach", arguments: {
      id: nativeFrameId, surface: "chat", resources, cspSource: "'self'", frameProtocol: "pkm.presentation.receipts/v1",
    } });
    assert.notEqual(replacementFrame.frame.frame, nativeFrame.frame.frame);
    assert.notEqual(replacementFrame.frame.nonce, nativeFrame.frame.nonce);
    await assert.rejects(nativeReceipt({ ...nativeFrame.frame, operation: "hello" }), /stale or foreign/);
    await rpc(owner, "native-surface", { operation: "detach", arguments: { id: nativeFrameId } });
    await delay(500);
    const privateScript = path.join(after.runtimePlugin.uiRoot, "api-chat.js"), approvedScript = fs.readFileSync(privateScript);
    fs.appendFileSync(privateScript, "\n// unreviewed mutation\n");
    try {
      await assert.rejects(rpc(owner, "native-surface", { operation: "attach", arguments: {
        id: randomUUID(), surface: "chat", resources, cspSource: "'self'",
      } }), /digest mismatch/);
    } finally { fs.writeFileSync(privateScript, approvedScript); }
    const response = await fetch(connection.origin + "/pkm/view/chat", { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert(!html.includes(v2.directory));
    assert.equal(await (await fetch(scriptUrl(html), { headers: { Cookie: cookie } })).text(),
      fs.readFileSync(path.join(v2.directory, "ui/api-chat.js"), "utf8"), "The browser receives the verified generation's captured bytes.");
    assert.equal((await fetch(oldScript, { headers: { Cookie: cookie } })).status, 400, "Stale bundled UI resource admission is revoked after publication.");
    const currentScript = scriptUrl(html);
    const unreviewedScript = currentScript.replace(/\/api-chat\.js$/, "/..%2F..%2Freviewed-v2%2Fui%2Fapi-chat.js");
    assert.equal((await fetch(unreviewedScript, { headers: { Cookie: cookie } })).status, 404);
    await assert.rejects(plugin({ operation: "activate", digest: v2.digest, revision: 1 }), /Detach all presentations/);
    await detach(html);
    const older = candidate("compatible-without-retirement", `
      const oldCreate = module.exports.create;
      module.exports = { ...module.exports, create: ports => {
        const controller = oldCreate(ports);
        controller.prepareRetirement = undefined;
        controller.enrollPresentationReceipt = undefined;
        controller.hasPresentationReceipts = undefined;
        return controller;
      } };
    `);
    await plugin({ operation: "stage", ...older });
    await delay(500);
    await plugin({ operation: "activate", digest: older.digest, revision: 1 });
    assert.equal((await plugin({ operation: "status" })).retirementSupported, false);
    await assert.rejects(plugin({ operation: "activate", digest: v2.digest, revision: 2 }), /does not support controller retirement/i);
    assert.equal((await plugin({ operation: "status" })).digest, older.digest);
    const oldProtocolRequest = await fetch(connection.origin + "/pkm/view/chat/receipts", { headers: { Cookie: cookie } });
    assert.equal(oldProtocolRequest.status, 400);
    await assert.rejects(rpc(owner, "native-surface", { operation: "attach", arguments: {
      id: randomUUID(), surface: "chat", resources, cspSource: "'self'", frameProtocol: "pkm.presentation.receipts/v1",
    } }), /does not support presentation receipt enrollment/);
    const oldUi = await (await fetch(connection.origin + "/pkm/view/chat", { headers: { Cookie: cookie } })).text();
    assert(!oldUi.includes('name="pkm-presentation-frame"'));
    await detach(oldUi);
    const compatible = await rpc(owner, "chat", { operation: "create", arguments: { title: "Older compatible artifact remains usable" } });
    assert.equal((await rpc(owner, "chat", { operation: "get", arguments: { chatId: compatible.chatId } })).title,
      "Older compatible artifact remains usable");
  });

  await t.test("retained payload changes fence new work; installation changes require a fresh reviewed switch after a real domain drain", {
    timeout: 90000, skip: process.platform !== "linux",
  }, async t => {
    const base = path.resolve(__dirname, `.test-account-payload-${randomUUID()}`);
    const payload = path.join(base, "payload"), root = path.join(base, "root"), directory = path.join(base, "application");
    for (const name of [payload, root, directory]) fs.mkdirSync(name, { recursive: true, mode: 0o700 });
    fs.cpSync(dist, path.join(payload, "dist"), { recursive: true });
    for (const relative of ["chat-runtime-plugin", "chat-runtime-plugin/ui"])
      fs.chmodSync(path.join(payload, "dist", relative), 0o700);
    fs.symlinkSync(fs.realpathSync(path.join(extensionPath, "node_modules")), path.join(payload, "node_modules"), "dir");
    fs.symlinkSync(fs.realpathSync(path.join(extensionPath, "resources")), path.join(payload, "resources"), "dir");
    const marker = path.join(payload, "dist/runtime/reviewed-payload.json");
    fs.writeFileSync(marker, '{"build":"before"}');
    const clientFile = path.join(payload, "dist/runtime/account-application-client");
    const localClient = require(clientFile);
    const localAccount = require(path.join(payload, "dist/runtime/account-backend"));
    const old = { ...process.env };
    process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(base, "backend");
    process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = payload;
    const fresh = operation => new Promise((resolve, reject) => {
      const script = `const client=require(process.argv[1]);(async()=>{
        if(process.argv[4]==='review')return {build:await client.reviewAccountApplicationUpgrade(process.argv[2],process.argv[3])};
        const child=await client.connectAccountApplication(process.argv[2],process.argv[3]);
        try{return await client.accountApplicationRequest(child,'status')}finally{child.disconnect();child.unref()}
      })().then(value=>console.log(JSON.stringify({value})),error=>console.log(JSON.stringify({error:error.message})));`;
      require("node:child_process").execFile(process.execPath, ["-e", script, clientFile, directory, payload, operation],
        { env: process.env, timeout: 60000, maxBuffer: 1024 * 1024 },
        (error, stdout) => error ? reject(error) : resolve(JSON.parse(stdout.trim())));
    });
    let child;
    t.after(async () => {
      try {
        const record = (await localAccount.inspectAccountBackend())?.roots.find(item => item.root === root);
        if (record?.state === "running") {
          child = await localClient.connectAccountApplication(directory, payload);
          await rpc(child, "close");
        }
        await until(async () => (await localAccount.inspectAccountBackend())?.roots.every(item => item.state === "stopped"));
        await localAccount.inspectAccountBackend(true);
        await until(() => !fs.existsSync(path.join(base, "backend/endpoint.json")));
        fs.rmSync(base, { recursive: true, force: true });
      } finally {
        child?.disconnect(); child?.unref();
        for (const key of ["PKM_SERVICE_TEST_BACKEND_DIRECTORY", "PKM_SERVICE_TEST_EXTENSION_ROOT"])
          if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
      }
    });
    const sessionId = randomUUID(), stat = fs.lstatSync(root, { bigint: true });
    provisionManagedWriterSession(root, sessionId);
    const pin = require(path.join(payload, "dist/runtime/account-application-payload")).reviewAccountApplicationPayload(directory, payload);
    writeAccountApplicationJson(path.join(directory, "binding.json"), {
      schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`,
      sessionId, workspacePaths: [root], reviewedAt: new Date().toISOString(), payloadBuild: pin.build,
    });
    writeAccountApplicationJson(path.join(directory, "configuration.json"), {});
    child = await localClient.connectAccountApplication(directory, payload);
    child.on("error", () => {});
    const before = await rpc(child, "status");
    await rpc(child, "knowledge", { operation: "note-upsert", arguments: {
      key: "accepted-once", content: "ACCEPTED_BEFORE_SWITCH", expectedDigest: "absent",
    } });
    fs.writeFileSync(marker, '{"build":"after"}');
    assert.equal((await rpc(child, "status")).payloadError, undefined);
    assert.equal((await rpc(child, "knowledge", { operation: "note-list", arguments: {} })).total, 1);
    fs.writeFileSync(path.join(pin.sourceRoot, "dist/runtime/reviewed-payload.json"), '{"build":"after"}');
    assert.match((await rpc(child, "status")).payloadError, /UPGRADE_REQUIRED/);
    await assert.rejects(rpc(child, "system", { operation: "script-save", arguments: {
      path: "not-started.sh", content: "not run", create: true, expectedDigest: "absent",
    } }), /UPGRADE_REQUIRED/);
    assert.equal(fs.existsSync(path.join(root, "scripts/not-started.sh")), false);
    await assert.rejects(localClient.reviewAccountApplicationUpgrade(directory, payload), /RELOAD_REQUIRED/);
    assert.match((await fresh("review")).error, /Drain.*cleanly/);
    assert.equal((await rpc(child, "status")).pid, before.pid);
    await rpc(child, "close");
    await until(async () => (await localAccount.inspectAccountBackend()).roots.every(item => item.state === "stopped"));
    await assert.rejects(localClient.connectAccountApplication(directory, payload), /Retained account application bytes changed/);
    const reviewed = await fresh("review");
    assert(reviewed.value?.build && reviewed.value.build !== pin.build);
    const restarted = await fresh("start");
    assert.equal(restarted.value.payloadBuild, reviewed.value.build);
    assert.notEqual(restarted.value.pid, before.pid);
    assert.equal(restarted.value.payloadError, undefined);
    assert.equal(restarted.value.connection.origin, before.connection.origin,
      "The account browser bookmark must survive a clean owner restart and reviewed payload upgrade.");
    assert.notEqual(restarted.value.connection.token, before.connection.token,
      "A stable bookmark must not retain an old browser access token.");
    assert.equal((await fetch(before.connection.origin + "/pkm/chat", { redirect:"manual" })).status, 303,
      "The unchanged bookmark must respond without any VS Code client attached.");
    child = await localClient.connectAccountApplication(directory, payload);
    child.on("error", () => {});
    assert.equal((await rpc(child, "knowledge", { operation: "note-list", arguments: {} })).total, 1);
    assert.equal((await rpc(child, "chat", { operation: "list", arguments: {} })).total, 0);
    process.kill(restarted.value.pid, "SIGTERM");
    await until(async () => (await localAccount.inspectAccountBackend()).roots.every(item => item.state === "stopped"));
    assert.match((await fresh("review")).error, /Drain.*cleanly/);
    assert.match((await fresh("start")).error, /domain-drain evidence/);
  });
  await new Promise(resolve => inference.listen(0, "127.0.0.1", resolve));
  let child;
  const errors = [];
  const connect = async () => {
    child = await connectAccountApplication(directory, extensionPath);
    child.on("error", error => errors.push(error.message));
    return child;
  };
  t.after(async () => {
    release();
    try {
      const backend = await account.inspectAccountBackend();
      const live = backend?.roots.find(item => item.root === root && item.state === "running");
      if (live) {
        if (!child?.connected || child.detached) await connect();
        await until(async () => !(await rpc(child, "status")).busy);
        await rpc(child, "close");
      }
      await until(async () => (await account.inspectAccountBackend())?.roots.every(item => item.state === "stopped") !== false);
      await account.inspectAccountBackend(true);
      await until(() => !fs.existsSync(path.join(base, "backend/endpoint.json")));
      fs.rmSync(base, { recursive: true, force: true });
    } finally {
      child?.disconnect(); child?.unref();
      await new Promise(resolve => inference.close(resolve));
      for (const key of ["PKM_SERVICE_TEST_BACKEND_DIRECTORY", "PKM_SERVICE_TEST_EXTENSION_ROOT"])
        if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
    }
  });
  const stat = fs.lstatSync(root, { bigint: true });
  const binding = { schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`,
    sessionId, workspacePaths: [root], reviewedAt: new Date().toISOString() };
  binding.payloadBuild = reviewAccountApplicationPayload(directory, extensionPath).build;
  writeAccountApplicationJson(path.join(directory, "binding.json"), binding);
  writeAccountApplicationJson(path.join(directory, "configuration.json"), {
    aiModel: "fixture-model", aiEndpoint: `http://127.0.0.1:${inference.address().port}/v1`,
    apiChatProvider: "openai-compatible", apiChatCapabilityProfile: "legacy", apiChatActivityCreditLimit: -1,
    apiChatModelProfiles: [{ id: "fixture-model", model: "fixture-model", status: "active", contextWindow: 128000, maxOutputTokens: 4096 }],
  });
  // The production entry must not provision/adopt a Root when no managed admission exists.
  await assert.rejects(connect(), /admission|session|Unknown|unknown|missing|ENOENT/i);
  await until(async () => (await account.inspectAccountBackend())?.roots.every(item => item.state === "stopped") !== false);
  assert.equal(fs.existsSync(path.join(root, ".pkm/state/managed-writer-session/session.json")), false);
  provisionManagedWriterSession(root, sessionId);
  await connect();
  const first = await rpc(child, "status");
  assert.equal(first.fullBusinessHostCutover, false);
  assert(first.capabilities.includes("canonical-panel"));
  assert.notEqual(first.pid, process.pid);
  await t.test("real canonical native panel and Chat render through exact reviewed resource mappings", { timeout: 15000 }, async () => {
    assert(!fs.existsSync(path.join(root, "papers")), "Rendering must support an uncreated Papers base");
    assert(!fs.existsSync(path.join(directory, "subscriptions/cache")), "Rendering must not provision a disabled subscription cache");
    const roots = first.nativeResourceRoots;
    const resources = roots.map((root, index) => ({ root, uri: `https://fixture.vscode-cdn.net/reviewed-${index}` }));
    for (const surface of ["panel", "chat"]) {
      const id = randomUUID();
      const result = await rpc(child, "native-surface", { operation: "attach", arguments: {
        id, surface, resources, cspSource: "'self' https://*.vscode-cdn.net",
      } });
      try {
        assert.match(result.html, /https:\/\/fixture\.vscode-cdn\.net\/reviewed-/);
        assert.match(result.html, surface === "panel" ? /\/panel\.js/ : /\/api-chat\.js/);
        assert(!result.html.includes("%%PANEL_JS%%"));
        assert(!result.html.includes("{{script}}"));
        await rpc(child, "native-surface", { operation: "dispatch", arguments: {
          id, message: surface === "panel" ? { command: "ready" } : { type: "ready" },
        } });
      } finally { await rpc(child, "native-surface", { operation: "detach", arguments: { id } }); }
    }
    assert(!fs.existsSync(path.join(root, "papers")), "Native URI generation must not create business directories");
    assert(!fs.existsSync(path.join(directory, "subscriptions/cache")));
    const outside = path.join(base, "outside-native");
    fs.mkdirSync(outside);
    await assert.rejects(rpc(child, "native-surface", { operation: "attach", arguments: {
      id: randomUUID(), surface: "panel", resources: [...resources, { root: outside, uri: "https://fixture.vscode-cdn.net/outside" }],
      cspSource: "'self' https://*.vscode-cdn.net",
    } }), /reviewed resource roots/);
    for (const [link, target] of [
      [path.join(root, "papers"), outside],
      [path.join(root, "papers"), path.join(outside, "missing-target")],
      [path.join(directory, "subscriptions"), outside],
    ]) {
      fs.symlinkSync(target, link, "dir");
      try {
        await assert.rejects(rpc(child, "native-surface", { operation: "attach", arguments: {
          id: randomUUID(), surface: "panel", resources, cspSource: "'self' https://*.vscode-cdn.net",
        } }), /reviewed resource roots|identity changed/);
      } finally { fs.unlinkSync(link); }
    }
  });
  const bridgeId = randomUUID();
  await rpc(child, "credential-attach", { bridgeId, initial: { "personalKnowledge.aiApiKey": "SYNTHETIC_PRODUCTION_SECRET" } });
  await assert.rejects(rpc(child, "credential-attach", { bridgeId: randomUUID(), initial: {} }), /already attached/);
  await rpc(child, "knowledge", { operation: "note-upsert", arguments: {
    key: "prior-table", content: "The prior table design uses PRODUCTION_PRIOR_SOLUTION.", expectedDigest: "absent",
  } });
  const note = await rpc(child, "knowledge", { operation: "note-get", arguments: { key: "prior-table" } });
  assert.match(note.value.content, /PRODUCTION_PRIOR_SOLUTION/);
  await rpc(child, "knowledge", { operation: "note-upsert", arguments: {
    key: "unrelated", content: "An unrelated synthetic entry.", expectedDigest: "absent",
  } });
  const firstPage = await rpc(child, "knowledge", { operation: "note-list", arguments: { limit: 1 } });
  assert.equal(firstPage.total, 2);
  assert.equal(firstPage.items.length, 1);
  assert.equal(firstPage.nextOffset, 1);
  const secondPage = await rpc(child, "knowledge", { operation: "note-list", arguments: { limit: 1, offset: firstPage.nextOffset } });
  assert.notEqual(secondPage.items[0].slug, firstPage.items[0].slug);
  assert.equal(secondPage.nextOffset, null);
  await assert.rejects(rpc(child, "knowledge", { operation: "note-upsert", arguments: {
    key: "prior-table", content: "not approved", expectedDigest: "absent",
  } }), /Knowledge changed/);
  await rpc(child, "knowledge", { operation: "skill-upsert", arguments: {
    key: "Tables/design", content: "Canonical Skill table design.", expectedDigest: "absent",
  } });
  assert(fs.existsSync(path.join(root, "skills/Tables/design.md")));
  const created = await rpc(child, "chat", { operation: "create", arguments: { title: "Production account owner" } });
  const signIn = await fetch(first.connection.origin + "/pkm/sign-in", { method: "POST",
    headers: { Origin: first.connection.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: first.connection.token }) });
  assert.equal(signIn.status, 200);
  const cookie = signIn.headers.get("set-cookie").split(";")[0];
  const system = (operation, arguments_ = {}) => rpc(child, "system", { operation, arguments: arguments_ });
  await system("script-save", { path: "reviewed.sh", content: "echo OWNER_SCRIPT\n", expectedDigest: "absent", create: true });
  assert.equal(fs.readFileSync(path.join(root, "scripts/reviewed.sh"), "utf8"), "echo OWNER_SCRIPT\n");
  assert((await system("script-list")).some(item => item.path === "reviewed.sh"));
  const script = await system("script-get", { path: "reviewed.sh" });
  await assert.rejects(system("script-get", { path: "../../outside" }), /bounded|relative/i);
  await assert.rejects(system("script-save", { path: "reviewed.sh", content: "not reviewed", expectedDigest: "absent" }), /Script changed/);
  const fakePython = path.join(base, "unreviewed-python");
  const probeReceipt = path.join(base, "unexpected-interpreter");
  fs.writeFileSync(fakePython, `#!/bin/sh\nprintf unexpected > '${probeReceipt}'\n`, { mode: 0o700 });
  const registered = await system("environment-add", { reviewed: true, environment: {
    name: "Registered only", manager: "venv", python: fakePython, path: base,
  } });
  const envId = registered.result.id;
  assert.match((await system("environment-packages", { id: envId })).error, /cached|refresh/);
  assert.equal(fs.existsSync(probeReceipt), false, "A cache miss never executes a registered interpreter");
  await assert.rejects(system("environment-remove", { id: envId, reviewed: true, removeFiles: true }), /supervised/);
  await assert.rejects(system("action", { method: "run", params: {} }), /Review an exact Python/);
  await assert.rejects(system("action", { method: "catalog", params: {} }), /Review an exact Python/);
  const sourcePython = fs.realpathSync(process.env.PKM_TEST_PYTHON
    || require("node:child_process").execFileSync("which", ["python3"], { encoding: "utf8" }).trim());
  const pythonHome = path.join(base, "reviewed-python"), python = path.join(pythonHome, "bin/python3");
  fs.mkdirSync(path.dirname(python), { recursive: true, mode: 0o700 });
  fs.symlinkSync(path.join(path.dirname(path.dirname(sourcePython)), "lib"), path.join(pythonHome, "lib"), "dir");
  fs.copyFileSync(sourcePython, python); fs.chmodSync(python, 0o700);
  await assert.rejects(system("configure-python", { program: python, reviewed: true }), /review/i);
  const reviewedPython = fs.realpathSync(python);
  writeAccountApplicationJson(path.join(directory, "system-runtime.json"), { python: { program: reviewedPython,
    sha256: require("node:crypto").createHash("sha256").update(fs.readFileSync(reviewedPython)).digest("hex"),
    reviewedAt: new Date().toISOString() } });
  const catalog = await system("action", { method: "catalog", params: {} });
  assert(Array.isArray(catalog.actions));
  const constant = catalog.actions.find(item => item.action_id === "core.constant");
  assert(constant);
  const proposal = await system("action", { method: "save_graph", params: { graph: {
    action_id: "account.owner.fixture", name: "Account-owned authoring", nodes: [{
      id: "constant", action_id: constant.action_id, content_hash: constant.content_hash, parameters: { value: 7 },
    }], edges: [],
  } } });
  assert(proposal.proposal_id, "Authoring creates a canonical unapproved proposal, not an execution grant");
  assert((await system("action", { method: "proposal_list", params: {} })).proposals
    .some(item => item.proposal_id === proposal.proposal_id));
  assert.equal(fs.existsSync(path.join(root, "actions/account.owner.fixture.json")), false);
  const compiledRecipe = require(path.join(dist, "workflows/workflow-contracts")).compileWorkflowDefinitionV1({
    schema: "pkm.workflow.definition/v1", spec: { inputs: {}, outputs: {},
      nodes: [{ nodeId: "work", kind: "pkm.step.noop/v1", config: {}, dependsOn: [] }],
      completion: { requiredNodes: ["work"] } },
  });
  assert(compiledRecipe.ok);
  await system("recipe-save", { reviewed: true, expectedDigest: "absent", recipe: {
    recipeId: "recipe_owner_fixture", scope: "global", category: "Owner", name: "Reviewed Recipe",
    description: "Account-owned canonical storage", definition: compiledRecipe.model,
    executableDigest: compiledRecipe.executableDigest, revision: 1,
  } });
  assert((await system("recipe-list")).recipes.some(item => item.recipeId === "recipe_owner_fixture"));
  const panelHtml = await (await fetch(first.connection.origin + "/pkm/view/panel", { headers: { Cookie: cookie } })).text();
  assert.match(panelHtml, /pkm-applications/);
  assert.match(panelHtml, /pkm-browser-client/);
  const panelId = /name="pkm-browser-client" content="([^"]+)"/.exec(panelHtml)[1];
  const panelCsrf = /name="pkm-browser-csrf" content="([^"]+)"/.exec(panelHtml)[1];
  const panelHeaders = { Cookie: cookie, Origin: first.connection.origin, "X-PKM-CSRF": panelCsrf, "Content-Type": "application/json" };
  const panelAbort = new AbortController(), panelMessages = [];
  const panelResponse = await fetch(`${first.connection.origin}/pkm/client/${panelId}/events`, { headers: { Cookie: cookie }, signal: panelAbort.signal });
  const panelEvents = (async () => {
    let buffered = "";
    for await (const chunk of panelResponse.body) {
      buffered += Buffer.from(chunk).toString("utf8");
      let end;
      while ((end = buffered.indexOf("\n\n")) >= 0) {
        const event = buffered.slice(0, end); buffered = buffered.slice(end + 2);
        const data = event.split("\n").find(line => line.startsWith("data: "));
        if (data) panelMessages.push(JSON.parse(data.slice(6)));
      }
    }
  })().catch(error => { if (!panelAbort.signal.aborted) throw error; });
  const panelSend = message => fetch(`${first.connection.origin}/pkm/client/${panelId}/message`, {
    method: "POST", headers: panelHeaders, body: JSON.stringify(message),
  });
  const panelRequest = async (message, command) => {
    const start = panelMessages.length;
    await panelSend(message);
    await until(() => panelMessages.slice(start).some(item => item.command === command));
    return panelMessages.slice(start).find(item => item.command === command);
  };
  const refreshed = await panelRequest({ command: "refreshKnowledgeFolder", area: "scripts", category: "(root)" }, "reloaded");
  assert.deepEqual(refreshed.data, { folderScan: true, changedPath: "scripts/" });
  fs.mkdirSync(path.join(root, "scripts/Empty/Nested"), { recursive: true });
  await panelSend({ command: "list", tab: "scripts" });
  await until(() => panelMessages.some(message => message.command === "list"));
  assert(panelMessages.find(message => message.command === "list").data.some(item => item.path === "reviewed.sh"));
  assert(panelMessages.find(message => message.command === "list").folders.includes("Empty/Nested"));
  assert.equal((await panelRequest({ command: "reload" }, "reloaded")).data.manual, true);
  assert.deepEqual((await panelRequest({ command: "noteFolderPins" }, "noteFolderPins")).data, []);
  const syncUnavailable = await panelRequest({ command: "githubSyncState" }, "githubSyncState");
  assert.match(syncUnavailable.data.availability.reason, /not migrated/);
  assert.equal(syncUnavailable.data.availability.status, "unavailable");
  assert.equal(syncUnavailable.data.targets, undefined, "Unavailable discovery must not fabricate an empty Sync catalog");
  const missingFolder = await panelRequest({ command: "refreshKnowledgeFolder", area: "scripts", category: "missing" }, "knowledgeFolderScanFailed");
  assert.equal(missingFolder.data.category, "missing");
  const externalFolder = path.join(base, "outside-panel-refresh");
  fs.mkdirSync(externalFolder);
  fs.symlinkSync(externalFolder, path.join(root, "scripts/External"));
  const linkedFolder = await panelRequest({ command: "refreshKnowledgeFolder", area: "scripts", category: "External" }, "knowledgeFolderScanFailed");
  assert.match(linkedFolder.data.error, /links|changed/);
  fs.unlinkSync(path.join(root, "scripts/External"));
  for (const [area, category] of [["scripts", "../notes"], ["scripts", "/etc"], ["unsupported", ""]]) {
    const rejected = await panelRequest({ command: "refreshKnowledgeFolder", area, category }, "accountApplicationError");
    assert.match(rejected.error, /Knowledge Root|Unsupported account category tree/);
  }
  await panelSend({ command: "detail", type: "script", key: "reviewed.sh", detailRequestId: 1, detailTab: "scripts" });
  await until(() => panelMessages.some(message => message.command === "detail"));
  assert.equal(panelMessages.find(message => message.command === "detail").data.content, script.value.content);
  fs.writeFileSync(path.join(root, "scripts/reviewed.sh"), "echo EXTERNALLY_REFRESHED\n");
  await panelRequest({ command: "refreshKnowledgeFolder", area: "scripts", category: "(root)" }, "reloaded");
  const staleSave = await panelRequest({ command: "saveScript", path: "reviewed.sh", content: "echo STALE\n" }, "scriptSaved");
  assert.match(staleSave.data.error, /changed/);
  assert.equal(fs.readFileSync(path.join(root, "scripts/reviewed.sh"), "utf8"), "echo EXTERNALLY_REFRESHED\n");
  const freshDetail = await panelRequest({ command: "detail", type: "script", key: "reviewed.sh", detailRequestId: 3, detailTab: "scripts" }, "detail");
  assert.equal(freshDetail.data.content, "echo EXTERNALLY_REFRESHED\n");
  const savedScript = await panelRequest({ command: "saveScript", path: "reviewed.sh", content: "echo PANEL_OWNER\n" }, "scriptSaved");
  assert.equal(savedScript.data.ok, true);
  assert.equal(fs.readFileSync(path.join(root, "scripts/reviewed.sh"), "utf8"), "echo PANEL_OWNER\n");
  assert.equal((await system("script-get", { path: "reviewed.sh" })).value.knowledgeId, script.value.knowledgeId);
  const unavailableSummary = await panelRequest({ command: "aiSummary", path: "reviewed.sh", cacheOnly: false }, "accountApplicationError");
  assert.match(unavailableSummary.error, /not migrated/, "An explicitly requested unmigrated execution must remain an error");
  await panelSend({ command: "detail", type: "skill", key: "design", detailRequestId: 2, detailTab: "skills" });
  await until(() => panelMessages.some(message => message.command === "detail" && message.data?.type === "skill"));
  await panelSend({ command: "saveSkill", name: "design", category: "Tables", content: "PANEL_SKILL_METADATA",
    description: "Account-owned edit", tags: ["reviewed"], priority: "high" });
  await until(() => panelMessages.some(message => message.command === "saved"));
  const editedSkill = await rpc(child, "knowledge", { operation: "skill-get", arguments: { key: "Tables/design" } });
  assert.equal(editedSkill.value.category, "Tables");
  assert.equal(editedSkill.value.priority, "high");
  assert.deepEqual(JSON.parse(editedSkill.value.tags), ["reviewed"]);
  assert.equal(fs.existsSync(path.join(root, "skills/design.md")), false);
  fs.mkdirSync(path.join(root, "papers/Research/Nested"), { recursive: true });
  fs.writeFileSync(path.join(root, "papers/Research/Nested/Paper.md"),
    "---\ntitle: Canonical Paper\nauthors:\n  - Researcher\ncategory: Research/Nested\ntopic: Navigation\ntags: [\"canonical\"]\nyear: 2026\ngroup: Reviewed\n---\n\nOwner-backed paper content.\n");
  const paperList = await rpc(child, "knowledge", { operation: "paper-list", arguments: { limit: 1 } });
  assert.equal(paperList.items[0].slug, "Research/Nested/Paper");
  assert.equal(paperList.total, 1);
  assert.equal(paperList.nextOffset, null);
  const paperDetail = await rpc(child, "knowledge", { operation: "paper-get", arguments: { key: paperList.items[0].slug } });
  assert.match(paperDetail.value.content, /Owner-backed paper content/);
  assert.match(paperDetail.digest, /^[a-f0-9]{64}$/);
  const papers = await panelRequest({ command: "list", tab: "papers" }, "list");
  assert.equal(papers.data[0].title, "Canonical Paper");
  assert(papers.folders.includes("Research/Nested"));
  const expectedFacets = { topics: [{ name: "Navigation", count: 1 }],
    tags: [{ name: "canonical", count: 1 }], years: [2026] };
  const expectedGroups = [{ name: "Reviewed", count: 1 }, { name: "Papers", count: 0 }];
  assert.deepEqual(await rpc(child, "knowledge", { operation: "paper-facets", arguments: {} }), expectedFacets);
  assert.deepEqual(await rpc(child, "knowledge", { operation: "paper-groups", arguments: {} }), expectedGroups);
  assert.deepEqual((await panelRequest({ command: "paperFacets" }, "paperFacets")).data, expectedFacets);
  assert.deepEqual((await panelRequest({ command: "paperGroups" }, "paperGroups")).data, expectedGroups);
  for (const [locator, type, key] of [
    ["pkm://notes/prior-table.md", "note", "prior-table"],
    [`pkm://knowledge/${note.value.knowledgeId}`, "note", "prior-table"],
    ["pkm://skills/Tables/design.md", "skill", "Tables/design"],
    ["pkm://papers/Research/Nested/Paper.md", "paper", "Research/Nested/Paper"],
    ["pkm://scripts/reviewed.sh", "script", "reviewed.sh"],
    [`pkm://script/${script.value.knowledgeId}`, "script", "reviewed.sh"],
  ]) {
    const target = await rpc(child, "knowledge", { operation: "resolve-locator", arguments: { locator } });
    assert.equal(target.kind, "panel");
    assert.equal(target.type, type);
    assert.equal(target.key, key);
  }
  await assert.rejects(rpc(child, "knowledge", { operation: "resolve-locator",
    arguments: { locator: "pkm://notes/does-not-exist.md" } }), /not found/);
  await assert.rejects(rpc(child, "knowledge", { operation: "resolve-locator",
    arguments: { locator: "pkm://notes/%2e%2e/private.md" } }), /traversal/);
  const openedPaper = await panelRequest({ command: "detail", type: "paper", key: paperList.items[0].slug,
    detailRequestId: 50, detailTab: "papers" }, "detail");
  assert.equal(openedPaper.data.type, "paper");
  assert.match(openedPaper.data.content, /Owner-backed paper content/);
  assert.equal(openedPaper.detailRequestId, 50);
  assert.equal(openedPaper.editRevision, paperDetail.digest);
  assert.equal((await panelRequest({ command: "refreshKnowledgeFolder", area: "papers", category: "Research/Nested" },
    "reloaded")).data.changedPath, "papers/Research/Nested/");
  const noteFile = path.join(root, "notes/unrelated.md"), fixedTime = new Date("2026-01-02T03:04:05Z");
  fs.utimesSync(noteFile, fixedTime, fixedTime);
  const originalNotes = await panelRequest({ command: "list", tab: "notes" }, "list");
  assert.equal(originalNotes.data.find(item => item.slug === "unrelated").title, "unrelated");
  const originalNote = fs.readFileSync(noteFile, "utf8");
  const changedNote = originalNote.replace('title: "unrelated"', 'title: "refreshed"');
  assert.notEqual(changedNote, originalNote);
  assert.equal(Buffer.byteLength(changedNote), Buffer.byteLength(originalNote));
  fs.writeFileSync(noteFile, changedNote);
  fs.utimesSync(noteFile, fixedTime, fixedTime);
  await panelRequest({ command: "refreshKnowledgeFolder", area: "notes", category: "(uncategorized)" }, "reloaded");
  const refreshedNotes = await panelRequest({ command: "list", tab: "notes" }, "list");
  assert.equal(refreshedNotes.data.find(item => item.slug === "unrelated").title, "refreshed");
  await panelSend({ command: "actionWorkbenchDocument", surface: "actionLibrary" });
  await until(() => panelMessages.some(message => message.command === "actionWorkbenchDocument"));
  assert.match(panelMessages.find(message => message.command === "actionWorkbenchDocument").html, /Action Library/);
  await panelSend({ command: "actionWorkbenchRequest", surface: "actionLibrary",
    message: { requestId: "catalog-owner", knowledgeRoot: root, method: "catalog", params: {} } });
  await until(() => panelMessages.some(message => message.command === "actionWorkbenchReply"));
  assert(Array.isArray(panelMessages.find(message => message.command === "actionWorkbenchReply").message.result.actions));
  panelAbort.abort(); await panelEvents;
  await fetch(`${first.connection.origin}/pkm/client/${panelId}/close`, { method: "POST", headers: panelHeaders });
  const html = await (await fetch(first.connection.origin + "/pkm/view/chat", { headers: { Cookie: cookie } })).text();
  assert.match(html, /pkm-chat-loading/);
  const view = /name="pkm-browser-client" content="([^"]+)"/.exec(html)[1];
  const csrf = /name="pkm-browser-csrf" content="([^"]+)"/.exec(html)[1];
  const headers = { Cookie: cookie, Origin: first.connection.origin, "X-PKM-CSRF": csrf, "Content-Type": "application/json" };
  const configure = message => fetch(`${first.connection.origin}/pkm/client/${view}/message`, {
    method: "POST", headers, body: JSON.stringify(message),
  });
  const secretStorage = new Map([["personalKnowledge.aiApiKey", "SYNTHETIC_PRODUCTION_SECRET"]]);
  const credentialClient = child;
  credentialClient.on("message", message => {
    if (message.type !== "account-credential" || message.bridgeId !== bridgeId) return;
    assert.equal(message.operation, "store");
    secretStorage.set(message.key, message.value);
    void rpc(credentialClient, "credential-result", { bridgeId, requestId: message.id, ok: true });
  });
  const eventsAbort = new AbortController();
  const eventsResponse = await fetch(`${first.connection.origin}/pkm/client/${view}/events`, {
    headers: { Cookie: cookie }, signal: eventsAbort.signal,
  });
  const events = (async () => {
    let pending = "";
    for await (const chunk of eventsResponse.body) {
      pending += Buffer.from(chunk).toString("utf8");
      let end;
      while ((end = pending.indexOf("\n\n")) >= 0) {
        const event = pending.slice(0, end); pending = pending.slice(end + 2);
        const data = event.split("\n").find(line => line.startsWith("data: "));
        if (!data) continue;
        const dialog = JSON.parse(data.slice(6)).dialog;
        if (!dialog) continue;
        const value = dialog.kind === "message" ? null : dialog.kind === "pick" ? [1] : dialog.prompt === "API base URL"
          ? `http://127.0.0.1:${inference.address().port}/v1`
          : dialog.prompt === "Model ID or Azure deployment name" ? "fixture-model"
          : "SYNTHETIC_PRODUCTION_SECRET_UPDATED";
        assert.equal((await configure({ type: "__pkmHostDialog", id: dialog.id, value })).status, 202);
      }
    }
  })().catch(error => { if (!eventsAbort.signal.aborted) throw error; });
  assert.equal((await configure({ type: "settings" })).status, 202);
  await until(() => secretStorage.get("personalKnowledge.aiApiKey") === "SYNTHETIC_PRODUCTION_SECRET_UPDATED");
  await until(async () => !(await rpc(child, "status")).busy);
  assert.equal((await configure({ type: "permissionMode", value: "read-only" })).status, 202);
  await until(async () => (await rpc(child, "chat", { operation: "get", arguments: { chatId: created.chatId } })).permissionMode === "read-only");
  assert.equal((await configure({ type: "history", value: false })).status, 202);
  await until(async () => !(await rpc(child, "status")).busy);
  const acceptingPid = first.pid;
  await t.test("production account HTTP canonical append issues exact Unicode coverage without replacing handler or task settlement", { timeout: 90000 }, async () => {
    const textBase = path.resolve(__dirname, `.test-account-text-${randomUUID()}`);
    const textRoot = path.join(textBase, "root"), textDirectory = path.join(textBase, "application");
    for (const name of [textRoot, textDirectory]) fs.mkdirSync(name, { recursive: true, mode: 0o700 });
    const savedBackend = process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
    process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(textBase, "backend");
    const textSession = randomUUID(), textStat = fs.lstatSync(textRoot, { bigint: true });
    provisionManagedWriterSession(textRoot, textSession);
    writeAccountApplicationJson(path.join(textDirectory, "binding.json"), {
      schema: "pkm.account-application/v1", root: textRoot, rootIdentity: `${textStat.dev}:${textStat.ino}`,
      sessionId: textSession, workspacePaths: [textRoot], reviewedAt: new Date().toISOString(),
      payloadBuild: reviewAccountApplicationPayload(textDirectory, extensionPath).build,
    });
    writeAccountApplicationJson(path.join(textDirectory, "configuration.json"), JSON.parse(fs.readFileSync(path.join(directory, "configuration.json"))));
    const child = await connectAccountApplication(textDirectory, extensionPath);
    const first = await rpc(child, "status");
    assert.notEqual(first.pid, acceptingPid, "Synthetic uncertainty must be confined to its own fixture process.");
    await rpc(child, "credential-attach", { bridgeId: randomUUID(), initial: { "personalKnowledge.aiApiKey": "SYNTHETIC_TEXT_ONLY" } });
    const signedIn = await fetch(first.connection.origin + "/pkm/sign-in", { method: "POST",
      headers: { Origin: first.connection.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ token: first.connection.token }) });
    assert.equal(signedIn.status, 200);
    const cookie = signedIn.headers.get("set-cookie").split(";")[0];
    const { textHash } = require(path.join(dist, "runtime/presentation-text"));
    const textChat = await rpc(child, "chat", { operation: "create", arguments: { title: "Account canonical text" } });
    const page = await fetch(first.connection.origin + "/pkm/view/chat/receipts", { headers: { Cookie: cookie } });
    assert.equal(page.status, 200);
    const html = await page.text();
    const identity = JSON.parse(Buffer.from(/name="pkm-presentation-frame" content="([^"]+)"/.exec(html)[1], "base64"));
    const id = /name="pkm-browser-client" content="([^"]+)"/.exec(html)[1];
    const csrf = /name="pkm-browser-csrf" content="([^"]+)"/.exec(html)[1];
    const post = (operation, value) => fetch(`${first.connection.origin}/pkm/client/${id}/${operation}`, {
      method: "POST", headers: { Cookie: cookie, Origin: first.connection.origin, "X-PKM-CSRF": csrf,
        "Content-Type": "application/json" }, body: JSON.stringify(value) });
    const receipt = async value => {
      const response = await post("receipt", { ...identity, ...value });
      assert.equal(response.status, 200); return response.json();
    };
    const dispatch = async (sequence, message) => {
      const response = await post("message", { ...identity, sequence, message });
      assert.equal(response.status, 202);
    };
    const records = [], controls = [], eventAbort = new AbortController();
    const eventResponse = await fetch(`${first.connection.origin}/pkm/client/${id}/events`, {
      headers: { Cookie: cookie }, signal: eventAbort.signal });
    const events = (async () => {
      let pending = "";
      for await (const chunk of eventResponse.body) {
        pending += Buffer.from(chunk).toString("utf8");
        let end;
        while ((end = pending.indexOf("\n\n")) >= 0) {
          const block = pending.slice(0, end); pending = pending.slice(end + 2);
          const line = block.split("\n").find(value => value.startsWith("data: "));
          if (line) {
            const value = JSON.parse(line.slice(6));
            if (value.kind === "publication") records.push(value);
            if (value.kind === "host-control") controls.push(value);
          }
        }
      }
    })().catch(error => { if (!eventAbort.signal.aborted) throw error; });
    try {
      await receipt({ operation: "hello", replacementProtocol: "pkm.presentation.state-replacement/v1",
        textProtocol: "pkm.presentation.text-coverage/v1", terminalProtocol: "pkm.presentation.terminal-text/v1",
        hostDialogProtocol: "pkm.presentation.host-dialog/v1" });
      for (const [index, message] of [{ type: "ready" }, { type: "permissionMode", value: "read-only" },
        { type: "history", value: false }].entries()) {
        await dispatch(index + 1, message);
        await until(async () => (await receipt({ operation: "barrier" })).settledThrough === index + 1);
      }
      await dispatch(4, { type: "send", chatId: textChat.chatId, text: "Canonical public text coverage fixture." });
      await until(() => records.filter(value => value.textCursor).length === 2 && records.some(value => value.textCoverage));
      const heldStatus = await receipt({ operation: "barrier" });
      assert.equal(heldStatus.admitted, 4); assert.equal(heldStatus.settledThrough, 3);
      assert.equal(heldStatus.ready, false);
      const deltas = records.filter(value => value.textCursor), snapshot = records.findLast(value => value.textCoverage);
      assert.equal(snapshot.textCoverage[0].hash, textHash("Account text 🙂"));
      assert.equal(snapshot.textCoverage[0].end, "Account text 🙂".length);
      assert.equal(snapshot.textCoverage[0].identity.chat, textChat.chatId);
      assert.equal(snapshot.message.chat.messages.find(value => value.id === snapshot.textCoverage[0].identity.message).content, "Account text 🙂");
      assert(deltas.every(value => snapshot.replacement.text.some(item => item.sequence === value.sequence)));
      assert.equal((await rpc(child, "status")).pid, first.pid);
      releaseText();
      await until(async () => (await receipt({ operation: "barrier" })).settledThrough === 4);
      await until(async () => !(await rpc(child, "status")).busy);
      const terminal = records.findLast(value => value.textCoverage?.[0]?.checkpoint);
      assert(terminal, "The actual successful canonical handler must issue fresh terminal coverage.");
      assert.equal(terminal.textCoverage[0].checkpoint.settlement, "http-stop-and-canonical-handler/v1");
      assert.equal(terminal.textCoverage[0].hash, textHash("Account text 🙂"));
      assert(deltas.every(value => terminal.replacement.text.some(item => item.sequence === value.sequence)));
      // This production-owner fixture verifies issuance; actual rendering/application is tested by Chromium.
      for (const publication of records) {
        assert(["state", "delta"].includes(publication.message.type), "Host controls cannot be implicitly covered.");
        await receipt({ operation: "applied", sequence: publication.sequence, hash: publication.hash });
      }
      const final = await receipt({ operation: "barrier" });
      assert.equal(final.settledThrough, 4);
      await until(() => controls.length > 0);
      const control = controls[0];
      assert.equal(control.message.protocol, "pkm.presentation.host-dialog/v1");
      const reply = await receipt({ operation: "host-dialog-reply", sequence: control.sequence,
        hash: control.hash, requestId: control.message.requestId, value: null });
      assert.equal(reply.kind, "host-dialog-reply-handler-settled-not-task-completed");
      const dialogStatus = await receipt({ operation: "barrier" });
      assert.equal(dialogStatus.dialogReplies[0].settled, true);
      assert.equal(dialogStatus.dialogReplies[0].applied, false, "This actor fixture does not fabricate actual UI dismissal/application; Chromium proves that separately.");
      assert.equal(final.ready, false, "Text coverage cannot erase a host control or prove task completion.");
    } finally {
      releaseText();
      eventAbort.abort(); await events;
      await post("close", {});
      try {
        await until(async () => !(await rpc(child, "status")).busy);
        await assert.rejects(rpc(child, "close"), /active or uncertain work|host is closing/);
        // Only this isolated synthetic fixture process is stopped, after its model handler has settled.
        process.kill(first.pid, "SIGTERM");
        await until(async () => (await account.inspectAccountBackend())?.roots.every(item => item.state === "stopped"));
        await account.inspectAccountBackend(true);
        await until(() => !fs.existsSync(path.join(textBase, "backend/endpoint.json")));
        fs.rmSync(textBase, { recursive: true, force: true });
      } finally {
        child.disconnect(); child.unref();
        if (savedBackend === undefined) delete process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
        else process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = savedBackend;
      }
    }
  });
  assert.equal((await configure({ type: "send", chatId: created.chatId,
    text: "Describe the prior table solution." })).status, 202);
  await until(() => requests.length === 1);
  assert.equal(requests[0].authorization, "Bearer SYNTHETIC_PRODUCTION_SECRET_UPDATED");
  assert.match(JSON.stringify(requests[0].input.messages), /PRODUCTION_PRIOR_SOLUTION/);
  await assert.rejects(rpc(child, "close"), /active or uncertain work/);
  child.disconnect(); child.unref();
  assert.equal((await fetch(first.connection.origin + "/pkm/", { redirect: "manual" })).status, 200);
  assert.equal((await fetch(first.connection.origin + "/pkm/chat", { redirect: "manual" })).status, 303);
  await connect();
  assert.equal((await rpc(child, "status")).pid, first.pid);
  await until(async () => !(await rpc(child, "status")).credentialBridgeAttached);
  const successorBridge = randomUUID();
  await rpc(child, "credential-attach", { bridgeId: successorBridge, initial: {} });
  await rpc(child, "credential-detach", { bridgeId: successorBridge });
  release();
  await until(async () => (await rpc(child, "chat", { operation: "get", arguments: { chatId: created.chatId } })).reply?.status === "complete");
  await until(async () => !(await rpc(child, "status")).busy);
  const { PluginLifecycleJournal } = require(path.join(dist, "runtime/plugin-lifecycle"));
  await until(() => !new PluginLifecycleJournal(directory).hasUncertainty());
  await fetch(`${first.connection.origin}/pkm/client/${view}/close`, { method: "POST", headers });
  eventsAbort.abort(); await events;
  const lifecycleReceipts = path.join(directory, "lifecycle-receipts");
  assert.deepEqual(fs.existsSync(lifecycleReceipts) ? fs.readdirSync(lifecycleReceipts).map(name => {
    const { kind, outcome } = JSON.parse(fs.readFileSync(path.join(lifecycleReceipts, name), "utf8"));
    return { kind, outcome };
  }) : [], [], "The original account must not carry unresolved business-generation receipts into restart.");
  await assert.doesNotReject(rpc(child, "close"), "Known idle original account must acknowledge its close.");
  await until(async () => (await account.inspectAccountBackend()).roots.every(item => item.state === "stopped"));
  let restarted;
  await assert.doesNotReject(async () => { await connect(); restarted = await rpc(child, "status"); },
    "Known settled UI custody must allow an actual fresh account owner to restart.");
  assert.notEqual(restarted.pid, first.pid);
  assert.equal(restarted.connection.origin + "/pkm/chat", first.connection.origin + "/pkm/chat");
  assert.notEqual(restarted.connection.token, first.connection.token);
  assert.equal((await fetch(restarted.connection.origin + "/pkm/chat", { redirect: "manual", headers: { Cookie: cookie } })).status, 303);
  assert.equal((await fetch(restarted.connection.origin + "/pkm/sign-in", { method: "POST",
    headers: { Origin: restarted.connection.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: first.connection.token }) })).status, 401);
  const persisted = await rpc(child, "chat", { operation: "get", arguments: { chatId: created.chatId } });
  assert.equal(persisted.reply.content, "PRODUCTION_NODE_OWNER_REPLY");
  assert.equal(requests.length, 1);
  const allFiles = directory => fs.readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => entry.isSymbolicLink() ? [] : entry.isDirectory() ? allFiles(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
  for (const filename of allFiles(base))
    assert(!fs.readFileSync(filename).includes(Buffer.from("SYNTHETIC_PRODUCTION_SECRET")), `No plaintext credentials in ${filename}`);
  assert.equal(fs.statSync(path.join(directory, "configuration.json")).mode & 0o077, 0);
  assert.deepEqual(errors, []);
});

test("retained account owner survives installation removal and cleanly restarts only its reviewed kernel", {
  timeout: 120000, skip: process.platform !== "linux",
}, async t => {
  const base = path.resolve(__dirname, `.test-account-retained-${randomUUID()}`);
  const source = path.join(base, "installation"), root = path.join(base, "root"), directory = path.join(base, "application");
  for (const name of [source, root, directory]) fs.mkdirSync(name, { recursive: true, mode: 0o700 });
  fs.cpSync(dist, path.join(source, "dist"), { recursive: true });
  for (const name of ["resources", "node_modules"])
    fs.symlinkSync(fs.realpathSync(path.join(extensionPath, name)), path.join(source, name), "dir");
  fs.copyFileSync(path.join(extensionPath, "package.json"), path.join(source, "package.json"));
  const marker = "dist/runtime/retention-probe.json";
  fs.writeFileSync(path.join(source, marker), '{"reviewed":true}');
  const keys = ["PKM_SERVICE_TEST_BACKEND_DIRECTORY", "PKM_SERVICE_TEST_EXTENSION_ROOT"];
  const old = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY = path.join(base, "backend");
  process.env.PKM_SERVICE_TEST_EXTENSION_ROOT = source;
  let child, cachedAccount;
  t.after(async () => {
    try {
      if (child?.connected) {
        await rpc(child, "close");
        child.disconnect(); child.unref();
      }
      if (cachedAccount) {
        await until(async () => (await cachedAccount.inspectAccountBackend())?.roots.every(item => item.state === "stopped"));
        await cachedAccount.inspectAccountBackend(true);
        await until(() => !fs.existsSync(path.join(base, "backend/endpoint.json")));
      }
    } finally {
      for (const key of keys) if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
  const sessionId = randomUUID(), stat = fs.lstatSync(root, { bigint: true });
  provisionManagedWriterSession(root, sessionId);
  const pin = require(path.join(source, "dist/runtime/account-application-payload")).reviewAccountApplicationPayload(directory, source);
  writeAccountApplicationJson(path.join(directory, "binding.json"), {
    schema: "pkm.account-application/v1", root, rootIdentity: `${stat.dev}:${stat.ino}`,
    sessionId, workspacePaths: [root], reviewedAt: new Date().toISOString(), payloadBuild: pin.build,
  });
  writeAccountApplicationJson(path.join(directory, "configuration.json"), {});
  const cachedClient = require(path.join(pin.sourceRoot, "dist/runtime/account-application-client"));
  cachedAccount = require(path.join(pin.sourceRoot, "dist/runtime/account-backend"));
  child = await cachedClient.connectAccountApplication(directory, source);
  const before = await rpc(child, "status");
  assert(fs.readFileSync(`/proc/${before.pid}/cmdline`, "utf8").split("\0")
    .includes(path.join(pin.sourceRoot, "dist/runtime/account-application-entry.js")));
  fs.rmSync(source, { recursive: true });
  assert.equal((await rpc(child, "status")).payloadError, undefined);
  await rpc(child, "knowledge", { operation: "note-upsert", arguments: {
    key: "retained-once", content: "SURVIVES_INSTALLATION_GC", expectedDigest: "absent",
  } });
  await rpc(child, "close");
  child.disconnect(); child.unref(); child = undefined;
  await until(async () => (await cachedAccount.inspectAccountBackend())?.roots.every(item => item.state === "stopped"));
  child = await cachedClient.connectAccountApplication(directory, source);
  const after = await rpc(child, "status");
  assert.notEqual(after.pid, before.pid);
  assert.equal(after.payloadBuild, pin.build);
  assert.equal((await rpc(child, "knowledge", { operation: "note-list", arguments: {} })).total, 1);
  await rpc(child, "close");
  child.disconnect(); child.unref(); child = undefined;
  await until(async () => (await cachedAccount.inspectAccountBackend())?.roots.every(item => item.state === "stopped"));
  fs.writeFileSync(path.join(pin.sourceRoot, marker), '{"reviewed":false}');
  await assert.rejects(cachedClient.connectAccountApplication(directory, source), /Retained account application bytes changed/);
  assert((await cachedAccount.inspectAccountBackend()).roots.every(item => item.state === "stopped"));
});

test("reviewed dependency assets and module loads reject changed bytes; new application files require a switch", () => {
  const base = path.resolve(__dirname, `.test-account-guard-${randomUUID()}`);
  const runtime = path.join(base, "dist/runtime"), dependencies = path.join(base, "node_modules/guard-leaf");
  fs.mkdirSync(runtime, { recursive: true, mode: 0o700 });
  fs.mkdirSync(dependencies, { recursive: true, mode: 0o700 });
  const directory = path.join(base, "application");
  fs.mkdirSync(directory, { mode: 0o700 });
  for (const name of ["account-application-payload.js", "service-private-state.js", "next-payload-verifier.js"])
    fs.copyFileSync(path.join(dist, "runtime", name), path.join(runtime, name));
  for (const name of ["a.json", "z.json", "\u00e4.json"]) fs.writeFileSync(path.join(runtime, name), "{}");
  const leaf = path.join(dependencies, "index.js"), asset = path.join(dependencies, "asset.js");
  fs.writeFileSync(leaf, "module.exports = 'reviewed';");
  fs.writeFileSync(asset, "reviewed asset");
  try {
    const script = `
      const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
      const base=process.argv[1],p=require(path.join(base,'dist/runtime/account-application-payload'));
      const pin=p.reviewAccountApplicationPayload(path.join(base,'application'),base);
      fs.rmSync(path.join(base,'dist'),{recursive:true,force:true});
      fs.rmSync(path.join(base,'node_modules'),{recursive:true,force:true});
      assert.equal(p.readAccountApplicationPayload(path.join(base,'application'),pin.build,base).sourceRoot,pin.sourceRoot);
      const guard=p.installAccountApplicationPayloadGuard(pin);
      assert.notEqual(pin.sourceRoot,base);
      guard.assertCurrent();
      const cold=require('node:child_process').execFileSync(process.execPath,['-e',\`
        const path=require('node:path'),assert=require('node:assert/strict');
        const source=process.argv[1],directory=process.argv[2],build=process.argv[3];
        const p=require(path.join(source,'dist/runtime/account-application-payload'));
        const pin=p.readAccountApplicationPayload(directory,build,source);
        const guard=p.installAccountApplicationPayloadGuard(pin);
        assert.equal(require(path.join(source,'node_modules/guard-leaf')),'reviewed');
        guard.assertCurrent();
        console.log('cold retained runtime');
      \`,pin.sourceRoot,path.join(base,'application'),pin.build],{
        encoding:'utf8',timeout:10000,env:{...process.env,LANG:'sv_SE.UTF-8',LC_ALL:'sv_SE.UTF-8'}});
      assert.match(cold,/cold retained runtime/);
      const leaf=path.join(pin.sourceRoot,'node_modules/guard-leaf/index.js'),asset=path.join(pin.sourceRoot,'node_modules/guard-leaf/asset.js');
      guard.assertResource(asset);fs.writeFileSync(asset,'changed asset');
      assert.throws(()=>guard.assertResource(asset),/UPGRADE_REQUIRED/);
      assert.throws(()=>p.readAccountApplicationPayload(path.join(base,'application'),pin.build,base),/Retained account application bytes changed/);
      fs.writeFileSync(leaf,"module.exports = 'not reviewed';");
      assert.throws(()=>require(leaf),/UPGRADE_REQUIRED/);
      fs.writeFileSync(path.join(pin.sourceRoot,'dist/new-shadow.js'),'not reviewed');
      assert.throws(()=>guard.assertCurrent(),/UPGRADE_REQUIRED/);
      console.log('guarded resources, modules and topology');
    `;
    assert.match(require("node:child_process").execFileSync(process.execPath, ["-e", script, base],
      { encoding: "utf8", timeout: 10000, env: { ...process.env, HOME: base } }), /guarded resources, modules and topology/);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
