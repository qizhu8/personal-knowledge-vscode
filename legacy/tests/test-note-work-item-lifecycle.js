const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const vm = require("node:vm");
const { commandNoteWorkItem, readNoteWorkItems, upsertNoteWorkItem, validateNoteWorkItem, workItemIcons } = require("../dist/knowledge/note-work-items");
const store = require("../dist/knowledge/filestore");

const user = { id:"user:alice", role:"user" };
const worker = { id:"chat:one", role:"worker" };
const other = { id:"chat:two", role:"worker" };
const item = { id:"one", title:"Verify", goal:"Correct response", scope:"GET /health",
  acceptance:["200 and exact JSON"], state:"Planning", evidence:[] };
function lifecycle(markdown = "") {
  return {
    read:() => readNoteWorkItems(markdown),
    markdown:() => markdown,
    run(command, actor = worker) {
      markdown = commandNoteWorkItem(markdown, readNoteWorkItems(markdown).digest, command, actor);
      return readNoteWorkItems(markdown).items.find(value => value.id === (command.id ?? command.item.id));
    },
  };
}
function bridge(root, request) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.resolve(__dirname, "../resources/knowledge_mutations.js"), path.resolve(__dirname, ".."), root],
      { stdio:["pipe", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", data => { stdout += data; });
    child.stderr.on("data", data => { stderr += data; });
    child.once("error", reject);
    child.once("close", code => resolve({ code, stdout, stderr }));
    child.stdin.end(JSON.stringify(request));
  });
}

test("claim, protected edits, evidence, explicit reviewer acceptance and reopen are audited", () => {
  const flow = lifecycle();
  let value = flow.run({ action:"create", item:{ ...item, projectId:"existing-project", reviewerIds:[other.id] } }, user);
  assert.equal(value.history.length, 1);
  assert.equal(value.history[0].actorId, user.id);
  value = flow.run({ action:"claim", id:item.id });
  assert.equal(value.ownerId, worker.id);
  assert.equal(value.owner, worker.id);
  assert.equal(value.state, "WIP");
  assert.throws(() => flow.run({ action:"claim", id:item.id }, other), /another actor/);
  for (const [field, replacement] of Object.entries({
    title:"Easier", goal:"Different", scope:"Less", acceptance:["Lower bar"], owner:"Other",
    ownerId:other.id, dependsOn:["missing"], plannedStart:"2026-01-01", projectId:"other-project", reviewerIds:[worker.id],
  })) {
    const edit = { ...value, [field]:replacement };
    if (field === "plannedStart") edit.plannedEnd = "2026-01-02";
    assert.throws(() => flow.run({ action:"edit", item:edit }), /protected/);
  }
  assert.throws(() => flow.run({ action:"edit", item:{ ...value, history:[] } }), /protected/);
  assert.throws(() => flow.run({ action:"edit", item:value }, other), /owned/);
  value = flow.run({ action:"edit", item:{ ...value, evidence:["run:123"], links:["recipe:health"],
    verification:[{ layer:"unit", status:"passed", evidence:["run:123"] }] } });
  assert.throws(() => flow.run({ action:"transition", id:item.id, state:"Done" }), /outcome/);
  value = flow.run({ action:"transition", id:item.id, state:"Done", outcome:"Unsure", evidence:["functional:pending"] });
  assert.equal(value.acceptanceDecision, undefined, "Done is not accepted");
  assert.equal(value.outcome, "Unsure");
  assert.deepEqual(value.evidence, ["run:123", "functional:pending"]);
  assert.throws(() => flow.run({ action:"accept", id:item.id, reason:"I wrote it" }), /reviewer/);
  assert.throws(() => flow.run({ action:"accept", id:item.id }, other), /reason/i);
  assert.throws(() => flow.run({ action:"edit", item:value }), /reopened/);
  value = flow.run({ action:"accept", id:item.id, reason:"Reviewed evidence; follow-up tracked" }, other);
  assert.equal(value.acceptanceDecision.by, other.id);
  assert.equal(value.history.at(-1).action, "accept");
  assert.throws(() => flow.run({ action:"reopen", id:item.id, reason:"Try again" }, other), /Only a user/);
  assert.throws(() => flow.run({ action:"reopen", id:item.id }, user), /reason/i);
  const history = value.history;
  value = flow.run({ action:"reopen", id:item.id, reason:"Need definitive result" }, user);
  assert.equal(value.state, "Planning");
  assert.equal(value.outcome, undefined);
  assert.equal(value.acceptanceDecision, undefined);
  assert.deepEqual(value.evidence, ["run:123", "functional:pending"]);
  assert.deepEqual(value.history.slice(0, -1), history);
  assert.equal(value.history.at(-1).from, "Done");
});

test("release, Blocked reason and worker creation rules", () => {
  const flow = lifecycle();
  for (const forged of [{ owner:"label" }, { ownerId:worker.id }, { projectId:"project" }, { reviewerIds:[worker.id] },
    { history:[] }, { state:"WIP" }]) {
    assert.throws(() => flow.run({ action:"create", item:{ ...item, ...forged } }));
  }
  flow.run({ action:"create", item });
  flow.run({ action:"claim", id:item.id });
  assert.throws(() => flow.run({ action:"transition", id:item.id, state:"Blocked" }), /reason/);
  let value = flow.run({ action:"transition", id:item.id, state:"Blocked", blockedReason:"Waiting on API" });
  assert.equal(value.history.at(-1).reason, "Waiting on API");
  assert.throws(() => flow.run({ action:"release", id:item.id }), /reason/i);
  assert.throws(() => flow.run({ action:"release", id:item.id, reason:"handoff" }, other), /owned/);
  value = flow.run({ action:"release", id:item.id, reason:"handoff" });
  assert.equal(value.state, "Planning");
  assert.equal(value.ownerId, undefined);
  assert.equal(value.owner, undefined);
  assert.equal(value.blockedReason, undefined);
  value = flow.run({ action:"claim", id:item.id }, other);
  assert.equal(value.ownerId, other.id);
});

test("enrolled hierarchy supports depth four but rejects cycles, project drift, mixing and worker planning powers", () => {
  const flow = lifecycle("# Keep this manual plan.\n");
  const roles = ["direction", "feature", "idea", "task", "task"];
  roles.forEach((developmentKind, index) => flow.run({action:"create",item:{...item,id:`node-${index}`,
    kind:index===1 ? "UserStory" : "Task", developmentKind, projectId:"project-one",
    ...(index ? {parentId:`node-${index-1}`} : {})}},user));
  const current = id => flow.read().items.find(value=>value.id===id);
  assert.equal(current("node-4").parentId,"node-3");
  assert(flow.markdown().startsWith("# Keep this manual plan.\n"));
  for (const replacement of [
    {...current("node-0"),parentId:"node-4"},
    {...current("node-0"),dependsOn:["node-4"]},
    {...current("node-2"),projectId:"other-project"},
    {...current("node-2"),parentId:"missing"},
    {...current("node-2"),developmentKind:undefined},
  ]) assert.throws(()=>flow.run({action:"edit",item:replacement},user),/cycle|Project|missing|mix/i);
  flow.run({action:"create",item:{...item,id:"legacy",kind:"UserStory",projectId:"project-one"}},user);
  assert.throws(()=>flow.run({action:"edit",item:{...current("node-2"),parentId:"legacy"}},user),/mix/);
  assert.throws(()=>flow.run({action:"edit",item:{...current("legacy"),dependsOn:["node-4"]}},user),/mix/);
  for (const fields of [{developmentKind:"task",projectId:"project-one"}, {dependsOn:[]},
    {plannedStart:"2026-01-01",plannedEnd:"2026-01-02"}, {monitoring:{endCondition:"Report only"}}]) {
    assert.throws(()=>flow.run({action:"create",item:{...item,id:"worker-plan",...fields}}),/Only users|protected/);
  }
  const claimed = flow.run({action:"claim",id:"node-4"});
  assert.throws(()=>flow.run({action:"edit",item:{...claimed,developmentKind:"idea"}}),/protected/);
  assert.throws(()=>flow.run({action:"edit",item:{...claimed,developmentKind:undefined}}),/protected/);
  assert.throws(()=>flow.run({action:"delete",id:"node-0",reason:"Has descendants"},user),/child/);
});

test("every enrolled ancestor requires explicit completion and acceptance; accepted ancestors protect descendants", () => {
  const flow = lifecycle();
  const roles = ["direction", "feature", "idea", "task", "task"];
  roles.forEach((developmentKind,index)=>flow.run({action:"create",item:{...item,id:`node-${index}`,
    developmentKind,projectId:"project-one",reviewerIds:[worker.id],
    ...(index ? {parentId:`node-${index-1}`} : {})}},user));
  const current = id => flow.read().items.find(value=>value.id===id);
  const finish = id => flow.run({action:"edit",item:{...current(id),state:"Done",outcome:"Success",evidence:["test://exact"]}},user);
  assert.throws(()=>finish("node-0"),/descendant/);
  finish("node-4");
  assert.throws(()=>finish("node-3"),/descendant/);
  assert.throws(()=>flow.run({action:"accept",id:"node-4",reason:"Delegated worker review"}),/Workers cannot review/);
  for (let index=4;index>=0;index--) {
    if(index!==4) finish(`node-${index}`);
    flow.run({action:"accept",id:`node-${index}`,reason:"Independent review"},user);
    if(index) assert.equal(current(`node-${index-1}`).state,"Planning","no inferred parent completion");
  }
  for (const command of [
    {action:"reopen",id:"node-4",reason:"New attempt"},
    {action:"delete",id:"node-4",reason:"Remove accepted descendant"},
    {action:"create",item:{...item,id:"new-child",developmentKind:"task",projectId:"project-one",parentId:"node-4"}},
  ]) assert.throws(()=>flow.run(command,user),/Reopen.*ancestors/);
  for(let index=0;index<4;index++) flow.run({action:"reopen",id:`node-${index}`,reason:"Review descendants again"},user);
  flow.run({action:"reopen",id:"node-4",reason:"New evidence"},user);
  flow.run({action:"delete",id:"node-4",reason:"Retire leaf"},user);
  flow.run({action:"delete",id:"node-3",reason:"Retire parent"},user);
  assert.throws(()=>flow.run({action:"restore",id:"node-4",reason:"Restore leaf first"},user),/deleted|Restore the parent/);
  flow.run({action:"restore",id:"node-3",reason:"Restore parent first"},user);
  assert.equal(flow.run({action:"restore",id:"node-4",reason:"Restore leaf"},user).state,"Planning");
});

test("collaboration and monitoring contracts validate bounded metadata without granting owner or reviewer powers", () => {
  for (const invalid of [{ description:"" }, { description:"x".repeat(16001) }, { icon:'bug" onclick="unsafe' },
    { collaboratorIds:["Just a name"] }, { collaboratorIds:[other.id,other.id] },
    { collaboratorIds:Array.from({length:21},(_,i)=>`chat:${i}`) }, { collaboratorIds:[worker.id], ownerId:worker.id },
    { monitoring:{} }, { monitoring:[] }, { monitoring:{ until:"2026-02-30T00:00:00Z" } },
    { monitoring:{ until:"2026-11-04" } }, { monitoring:{ endCondition:" " } },
    { monitoring:{ endCondition:"x".repeat(8001) } }, { monitoring:{ autoComplete:true,endCondition:"Finish" } }]) {
    assert.throws(()=>validateNoteWorkItem({...item,...invalid}),JSON.stringify(invalid).slice(0,100));
  }
  for(const icon of workItemIcons)assert.equal(validateNoteWorkItem({...item,icon}).icon,icon);
  const flow=lifecycle();
  assert.throws(()=>flow.run({action:"create",item:{...item,collaboratorIds:[other.id]}}),/Only users/);
  let value=flow.run({action:"create",item:{...item,icon:"eye",description:"Inspect <script> as literal text",
    collaboratorIds:[other.id],monitoring:{until:"2020-01-01T00:00:00Z",endCondition:"Report observed sample and stop"}}},user);
  assert.equal(value.state,"Planning","a past observation deadline is a contract, not automatic completion");
  value=flow.run({action:"claim",id:item.id});
  assert.throws(()=>flow.run({action:"claim",id:item.id},other),/another actor/);
  assert.throws(()=>flow.run({action:"transition",id:item.id,state:"Done",outcome:"Success",evidence:["collaborator"]},other),/owned/);
  for(const changes of [{description:"Changed"},{icon:"bug"},{collaboratorIds:[]},{monitoring:{endCondition:"Forever-ish"}}]){
    assert.throws(()=>flow.run({action:"edit",item:{...value,...changes}}),/protected/);
  }
  value=flow.run({action:"transition",id:item.id,state:"Done",outcome:"Unsure",evidence:["test://inconclusive-window"]});
  assert.throws(()=>flow.run({action:"accept",id:item.id,reason:"I collaborated"},other),/reviewer/);
  assert.equal(value.acceptanceDecision,undefined);
  assert.equal(value.monitoring.endCondition,"Report observed sample and stop");
});

test("attempt display splits only explicit reopen and keeps prior outcome, verification and acceptance audit",()=>{
  const context={window:{addEventListener(){}},esc:value=>String(value??"")};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,"../src/webview/panel/22-note-todo.js"),"utf8"),context);
  assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify(noteTodoIcons)",context)),workItemIcons);
  const flow=lifecycle();
  flow.run({action:"create",item});
  flow.run({action:"claim",id:item.id});
  flow.run({action:"transition",id:item.id,state:"Done",outcome:"Unsure",evidence:["test://uncertain"]});
  flow.run({action:"accept",id:item.id,reason:"Accept an explicitly inconclusive finding"},user);
  flow.run({action:"reopen",id:item.id,reason:"New evidence requires a second attempt"},user);
  flow.run({action:"claim",id:item.id});
  flow.run({action:"claim",id:item.id});
  const value=flow.run({action:"transition",id:item.id,state:"Done",outcome:"Failed",evidence:["test://failed"]});
  const attempts=context.noteTodoAttempts(value);
  assert.equal(attempts.length,2);
  assert(attempts[0].some(event=>event.action==="accept"));
  assert(attempts[0].some(event=>event.changes?.some(change=>change.field==="outcome"&&change.after==='"Unsure"')));
  assert.equal(attempts[1][0].action,"reopen");
  assert(attempts[1].some(event=>event.changes?.some(change=>change.field==="outcome"&&change.after==='"Failed"')));
  assert.equal(value.acceptanceDecision,undefined);
  assert.deepEqual(value.evidence,["test://uncertain","test://failed"]);
  assert.equal(context.noteTodoAttempts(item).length,0,"manual items have no invented attempt");
});

test("user accepts only Done with evidence and explicit reason, never inferred from Success", () => {
  const flow = lifecycle();
  flow.run({ action:"create", item });
  assert.throws(() => flow.run({ action:"accept", id:item.id, reason:"approved" }, user), /Done/);
  flow.run({ action:"claim", id:item.id });
  assert.throws(() => flow.run({ action:"transition", id:item.id, state:"Done", outcome:"Success" }), /evidence/);
  assert.throws(() => flow.run({ action:"transition", id:item.id, state:"Done", outcome:"Success", evidence:["log"] }, other), /owned/);
  let value = flow.run({ action:"transition", id:item.id, state:"Done", outcome:"Success", evidence:["log"] });
  assert.equal(value.acceptanceDecision, undefined);
  value = flow.run({ action:"accept", id:item.id, reason:"Reviewed exact criteria and log" }, user);
  assert.equal(value.acceptanceDecision.by, user.id);
  assert.equal(value.acceptanceDecision.at, value.history.at(-1).at);
  assert.throws(() => flow.run({ action:"accept", id:item.id, reason:"again" }, user), /already accepted/);
});

test("user edits can revise the contract and report Done without accepting it", () => {
  const flow = lifecycle();
  let value = flow.run({ action:"create", item }, user);
  value = flow.run({ action:"edit", item:{ ...value, goal:"Updated goal", scope:"Updated scope",
    acceptance:["Updated exact criteria"], state:"Done", outcome:"Failed", evidence:["failure-log"] },
  reason:"User revised contract and recorded observed failure" }, user);
  assert.equal(value.state, "Done");
  assert.equal(value.outcome, "Failed");
  assert.equal(value.acceptanceDecision, undefined);
  assert.equal(value.history.at(-1).from, "Planning");
  assert.equal(value.history.at(-1).to, "Done");
  assert.equal(value.goal, "Updated goal");
});

test("user draft audit fields never replace authoritative history or forge acceptance", () => {
  const flow = lifecycle();
  const draft = flow.run({ action:"create", item }, user);
  const claimed = flow.run({ action:"claim", id:item.id });
  let value = flow.run({ action:"edit", item:{ ...draft, state:"WIP", ownerId:worker.id, owner:worker.id,
    history:[{ at:"2026-01-01T00:00:00Z", actorId:"forged", action:"accept" }],
    acceptanceDecision:{ by:"forged", at:"2026-01-01T00:00:00Z", decision:"accepted" } } }, user);
  assert.deepEqual(value.history.slice(0, -1), claimed.history);
  assert.equal(value.acceptanceDecision, undefined);
  const history = value.history;
  value = flow.run({ action:"edit", item:{ ...value, state:"Done", outcome:"Success", evidence:["log"],
    history:[], acceptanceDecision:{ by:"forged", at:"2026-01-01T00:00:00Z", decision:"accepted" } } }, user);
  assert.deepEqual(value.history.slice(0, -1), history);
  assert.equal(value.acceptanceDecision, undefined);
});

// These fixtures exercise reported data, not the execution or acceptance of any test layer.
for (const layer of ["unit", "functional", "e2e"]) {
  for (const status of ["passed", "failed", "blocked", "not-run", "not-applicable"]) {
    test(`verification ${layer}/${status} survives canonical serialization and explicit reopen`, () => {
      const verification = [{ layer, status,
        evidence:[`fixture://${layer}/${status}/observed`, "literal <log> with `code` and 中文"],
        reason:`  ${layer}/${status}: reported reason\nKeep \"quoted\" detail exactly.  ` }];
      const snapshot = JSON.parse(JSON.stringify(verification));
      const note = "---\r\ntitle: Verification fixture\r\n---\r\n\r\nUnrelated note text.\r\n";
      const written = upsertNoteWorkItem(note, readNoteWorkItems(note).digest, { ...item, verification });
      assert(written.startsWith(note), "canonical write preserves unrelated Note content");
      assert.deepEqual(readNoteWorkItems(written).items[0].verification, snapshot);
      assert.equal(upsertNoteWorkItem(written, readNoteWorkItems(written).digest,
        readNoteWorkItems(written).items[0]), written, "canonical write/read is byte-stable");
      assert.deepEqual(verification, snapshot, "serialization never changes caller records");

      const flow = lifecycle(note);
      let value = flow.run({ action:"create", item:{ ...item, verification } }, user);
      const creation = value.history.at(-1).changes.find(change => change.field === "verification");
      assert.deepEqual(JSON.parse(creation.after), snapshot);
      assert.equal(creation.before, undefined);
      flow.run({ action:"claim", id:item.id });
      value = flow.run({ action:"transition", id:item.id, state:"Blocked", blockedReason:"Fixture dependency" });
      assert.deepEqual(value.verification, snapshot);
      value = flow.run({ action:"transition", id:item.id, state:"OnHold", reason:"Fixture review pending" });
      assert.deepEqual(value.verification, snapshot);
      const outcome = status === "failed" ? "Failed" : status === "passed" ? "Success" : "Unsure";
      value = flow.run({ action:"transition", id:item.id, state:"Done", outcome, evidence:["fixture://attempt-1/outcome"], verification });
      assert.equal(value.outcome, outcome);
      assert.equal(value.acceptanceDecision, undefined, "a reported result is not user acceptance");
      assert.deepEqual(value.verification, snapshot);
      flow.run({ action:"accept", id:item.id, reason:"Fixture explicit user decision, not inferred passing" }, user);
      const terminal = flow.read().items[0];
      value = flow.run({ action:"reopen", id:item.id, reason:"Fixture new attempt" }, user);
      assert.equal(value.state, "Planning");
      assert.equal(value.outcome, undefined);
      assert.equal(value.acceptanceDecision, undefined);
      assert.deepEqual(value.verification, snapshot, "reopen retains historical reports without relabeling them");
      assert.deepEqual(value.evidence, terminal.evidence);
      assert.deepEqual(value.history.slice(0, -1), terminal.history);
      assert(!value.history.at(-1).changes.some(change => change.field === "verification"),
        "reopen creates no fresh verification claim");

      flow.run({ action:"claim", id:item.id });
      const fresh = [{ layer, status:"not-run", evidence:[], reason:"New attempt has not executed this layer" }];
      value = flow.run({ action:"transition", id:item.id, state:"WIP", verification:fresh });
      assert.deepEqual(value.verification, fresh);
      const change = value.history.at(-1).changes.find(change => change.field === "verification");
      assert.deepEqual(JSON.parse(change.before), snapshot, "replacement retains raw previous report in audit");
      assert.deepEqual(JSON.parse(change.after), fresh);
      const reread = readNoteWorkItems(flow.markdown()).items[0];
      assert.deepEqual(reread, value, "all lifecycle and verification audit fields survive canonical read");
      assert.deepEqual(reread.history.slice(0, terminal.history.length), terminal.history);
    });
  }
}

test("verification absence and empty reports never default to passed", () => {
  for (const fields of [{}, { verification:[] }, ...["unit", "functional", "e2e"].flatMap(layer => [
    { verification:[{ layer, status:"not-run", evidence:[], reason:"Not executed" }] },
    { verification:[{ layer, status:"blocked", evidence:[] }] },
    { verification:[{ layer, status:"not-applicable", evidence:[], reason:"No applicable surface in fixture" }] },
  ])]) {
    const flow = lifecycle();
    flow.run({ action:"create", item:{ ...item, ...fields } }, user);
    flow.run({ action:"claim", id:item.id });
    let value = flow.run({ action:"transition", id:item.id, state:"Done", outcome:"Unsure", evidence:["fixture://unverified-outcome"] });
    assert.deepEqual(value.verification, fields.verification);
    assert.equal(value.acceptanceDecision, undefined);
    value = flow.run({ action:"reopen", id:item.id, reason:"Still needs verification" }, user);
    assert.deepEqual(value.verification, fields.verification);
    assert.equal(value.acceptanceDecision, undefined);
  }
});

test("invalid verification rejects canonical and lifecycle writes without changing the Note", () => {
  const flow = lifecycle("Unrelated Note text.\n");
  flow.run({ action:"create", item:{ ...item,
    verification:[{ layer:"functional", status:"failed", evidence:["fixture://retained-failure"], reason:"Observed failure" }] } }, user);
  flow.run({ action:"claim", id:item.id });
  const before = flow.markdown();
  const stored = flow.read();
  const invalid = [null, {}, ...["unit", "functional", "e2e"].flatMap(layer => [
    ...[undefined, "", " \n ", 7].map(reason => [{ layer, status:"not-applicable", evidence:[], ...(reason === undefined ? {} : { reason }) }]),
    ...["passed", "failed"].map(status => [{ layer, status, evidence:[] }]),
    ...["PASSED", "unknown", "", null].map(status => [{ layer, status, evidence:["fixture://invalid"] }]),
    [{ layer, evidence:[] }],
    [{ layer, status:"not-run", evidence:"not-a-list" }],
    [{ layer, status:"not-run", evidence:[""] }],
  ]), ...["integration", "E2E", "", null].map(layer => [{ layer, status:"not-run", evidence:[] }]),
    [{ status:"not-run", evidence:[] }]];
  for (const verification of invalid) {
    // Include a valid report before each malformed record: validation must not partially commit it.
    const candidate = Array.isArray(verification)
      ? [{ layer:"unit", status:"passed", evidence:["fixture://must-not-commit"] }, ...verification] : verification;
    assert.throws(() => upsertNoteWorkItem(before, stored.digest, { ...stored.items[0], verification:candidate }));
    assert.throws(() => flow.run({ action:"edit", item:{ ...stored.items[0], verification:candidate } }));
    assert.throws(() => flow.run({ action:"transition", id:item.id, state:"Done", outcome:"Success",
      evidence:["fixture://must-not-commit"], verification:candidate }));
    assert.equal(flow.markdown(), before, "failed write leaves the stored Note byte-for-byte unchanged");
    assert.deepEqual(flow.read(), stored, "digest, state, failure, reason, evidence and audit remain unchanged");
  }
});

test("strict extended validation and dependency graph reject invalid writes atomically", () => {
  for (const fields of [
    { plannedStart:"2026-02-29", plannedEnd:"2026-03-01" }, { plannedStart:"2026-01-01" },
    { plannedStart:"2026-03-02", plannedEnd:"2026-03-01" }, { plannedStart:"2026-1-01", plannedEnd:"2026-01-02" },
    { dependsOn:"one" }, { dependsOn:["one", "one"] }, { ownerId:" " }, { reviewerIds:[2] }, { links:[false] },
    { verification:[{ layer:"unit", status:"passed", evidence:[] }] },
    { verification:[{ layer:"unit", status:"not-applicable", evidence:[] }] },
    { verification:[{ layer:"unit", status:"not-run", evidence:[], forged:true }] },
    { history:[{ at:"yesterday", actorId:"a", action:"edit" }] },
    { history:[{ at:"2026-02-30T00:00:00Z", actorId:"a", action:"edit" }] },
    { acceptanceDecision:{ by:"a", at:"2026-01-01T00:00:00Z", decision:"accepted" } },
  ]) assert.throws(() => validateNoteWorkItem({ ...item, ...fields }), JSON.stringify(fields));
  const flow = lifecycle();
  flow.run({ action:"create", item }, user);
  const before = flow.markdown();
  assert.throws(() => flow.run({ action:"create", item:{ ...item, id:"two", dependsOn:["missing"] } }, user), /Missing/);
  assert.throws(() => flow.run({ action:"edit", item:{ ...flow.read().items[0], dependsOn:["one"] } }, user), /cycle/);
  assert.equal(flow.markdown(), before);
  flow.run({ action:"create", item:{ ...item, id:"two", dependsOn:["one"], plannedStart:"2028-02-29", plannedEnd:"2028-03-01" } }, user);
  assert.throws(() => flow.run({ action:"edit", item:{ ...flow.read().items[0], dependsOn:["two"] } }, user), /cycle/);
  assert.throws(() => flow.run({ action:"claim", id:"one", role:"user" }), /Unknown/);
  assert.throws(() => flow.run({ action:"claim", id:"one" }, { ...worker, role:"admin" }), /role/);
  for (const command of [null, [], "claim", {}, { action:"claim", id:5 }, { action:"transition", id:"one", state:["WIP"] }]) {
    assert.throws(() => flow.run(command));
  }
});

test("state x actor transition matrix follows documented owner and terminal/outcome rules", () => {
  const states = ["Planning", "WIP", "Blocked", "OnHold", "Done"];
  const nonterminal = states.filter(state => state !== "Done");
  const owners = [user, worker];
  const outcomes = ["Success", "Failed", "Unsure"];
  let checked = 0;
  function seeded(state, owner) {
    const flow = lifecycle();
    flow.run({ action:"create", item:{ ...item, evidence:["baseline:evidence"],
      verification:[{ layer:"unit", status:"passed", evidence:["baseline:verification"] }] } }, user);
    flow.run({ action:"claim", id:item.id }, owner);
    if (state !== "WIP") flow.run({ action:"transition", id:item.id, state,
      ...(state === "Blocked" ? { blockedReason:"Baseline dependency" } : {}),
      ...(state === "OnHold" ? { reason:"Baseline review hold" } : {}),
      ...(state === "Done" ? { outcome:"Unsure", evidence:["baseline:done"] } : {}) }, owner);
    return flow;
  }
  function transition(state, outcome) {
    return { action:"transition", id:item.id, state,
      ...(state === "Blocked" ? { blockedReason:"Waiting for dependency" } : {}),
      ...(state === "OnHold" ? { reason:"Awaiting user decision" } : {}),
      ...(state === "Done" ? { outcome, evidence:["transition:evidence"] } : {}) };
  }

  // The documented contract allows an owner to transition any nonterminal item.
  // Done requires an explicit result and evidence; all three declared outcomes
  // are valid reports, not acceptance decisions.
  for (const from of nonterminal) for (const actor of owners) {
    for (const to of nonterminal) {
      const flow = seeded(from, actor);
      const before = flow.read().items[0];
      const value = flow.run(transition(to), actor);
      assert.equal(value.id, before.id, `${actor.role} ${from}->${to} keeps stable identity`);
      assert.equal(value.state, to, `${actor.role} ${from}->${to}`);
      assert.equal(value.history.at(-1).from, from);
      assert.equal(value.history.at(-1).to, to);
      assert.equal(value.history.at(-1).actorId, actor.id);
      assert.deepEqual(value.evidence, ["baseline:evidence"]);
      assert.deepEqual(value.verification, before.verification);
      assert.equal(value.outcome, undefined);
      assert.equal(value.acceptanceDecision, undefined);
      if (to === "Blocked") assert.equal(value.blockedReason, "Waiting for dependency");
      else assert.equal(value.blockedReason, undefined);
      checked++;
    }
    for (const outcome of outcomes) {
      const flow = seeded(from, actor);
      const before = flow.read().items[0];
      const value = flow.run(transition("Done", outcome), actor);
      assert.equal(value.id, before.id, `${actor.role} ${from}->Done keeps stable identity`);
      assert.equal(value.state, "Done");
      assert.equal(value.outcome, outcome);
      assert.equal(value.acceptanceDecision, undefined, "reporting an outcome is not acceptance");
      assert.deepEqual(value.evidence, ["baseline:evidence", "transition:evidence"]);
      assert.deepEqual(value.verification, before.verification);
      assert.equal(value.history.at(-1).from, from);
      assert.equal(value.history.at(-1).to, "Done");
      checked++;
    }
  }

  // Done is terminal for transition commands; nonowners cannot mutate any
  // nonterminal state. Rejected commands must leave the entire serialized Note
  // unchanged, including state, history/attempt events, evidence and verification.
  for (const actor of owners) for (const to of states) {
    const flow = seeded("Done", actor);
    const before = flow.read().items[0];
    const markdown = flow.markdown();
    assert.throws(() => flow.run(transition(to, "Success"), actor), /Done Work Items must be reopened/);
    assert.equal(flow.markdown(), markdown);
    const after = flow.read().items[0];
    assert.equal(after.id, before.id);
    assert.equal(after.state, before.state);
    assert.deepEqual(after.history, before.history);
    assert.deepEqual(after.evidence, before.evidence);
    assert.deepEqual(after.verification, before.verification);
    checked++;
  }
  for (const from of nonterminal) for (const actor of owners) {
    const owner = actor === worker ? user : worker;
    const flow = seeded(from, owner);
    const before = flow.read().items[0];
    const markdown = flow.markdown();
    assert.throws(() => flow.run(transition("WIP"), actor), /owned by this actor/);
    assert.equal(flow.markdown(), markdown);
    const after = flow.read().items[0];
    assert.equal(after.id, before.id);
    assert.equal(after.state, before.state);
    assert.deepEqual(after.history, before.history);
    assert.deepEqual(after.evidence, before.evidence);
    assert.deepEqual(after.verification, before.verification);
    checked++;
  }
  assert.equal(checked, 74);
});

test("legacy blocks keep no inferred history and unrelated raw Markdown stays byte-identical", () => {
  const prefix = "\uFEFF---\r\ntitle: Manual\r\n---\r\n# Keep  spaces  \r\n";
  const legacy = "```pkm-work-item\r\n" + JSON.stringify(item) + "\r\n```\r\n";
  const untouched = "~~~pkm-work-item\r\n" + JSON.stringify({ ...item, id:"untouched", owner:"legacy label" }) + "\r\n~~~\r\n";
  const suffix = "\r\nManual tail  \r\n";
  const flow = lifecycle(prefix + legacy + untouched + suffix);
  assert.equal(flow.read().items[0].history, undefined);
  assert.throws(() => flow.run({ action:"claim", id:"untouched" }), /Legacy/);
  flow.run({ action:"claim", id:"one" });
  assert(flow.markdown().startsWith(prefix));
  assert(flow.markdown().endsWith(untouched + suffix));
  assert.equal(flow.read().items[0].history.length, 1);
  assert.equal(flow.read().items[1].history, undefined);
  assert.throws(() => commandNoteWorkItem(flow.markdown(), readNoteWorkItems("").digest, { action:"claim", id:"one" }, worker), /Note changed/);
  assert.deepEqual(readNoteWorkItems(upsertNoteWorkItem("", readNoteWorkItems("").digest, item)).items, [item]);
});

test("shared lock gives exactly one competing claim; MCP cannot escalate and discovery preserves explicit pagination", async t => {
  const root = fs.mkdtempSync(path.join(__dirname, ".note-lifecycle-"));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  store.setStorePath(root);
  store.noteUpsert({ slug:"Plan", title:"Plan", content:"# Manual", type:"todo", tags:[] });
  let read = store.noteWorkItemsRead("Plan");
  read = store.noteWorkItemCommand("Plan", read.digest, { action:"create", item }, user);
  const request = { operation:"work-item-command", area:"notes", path:"Plan.md", expectedDigest:read.digest,
    command:{ action:"claim", id:item.id }, actor:{ id:"forged-user", role:"user" } };
  const results = await Promise.all([bridge(root, request), bridge(root, request)]);
  assert.equal(results.filter(result => result.code === 0).length, 1, JSON.stringify(results));
  assert.match(results.find(result => result.code !== 0).stderr, /Note changed/);
  read = store.noteWorkItemsRead("Plan");
  assert.equal(read.items[0].ownerId, "mcp:external");
  assert.equal(read.items[0].history.at(-1).actorId, "mcp:external");
  const denied = await bridge(root, { ...request, expectedDigest:read.digest,
    operation:"work-item-upsert", item:{ ...read.items[0], acceptance:["lowered"] } });
  assert.notEqual(denied.code, 0);
  assert.match(denied.stderr, /protected/);
  fs.writeFileSync(path.join(root, "notes", "Malformed.md"), "~~~pkm-work-item\nnot json\n~~~\n");
  store.noteUpsert({ slug:"Plain", title:"Plain", content:"- [ ] not explicit", type:"general", tags:[] });
  const discovered = store.noteWorkItemNotes("", 20).notes;
  assert.equal(discovered.length, 2);
  assert.equal(discovered.find(note => note.slug === "Plan").count, 1);
  assert.match(discovered.find(note => note.slug === "Malformed").error, /Invalid Work Item JSON/);
  assert.equal(store.noteWorkItemNotes("Plan", 1).notes.length, 1);
  assert.equal(store.noteWorkItemNotes("Plain", 1).notes.length, 0);
  assert.equal(store.noteWorkItemNotes("", 1).truncated, true);
  assert.equal(store.noteWorkItemNotes("", 1000).truncated, false);
  assert.equal(store.noteWorkItemNotes("", 1001).truncated, false);
  const notesRoot = path.join(root, "notes");
  for (let index = 0; index < 1001; index++) {
    fs.writeFileSync(path.join(notesRoot, `Board-${index}.md`),
      `---\ntitle: Board ${index}\ntype: todo\ndocumentKind: todo-board\n---\n`);
  }
  const completeDiscovery = store.noteWorkItemNotes("", Number.MAX_SAFE_INTEGER);
  assert.equal(completeDiscovery.truncated, false);
  assert.equal(completeDiscovery.notes.length, 1003);
  const secondPage = store.noteWorkItemNotes("", 100, 1000);
  assert.deepEqual(secondPage.notes, completeDiscovery.notes.slice(1000));
  assert.equal(secondPage.truncated, false);
  assert.equal(secondPage.next_offset, null);
  const middlePage = store.noteWorkItemNotes("", 100, 900);
  assert.deepEqual(middlePage.notes, completeDiscovery.notes.slice(900, 1000));
  assert.equal(middlePage.truncated, true);
  assert.equal(middlePage.next_offset, 1000);
  assert.throws(() => store.noteWorkItemNotes("", 100, -1), /safe non-negative offset/);
  const discovery = await bridge(root, { operation:"work-item-notes", area:"notes", path:"_discovery.md", query:"Plan", limit:1 });
  assert.equal(discovery.code, 0, discovery.stderr);
  assert.equal(JSON.parse(discovery.stdout).notes[0].slug, "Plan");
  read = store.noteWorkItemCommand("Plan", read.digest, { action:"create", item:{ ...item, id:"competing" } }, user);
  const claim = actorId => new Promise((resolve, reject) => {
    const script = `
      const store = require(process.argv[1]);
      store.setStorePath(process.argv[2]);
      try {
        console.log(JSON.stringify(store.noteWorkItemCommand("Plan", process.argv[3],
          {action:"claim", id:"competing"}, {id:process.argv[4], role:"worker"})));
      } catch (error) { console.error(error.message); process.exitCode = 1; }
    `;
    const child = spawn(process.execPath, ["-e", script, path.resolve(__dirname, "../dist/knowledge/filestore"), root, read.digest, actorId],
      { stdio:["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stdout.resume();
    child.stderr.on("data", data => { stderr += data; });
    child.once("error", reject);
    child.once("close", code => resolve({ code, stderr, actorId }));
  });
  const competing = await Promise.all([claim(worker.id), claim(other.id)]);
  assert.equal(competing.filter(result => result.code === 0).length, 1, JSON.stringify(competing));
  assert.match(competing.find(result => result.code !== 0).stderr, /Note changed/);
  assert.equal(store.noteWorkItemsRead("Plan").items.find(value => value.id === "competing").ownerId,
    competing.find(result => result.code === 0).actorId);
  fs.mkdirSync(path.join(root, "notes", "System"));
  fs.writeFileSync(path.join(root, "notes", "System", "Rules.md"), "Protected");
  assert.throws(() => store.noteWorkItemCommand("System/Rules", readNoteWorkItems("Protected").digest, { action:"create", item }, user), /read-only/);
});
