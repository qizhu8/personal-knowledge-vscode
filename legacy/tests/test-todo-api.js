const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {spawn}=require("node:child_process");
const store=require("../dist/knowledge/filestore");
const {callTodoApi}=require("../dist/knowledge/todo-api");
const {todoApiDefinitions,todoReadApiNames}=require("../dist/knowledge/todo-api-contract");
const {createNoteTodoTools}=require("../dist/chat/note-todo-tools");
const {planReadTools,gatePlanTools}=require("../dist/chat/chat-plan");
const {ApiChatStore}=require("../dist/chat/api-chat-store");
const actor="external:claude:one",other="external:copilot:two",user={id:"user:local",role:"user"};
const item=(id,extra={})=>({id,title:id,goal:"Solve a user problem",scope:"API contract",acceptance:["Verified result"],...extra});
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"pkm-todo-api-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  store.setStorePath(root);
  store.todoBoardCreate("Team/Board","Board","Team");
  const digest=()=>store.noteWorkItemsRead("Team/Board").digest;
  const read=(name,args={},who=actor)=>callTodoApi(name,{board_slug:"Team/Board",...args},who);
  const write=(name,args,who=actor)=>read(name,{expected_digest:digest(),...args},who);
  return {root,read,write,digest};
}

test("categorized Todo CRUD preserves kinds, structure, audit and pagination",t=>{
  const {read,write,digest}=fixture(t);
  store.noteUpsert({slug:"Legacy",title:"Legacy",content:"# Not a Board",tags:[],type:"general"});
  const discovery=callTodoApi("list_boards",{limit:1},actor);
  assert.equal(discovery.items[0].slug,"Team/Board");
  assert.equal(discovery.total,1);
  assert.equal(discovery.next_offset,null);
  write("add_userstory",{item:item("story")});
  write("add_userstory",{item:item("other-story")});
  write("add_workitem",{item:item("task",{parentId:"story",plannedStart:"2026-11-01",plannedEnd:"2026-11-07"})});
  write("add_workitem",{item:item("dependent",{dependsOn:["task"]})});
  const old=digest();
  write("update_workitem",{id:"task",patch:{title:"Updated contract"},reason:"Clarify task"},other);
  assert.throws(()=>read("update_workitem",{id:"task",patch:{title:"Lost update"},reason:"Stale",expected_digest:old}),/changed/i);
  assert.throws(()=>read("list_workitems",{expected_digest:old,offset:1}),/changed/i);
  write("update_workitem",{id:"task",patch:{},clear_fields:["plannedStart","plannedEnd"],reason:"Unscheduled"});
  assert.equal(read("get_workitem",{id:"task"}).item.plannedStart,undefined);
  const history=read("list_workitem_history",{id:"task",limit:1});
  assert.equal(history.total,3);
  assert.equal(history.next_offset,1);
  const changes=read("list_workitem_history",{id:"task",offset:1,limit:1}).items[0];
  assert.equal(changes.actorId,other);
  assert.deepEqual(changes.changes.find(change=>change.field==="title"),{field:"title",before:'"task"',after:'"Updated contract"'});
  assert.throws(()=>write("update_workitem",{id:"task",patch:{state:"Done"},reason:"Bypass"}),/Unknown|dedicated/);
  assert.throws(()=>write("update_workitem",{id:"task",patch:{reviewerIds:[actor]},reason:"Self delegate"}),/Unknown/);
  assert.throws(()=>write("update_userstory",{id:"task",patch:{title:"Wrong"},reason:"Wrong type"}),/Work Item API/);
  assert.throws(()=>write("add_workitem",{item:{...item("forged"),history:[]}}),/Unknown/);
  assert.throws(()=>write("add_userstory",{item:item("nested",{parentId:"story"})}),/Only tasks/);
  assert.throws(()=>write("update_workitem",{id:"task",patch:{dependsOn:["dependent"]},reason:"Cycle"}),/cycle/);
  write("move_workitem",{id:"task",story_id:"other-story",reason:"Regroup"});
  assert.equal(read("get_userstory",{id:"story"}).children.total,0);
  assert.equal(read("get_userstory",{id:"other-story"}).children.items[0].id,"task");
  write("move_workitem",{id:"task",reason:"Unassign grouping"});
  assert.equal(read("get_workitem",{id:"task"}).item.parentId,undefined);
  write("update_userstory",{id:"story",patch:{goal:"Clearer problem",storyStatus:"confirmed"},reason:"Clarify Story"},other);
  assert.equal(read("get_userstory",{id:"story"}).story.goal,"Clearer problem");
  assert.equal(read("list_userstories").total,2);
  assert.equal(read("list_workitems",{limit:1}).next_offset,1);
  assert.equal(read("list_workitems",{query:"Updated",story_id:"unassigned"}).total,1);
  assert.equal(read("get_board").counts.todo,2);
  assert.throws(()=>callTodoApi("get_board",{board_slug:"Legacy"},actor),/dedicated Todo Board/);
  assert.throws(()=>read("list_workitems",{limit:101}),/Invalid/);
  assert.throws(()=>read("list_workitems",{states:["garbage"]}),/Invalid/);
  assert.throws(()=>read("get_board",{actor:{id:"user:local"}}),/Unknown/);
  assert.throws(()=>callTodoApi("get_board",{board_slug:"../Team/Board"},actor),/safe Board/);
});

test("blocked verification schema and API retain reports without implying execution or acceptance",t=>{
  const {read,write}=fixture(t);
  for(const name of ["submit_workitem_result","change_workitem_state"]){
    const schema=todoApiDefinitions.find(api=>api.name===name).parameters.properties.verification.items;
    assert(schema.properties.status.enum.includes("blocked"),`${name} advertises blocked verification`);
  }
  write("add_workitem",{item:item("blocked-report")});
  write("claim_workitem",{id:"blocked-report"});
  const verification=[
    {layer:"unit",status:"failed",evidence:["fixture://failure"],reason:"Prior failure"},
    {layer:"functional",status:"blocked",evidence:["fixture://unavailable"],reason:"  Dependency unavailable\nRaw detail  "},
    {layer:"e2e",status:"blocked",evidence:[]},
  ];
  const result=write("submit_workitem_result",{id:"blocked-report",outcome:"Unsure",evidence:["fixture://reported-outcome"],verification});
  assert.deepEqual(result.item.verification,verification);
  assert.equal(result.item.status,"completed");
  assert.equal(result.item.outcome,"Unsure");
  assert.equal(result.item.acceptanceDecision,undefined);
  assert.deepEqual(read("get_workitem",{id:"blocked-report"}).item.verification,verification);
  write("reopen_workitem",{id:"blocked-report",reason:"A new attempt, not a new verification"});
  const reopened=read("get_workitem",{id:"blocked-report"}).item;
  assert.deepEqual(reopened.verification,verification);
  assert.equal(reopened.outcome,undefined);
  assert.equal(reopened.acceptanceDecision,undefined);
});

test("named Board authoring persists arbitrary-depth development roles and enforces exact enrolled structure",t=>{
  const {root,read,write,digest}=fixture(t);
  const {createNoteDevelopmentTaskSource}=require("../dist/chat/note-development-task-source");
  const roles=["direction","feature","idea","task","task"];
  for(const [index,developmentKind] of roles.entries()){
    const added=write("add_workitem",{item:item(`node-${index}`,{developmentKind,projectId:"project-one",
      ...(index ? {parentId:`node-${index-1}`} : {})})});
    assert.equal(added.item.developmentKind,developmentKind);
    assert.equal(added.item.kind,"Task","development role does not rewrite legacy kind");
    assert.equal(added.item.status,"todo");
  }
  assert.deepEqual(read("list_workitems").items.map(value=>value.developmentKind),roles);
  assert.equal(read("get_workitem",{id:"node-4"}).item.parentId,"node-3");
  const source=createNoteDevelopmentTaskSource({root:fs.realpathSync(root),assertCurrent(){}});
  const before=source.list("project-one"), idea=before.find(value=>value.title==="node-2");
  assert.deepEqual(before.map(value=>value.kind),roles);
  write("update_workitem",{id:"node-2",patch:{developmentKind:"feature"},reason:"Refine the development role"});
  const changed=source.read("project-one",idea.workItemId);
  assert.equal(changed.kind,"feature");
  assert.notEqual(changed.specificationDigest,idea.specificationDigest);
  assert.equal(changed.workItemId,idea.workItemId);
  write("move_workitem",{id:"node-4",story_id:"node-1",reason:"Regroup the enrolled leaf"});
  assert.equal(read("get_workitem",{id:"node-4"}).item.parentId,"node-1");
  const stable=digest();
  for(const [name,args,expected] of [
    ["move_workitem",{id:"node-0",story_id:"node-3",reason:"Cycle"},/cycle/],
    ["move_workitem",{id:"node-4",story_id:"missing",reason:"Orphan"},/missing/i],
    ["update_workitem",{id:"node-1",patch:{projectId:"project-other"},reason:"Drift"},/Project/],
    ["update_workitem",{id:"node-4",patch:{},clear_fields:["developmentKind"],reason:"Mixed hierarchy"},/mix/],
    ["update_workitem",{id:"node-0",patch:{developmentKind:"epic"},reason:"Unknown role"},/Invalid/],
    ["update_workitem",{id:"node-0",patch:{},clear_fields:["projectId"],reason:"Implicit project"},/explicit/],
    ["add_workitem",{item:item("no-project",{developmentKind:"idea"})},/explicit/],
    ["add_workitem",{item:item("mixed",{parentId:"node-0"})},/mix/],
  ]){
    assert.throws(()=>write(name,args),expected);
    assert.equal(digest(),stable,"invalid named writes preserve both authority and audit");
  }
  write("add_userstory",{item:item("enrolled-story",{developmentKind:"feature",projectId:"project-one",parentId:"node-2"})});
  assert.equal(read("get_userstory",{id:"enrolled-story"}).story.parentId,"node-2");
  assert.equal(read("get_userstory",{id:"enrolled-story"}).story.kind,"UserStory");
  write("add_workitem",{item:item("standalone",{developmentKind:"idea",projectId:"project-other"})});
  write("update_workitem",{id:"standalone",patch:{},clear_fields:["developmentKind","projectId"],reason:"Explicitly leave enrollment"});
  assert.equal(read("get_workitem",{id:"standalone"}).item.developmentKind,undefined);
  assert.equal(read("get_workitem",{id:"standalone"}).item.projectId,undefined);
});

test("approved named authoring exposes development metadata without granting restrictive workers hierarchy powers",async t=>{
  const {read,digest}=fixture(t), signal=new AbortController().signal;
  const tools=createNoteTodoTools({actorId:actor,assertActive(){},approve:async()=>true});
  const byName=new Map(tools.map(tool=>[tool.name,tool]));
  const run=async(name,args)=>JSON.parse(await byName.get(name).execute({
    board_slug:"Team/Board",expected_digest:digest(),...args},signal));
  await run("add_workitem",{item:item("direction",{developmentKind:"direction",projectId:"project-one"})});
  await run("add_workitem",{item:item("task",{developmentKind:"task",projectId:"project-one",parentId:"direction"})});
  const changed=await run("update_workitem",{id:"task",patch:{developmentKind:"idea"},reason:"Approved planning change"});
  assert.equal(changed.item.developmentKind,"idea");
  assert.equal(changed.actorId,actor);
  await run("claim_workitem",{id:"task"});
  const current=store.noteWorkItemsRead("Team/Board").items.find(value=>value.id==="task"),stable=digest();
  for(const fields of [{developmentKind:"feature"},{projectId:"project-other"},{parentId:undefined},{kind:"UserStory"}]){
    await assert.rejects(byName.get("note_todo_update").execute({slug:"Team/Board",expectedDigest:stable,
      command:{action:"edit",item:{...current,...fields}}},signal),/protected/);
    assert.equal(digest(),stable);
  }
  await assert.rejects(byName.get("note_todo_update").execute({slug:"Team/Board",expectedDigest:stable,
    command:{action:"create",item:{...item("worker-created"),developmentKind:"task",projectId:"project-one",state:"Planning",evidence:[]}}},signal),/Only users/);
  for(const patch of [{kind:"UserStory"},{parentId:"direction"},{reviewerIds:[actor]},{ownerId:other},{autoAccept:true}]){
    await assert.rejects(run("update_workitem",{id:"task",patch,reason:"Cannot inject authority"}),/Unknown/);
    assert.equal(digest(),stable);
  }
  assert.throws(()=>callTodoApi("update_workitem",{board_slug:"Team/Board",id:"task",expected_digest:stable,
    patch:{developmentKind:"task"},reason:"Spoof identity",actorId:"user:local"},actor),/Unknown/);
  assert.equal(read("list_workitem_history",{id:"task"}).items[0].actorId,actor);
  const denied=createNoteTodoTools({actorId:actor,assertActive(){},approve:async()=>false}).find(tool=>tool.name==="add_workitem");
  await assert.rejects(denied.execute({board_slug:"Team/Board",expected_digest:stable,
    item:item("unapproved",{developmentKind:"task",projectId:"project-one"})},signal),/declined/);
  assert.equal(digest(),stable);
});

test("MCP mutation bridge forwards development roles through named add/update/read APIs without stripping metadata",async t=>{
  const {root,digest}=fixture(t);
  const invoke=(api,args)=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[path.resolve(__dirname,"../resources/knowledge_mutations.js"),path.resolve(__dirname,".."),root],
      {stdio:["pipe","pipe","pipe"]});
    let stdout="",stderr="";
    child.stdout.on("data",chunk=>stdout+=chunk);
    child.stderr.on("data",chunk=>stderr+=chunk);
    child.once("error",reject);
    child.once("close",code=>{
      if(code!==0)return reject(new Error(stderr));
      try{resolve(JSON.parse(stdout));}catch(error){reject(error);}
    });
    child.stdin.end(JSON.stringify({operation:"todo-api",area:"notes",path:"Team/Board.md",api,
      args:{board_slug:"Team/Board",...(todoApiDefinitions.find(definition=>definition.name===api).readOnly ? {} : {expected_digest:digest()}),...args}}));
  });
  const roles=["direction","feature","idea","task","task"];
  for(const [index,developmentKind] of roles.entries()){
    const result=await invoke("add_workitem",{item:item(`node-${index}`,{developmentKind,projectId:"project-one",
      ...(index ? {parentId:`node-${index-1}`} : {})})});
    assert.equal(result.item.developmentKind,developmentKind);
    assert.equal(result.actorId,"mcp:external");
  }
  const changed=await invoke("update_workitem",{id:"node-3",patch:{developmentKind:"idea"},reason:"Explicit MCP planning change"});
  assert.equal(changed.item.developmentKind,"idea");
  assert.equal((await invoke("get_workitem",{id:"node-3"})).item.developmentKind,"idea");
  const stable=digest();
  await assert.rejects(invoke("update_workitem",{id:"node-3",patch:{developmentKind:"epic"},reason:"Unknown role"}),/Invalid/);
  await assert.rejects(invoke("update_workitem",{id:"node-3",patch:{projectId:"other-project"},reason:"Cross-project"}),/Project/);
  assert.equal(digest(),stable);
});

test("task execution API is identity-bound, dependency-aware and separate from acceptance",t=>{
  const {read,write}=fixture(t);
  write("add_workitem",{item:item("first")});
  write("add_workitem",{item:item("dependent",{dependsOn:["first"]})});
  assert.deepEqual(read("list_workitems",{actionable:true}).items.map(item=>item.id),["first"]);
  assert.throws(()=>write("claim_workitem",{id:"dependent"}),/dependencies/);
  const initial=read("get_workitem",{id:"first"});
  assert.equal(initial.item.ownerId,undefined,"reading is not a claim");
  write("assign_workitem",{id:"first",owner_id:actor,reason:"Assign stable worker"},other);
  assert.throws(()=>write("claim_workitem",{id:"first"},other),/another actor/);
  write("claim_workitem",{id:"first"});
  assert.equal(read("list_workitems",{states:["active"],owner_id:actor}).total,1);
  assert.throws(()=>write("change_workitem_state",{id:"first",state:"blocked"}),/reason/);
  write("change_workitem_state",{id:"first",state:"blocked",blocked_reason:"Waiting for service"});
  assert.equal(read("list_workitems",{states:["blocked"]}).items[0].blockedReason,"Waiting for service");
  write("change_workitem_state",{id:"first",state:"active"});
  assert.throws(()=>write("submit_workitem_result",{id:"first",outcome:"Success",evidence:[]}),/evidence/);
  const done=write("submit_workitem_result",{id:"first",outcome:"Success",evidence:["test://passed"],
    verification:[{layer:"unit",status:"passed",evidence:["test://unit"]}]});
  assert.equal(done.item.status,"completed");
  assert.equal(done.item.verification[0].status,"passed");
  assert.equal(done.item.acceptanceDecision,undefined);
  assert.throws(()=>write("accept_workitem",{id:"first",reason:"Self approve"}),/delegated reviewer/);
  let state=store.noteWorkItemsRead("Team/Board");
  state=store.noteWorkItemCommand("Team/Board",state.digest,{action:"reopen",id:"first",reason:"Delegate reviewer"},user);
  state=store.noteWorkItemCommand("Team/Board",state.digest,{action:"edit",item:{...state.items[0],reviewerIds:[other]},reason:"User delegates"},user);
  write("submit_workitem_result",{id:"first",outcome:"Success",evidence:["test://passed"]});
  write("accept_workitem",{id:"first",reason:"Reviewed evidence"},other);
  assert.equal(read("get_workitem",{id:"first"}).item.acceptanceDecision.by,other);
  write("claim_workitem",{id:"dependent"});
  write("release_workitem",{id:"dependent",reason:"Hand off"});
  assert.equal(read("get_workitem",{id:"dependent"}).item.ownerId,undefined);
  write("reopen_workitem",{id:"first",reason:"New requirement"});
  assert.equal(read("get_workitem",{id:"first"}).item.acceptanceDecision,undefined);
});

test("named native/MCP contracts preserve and explicitly clear presentation, collaboration and monitoring fields",t=>{
  const {read,write,digest}=fixture(t);
  const metadata={description:"Detailed contract",icon:"eye",collaboratorIds:[other],monitoring:{endCondition:"Three samples recorded"}};
  write("add_workitem",{item:item("monitor",metadata)});
  assert.deepEqual(read("get_workitem",{id:"monitor"}).item.monitoring,metadata.monitoring);
  assert(read("list_agents").items.some(entry=>entry.id===other));
  const before=digest();
  assert.throws(()=>write("update_workitem",{id:"monitor",patch:{monitoring:{}},reason:"Unbounded monitoring"}),/Monitoring requires/);
  assert.equal(digest(),before);
  write("update_workitem",{id:"monitor",patch:{monitoring:{until:"2020-01-01T00:00:00Z"}},reason:"Use an explicit historical observation window"});
  assert.equal(read("get_workitem",{id:"monitor"}).item.state,"Planning","deadline passes do not schedule or complete");
  write("update_workitem",{id:"monitor",patch:{},clear_fields:["monitoring","collaboratorIds","description","icon"],reason:"Explicitly return to an ordinary task"});
  const current=read("get_workitem",{id:"monitor"}).item;
  for(const field of Object.keys(metadata))assert.equal(current[field],undefined);
  const definition=todoApiDefinitions.find(api=>api.name==="add_workitem").parameters.properties.item.properties;
  for(const field of Object.keys(metadata))assert(definition[field],"same schema advertised to native and capability/MCP dispatch");
});

test("one Active task requires an explicit hold/completion/deferral choice across Boards",t=>{
  const {read,write,digest}=fixture(t);
  store.todoBoardCreate("Elsewhere","Elsewhere");
  const elsewhere=(name,args,who=actor)=>callTodoApi(name,{board_slug:"Elsewhere",expected_digest:store.noteWorkItemsRead("Elsewhere").digest,...args},who);
  write("add_workitem",{item:item("current")});
  write("add_workitem",{item:item("same-board")});
  elsewhere("add_workitem",{item:item("next")});
  write("claim_workitem",{id:"current"});
  const original=digest(),otherOriginal=store.noteWorkItemsRead("Elsewhere").digest;
  const conflict=error=>{
    assert(error instanceof store.WorkItemFocusConflictError);
    assert.equal(error.code,"WORKITEM_FOCUS_CONFLICT");
    assert.equal(error.actorId,actor);
    assert.equal(error.active_workitem_count,1);
    assert.deepEqual(error.active_workitems,[{board_slug:"Team/Board",id:"current",title:"current",expected_digest:original}]);
    const details=JSON.parse(error.message.slice(error.message.indexOf("{")));
    assert.equal(details.confirmation_required,true);
    assert.equal(details.action_taken,false);
    assert.deepEqual(Object.keys(details.choices),["hold_current","complete_current","keep_current"]);
    return true;
  };
  assert.throws(()=>write("claim_workitem",{id:"same-board"}),conflict);
  assert.throws(()=>elsewhere("claim_workitem",{id:"next"}),conflict);
  assert.equal(digest(),original,"deferring changes neither current work nor its audit");
  assert.equal(store.noteWorkItemsRead("Elsewhere").digest,otherOriginal,"conflicting claim never takes new work");
  assert.throws(()=>write("change_workitem_state",{id:"current",state:"on-hold"}),/On hold reason/);
  assert.equal(digest(),original);
  write("change_workitem_state",{id:"current",state:"on-hold",reason:"Pause current work explicitly to handle next"});
  assert.equal(read("get_workitem",{id:"current"}).item.ownerId,actor);
  assert.equal(read("get_workitem",{id:"current"}).item.status,"on-hold");
  assert.equal(read("list_workitems",{states:["on-hold"]}).total,1);
  assert.equal(read("get_board").counts["on-hold"],1);
  assert.equal(read("list_workitem_history",{id:"current"}).items.at(-1).reason,"Pause current work explicitly to handle next");
  elsewhere("claim_workitem",{id:"next"});
  assert.throws(()=>write("change_workitem_state",{id:"current",state:"active"}),/WORKITEM_FOCUS_CONFLICT/);
  assert.throws(()=>store.noteWorkItemCommand("Team/Board",digest(),{action:"claim",id:"current"},{id:actor,role:"worker"}),/WORKITEM_FOCUS_CONFLICT/);
  const current=store.noteWorkItemsRead("Team/Board").items.find(item=>item.id==="current");
  assert.throws(()=>store.noteWorkItemCommand("Team/Board",digest(),{action:"edit",item:{...current,state:"WIP"},reason:"Explicit UI resume"},user),/WORKITEM_FOCUS_CONFLICT/);
  elsewhere("change_workitem_state",{id:"next",state:"blocked",blocked_reason:"Waiting for a service"});
  write("change_workitem_state",{id:"current",state:"active"});
  assert.throws(()=>elsewhere("change_workitem_state",{id:"next",state:"active"}),/WORKITEM_FOCUS_CONFLICT/);
  write("submit_workitem_result",{id:"current",outcome:"Success",evidence:["test://actually-finished"]});
  assert.equal(read("get_workitem",{id:"current"}).item.acceptanceDecision,undefined);
  elsewhere("change_workitem_state",{id:"next",state:"active"});
  write("claim_workitem",{id:"same-board"},other);
  assert.equal(read("get_workitem",{id:"same-board"}).item.ownerId,other,"distinct identities may work concurrently");
  assert.throws(()=>write("assign_workitem",{id:"same-board",owner_id:actor,reason:"Try transferring active work"}),/WORKITEM_FOCUS_CONFLICT/);
});

test("soft-deleted Active work frees focus, but restoring it cannot bypass the invariant",t=>{
  const {write,digest}=fixture(t);
  for(const id of ["archived","new"]) write("add_workitem",{item:item(id)});
  write("claim_workitem",{id:"archived"});
  write("delete_workitem",{id:"archived",reason:"Archive paused development"});
  write("claim_workitem",{id:"new"});
  const before=digest();
  assert.throws(()=>write("restore_workitem",{id:"archived",reason:"Restore active record"}),/WORKITEM_FOCUS_CONFLICT/);
  assert.equal(digest(),before);
  write("change_workitem_state",{id:"new",state:"on-hold",reason:"Allow old record to resume"});
  write("restore_workitem",{id:"archived",reason:"Explicit restoration"});
});

test("cross-process claims on different Boards persist exactly one Active task for the same Agent",{timeout:10000},async t=>{
  const {root,write}=fixture(t);
  store.todoBoardCreate("Other","Other");
  write("add_workitem",{item:item("one")});
  callTodoApi("add_workitem",{board_slug:"Other",expected_digest:store.noteWorkItemsRead("Other").digest,item:item("two")},actor);
  const script=`
    const s=require('./dist/knowledge/filestore'),{callTodoApi}=require('./dist/knowledge/todo-api');
    s.setStorePath(process.argv[1]);
    process.send('ready');
    process.once('message',()=>{
      try{
        const result=callTodoApi('claim_workitem',{board_slug:process.argv[2],id:process.argv[3],expected_digest:s.noteWorkItemsRead(process.argv[2]).digest},${JSON.stringify(actor)});
        process.send({ok:true,status:result.item.status});
      }catch(error){process.send({ok:false,code:error.code,message:error.message});}
      process.disconnect();
    });
  `;
  const children=[["Team/Board","one"],["Other","two"]].map(([slug,id])=>{
    const child=spawn(process.execPath,["-e",script,root,slug,id],{cwd:path.resolve(__dirname,".."),stdio:["ignore","ignore","pipe","ipc"]});
    t.after(()=>{if(child.exitCode===null&&!child.killed) child.kill();});
    let stderr="";
    child.stderr.on("data",chunk=>stderr+=chunk);
    const ready=new Promise((resolve,reject)=>{
      child.once("message",message=>message==="ready"?resolve():reject(new Error("Unexpected startup message")));
      child.once("error",reject);
      child.once("exit",code=>{if(code!==0) reject(new Error(stderr));});
    });
    const result=new Promise((resolve,reject)=>{
      let output;
      child.on("message",message=>{if(message!=="ready") output=message;});
      child.once("error",reject);
      child.once("exit",code=>code===0&&output?resolve(output):reject(new Error(stderr||"Missing claim result")));
    });
    return {child,ready,result};
  });
  await Promise.all(children.map(entry=>entry.ready));
  children.forEach(entry=>entry.child.send("start"));
  const results=await Promise.all(children.map(entry=>entry.result));
  assert.equal(results.filter(result=>result.ok&&result.status==="active").length,1);
  assert.equal(results.filter(result=>!result.ok&&result.code==="WORKITEM_FOCUS_CONFLICT").length,1);
  assert.equal(["Team/Board","Other"].flatMap(slug=>store.noteWorkItemsRead(slug).items).filter(item=>item.state==="WIP").length,1);
});

test("soft-delete/restore preserve audit and reject dangling live structure",t=>{
  const {read,write,digest}=fixture(t);
  write("add_userstory",{item:item("story")});
  write("add_workitem",{item:item("task",{parentId:"story"})});
  const retainedDraft=store.noteWorkItemsRead("Team/Board").items.find(item=>item.id==="task");
  write("add_workitem_comment",{id:"task",text:"Concurrent Agent comment"},other);
  const reconciled=store.noteWorkItemsRead("Team/Board");
  store.noteWorkItemCommand("Team/Board",reconciled.digest,{action:"edit",item:{...retainedDraft,title:"User reconciles draft"},reason:"Reviewed latest record"},user);
  assert.equal(read("get_workitem",{id:"task"}).item.comments[0].text,"Concurrent Agent comment","user drafts preserve current generated comments after reload");
  write("add_workitem",{item:item("dependent",{dependsOn:["task"]})});
  assert.throws(()=>write("delete_userstory",{id:"story",reason:"Archive"}),/child/);
  assert.throws(()=>write("delete_workitem",{id:"task",reason:"Archive"}),/dependency/);
  write("delete_workitem",{id:"dependent",reason:"Archive dependent"});
  write("delete_workitem",{id:"task",reason:"Archive task"});
  assert.equal(read("list_workitems").total,0);
  assert.equal(read("list_workitems",{include_deleted:true}).total,2);
  assert.equal(read("get_workitem",{id:"task",include_deleted:true}).item.deletedBy,actor);
  assert.throws(()=>read("get_workitem",{id:"task"}),/deleted/);
  assert.throws(()=>write("claim_workitem",{id:"task"}),/deleted/);
  write("delete_userstory",{id:"story",reason:"Archive Story"});
  assert.equal(read("list_userstories").total,0);
  assert.throws(()=>write("restore_workitem",{id:"task",reason:"Restore"}),/parent User Story/);
  write("restore_userstory",{id:"story",reason:"Restore grouping"});
  assert.equal(read("get_userstory",{id:"story"}).children.total,0,"restoring parent does not restore children");
  write("restore_workitem",{id:"task",reason:"Restore task"});
  write("restore_workitem",{id:"dependent",reason:"Restore dependent"});
  const stable=digest();
  const changes=read("list_board_changes",{expected_digest:stable,limit:100});
  assert(changes.items.some(event=>event.action==="delete"));
  assert(changes.items.some(event=>event.action==="restore"));
  assert.equal(new Set(changes.items.map(event=>event.event_id)).size,changes.total);
  const since=changes.items.at(-1).at;
  assert(read("list_board_changes",{since}).items.every(event=>event.at>=since));
  assert.throws(()=>read("list_board_changes",{since:"not a timestamp"}),/UTC/);
  const history=read("list_workitem_history",{id:"task"});
  assert.deepEqual(history.items.map(event=>event.action),["create","comment","edit","delete","restore"]);
});

test("Story lifecycle and comments stay explicit, child acceptance is not automatic",t=>{
  const {read,write}=fixture(t);
  write("add_userstory",{item:item("story")});
  write("add_workitem",{item:item("task",{parentId:"story"})});
  write("add_workitem_comment",{id:"story",text:"Story handoff"},other);
  assert.equal(read("get_userstory",{id:"story"}).story.comments[0].actorId,other);
  write("change_userstory_state",{id:"story",state:"active"});
  assert.throws(()=>write("change_userstory_state",{id:"story",state:"completed",outcome:"Success",evidence:["test://story"]}),/Accept all child/);
  write("claim_workitem",{id:"task"});
  write("submit_workitem_result",{id:"task",outcome:"Success",evidence:["test://task"]});
  let current=store.noteWorkItemsRead("Team/Board");
  current=store.noteWorkItemCommand("Team/Board",current.digest,{action:"accept",id:"task",reason:"User reviews"},user);
  write("change_userstory_state",{id:"story",state:"completed",outcome:"Success",evidence:["test://story"]});
  assert.equal(read("get_userstory",{id:"story"}).story.acceptanceDecision,undefined);
  assert.throws(()=>write("accept_userstory",{id:"story",reason:"No delegation"}),/reviewer/);
  current=store.noteWorkItemsRead("Team/Board");
  current=store.noteWorkItemCommand("Team/Board",current.digest,{action:"reopen",id:"story",reason:"Delegate reviewer"},user);
  current=store.noteWorkItemCommand("Team/Board",current.digest,{action:"edit",item:{...current.items.find(item=>item.id==="story"),reviewerIds:[other]},reason:"User delegation"},user);
  write("change_userstory_state",{id:"story",state:"completed",outcome:"Success",evidence:["test://story"]});
  write("accept_userstory",{id:"story",reason:"Verified Story"},other);
  write("reopen_userstory",{id:"story",reason:"Follow-up scope"});
  write("reopen_workitem",{id:"task",reason:"Follow-up"});
  write("add_workitem_comment",{id:"task",text:"Task handoff"});
  assert.equal(read("get_workitem",{id:"task"}).item.comments.at(-1).text,"Task handoff");
});

test("list_agents resolves real Chat URLs; native API catalog preserves approvals and Plan read-only gates",async t=>{
  const {root,read,write}=fixture(t);
  const chats=new ApiChatStore(path.join(root,".pkm","state"),"0123456789abcdef");
  const chat=chats.create();chat.title="Real worker";chats.save(chat);
  const agents=read("list_agents");
  assert.equal(agents.items[0].chatUrl,`pkm://chats/0123456789abcdef/${chat.id}`);
  write("add_workitem",{item:item("task")});
  write("assign_workitem",{id:"task",owner_id:`chat:${chat.id}`,reason:"Real Chat"});
  assert.throws(()=>write("assign_workitem",{id:"task",owner_id:"chat:00000000-0000-0000-0000-000000000000",reason:"Missing"}),/no longer exists/);
  let approved=false;
  const tools=createNoteTodoTools({actorId:`chat:${chat.id}`,assertActive(){},approve:async()=>approved});
  const byName=new Map(tools.map(tool=>[tool.name,tool]));
  const signal=new AbortController().signal;
  await assert.rejects(byName.get("get_board").execute({board_slug:"Team/Board"},signal),/declined/);
  approved=true;
  const claimed=JSON.parse(await byName.get("claim_workitem").execute({board_slug:"Team/Board",id:"task",expected_digest:read("get_board").digest},signal));
  assert.equal(claimed.item.ownerId,`chat:${chat.id}`);
  write("add_workitem",{item:item("next-chat-task")});
  await assert.rejects(byName.get("claim_workitem").execute({board_slug:"Team/Board",id:"next-chat-task",expected_digest:read("get_board").digest},signal),/WORKITEM_FOCUS_CONFLICT/);
  assert.equal(read("get_workitem",{id:"next-chat-task"}).item.ownerId,undefined);
  await byName.get("change_workitem_state").execute({board_slug:"Team/Board",id:"task",state:"on-hold",reason:"Explicit Chat task switch",expected_digest:read("get_board").digest},signal);
  const next=JSON.parse(await byName.get("claim_workitem").execute({board_slug:"Team/Board",id:"next-chat-task",expected_digest:read("get_board").digest},signal));
  assert.equal(next.item.ownerId,`chat:${chat.id}`);
  const plan=gatePlanTools({},"plan",{},tools,"fixture").map(tool=>tool.name);
  for(const api of todoApiDefinitions){
    assert.equal(planReadTools.has(api.name),api.readOnly);
    assert.equal(plan.includes(api.name),api.readOnly);
    assert(byName.has(api.name));
  }
  assert.equal(todoReadApiNames.length,9);
  const aborted=new AbortController();aborted.abort();
  await assert.rejects(byName.get("get_board").execute({board_slug:"Team/Board"},aborted.signal),/cancelled/);
});
