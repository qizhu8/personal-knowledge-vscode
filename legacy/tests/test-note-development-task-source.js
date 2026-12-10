const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {randomUUID} = require("node:crypto");
const path = require("node:path");
const store = require("../dist/knowledge/filestore");

function sourceModule(name = "note-development-task-source") {
  if (process.env.PKM_DEVELOPMENT_SOURCE_TEST !== "1") return require(`../dist/chat/${name}`);
  const Module = require("node:module"), ts = require("typescript");
  const filename = path.resolve(__dirname, `../dist/chat/${name}.js`);
  const compiled = new Module(filename, module);
  compiled.filename = filename;
  compiled.paths = Module._nodeModulePaths(path.dirname(filename));
  compiled._compile(ts.transpileModule(fs.readFileSync(path.resolve(__dirname, `../src/chat/${name}.ts`), "utf8"),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText, filename);
  return compiled.exports;
}
const {createNoteDevelopmentTaskSource, noteDevelopmentTaskId} = sourceModule();
const {DevelopmentTaskStore} = sourceModule("development-task-ledger");
const task = (id, fields = {}) => ({id, title:id, goal:"Preserve exact source", scope:"Isolated development fixture",
  acceptance:["Read exact evidence"], state:"Planning", evidence:[], ...fields});

function fixture(t) {
  const root = path.resolve(".migration-test-work", `development-source-${randomUUID()}`);
  fs.mkdirSync(root, {recursive:true,mode:0o700});
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  store.setStorePath(root);
  let allowed = true;
  const source = createNoteDevelopmentTaskSource({root,assertCurrent(){if(!allowed)throw new Error("Owner revoked")}});
  const create = (slug, items) => {
    store.noteUpsert({slug,title:slug,content:"Source-owned planning",type:"todo",tags:[]});
    for(const item of items)store.noteWorkItemUpsert(slug,store.noteWorkItemsRead(slug).digest,item);
  };
  return {root,source,create,revoke(){allowed=false}};
}

test("development source resolves exact project hierarchy and survives Note rename without replacing identities", t => {
  const {root,source,create} = fixture(t);
  create("Board", [task("feature",{kind:"UserStory",projectId:"project-one"}),
    task("first",{parentId:"feature",projectId:"project-one"}),
    task("second",{parentId:"feature",projectId:"project-one",dependsOn:["first"]})]);
  const definitions = source.list("project-one");
  const first = definitions.find(item => item.title === "first");
  const feature = definitions.find(item => item.title === "feature");
  assert.equal(first.parentId,feature.workItemId);
  assert.equal(feature.kind,"feature");
  assert.deepEqual(definitions.find(item=>item.title==="second").dependencies,[first.workItemId]);
  store.noteMove("Board","Moved");
  create("Board",[task("first",{projectId:"project-two",goal:"Wrong same-name replacement"})]);
  assert.deepEqual(source.read("project-one",first.workItemId),first);
  assert.throws(()=>source.read("project-two",first.workItemId),/unavailable/);
  const note = store.noteGet("Moved/Board");
  assert.equal(first.workItemId,noteDevelopmentTaskId(note.knowledgeId,"first"));
  assert(fs.existsSync(path.join(root,"notes/Moved/Board.md")));
});

test("real Board authoring publishes arbitrary-depth development roles with stable source identities and bound specifications", t => {
  const {root,source}=fixture(t), user={id:"user:local",role:"user"};
  store.todoBoardCreate("Tree","Tree");
  const roles=["direction","feature","idea","task","task"];
  const command=input=>store.noteWorkItemCommand("Tree",store.noteWorkItemsRead("Tree").digest,input,user);
  roles.forEach((developmentKind,index)=>command({action:"create",item:task(`node-${index}`,{
    kind:"Task",developmentKind,projectId:"project-one",...(index ? {parentId:`node-${index-1}`} : {})})}));
  const definitions=source.list("project-one"), identity=store.noteGet("Tree").knowledgeId;
  assert.deepEqual(definitions.map(value=>value.kind),roles);
  definitions.forEach((definition,index)=>{
    assert.equal(definition.workItemId,noteDevelopmentTaskId(identity,`node-${index}`));
    assert.equal(definition.parentId,index ? definitions[index-1].workItemId : undefined);
  });
  let previous=definitions[2];
  for(const change of [{developmentKind:"feature"},{parentId:"node-0"},{kind:"UserStory"},
    {plannedStart:"2026-01-01",plannedEnd:"2026-01-02"},{description:"Exact planning context"}]){
    const item=store.noteWorkItemsRead("Tree").items.find(value=>value.id==="node-2");
    command({action:"edit",item:{...item,...change}});
    const updated=source.read("project-one",previous.workItemId);
    assert.equal(updated.workItemId,previous.workItemId);
    assert.notEqual(updated.specificationDigest,previous.specificationDigest);
    previous=updated;
  }
  const before=source.list("project-one");
  command({action:"comment",id:"node-2",text:"An audit comment is not a new contract"});
  assert.deepEqual(source.list("project-one"),before);
  store.noteMove("Tree","Moved");
  assert.deepEqual(source.list("project-one"),before);
  assert(fs.existsSync(path.join(root,"notes/Moved/Tree.md")));
  assert.throws(()=>source.read("project-two",definitions[0].workItemId),/unavailable/);
});

test("fresh enrolled census refuses manually introduced ancestor cycles, project drift, deleted parents and legacy mixing", t => {
  const {root,source,create}=fixture(t);
  create("Tree",["direction","feature","idea","task","task"].map((developmentKind,index)=>task(`node-${index}`,{
    developmentKind,projectId:"project-one",...(index ? {parentId:`node-${index-1}`} : {})})));
  const definitions=source.list("project-one"), file=path.join(root,"notes/Tree.md"), before=fs.readFileSync(file,"utf8");
  const corrupt=mutate=>fs.writeFileSync(file,before.replace(/~~~pkm-work-item\n([\s\S]*?)\n~~~/g,(_block,json)=>{
    const item=JSON.parse(json);mutate(item);return `~~~pkm-work-item\n${JSON.stringify(item,null,2)}\n~~~`;
  }));
  for(const mutate of [
    item=>{if(item.id==="node-0")item.parentId="node-4";},
    item=>{if(item.id==="node-1")item.projectId="project-two";},
    item=>{if(item.id==="node-2"){item.deletedAt="2026-01-01T00:00:00Z";item.deletedBy="user:local";}},
    item=>{if(item.id==="node-1")delete item.developmentKind;},
    item=>{if(item.id==="node-4")item.parentId="missing";},
  ]){
    corrupt(mutate);
    assert.throws(()=>source.withCensus("project-one",()=>source.read("project-one",definitions[4].workItemId)),
      /could not be read|cycle|Project|deleted|mix|missing/);
    fs.writeFileSync(file,before);
    assert.deepEqual(source.list("project-one"),definitions,"failed census must not poison the next operation");
  }
});

test("definition digest tracks objective, scope and ownership but not unrelated sibling comments", t => {
  const {source,create} = fixture(t);
  create("Board",[task("first",{projectId:"project-one"}),task("sibling",{projectId:"project-one"})]);
  const before = source.list("project-one").find(item=>item.title==="first");
  store.noteWorkItemCommand("Board",store.noteWorkItemsRead("Board").digest,
    {action:"comment",id:"sibling",text:"A sibling update"},{id:"user:local",role:"user"});
  assert.equal(source.read("project-one",before.workItemId).specificationDigest,before.specificationDigest);
  for(const change of [{goal:"New objective"},{scope:"New effect scope"},{ownerId:"chat:new-owner"}]){
    const read=store.noteWorkItemsRead("Board"),first=read.items.find(item=>item.id==="first");
    const previous=source.read("project-one",before.workItemId).specificationDigest;
    store.noteWorkItemUpsert("Board",read.digest,{...first,...change});
    assert.notEqual(source.read("project-one",before.workItemId).specificationDigest,previous);
  }
});

test("incomplete, duplicate, deleted or cross-project sources refuse instead of fabricating a census", t => {
  const {root,source,create} = fixture(t);
  create("Board",[task("first",{projectId:"project-one",dependsOn:["foreign"]}),task("foreign",{projectId:"project-two"})]);
  assert.throws(()=>source.list("project-one"),/cross-project/);
  store.noteWorkItemUpsert("Board",store.noteWorkItemsRead("Board").digest,task("first",{projectId:"project-one"}));
  const first=source.list("project-one")[0];
  fs.copyFileSync(path.join(root,"notes/Board.md"),path.join(root,"notes/Duplicate.md"));
  assert.throws(()=>source.list("project-one"),/Duplicate/);
  fs.unlinkSync(path.join(root,"notes/Duplicate.md"));
  store.noteWorkItemCommand("Board",store.noteWorkItemsRead("Board").digest,
    {action:"delete",id:"first",reason:"Original source deleted"},{id:"user:local",role:"user"});
  assert.throws(()=>source.read("project-one",first.workItemId),/unavailable/);
  fs.writeFileSync(path.join(root,"notes/Corrupt.md"),"~~~pkm-work-item\nnot json\n~~~\n");
  assert.throws(()=>source.list("project-one"),/could not be read/);
});

test("development source refuses changed Root and revoked owner rather than following globals", t => {
  const f=fixture(t);
  f.create("Board",[task("first",{projectId:"project-one"})]);
  const different=path.resolve(".migration-test-work",`development-other-${randomUUID()}`);
  fs.mkdirSync(different,{recursive:true,mode:0o700});
  t.after(()=>fs.rmSync(different,{recursive:true,force:true}));
  store.setStorePath(different);
  assert.throws(()=>f.source.list("project-one"),/Root changed/);
  store.setStorePath(f.root);
  f.revoke();
  assert.throws(()=>f.source.list("project-one"),/Owner revoked/);
});

test("legacy unassigned parents and unversioned Notes require explicit enrollment prerequisites",t=>{
  const {root,source,create}=fixture(t);
  create("Board",[task("feature",{kind:"UserStory"}),task("child",{parentId:"feature",projectId:"project-one"})]);
  assert.throws(()=>source.list("project-one"),/explicitly belong/);
  const read=store.noteWorkItemsRead("Board");
  store.noteWorkItemUpsert("Board",read.digest,{...read.items[0],projectId:"project-one"});
  const file=path.join(root,"notes/Board.md");
  fs.writeFileSync(file,fs.readFileSync(file,"utf8").replace(/^knowledgeId:.*\n/m,""));
  assert.throws(()=>source.list("project-one"),/Unversioned Note/);
});

test("operation-scoped Note census enumerates exactly once for N exact reads and never leaks mutable definitions", t => {
  for (const size of [1,8,32]) {
    const {source,create}=fixture(t);
    create("Board",Array.from({length:size},(_,i)=>task(`task-${i}`,{projectId:"project-one"})));
    let enumerations=0, items=0;
    const discover=store.noteWorkItemNotes;
    store.noteWorkItemNotes=(...args)=>{
      enumerations++;
      const result=discover(...args);
      items+=result.notes.reduce((sum,note)=>sum+note.count,0);
      return result;
    };
    try {
      source.withCensus("project-one",()=>{
        const definitions=source.list("project-one");
        for(const definition of definitions)assert.deepEqual(source.read("project-one",definition.workItemId),definition);
        const original=structuredClone(definitions[0]);
        definitions[0].goal="Caller mutation";
        const read=source.read("project-one",original.workItemId);
        read.acceptance.push("Caller evidence");
        assert.deepEqual(source.list("project-one")[0],original);
        assert.throws(()=>source.list("other-project"),/exact project/);
        assert.throws(()=>source.withCensus("project-one",()=>{}),/nested/);
      });
      assert.equal(enumerations,1,`N=${size}: one complete enumeration`);
      assert.equal(items,size,`N=${size}: exactly N enumerated Work Items`);
      source.list("project-one");
      assert.equal(enumerations,2,"next operation must enumerate again");
    } finally {store.noteWorkItemNotes=discover;}
  }
});

test("real ledger boundaries each enumerate once at multiple N and keep source exclusion through persistence", t => {
  for(const size of [1,8,32]){
    const {root,source,create}=fixture(t);
    create("Board",Array.from({length:size},(_,i)=>task(`task-${i}`,{projectId:"project-one"})));
    const workItemId=source.list("project-one")[0].workItemId;
    const directory=path.join(root,"owner");
    fs.mkdirSync(directory,{mode:0o700});
    const ledger=new DevelopmentTaskStore({root,directory,source,assertCurrent(){}});
    const snapshot=()=>ledger.snapshot("project-one");
    const version=()=>({projectId:"project-one",workItemId,expectedRevision:snapshot().revision,
      expectedVersion:snapshot().items[0].version});
    ledger.enable("project-one",0);
    let enumerations=0,items=0,writes=0,reads=0;
    const discover=store.noteWorkItemNotes,rename=fs.renameSync,read=source.read;
    const lock=path.join(root,".pkm/state/markdown-assets.lock");
    store.noteWorkItemNotes=(...args)=>{
      enumerations++;
      assert(fs.existsSync(lock),"complete census must run under source exclusion");
      const result=discover(...args);
      items+=result.notes.reduce((sum,note)=>sum+note.count,0);
      return result;
    };
    source.read=(...args)=>{reads++;return read(...args);};
    fs.renameSync=(from,to)=>{
      if(to===path.join(directory,"development-task-ledger/state.json")){
        writes++;
        assert(fs.existsSync(lock),"source exclusion must cover durable ledger persistence");
      }
      return rename(from,to);
    };
    try{
      let binding;
      const operations=[
        ()=>ledger.register("project-one",workItemId,snapshot().revision),
        ()=>ledger.transition({...version(),status:"todo"}),
        ()=>{binding=ledger.claim({...version(),chatId:"chat",agentId:"worker",inputDigest:"input"});},
        ()=>ledger.assertAttempt(binding),
        ()=>ledger.settle(binding,{outcome:"complete",evidence:["Worker test"]}),
        ()=>ledger.review({...version(),decision:"accept",evidence:["Independent reviewer test"]}),
      ];
      for(const [index,operation] of operations.entries()){
        operation();
        assert.equal(enumerations,index+1,`N=${size}: boundary ${index+1} enumerates exactly once`);
        assert.equal(items,(index+1)*size,`N=${size}: complete enumeration work stays linear`);
        assert.equal(reads,(index+1)*size,"census/read contradiction checks still run for every definition");
        assert.equal(fs.existsSync(lock),false,"no source lock may escape into dispatch");
      }
      assert.equal(writes,5);
      assert.equal(snapshot().items[0].status,"done");
      assert.equal(enumerations,6,"execution snapshots do not enumerate source plans");
    }finally{store.noteWorkItemNotes=discover;fs.renameSync=rename;source.read=read;}
  }
});

test("scoped census is discarded after failure and rejects fresh drift, deletion, Root changes and revocation", t => {
  const f=fixture(t);
  f.create("Board",[task("first",{projectId:"project-one"})]);
  const first=f.source.list("project-one")[0];
  assert.throws(()=>f.source.withCensus("project-one",()=>{
    f.source.list("project-one");
    throw new Error("Abort operation");
  }),/Abort operation/);
  const update=fields=>{
    const current=store.noteWorkItemsRead("Board");
    store.noteWorkItemUpsert("Board",current.digest,{...current.items[0],...fields});
  };
  update({goal:"A fresh objective"});
  f.source.withCensus("project-one",()=>{
    assert.notEqual(f.source.read("project-one",first.workItemId).specificationDigest,first.specificationDigest);
  });
  assert.throws(()=>f.source.withCensus("project-one",()=>Promise.resolve()),/synchronous/);
  const different=path.resolve(".migration-test-work",`development-other-${randomUUID()}`);
  fs.mkdirSync(different,{recursive:true,mode:0o700});
  t.after(()=>fs.rmSync(different,{recursive:true,force:true}));
  assert.throws(()=>f.source.withCensus("project-one",()=>{
    f.source.list("project-one");
    store.setStorePath(different);
  }),/Root changed/);
  store.setStorePath(f.root);
  store.noteWorkItemCommand("Board",store.noteWorkItemsRead("Board").digest,
    {action:"delete",id:"first",reason:"Deleted between operations"},{id:"user:local",role:"user"});
  assert.throws(()=>f.source.withCensus("project-one",()=>f.source.read("project-one",first.workItemId)),/unavailable/);
  assert.throws(()=>f.source.withCensus("project-one",()=>{
    f.source.list("project-one");
    f.revoke();
  }),/Owner revoked/);
  assert.throws(()=>f.source.withCensus("project-one",()=>{}),/Owner revoked/);
});
