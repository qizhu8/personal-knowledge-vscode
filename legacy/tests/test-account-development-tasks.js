"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const {fork} = require("node:child_process");
const {randomUUID,createHash} = require("node:crypto");
const {pathToFileURL} = require("node:url");
const extensionPath=process.env.PKM_TASK_TREE_TEST_EXTENSION_ROOT
  ?fs.realpathSync(process.env.PKM_TASK_TREE_TEST_EXTENSION_ROOT):path.resolve(__dirname,"..");
const dist=path.join(extensionPath,"dist");

if(process.argv[2] === "--development-owner"){
  const directory=process.argv[3];
  const state=require(path.join(dist,"runtime/account-application-state"));
  const binding=state.readAccountApplicationJson(path.join(directory,"binding.json"));
  const payloads=require(path.join(dist,"runtime/account-application-payload"));
  const guard=payloads.installAccountApplicationPayloadGuard(payloads.readAccountApplicationPayload(directory,binding.payloadBuild,extensionPath));
  const starting=require(path.join(dist,"runtime/account-application-host")).startAccountApplicationHost(directory,extensionPath,()=>{},guard)
    .then(host=>{
      host.attachCredentials(randomUUID(),{"personalKnowledge.aiApiKey":"synthetic-local-http-only"},randomUUID());
      return host;
    });
  process.on("message",async message=>{
    try{
      const host=await starting;
      let value;
      if(message.operation==="status")value=host.status();
      else if(message.operation==="project")value=host.developmentTasks.project("project-one");
      else if(message.operation==="send")value=await host.control("send",message.arguments);
      else if(message.operation==="execute"||message.operation==="execute-outcome"){
        const execution=host.developmentTasks.execute(message.arguments);
        process.send({diagnostic:"execution-admitted"});
        if(message.operation==="execute-outcome"){
          const [result,settled]=await Promise.all([
            execution.result.then(value=>({status:"fulfilled",value}),error=>({status:"rejected",reason:error.message})),
            execution.settled,
          ]);
          value={result,settled};
        }else{
          const result=await execution.result;
          process.send({diagnostic:"public-result-observed"});
          const settled=await execution.settled;
          value={result,settled};
        }
      }else if(message.operation==="review")value=host.developmentTasks.review(message.arguments);
      else if(message.operation==="tree-control")value=await require(path.join(dist,"runtime/account-development-task-control"))
        .controlAccountDevelopmentTask(host,message.arguments);
      else if(message.operation==="close")value=await host.close();
      else throw new Error("Unsupported private test command");
      process.send({id:message.id,value});
      if(message.operation==="close")process.disconnect();
    }catch(error){process.send({id:message.id,error:error.message,stack:error.stack})}
  });
  void starting.then(()=>process.send({ready:true}),error=>{
    process.send({startupError:error.message});process.disconnect();process.exitCode=1;
  });
}else{
  const store=require(path.join(dist,"knowledge/filestore"));
  const {createNoteDevelopmentTaskSource}=require(path.join(dist,"chat/note-development-task-source"));
  const {DevelopmentTaskStore}=require(path.join(dist,"chat/development-task-ledger"));
  const {ApiChatStore}=require(path.join(dist,"chat/api-chat-store"));
  const {provisionManagedWriterSession}=require(path.join(dist,"runtime/managed-writer-session"));
  const {writeAccountApplicationJson}=require(path.join(dist,"runtime/account-application-state"));
  const {reviewAccountApplicationPayload}=require(path.join(dist,"runtime/account-application-payload"));

  async function fixture(t, enabled = true, holdResponse = false, operatorHome = false, options = {}) {
    const fixtureDirectory=path.resolve(__dirname,`.account-development-tasks-${randomUUID()}`);
    fs.mkdirSync(fixtureDirectory,{mode:0o700});
    const base=fs.realpathSync(fixtureDirectory);
    const root=path.join(base,"root"),home=path.join(base,"operator-home");
    const directory=operatorHome?path.join(home,".pkm-platform/applications",createHash("sha256").update(root).digest("hex")):path.join(base,"owner");
    for(const entry of [root,directory])fs.mkdirSync(entry,{mode:0o700,recursive:true});
    let child,requests=0;
    let responseEntered,releaseResponse;
    const requestReceived=new Promise(resolve=>{responseEntered=resolve});
    const responseGate=new Promise(resolve=>{releaseResponse=resolve});
    const reports=[],bodies=[];
    const inference=http.createServer(async(request,response)=>{
      let raw="";
      for await(const chunk of request)raw+=chunk;
      const body=JSON.parse(raw);
      bodies.push(body);
      requests++;
      const selectedBoundary=options.holdRound===undefined||requests===options.holdRound;
      if(selectedBoundary)responseEntered();
      if(holdResponse&&selectedBoundary)await responseGate;
      if(options.respond){
        try{await options.respond(body,response,requests)}
        catch(error){
          reports.push(error.stack||String(error));
          if(!response.headersSent)response.writeHead(500);
          response.end("The owner checkpoint qualification responder failed.");
        }
        return;
      }
      response.writeHead(200,{"content-type":"text/event-stream"});
      response.end(`data: ${JSON.stringify({choices:[{index:0,delta:{content:"TASK_TREE_ACCOUNT_REPLY"},finish_reason:null}]})}\n\n`
        +`data: ${JSON.stringify({choices:[{index:0,delta:{},finish_reason:"stop"}]})}\n\ndata: [DONE]\n\n`);
    });
    t.after(async()=>{
      releaseResponse();
      if(child?.connected)child.disconnect();
      if(child?.exitCode===null&&child.signalCode===null){
        const exited=new Promise(resolve=>child.once("exit",resolve));child.kill("SIGTERM");await exited;
      }
      await new Promise(resolve=>inference.close(resolve));
      fs.rmSync(base,{recursive:true,force:true});
    });
    await new Promise(resolve=>inference.listen(0,"127.0.0.1",resolve));
    const sessionId=randomUUID(),stat=fs.lstatSync(root,{bigint:true});
    provisionManagedWriterSession(root,sessionId);
    store.setStorePath(root);
    store.noteUpsert({slug:"Plan",title:"Plan",type:"todo",tags:[],content:"Exact source definition"});
    store.noteWorkItemUpsert("Plan",store.noteWorkItemsRead("Plan").digest,{
      id:"execute",projectId:"project-one",title:"Account text qualification",goal:"Verify real owner-bound execution",
      scope:"Only a synthetic loopback HTTP response",acceptance:["Exact task-tree account response"],
      state:"Planning",evidence:[],...options.workItem,
    });
    const source=createNoteDevelopmentTaskSource({root,assertCurrent(){}});
    const ledger=new DevelopmentTaskStore({directory,root,assertCurrent(){},source});
    const definition=source.list("project-one")[0];
    let snapshot;
    if(enabled){
      ledger.enable("project-one",0);
      snapshot=ledger.register("project-one",definition.workItemId,1);
      snapshot=ledger.transition({projectId:"project-one",workItemId:definition.workItemId,
        expectedRevision:snapshot.revision,expectedVersion:snapshot.items[0].version,status:"todo"});
    }
    const chatStore=new ApiChatStore(path.join(root,".pkm/state"),
      createHash("sha256").update(pathToFileURL(root).href).digest("hex").slice(0,16));
    const chat=chatStore.create();
    chat.builtinTools=[];chat.vscodeTools=[];chat.includeHistory=false;chat.permissionMode="read-only";
    chat.toolSelection={disabledTools:[],disabledSources:["builtin"]};
    options.configureChat?.(chat);
    chatStore.save(chat,true,chat.title);
    const payload=reviewAccountApplicationPayload(directory,extensionPath);
    writeAccountApplicationJson(path.join(directory,"binding.json"),{
      schema:"pkm.account-application/v1",root,rootIdentity:`${stat.dev}:${stat.ino}`,sessionId,
      workspacePaths:[root],reviewedAt:new Date().toISOString(),payloadBuild:payload.build,
    });
    writeAccountApplicationJson(path.join(directory,"configuration.json"),{
      aiModel:"fixture-model",aiEndpoint:`http://127.0.0.1:${inference.address().port}/v1`,
      apiChatProvider:"openai-compatible",apiChatCapabilityProfile:"legacy",apiChatActivityCreditLimit:-1,
      apiChatModelProfiles:[{id:"fixture-model",model:"fixture-model",status:"active",contextWindow:128000,maxOutputTokens:4096}],
    });
    const launch=async()=>{
      child=fork(__filename,["--development-owner",directory],{stdio:["ignore","ignore","pipe","ipc"],
        ...(process.env.PKM_TASK_TREE_TEST_PROFILE_DIR?{execArgv:["--cpu-prof",`--cpu-prof-dir=${process.env.PKM_TASK_TREE_TEST_PROFILE_DIR}`]}:{}),
        ...(operatorHome?{env:{...process.env,HOME:home}}:{})});
      child.stderr.on("data",chunk=>reports.push(String(chunk)));
      child.on("message",message=>{if(message.diagnostic)reports.push(message.diagnostic)});
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error("Task-tree owner startup timeout: "+reports.join(""))),15000);
        child.once("exit",code=>{clearTimeout(timer);reject(new Error("Task-tree owner exited: "+code+" "+reports.join("")))});
        child.on("message",message=>{
          if(message.ready){clearTimeout(timer);resolve()}
          else if(message.startupError){clearTimeout(timer);reject(new Error(message.startupError))}
        });
      });
    };
    const rpc=(operation,args)=>new Promise((resolve,reject)=>{
      const id=randomUUID(),timer=setTimeout(()=>{child.off("message",receive);reject(new Error("Task-tree RPC timeout: "+operation+"; HTTP requests="+requests+"; "+reports.join("")))},options.rpcTimeoutMs||60000);
      const receive=message=>{
        if(message.id!==id)return;
        clearTimeout(timer);child.off("message",receive);
        message.error?reject(new Error(operation+": "+message.error+"\n"+message.stack)):resolve(message.value);
      };
      child.on("message",receive);child.send({id,operation,arguments:args});
    });
    const close=async()=>{
      await rpc("close");
      if(child.exitCode===null)await new Promise(resolve=>child.once("exit",resolve));
    };
    return {root,directory,home,source,ledger,definition,snapshot,chat,chatStore,launch,rpc,close,
      requestReceived,releaseResponse,bodies,reports,requests:()=>requests};
  }

  test("authenticated account tree controls stop and restore the original producer seal without replaying completed file tools",
    {timeout:240000},async t=>{
      const after="after original owner save\n",hash=createHash("sha256").update(after).digest("hex");
      const toolIds={read_file:"original-owner-read",replace_text:"original-owner-replace",save_file:"original-owner-save"};
      const respond=(response,delta,finishReason="stop")=>{
        response.writeHead(200,{"content-type":"text/event-stream"});
        response.end(`data: ${JSON.stringify({choices:[{index:0,delta,finish_reason:finishReason}]})}\n\ndata: [DONE]\n\n`);
      };
      const tool=(response,name,args)=>respond(response,{tool_calls:[{index:0,id:toolIds[name],type:"function",
        function:{name,arguments:JSON.stringify(args)}}]},"tool_calls");
      const f=await fixture(t,true,true,false,{
        holdRound:3,rpcTimeoutMs:120000,
        workItem:{title:"Owner stopped file-tool continuation",goal:"Save exact sample.txt bytes once and retain completed tool evidence across a stopped continuation",
          scope:"Read sample.txt, stage one exact before-to-after replacement, save its expected hash, then report the actual saved result.",
          acceptance:[`sample.txt SHA256 equals ${hash}`,"Original completed read, replacement and save calls are not replayed"]},
        configureChat(chat){
          chat.permissionMode="protective";
          chat.builtinTools=["read_file","replace_text","save_file"];
          chat.toolSelection={disabledTools:[],disabledSources:["vscode","mcp"]};
        },
        respond(body,response,round){
          if(round===1)return tool(response,"read_file",{path:"sample.txt"});
          if(round===2)return tool(response,"replace_text",{path:"sample.txt",oldText:"before",newText:"after original owner save"});
          if(round===3)return tool(response,"save_file",{path:"sample.txt",expectedHash:hash});
          assert.equal(round,4,"Restoration must continue the original completed-tool boundary, not start a fresh model/tool loop");
          const results=body.messages.filter(message=>message.role==="tool");
          assert.deepEqual(results.map(message=>message.tool_call_id),Object.values(toolIds));
          const saved=JSON.parse(results.at(-1).content);
          assert.equal(saved.saved,true);
          assert.equal(saved.afterHash,hash);
          respond(response,{content:"ORIGINAL_OWNER_SAVED_ONCE; independent evidence review is still required."});
        },
      });
      const filename=path.join(f.root,"sample.txt");
      fs.writeFileSync(filename,"before\n");
      const control=(operation,args)=>f.rpc("tree-control",{operation,arguments:{projectId:"project-one",...args}});
      await f.launch();
      const running=control("dispatch",{expectedRevision:f.snapshot.revision,workItemId:f.definition.workItemId,chatId:f.chat.id});
      void running.catch(()=>{});
      await f.requestReceived;
      assert.equal(f.requests(),3);
      assert.equal(fs.readFileSync(filename,"utf8"),"before\n","The held save tool has not executed yet");
      let tree=await control("project",{}),record=tree.nodes[0].execution;
      assert.equal(record.status,"working");
      assert.equal(record.attempts.length,1);
      const original=record.attempts[0].binding;
      const selectors={expectedRevision:tree.revision,workItemId:f.definition.workItemId,chatId:f.chat.id,attemptId:original.attemptId};
      await assert.rejects(control("requestCheckpoint",{...selectors,attemptId:randomUUID()}),/exact current root.*frame/i);
      const requested=await control("requestCheckpoint",selectors);
      assert.equal(requested.status,"requested","Acknowledgement is a stop request, never a sealed checkpoint or completion receipt");
      f.releaseResponse();
      const stopped=await running;
      const suspended=stopped.inputs.find(input=>input.task?.status==="suspended");
      assert(suspended,"The actual canonical Queue must retain its suspended input after producer/Harness settlement");
      assert.equal(suspended.task.attemptId,original.attemptId);
      assert.equal(suspended.task.checkpoint.attemptId,original.attemptId);
      assert.equal(fs.readFileSync(filename,"utf8"),after,"The actual save completed before suspension became restorable");
      assert.equal(f.requests(),3,"Stopping must not begin a new inference round");
      tree=await control("project",{});
      record=tree.nodes[0].execution;
      assert.equal(record.status,"need-input");
      assert.equal(record.attempts[0].outcome,"cancelled");
      assert(record.attempts[0].evidence.some(value=>value.startsWith("stopped-producer:")));
      assert.equal(record.review,undefined);
      await assert.rejects(control("review",{workItemId:f.definition.workItemId,expectedRevision:tree.revision,
        expectedVersion:record.version,decision:"accept",evidence:["Not acceptance: an unresolved stopped goal"]}),/complete|completed|accept|review/i);
      const restoreSelectors={...selectors,expectedRevision:tree.revision};
      await assert.rejects(control("restore",{...restoreSelectors,seal:suspended.task.checkpoint}),/JSON was treated/i);
      await assert.rejects(control("restore",{...restoreSelectors,attemptId:randomUUID()}),/exact current root.*frame/i);
      assert.equal(f.requests(),3);
      const restored=await control("restore",restoreSelectors);
      assert.equal(restored.inputs.length,0);
      tree=await control("project",{});
      record=tree.nodes[0].execution;
      assert.equal(record.status,"need-input","A restored completed response must still await independent evidence review");
      assert.equal(record.review,undefined);
      assert.equal(record.attempts.length,2);
      const continued=record.attempts[1];
      assert.notEqual(continued.binding.attemptId,original.attemptId);
      assert.equal(continued.previousAttemptId,original.attemptId);
      assert.equal(continued.binding.workItemId,original.workItemId);
      assert.equal(continued.binding.chatId,original.chatId);
      assert.equal(continued.binding.inputDigest,original.inputDigest);
      assert.equal(continued.outcome,"complete",f.reports.join(""));
      assert.equal(f.requests(),4);
      const chat=f.chatStore.load(f.chat.id,false),calls=chat.messages.flatMap(message=>message.toolCalls||[]);
      assert.equal(chat.messages.filter(message=>message.role==="user").length,1,"Linked restore must retain the original input, not append a fresh user assignment");
      assert.deepEqual(calls.map(call=>call.name),["read_file","replace_text","save_file"]);
      assert(calls.every(call=>call.status==="complete"));
      assert.equal(chat.messages.at(-1).content,"ORIGINAL_OWNER_SAVED_ONCE; independent evidence review is still required.");
      assert.equal(fs.readFileSync(filename,"utf8"),after);
      await control("review",{workItemId:f.definition.workItemId,expectedRevision:tree.revision,
        expectedVersion:record.version,decision:"accept",evidence:[`independent:actual-saved-file-sha256:${hash}`]});
      const accepted=(await control("project",{})).nodes[0].execution;
      assert.equal(accepted.status,"done");
      assert.equal(accepted.review.attemptId,continued.binding.attemptId);
      await f.close();
      await f.launch();
      const persisted=(await control("project",{})).nodes[0].execution;
      assert.equal(persisted.status,"done");
      assert.equal(persisted.attempts.length,2);
      assert.equal(persisted.attempts[1].previousAttemptId,original.attemptId);
      assert.equal(f.requests(),4,"Clean restart and independent review must not replay any completed model or tool work");
      await f.close();
    });

  test("real account Host honors persisted task-tree opt-in and binds genuine HTTP execution to Note evidence review",{timeout:90000},async t=>{
    const {snapshot,definition,chat,launch,rpc,close,requests}=await fixture(t);
    await launch();
    assert.deepEqual((await rpc("status")).taskTree,{enabled:true,publicActivation:false});
    await assert.rejects(rpc("send",{chatId:chat.id,prompt:"Unbound attempt"}),/Development task|development task|Work Item|work.item/i);
    assert.equal(requests(),0);
    const execution=await rpc("execute",{
      projectId:"project-one",workItemId:definition.workItemId,expectedRevision:snapshot.revision,
      expectedVersion:snapshot.items[0].version,chatId:chat.id,agentId:"manager-fixture",text:"Return TASK_TREE_ACCOUNT_REPLY",
    });
    assert.equal(execution.result.reply.content,"TASK_TREE_ACCOUNT_REPLY");
    assert.equal(execution.settled.outcome,"complete");
    assert.equal(requests(),1);
    let tree=await rpc("project");
    assert.equal(tree.nodes[0].execution.status,"need-input","A completed model reply is pending review, never automatic acceptance");
    assert.equal(tree.nodes[0].execution.attempts.length,1);
    await rpc("review",{
      projectId:"project-one",workItemId:definition.workItemId,expectedRevision:tree.revision,
      expectedVersion:tree.nodes[0].execution.version,decision:"accept",evidence:["fixture:exact-response-reviewed"],
    });
    tree=await rpc("project");
    assert.equal(tree.nodes[0].execution.status,"done");
    assert.equal(tree.nodes[0].execution.review.scope,"attempt");
    await close();
    await launch();
    assert.equal((await rpc("status")).taskTree.enabled,true,"Restart must retain enforcement, not silently revert to ordinary Chat");
    tree=await rpc("project");
    assert.equal(tree.nodes[0].execution.status,"done");
    await assert.rejects(rpc("send",{chatId:chat.id,prompt:"Replay with copied JSON metadata",
      ...tree.nodes[0].execution.attempts[0].binding}),/Development task|development task|Work Item|work.item/i);
    await close();
    assert.equal(requests(),1,"Review and close must not replay inference");
  });

  test("disabled account refuses replaced registry, corrupt state and mid-session activation before writer admission",{timeout:45000},async t=>{
    const {directory,ledger,chat,launch,rpc,close,requests}=await fixture(t,false);
    await launch();
    assert.deepEqual((await rpc("status")).taskTree,{enabled:false,publicActivation:false});
    const filename=path.join(directory,"development-task-ledger/state.json");
    const registry=path.dirname(filename),preserved=path.join(directory,"preserved-development-task-ledger");
    fs.renameSync(registry,preserved);
    fs.mkdirSync(registry,{mode:0o700});
    await assert.rejects(rpc("send",{chatId:chat.id,prompt:"Must not execute through substituted empty registry"}),/registry identity changed/i);
    assert.match((await rpc("status")).taskTree.error,/registry identity changed/i);
    fs.rmdirSync(registry);
    fs.renameSync(preserved,registry);
    fs.writeFileSync(filename,"{broken",{mode:0o600});
    await assert.rejects(rpc("send",{chatId:chat.id,prompt:"Must not execute through corrupt registry"}),/JSON|Unexpected|parse/i);
    assert.match((await rpc("status")).taskTree.error,/JSON|Unexpected|parse/i);
    assert.equal(requests(),0);
    fs.unlinkSync(filename);
    ledger.enable("project-one",0);
    await assert.rejects(rpc("send",{chatId:chat.id,prompt:"Must not bypass newly enabled mode"}),/mode changed.*restart/i);
    assert.match((await rpc("status")).taskTree.error,/mode changed.*restart/i);
    assert.equal(requests(),0);
    await close();
    await launch();
    assert.equal((await rpc("status")).taskTree.enabled,true);
    await assert.rejects(rpc("send",{chatId:chat.id,prompt:"Restart must retain enforcement"}),/private development task/i);
    await close();
    assert.equal(requests(),0);
  });

  test("unresolved durable attempt stays quarantined across account restart without automatic retry",{timeout:45000},async t=>{
    const {ledger,snapshot,definition,chat,launch,rpc,close,requests}=await fixture(t);
    const command={projectId:"project-one",workItemId:definition.workItemId,expectedRevision:snapshot.revision,
      expectedVersion:snapshot.items[0].version,chatId:chat.id,agentId:"manager-fixture"};
    const binding=ledger.claim({...command,inputDigest:"a".repeat(64)});
    ledger.settle(binding,{outcome:"unknown",evidence:[],reason:"Fixture lost actual execution receipt"});
    for(let restart=0;restart<2;restart++){
      await launch();
      const tree=await rpc("project"),record=tree.nodes[0].execution;
      assert.equal(record.attempts.length,1);
      assert.equal(record.attempts[0].outcome,"unknown");
      await assert.rejects(rpc("execute",{...command,expectedRevision:tree.revision,expectedVersion:record.version,
        text:"Never automatically repeat uncertain work"}),/claim not ready/);
      assert.deepEqual((await rpc("project")).nodes[0].execution,record,"Refused retry must not overwrite the uncertain attempt");
      assert.equal(requests(),0);
      await close();
    }
  });

  test("definition drift during genuine HTTP work cannot publish completion or acceptance",{timeout:90000},async t=>{
    const f=await fixture(t,true,true);
    await f.launch();
    const command={projectId:"project-one",workItemId:f.definition.workItemId,expectedRevision:f.snapshot.revision,
      expectedVersion:f.snapshot.items[0].version,chatId:f.chat.id,agentId:"manager-fixture",text:"Held specification-drift qualification"};
    const pending=f.rpc("execute-outcome",command);
    void pending.catch(()=>{});
    await f.requestReceived;
    const read=store.noteWorkItemsRead("Plan");
    store.noteWorkItemUpsert("Plan",read.digest,{...read.items[0],goal:"Changed after inference admission"});
    f.releaseResponse();
    const outcome=await pending;
    assert.equal(outcome.settled.outcome,"unknown");
    const record=f.ledger.snapshot("project-one").items[0];
    assert.equal(record.attempts.length,1);
    assert.equal(record.attempts[0].outcome,undefined,"Rejected late publication must retain its unresolved reservation");
    assert.equal(record.review,undefined);
    assert.notEqual(record.status,"done");
    assert.equal(f.requests(),1);
    await assert.rejects(f.rpc("execute",command),/current|changed|stale|specification|claim not ready/i);
    assert.equal(f.requests(),1,"No automatic replay is allowed after losing specification authority");
  });

  test("approved development mind map renders real account-owned hierarchy, filters and evidence in Chromium",{timeout:120000},async t=>{
    const {chromium}=require("playwright");
    const {ProjectStore}=require(path.join(dist,"workflows/project-store"));
    const f=await fixture(t);
    const projectId=new ProjectStore(path.join(f.root,".pkm/state")).list().projects[0].projectId;
    store.noteUpsert({slug:"DevelopmentMap",title:"DevelopmentMap",type:"todo",tags:[],content:"Authoritative browser test definitions"});
    const item=(id,fields={})=>({id,projectId,developmentKind:"task",title:`Map ${id}`,goal:`Exact goal for ${id}`,
      scope:"Only a synthetic browser qualification",acceptance:[`Exact evidence for ${id}`],state:"Planning",evidence:[],...fields});
    const titles={failed:'Map <img src=x onerror="globalThis.taskTreeInjected=true"> failed'};
    for(const entry of [item("direction",{developmentKind:"direction"}),item("feature",{parentId:"direction",developmentKind:"feature"}),
      item("idea",{parentId:"feature",developmentKind:"idea"}),...["planning","todo","working","blocked","need-input","failed","ignored","done"]
      .map(id=>item(id,{parentId:id==="done"?"idea":"direction",...(titles[id]?{title:titles[id]}:{})})),
      item("unregistered",{parentId:"direction"})])
      store.noteWorkItemUpsert("DevelopmentMap",store.noteWorkItemsRead("DevelopmentMap").digest,entry);
    f.ledger.enable(projectId,0);
    const definitions=f.source.list(projectId);
    for(const name of ["direction","feature","idea","planning","todo","working","blocked","need-input","failed","ignored","done"]){
      const definition=definitions.find(value=>value.title===(titles[name] || `Map ${name}`));
      let snapshot=f.ledger.snapshot(projectId);
      snapshot=f.ledger.register(projectId,definition.workItemId,snapshot.revision);
      const version=()=>({projectId,workItemId:definition.workItemId,expectedRevision:snapshot.revision,
        expectedVersion:snapshot.items.find(value=>value.workItemId===definition.workItemId).version});
      if(["todo","working","failed","done"].includes(name))snapshot=f.ledger.transition({...version(),status:"todo"});
      else if(["blocked","need-input","ignored"].includes(name))snapshot=f.ledger.transition({...version(),status:name,reason:`Fixture ${name}`});
      if(["working","failed","done"].includes(name)){
        const binding=f.ledger.claim({...version(),chatId:`fixture-${name}`,agentId:"browser-fixture",inputDigest:"b".repeat(64)});
        if(name!=="working"){
          snapshot=f.ledger.settle(binding,{outcome:name==="done"?"complete":"failed",evidence:[`fixture:${name}-evidence`],
            ...(name==="failed"?{reason:"Fixture tool failure"}:{})});
          if(name==="done")f.ledger.review({...version(),decision:"accept",evidence:["fixture:independent-review"]});
        }
      }
    }
    await f.launch();
    const connection=(await f.rpc("status")).connection;
    const browser=await chromium.launch({headless:true});
    t.after(()=>browser.close());
    const page=await browser.newPage({viewport:{width:1440,height:1000}});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    const signedIn=await page.request.post(connection.origin+"/pkm/sign-in",{headers:{Origin:connection.origin},
      data:{token:connection.token}});
    assert.equal(signedIn.status(),200);
    await page.goto(connection.origin+"/pkm/panel");
    const frame=page.frameLocator("#pkm-view-panel iframe");
    await frame.locator('.workspace-button[data-workspace="projects"]').click();
    await frame.getByRole("button",{name:"Development map",exact:true}).click();
    const region=frame.locator("[data-development-project]");
    await region.locator(".development-tree-accessible").waitFor();
    await frame.locator('[data-development-status]').getByText(/12 visible/).waitFor();
    assert.equal(await frame.locator(".development-tree-accessible option").count(),13);
    for(const [view,expected] of [["active-todo",5],["failed",2],["planning",5],["all",12]]){
      await region.locator(`[data-development-view="${view}"]`).click();
      await frame.locator("[data-development-status]").getByText(new RegExp(`${expected} visible`)).waitFor();
      assert.equal(await region.locator(".development-tree-accessible option").count(),expected+1);
    }
    const accepted=definitions.find(value=>value.title==="Map done");
    const rootDefinition=definitions.find(value=>value.title==="Map direction");
    const unregistered=definitions.find(value=>value.title==="Map unregistered");
    const rendered=await region.locator(".development-tree-canvas").evaluate((_element,ids)=>({
      rootX:developmentTreeGraph.getElementById(ids.root).position("x"),
      acceptedX:developmentTreeGraph.getElementById(ids.accepted).position("x"),
      unregisteredBorder:developmentTreeGraph.getElementById(ids.unregistered).style("border-color"),
      unregisteredLabel:developmentTreeGraph.getElementById(ids.unregistered).data("label"),
    }),{root:rootDefinition.workItemId,accepted:accepted.workItemId,unregistered:unregistered.workItemId});
    assert.equal(rendered.acceptedX-rendered.rootX,870,"The real renderer must preserve all four hierarchy levels");
    assert.equal(rendered.unregisteredBorder,"rgb(132,145,134)");
    assert.match(rendered.unregisteredLabel,/unregistered/);
    await region.getByLabel("Select Work Item",{exact:true}).selectOption(unregistered.workItemId);
    await region.locator(".development-tree-detail").getByText("Unregistered definition · no execution state",{exact:true}).waitFor();
    await region.getByLabel("Select Work Item",{exact:true}).selectOption(accepted.workItemId);
    const detail=region.locator(".development-tree-detail");
    await detail.getByText("fixture:independent-review",{exact:true}).waitFor();
    assert.match(await detail.textContent(),/Recorded status: done/);
    await region.getByLabel("Search Work Items").fill("Map <img");
    await frame.locator("[data-development-status]").getByText(/2 visible/).waitFor();
    const failed=definitions.find(value=>value.title===titles.failed);
    await region.getByLabel("Select Work Item",{exact:true}).selectOption(failed.workItemId);
    assert.equal(await detail.locator("img").count(),0);
    await detail.locator("summary").click();
    await detail.getByText("fixture:failed-evidence",{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>globalThis.taskTreeInjected),undefined);
    await region.getByLabel("Search Work Items").fill("");
    await frame.locator("[data-development-status]").getByText(/12 visible/).waitFor();
    const snapshot=store.noteWorkItemsRead("DevelopmentMap"),todo=snapshot.items.find(value=>value.id==="todo");
    store.noteWorkItemUpsert("DevelopmentMap",snapshot.digest,{...todo,goal:"Updated authoritative source visible after refresh"});
    await region.getByRole("button",{name:"Refresh",exact:true}).click();
    await frame.locator("[data-development-status]").getByText(/1 changed/).waitFor();
    const todoDefinition=definitions.find(value=>value.title==="Map todo");
    await region.getByLabel("Select Work Item",{exact:true}).selectOption(todoDefinition.workItemId);
    await detail.getByText("Updated authoritative source visible after refresh",{exact:true}).waitFor();
    assert.deepEqual(errors,[]);
    assert.equal(f.requests(),0,"Read-only tree navigation must not dispatch any model work");
    await browser.close();
    await f.close();
  });

  test("operator CLI enables only after explicit drained review and owner control cannot grant arbitrary execution",{timeout:90000},async t=>{
    const f=await fixture(t,false,false,true);
    const {execFile}=require("node:child_process");
    const {promisify}=require("node:util");
    const {ProjectStore}=require(path.join(dist,"workflows/project-store"));
    const projectId=new ProjectStore(path.join(f.root,".pkm/state")).list().projects[0].projectId;
    store.noteUpsert({slug:"OperatorTask",title:"OperatorTask",type:"todo",tags:[],content:"Operator activation qualification"});
    store.noteWorkItemUpsert("OperatorTask",store.noteWorkItemsRead("OperatorTask").digest,{
      id:"operator",projectId,developmentKind:"task",title:"Operator task",goal:"Verify reviewed activation",
      scope:"Only a synthetic test Root",acceptance:["Exact owner control results"],state:"Planning",evidence:[],
    });
    const cli=(...args)=>promisify(execFile)(process.execPath,[path.join(dist,"runtime/account-application-cli.js"),
      "development-tree-enable","--root",f.root,...args],{env:{...process.env,HOME:f.home},timeout:30000});
    await assert.rejects(cli("--project",projectId,"--revision","0"),/review-development-tree/);
    await assert.rejects(cli("--project","absent-project","--revision","0","--review-development-tree"),/existing project/);
    assert.equal(f.ledger.hasEnabledProjects(),false);
    const enabled=JSON.parse((await cli("--project",projectId,"--revision","0","--review-development-tree")).stdout);
    assert.equal(enabled.enabled,true);
    assert.equal(enabled.started,false);
    assert.equal(f.ledger.snapshot(projectId).revision,1);
    await assert.rejects(cli("--project",projectId,"--revision","0","--review-development-tree"),/revision conflict/);
    await f.launch();
    const control=(operation,args)=>f.rpc("tree-control",{operation,arguments:{projectId,...args}});
    const projected=await control("project",{view:"all"});
    assert.equal(projected.enabled,true);
    const definition=f.source.list(projectId)[0];
    let snapshot=await control("register",{workItemId:definition.workItemId,expectedRevision:1});
    const version=()=>({workItemId:definition.workItemId,expectedRevision:snapshot.revision,expectedVersion:snapshot.items[0].version});
    await assert.rejects(control("transition",{...version(),status:"working"}),/cannot be assigned/);
    await assert.rejects(control("execute",{...version(),chatId:f.chat.id,agentId:"forged-json",inputDigest:"a".repeat(64)}),/JSON cannot grant/);
    snapshot=await control("transition",{...version(),status:"todo"});
    assert.equal(snapshot.items[0].status,"todo");
    assert.equal((await f.rpc("status")).admission.state,"accepting","Rejected management selectors must not poison the writer");
    await assert.rejects(cli("--project",projectId,"--revision",String(snapshot.revision),"--review-development-tree"),/drained|stopped/);
    assert.equal(f.requests(),0);
    await f.close();
    await f.launch();
    assert.equal((await control("project",{})).nodes[0].execution.status,"todo");
    const ready=await control("ready",{});
    assert.deepEqual(ready.ready.map(value=>value.workItemId),[definition.workItemId]);
    await assert.rejects(control("dispatch",{expectedRevision:ready.snapshot.revision,binding:{attemptId:"forged"}}),/JSON was treated/);
    await control("dispatch",{expectedRevision:ready.snapshot.revision});
    let completed;
    for(const deadline=Date.now()+60000;Date.now()<deadline;){
      completed=await control("project",{});
      if(completed.nodes[0].execution.status==="need-input")break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(completed.nodes[0].execution.status,"need-input");
    assert.equal(f.requests(),1,"The authenticated Manager route must reach exactly one genuine model request");
    await control("review",{workItemId:definition.workItemId,expectedRevision:completed.revision,
      expectedVersion:completed.nodes[0].execution.version,decision:"accept",evidence:["operator:exact-http-result-independently-reviewed"]});
    assert.equal((await control("project",{})).nodes[0].execution.status,"done");
    await f.close();
  });

  test("enabled account latency is measured with 128 real definitions and genuine HTTP settlement",{timeout:120000},async t=>{
    const f=await fixture(t);
    const {ProjectStore}=require(path.join(dist,"workflows/project-store"));
    const projectId=new ProjectStore(path.join(f.root,".pkm/state")).list().projects[0].projectId;
    store.noteUpsert({slug:"ScaleQualification",title:"ScaleQualification",type:"todo",tags:[],content:"Representative source census"});
    for(let index=0;index<128;index++)store.noteWorkItemUpsert("ScaleQualification",store.noteWorkItemsRead("ScaleQualification").digest,{
      id:`scale-${index}`,projectId,developmentKind:"task",title:`Scale task ${index}`,goal:`Verify exact objective ${index}`,
      scope:"Only a synthetic account",acceptance:[`Exact output ${index}`],state:"Planning",evidence:[],
    });
    f.ledger.enable(projectId,0);
    const timings={},measure=async(name,work)=>{
      const start=performance.now(),value=await work();
      timings[name]=Math.round(performance.now()-start);return value;
    };
    await measure("startupMs",()=>f.launch());
    for(let index=0;index<3;index++){
      const projection=await measure(`projection${index+1}Ms`,()=>f.rpc("tree-control",{operation:"project",arguments:{projectId,view:"all"}}));
      assert.equal(projection.nodes.length,128);
      assert(projection.nodes.every(node=>node.source==="unregistered"&&node.execution===undefined));
    }
    const execution=await measure("freshHttpActualSettlementMs",()=>f.rpc("execute",{
      projectId:"project-one",workItemId:f.definition.workItemId,expectedRevision:f.snapshot.revision,
      expectedVersion:f.snapshot.items[0].version,chatId:f.chat.id,agentId:"manager",text:"exact account task",
    }));
    assert.equal(execution.settled.outcome,"complete");
    assert.equal(f.requests(),1);
    await measure("cleanStopMs",()=>f.close());
    await measure("cleanRestartMs",()=>f.launch());
    assert.equal((await f.rpc("project")).nodes[0].execution.status,"need-input");
    assert.equal(f.requests(),1,"Performance qualification must not mask replay on reload");
    await f.close();
    t.diagnostic(JSON.stringify({definitions:128,...timings}));
  });
}
