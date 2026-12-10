const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"../src/webview/panel/23-development-tree.js"),"utf8");
const escape=value=>String(value??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#39;");
function load(container=null){
  let receive;
  const context={window:{addEventListener(_name,callback){receive=callback}},setInterval(){},
    document:{querySelector(){return container}},esc:escape,vscode:{postMessage(){}}};
  vm.createContext(context);vm.runInContext(source,context);
  return {context,receive};
}
const node=(id,parentId,contextOnly=false)=>({definition:{projectId:"project-one",workItemId:id,parentId,title:id,goal:`goal ${id}`,
  kind:parentId?"task":"direction",acceptance:["Exact evidence"],dependencies:[]},source:"current",contextOnly,
  execution:{status:"todo",attempts:[]}});

test("tree search keeps complete ancestors as context rather than inventing matching or completed parents",()=>{
  const {context}=load();
  const nodes=[node("root"),node("feature","root"),node("needle","feature"),node("sibling","feature")];
  const filtered=context.developmentTreeVisible(nodes,"NEEDLE");
  assert.deepEqual(JSON.parse(JSON.stringify(filtered.map(item=>[item.definition.workItemId,item.contextOnly,item.execution.status]))),
    [["root",true,"todo"],["feature",true,"todo"],["needle",false,"todo"]]);
  assert.deepEqual(context.developmentTreeVisible(nodes,"missing").length,0);
  assert.throws(()=>context.developmentTreeVisible([node("needle","absent")],""),/incomplete/);
});

test("selected task details escape model-controlled content and retain failed/unknown attempts independently of current acceptance",()=>{
  const {context}=load(),panel={innerHTML:""};
  const selected=node("<script>","feature");
  selected.execution={status:"done",attempts:[
    {outcome:"failed",binding:{agentId:"worker:<img>",chatId:"one",attemptId:"first"},startedAt:"start",evidence:["test:<script>"]},
    {outcome:"unknown",binding:{agentId:"worker:two",chatId:"two",attemptId:"second"},startedAt:"start",evidence:[]},
  ],review:{decision:"accept",at:"reviewed",evidence:["independent evidence"]}};
  context.developmentTreeDetails({querySelector(){return panel}},{snapshot:{nodes:[selected]}},selected);
  assert.match(panel.innerHTML,/Recorded status: done/);
  assert.match(panel.innerHTML,/failed/);
  assert.match(panel.innerHTML,/unknown/);
  assert.match(panel.innerHTML,/no confirmed receipt/);
  assert.match(panel.innerHTML,/independent evidence/);
  assert.doesNotMatch(panel.innerHTML,/<script>|<img>/);
  assert.match(panel.innerHTML,/&lt;script&gt;/);
});

test("stale project responses cannot replace current state and source errors discard the prior execution view",()=>{
  const status={textContent:"initial",setAttribute(){}},detail={textContent:"old accepted task"};
  const container={dataset:{developmentProject:"project-one"},querySelector(selector){
    return selector==="[data-development-status]"?status:detail;
  }};
  const {context,receive}=load(container);
  vm.runInContext('developmentTreeState.set("project-one",{pending:4,snapshot:{revision:1}})',context);
  receive({data:{command:"developmentTaskProjectResult",data:{projectId:"project-one",requestId:3,error:"stale"}}});
  assert.equal(status.textContent,"initial");
  receive({data:{command:"developmentTaskProjectResult",data:{projectId:"project-one",requestId:4,error:"Source identity unavailable"}}});
  assert.equal(status.textContent,"Source identity unavailable");
  assert.match(detail.textContent,/not presented as current/);
  assert.equal(vm.runInContext('developmentTreeState.get("project-one").snapshot',context),undefined);
});
