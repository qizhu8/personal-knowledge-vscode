const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
function load() {
  if(process.env.PKM_DEVELOPMENT_SOURCE_TEST!=="1")return require("../dist/chat/development-task-projection");
  const Module=require("node:module"),ts=require("typescript");
  const filename=path.resolve(__dirname,"../dist/chat/development-task-projection.js"),compiled=new Module(filename,module);
  compiled.filename=filename;compiled.paths=Module._nodeModulePaths(path.dirname(filename));
  compiled._compile(ts.transpileModule(fs.readFileSync(path.resolve(__dirname,"../src/chat/development-task-projection.ts"),"utf8"),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
  return compiled.exports;
}
const {projectDevelopmentTasks}=load();
const definition=(id,parentId)=>({projectId:"project",workItemId:id,kind:parentId?"task":"direction",
  ...(parentId?{parentId}:{}),dependencies:[],title:id,goal:id,acceptance:["Exact evidence"],specificationDigest:"a".repeat(64)});
const record=(id,status,extra={})=>({workItemId:id,specificationDigest:"a".repeat(64),version:1,status,attempts:[],...extra});
const snapshot=items=>({schema:"pkm.development-task-ledger/v1",projectId:"project",enabled:true,revision:1,items,events:[]});

test("filtered development tree retains ancestors as context without rewriting their actual status",()=>{
  const definitions=[definition("direction"),definition("feature","direction"),definition("active","feature"),definition("planned","feature")];
  const state=snapshot([record("direction","planning"),record("feature","planning"),record("active","working"),record("planned","todo")]);
  const before=JSON.stringify(state);
  const view=projectDevelopmentTasks(state,definitions,"active-todo");
  assert.deepEqual(view.nodes.map(node=>[node.definition.workItemId,node.contextOnly,node.execution.status]),
    [["direction",true,"planning"],["feature",true,"planning"],["active",false,"working"],["planned",false,"todo"]]);
  assert.equal(view.counts.matched,2);
  assert.equal(view.counts.context,2);
  view.nodes[0].execution.status="done";
  assert.equal(JSON.stringify(state),before);
});

test("failed view keeps a prior failed attempt without falsely changing an accepted task back to failed",()=>{
  const definitions=[definition("feature"),definition("retry","feature")];
  const attempts=[{outcome:"failed"},{outcome:"complete"}];
  const view=projectDevelopmentTasks(snapshot([record("feature","done"),record("retry","done",{attempts})]),definitions,"failed");
  assert.equal(view.nodes.find(node=>node.definition.workItemId==="retry").execution.status,"done");
  assert.equal(view.nodes.find(node=>node.definition.workItemId==="feature").contextOnly,true);
  assert.equal(view.counts.matched,1);
});

test("source drift, unenrolled definitions and missing census are explicit rather than invented live state",()=>{
  const definitions=[definition("feature"),definition("changed","feature"),definition("unregistered","feature")];
  const state=snapshot([record("feature","planning"),record("changed","working",{specificationDigest:"b".repeat(64)})]);
  const all=projectDevelopmentTasks(state,definitions,"all");
  assert.equal(all.nodes.find(node=>node.definition.workItemId==="changed").source,"changed");
  const unenrolled=all.nodes.find(node=>node.definition.workItemId==="unregistered");
  assert.equal(unenrolled.source,"unregistered");
  assert.equal(unenrolled.execution,undefined);
  assert.equal(all.counts.changed,1);
  assert.equal(all.counts.unregistered,1);
  assert.throws(()=>projectDevelopmentTasks(state,definitions.filter(node=>node.workItemId!=="changed"),"all"),/Incomplete/);
  assert.throws(()=>projectDevelopmentTasks(state,[...definitions,definition("orphan","missing")],"all"),/missing/);
  assert.throws(()=>projectDevelopmentTasks(state,definitions,"unrecognized"),/Unsupported/);
});
