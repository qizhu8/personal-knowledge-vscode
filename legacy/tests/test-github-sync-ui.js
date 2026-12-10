#!/usr/bin/env node
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const source = fs.readFileSync(path.join(__dirname, "..", "src", "webview", "panel", "46-github-sync.js"), "utf8");
const coreSource = fs.readFileSync(path.join(__dirname, "..", "src", "webview", "panel", "00-core.js"), "utf8");
const styles = fs.readFileSync(path.join(__dirname, "..", "src", "webview", "panel.css"), "utf8");
const extensionSource = fs.readFileSync(path.join(__dirname, "..", "src", "extension.ts"), "utf8");
const requests = [];
const context = vm.createContext({
  ask: (command, payload) => requests.push({ command, payload }),
  esc: value => String(value),
  uiIcon: (_name, label) => label,
  Map,
  Set,
  document: { querySelector: () => null, querySelectorAll: () => [], getElementById: () => null },
  state: { tab: 'other' },
  vscode: { postMessage: () => {} },
  pendingActionButtons: new Map(),
  setTimeout: () => 1,
  clearTimeout: () => {},
});
vm.runInContext(coreSource.match(/function fileSelectorCategoryTree\(items\) \{[\s\S]*?\n\}/)[0],context);
vm.runInContext(source, context);
assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify(githubSyncDefaultSelection().public.profiles)",context)),{items:[],folders:[]});
assert.deepEqual(JSON.parse(vm.runInContext("JSON.stringify(githubSyncDefaultSelection().private.profiles)",context)),{items:[],folders:[]});
assert.doesNotMatch(vm.runInContext("githubSyncPrivacyTree({}, 'public')",context),/User \/ Agent Profiles/);
assert.match(vm.runInContext("githubSyncPrivacyTree({}, 'private')",context),/User \/ Agent Profiles/);
const fixedNow = Date.parse("2026-10-20T12:00:00Z");
context.fixedNow = fixedNow;
for (const [minutes, expected] of [[0, "0 h 0 min ago"], [59, "0 h 59 min ago"], [60, "1 h 0 min ago"], [1501, "25 h 1 min ago"]]) {
  context.ageAt = new Date(fixedNow - minutes * 60000).toISOString();
  assert.equal(vm.runInContext("githubSyncRelativeAge(ageAt, fixedNow)", context), expected);
}
assert.equal(vm.runInContext("githubSyncRelativeAge('invalid', fixedNow)", context), "");
assert.equal(vm.runInContext("githubSyncRelativeAge('2026-10-20T12:01:00Z', fixedNow)", context), "clock ahead");
assert.match(vm.runInContext("githubSyncLastTime('2026-10-20T10:00:00Z')", context), /<time datetime=.*data-github-sync-age=/);
assert.equal(vm.runInContext("githubSyncLastTime()", context), "Never synchronized");
assert.match(vm.runInContext("githubSyncLastTime('invalid')", context), /invalid recorded timestamp/);
const ageNode = { dataset: { githubSyncAge: new Date(Date.now() - 61 * 60000).toISOString() }, textContent: "" };
context.document.querySelectorAll = () => [ageNode];
vm.runInContext("githubSyncUpdateAges()", context);
assert.equal(ageNode.textContent, "1 h 1 min ago", "age refresh touches only the dedicated text node, never rerenders drafts");
context.document.querySelectorAll = () => [];
assert.match(vm.runInContext("githubSyncPhaseDiagram('', 'scheduled')", context), /github-sync-phase-current " aria-hidden="true">Scheduled</,
  "a scheduled snapshot without a phase must not claim that Sync failed");
assert.doesNotMatch(vm.runInContext("githubSyncPhaseDiagram('', 'scheduled')", context), /Sync failed/);
for (const phase of ['', 'unrecognized-phase']) {
  context.unavailablePhase = phase;
  const diagram = vm.runInContext("githubSyncPhaseDiagram(unavailablePhase, 'syncing')", context);
  assert.match(diagram, /Sync in progress - phase details unavailable/);
  assert.match(diagram, /current" data-phase="phase-unavailable"/,
    "missing phase details get an explicit active indicator, not an all-grey diagram");
  assert.doesNotMatch(diagram, /done" data-phase=/,
    "an unavailable phase must not fabricate completed Git steps");
}
const queuedDiagram = vm.runInContext("githubSyncPhaseDiagram('waiting-for-lock', 'queued')", context);
assert.match(queuedDiagram, /Queued - waiting for sync worker/);
assert.match(queuedDiagram, /current" data-phase="queued"/);
assert.doesNotMatch(queuedDiagram, /current" data-phase="waiting-for-lock"/,
  "a queued worker is not yet waiting on the Git lock");
assert.match(vm.runInContext("githubSyncPhaseDiagram('resolve-conflicts', 'partial')", context),
  /Partially synchronized: other content continues syncing/);
assert.strictEqual(vm.runInContext("githubSyncEffectiveStatus({lastSync:{entityBases:{pending:'base'}}}, {status:'scheduled'}, {}, false)", context), "partial");
assert.match(vm.runInContext("githubSyncPhaseDiagram('', 'paused')", context), /Auto sync off/);
assert.match(vm.runInContext("githubSyncPhaseDiagram('', 'error')", context), />Sync failed</,
  "genuine failures without phase metadata must remain visible");
const initialCards = vm.runInContext(`(() => {
  const previous = githubSyncData;
  githubSyncData = {targets:[
    {id:'primary',name:'Primary Backup',automation:{enabled:true,initialSyncCompleted:true}},
    {id:'share',name:'CreativeGen Share',automation:{enabled:true,initialSyncCompleted:true}},
  ],runtime:{}};
  const cards = githubSyncCards();
  githubSyncData = previous;
  return cards;
})()`, context);
assert.equal((initialCards.match(/github-sync-phase-current " aria-hidden="true">Scheduled</g) || []).length, 2,
  "both healthy cards show Scheduled on the initial target-only snapshot");
assert.doesNotMatch(initialCards, /Sync failed/);
const dangerZones = [...initialCards.matchAll(/<details class="github-sync-danger-zone"[\s\S]*?<\/details>/g)];
assert.equal(dangerZones.length, 2, "each target has its own Danger Zone dropdown");
for (const [markup] of dangerZones) {
  assert.match(markup, /<summary class="pk-button danger">Danger Zone<\/summary>/);
  assert.doesNotMatch(markup.split('>')[0].replace(/"[^"]*"/g, '""'), /\sopen(?:\s|=|$)/, "danger actions are collapsed by default");
  for (const label of ['Force use Local', 'Force use Remote', 'Restore snapshot…']) assert(markup.includes(label));
  assert.match(markup, /onkeydown="event.stopPropagation\(\)/, "keyboard activation must not toggle the target editor");
  assert.match(markup, /event.key==='Escape'/, "Escape closes the dropdown and returns focus");
}
const outsideDangerZones = initialCards.replace(/<details class="github-sync-danger-zone"[\s\S]*?<\/details>/g, '');
assert.doesNotMatch(outsideDangerZones, /Force use Local|Force use Remote|Restore snapshot/);
assert.match(outsideDangerZones, /githubSyncForce\(/, "normal synchronization stays outside Danger Zone");
context.failedTarget = { lastFailure: { at: '2026-07-19T10:00:00Z', error: 'snapshot failed' }, lastSync: { at: '2026-07-18T10:00:00Z' }, automation: { enabled: true, initialSyncCompleted: true } };
assert.strictEqual(vm.runInContext("githubSyncEffectiveStatus(failedTarget, {status:'scheduled'}, null, false)", context), 'error', 'a scheduled timer must not hide a newer persisted synchronization failure');
assert.strictEqual(vm.runInContext("githubSyncEffectiveStatus(failedTarget, {status:'syncing'}, null, false)", context), 'syncing');
assert.strictEqual(vm.runInContext("githubSyncEffectiveError(failedTarget, {status:'scheduled',lastError:'stale earlier error'})", context), '[SYNC_FAILED] snapshot failed', 'a newer persisted failure must not display a stale scheduler error');
assert.strictEqual(vm.runInContext("githubSyncEffectiveError(failedTarget, {status:'error',lastError:'current attempt failed'})", context), '[SYNC_FAILED] current attempt failed');
assert.match(vm.runInContext("githubSyncEffectiveError({lastFailure:{error:'Canceled'}}, {})", context), /\[SYNC_CANCELED\].*Retry Sync/);
assert.match(vm.runInContext("githubSyncEffectiveError({}, {status:'error',lastError:'Reload then retry',lastErrorCode:'CREDENTIAL_READ_TIMEOUT',lastErrorPhase:'authenticating'})", context),
  /\[CREDENTIAL_READ_TIMEOUT · authenticating\].*executing VS Code host.*GitHub was not contacted/);
const credentialErrorCards = vm.runInContext(`(() => {
  const previous = githubSyncData;
  githubSyncData = {targets:[{id:'share',name:'CreativeGen Share',automation:{enabled:false,initialSyncCompleted:true},
    lastFailure:{at:'2026-10-22T21:01:46Z',error:'VS Code canceled credential access. Reload then retry.',errorCode:'CREDENTIAL_READ_CANCELED',phase:'authenticating'}}],runtime:{}};
  const cards = githubSyncCards();
  githubSyncData = previous;
  return cards;
})()`, context);
assert.match(credentialErrorCards, /class="github-sync-error"[^>]*>\[CREDENTIAL_READ_CANCELED · authenticating\]/,
  "a collapsed target card shows code, failed phase and actionable error without opening settings");
assert.match(credentialErrorCards, /github-sync-phase-current error" aria-hidden="true">Local credential channel unavailable</,
  "target-only snapshots distinguish local credential failures from rejected GitHub authentication");
assert.doesNotMatch(credentialErrorCards, /Authentication failed|Reload this window/);
const savedErrorCards = vm.runInContext(`(() => {
  const previous = githubSyncData;
  githubSyncData = {readOnly:true,targets:[{id:'saved',name:'Saved status',
    automation:{enabled:true,initialSyncCompleted:true}}],
    runtime:{saved:{status:'error',lastError:'Saved fetch failure',nextSyncAt:'2099-01-01T00:00:00Z'}}};
  const cards = githubSyncCards();
  githubSyncData = previous;
  return cards;
})()`, context);
assert.match(savedErrorCards, /Saved fetch failure/);
assert.match(savedErrorCards, /Live retry scheduling has not been verified/);
assert.doesNotMatch(savedErrorCards, /We will retry automatically|No automatic retry is scheduled|No action is needed while waiting/);
assert.equal((credentialErrorCards.match(/local credential channel was canceled/g) || []).length, 1,
  "the error message is not duplicated in the metadata column");
for (const persisted of [false, true]) {
  for (const errorCode of ['CREDENTIAL_READ_TIMEOUT', 'CREDENTIAL_READ_CANCELED', 'CREDENTIAL_READ_FAILED', 'SYNC_FAILED']) {
    context.retryFixture = { persisted, errorCode };
    const retryCard = vm.runInContext(`(() => {
      const previous = githubSyncData;
      const failure = {at:'2026-10-22T21:00:00Z',error:'previous failure: Reload this window',
        errorCode:retryFixture.errorCode,phase:retryFixture.errorCode === 'SYNC_FAILED' ? 'fetch' : 'authenticating'};
      githubSyncData = {targets:[{id:'retry',name:'Retry',automation:{enabled:true,initialSyncCompleted:true},
        ...(retryFixture.persisted ? {lastFailure:failure} : {})}],runtime:{retry:{status:'error',
        lastAttemptAt:failure.at,nextSyncAt:'2026-10-22T21:15:00Z',
        ...(!retryFixture.persisted ? {lastError:failure.error,lastErrorCode:failure.errorCode,lastErrorPhase:failure.phase} : {})}}};
      const cards = githubSyncCards();
      githubSyncData.targets[0].automation.enabled = false;
      const paused = githubSyncCards();
      githubSyncData = previous;
      return {cards,paused};
    })()`, context);
    assert.match(retryCard.cards, /class="github-sync-error"[^>]*>[^<]*We will retry automatically after[^<]*No action is needed while waiting/);
    assert.match(retryCard.cards, /Waiting for automatic retry/);
    assert.doesNotMatch(retryCard.paused, /We will retry automatically after|No action is needed while waiting/,
      "stale nextSyncAt cannot claim that a disabled target will retry");
    assert.match(retryCard.paused, /Auto Sync is off\. No automatic retry is scheduled/);
    if (errorCode !== 'SYNC_FAILED') {
      assert.match(retryCard.cards, /Local credential channel unavailable/);
      assert.match(retryCard.cards, /GitHub was not contacted/);
      assert.doesNotMatch(retryCard.cards, /Authentication failed|Reload this window/);
      assert.doesNotMatch(retryCard.cards, /Reopen the executing|local credential recovery|every 30/);
    } else assert.match(retryCard.cards, /Fetch \/ Pull failed/);
  }
}
for (const [name, runtime, overrides, expected, barriers = {}] of [
  ['missing retry schedule', {status:'error'}, {}, /No automatic retry is scheduled/],
  ['invalid retry schedule', {status:'error', nextSyncAt:'invalid'}, {}, /No automatic retry is scheduled/],
  ['nonretryable failure', {status:'error', nextSyncAt:'2026-10-21T12:00:00Z', lastError:'Terminal failure'}, {lastFailure:{error:'Terminal failure', retryable:false}}, /No automatic retry is scheduled/],
  ['initial sync required', {status:'error', nextSyncAt:'2026-10-21T12:00:00Z'}, {automation:{enabled:true, initialSyncCompleted:false}}, /No automatic retry is scheduled/],
  ['queued retry', {status:'queued', nextSyncAt:'2026-10-21T12:00:00Z'}, {}, /Queued - waiting for sync worker/],
  ['active retry', {status:'syncing', nextSyncAt:'2026-10-21T12:00:00Z'}, {}, /Sync is in progress/],
  ['blocked worker', {status:'blocked', nextSyncAt:'2026-10-21T12:00:00Z'}, {}, /No automatic retry is scheduled/],
  ['paused worker with stale settings', {status:'paused', nextSyncAt:'2026-10-21T12:00:00Z'}, {}, /No automatic retry is scheduled/],
  ['attention required', {status:'needs-attention', nextSyncAt:'2026-10-21T12:00:00Z'}, {}, /No automatic retry is scheduled/],
  ['content repair', {status:'error', nextSyncAt:'2026-10-21T12:00:00Z'}, {}, /Waiting for local content repair/, {contentRepairs:{'retry-case':{issues:[]}}}],
  ['unresolved conflict', {status:'error', nextSyncAt:'2026-10-21T12:00:00Z'}, {}, /Choose a candidate for each file/, {conflicts:{'retry-case':{files:[]}}}],
]) {
  context.retryCase = {runtime, overrides, barriers};
  const cards = vm.runInContext(`(() => {
    const saved = githubSyncData;
    try {
      const failure = {error:'Local channel unavailable', errorCode:'CREDENTIAL_READ_TIMEOUT', phase:'authenticating'};
      const target = {id:'retry-case', name:'Retry case', repository:'owner/repo', branch:'main',
        automation:{enabled:true, initialSyncCompleted:true}, publication:{manualVerificationCompleted:true},
        lastFailure:failure, ...retryCase.overrides};
      githubSyncData = {targets:[target], runtime:{'retry-case':retryCase.runtime}, credentialErrors:{'retry-case':failure}, ...retryCase.barriers};
      return githubSyncCards();
    } finally { githubSyncData = saved; }
  })()`, context);
  assert.doesNotMatch(cards, /We will retry automatically after|No action is needed while waiting/, name);
  if (expected) assert.match(cards, expected, name);
}
context.failedTarget.lastSync.at = '2026-07-20T10:00:00Z';
assert.strictEqual(vm.runInContext("githubSyncEffectiveStatus(failedTarget, {status:'scheduled'}, null, false)", context), 'scheduled', 'a later successful sync clears the effective failure status');
assert.strictEqual(vm.runInContext("githubSyncEffectiveStatus(failedTarget, {status:'error',lastError:'old error',lastAttemptAt:'2026-07-19T10:00:00Z'}, null, false)", context), 'scheduled',
  'a stale runtime failure cannot replace a newer persisted success');
assert.strictEqual(vm.runInContext("githubSyncEffectiveStatus({}, {status:'scheduled',lastError:'failed',lastAttemptAt:'2026-07-20T11:00:00Z'}, null, false)", context), 'error',
  'a queued retry must not erase the failed outcome while awaiting execution');
context.failedTarget.lastSync.at = '2026-07-18T10:00:00Z';
assert.strictEqual(vm.runInContext("githubSyncEffectiveStatus(failedTarget, {status:'scheduled',lastSuccessAt:'2026-07-20T10:00:00Z'}, null, false)", context), 'scheduled',
  'a late full target snapshot cannot resurrect a failure older than the runtime success');
vm.runInContext(`
  githubSyncOnRuntimeState({targetId:'freshness',state:{status:'error',activityAt:'2026-07-20T11:00:00Z',lastError:'failed'}});
  githubSyncOnRuntimeState({targetId:'freshness',state:{status:'scheduled',lastAttemptAt:'2026-07-20T10:00:00Z'}});
`, context);
assert.strictEqual(vm.runInContext("githubSyncData.runtime.freshness.status", context), 'error',
  'a runtime lacking activityAt cannot replace a newer failed state');
assert.match(vm.runInContext("githubSyncStatusTitle('yellow')", context), /Names alone.*pending or unverified.*Refresh is read-only/);
vm.runInContext("githubSyncForce('primary', {})", context);
vm.runInContext("githubSyncForce('primary', {})", context);
assert.strictEqual(requests.length, 1, "rapid Force Sync clicks must synchronously post at most one request before host state returns");
assert.strictEqual(requests[0].command, "githubSyncRun");
assert.strictEqual(requests[0].payload.targetId, "primary");
vm.runInContext('githubSyncForcePending.clear()', context);
const phaseNode = { outerHTML: '' };
const detailNode = { textContent: '' };
let staleConflictRemoved = false;
const staleConflictNode = { remove: () => { staleConflictRemoved = true; } };
context.syncButton = { closest: () => ({ querySelector: selector => selector === '.github-sync-phase' ? phaseNode : selector === '.sub-broker-meta > small:last-of-type' ? detailNode : selector === '.github-sync-conflict-actions' ? staleConflictNode : null }) };
vm.runInContext("githubSyncForce('primary', syncButton)", context);
assert.match(phaseNode.outerHTML, /current" data-phase="queued"/, "click shows the pending request without claiming Git execution has started");
assert.strictEqual(detailNode.textContent, 'Queued - waiting for sync worker', "click updates the target detail before any host reply");
assert.strictEqual(staleConflictRemoved, true, "manual recheck immediately removes the previous conflict prompt before a host response");
assert.strictEqual(requests.length, 2);
vm.runInContext('githubSyncForcePending.clear()', context);
vm.runInContext("tabCacheIsFresh = () => false; ensureGitHubSyncStatus(); ensureGitHubSyncStatus()", context);
assert.strictEqual(requests.filter(request => request.command === "githubSyncState").length, 1,
  "concurrent GitHub Sync status refreshes must post only one request");
assert.match(source, /function showGitHubSyncTab\(\) \{[\s\S]*?ask\('githubSyncState', \{\}, null, true\)/,
  "opening GitHub Sync uses the same deduplicated status request");
assert.match(source, /function showGitHubSyncTab\(\) \{[\s\S]*?ask\('githubSyncRuntimeSnapshot', \{\}, null, true\)/,
  "reopening GitHub Sync gets the current runtime even while the content cache is fresh");
assert.match(extensionSource, /case "githubSyncRuntimeSnapshot":[\s\S]*?githubSyncScheduler\?\.snapshot\(\)/,
  "the runtime refresh avoids catalog and fingerprint scans");
assert.match(coreSource, /action === 'githubSyncState'\) githubSyncOnRefreshError\(message\)/,
  "a failed background status request must release the refresh guard for the next retry");
assert.match(source, /function githubSyncOnRefreshError\(message\) \{\s*githubSyncStatusRequested = false/);

assert.match(source, /Sync interval \(minutes\)[\s\S]*min="1" max="1440" step="1" required/,
  "the per-target interval is visible and constrained");
assert.match(source, /Number\.isInteger\(intervalMinutes\)[\s\S]*intervalMinutes < 1[\s\S]*intervalMinutes > 1440/,
  "Save validates interval bounds before posting the target");
assert.match(source, /initialSyncCompleted[\s\S]*Run Initial Sync successfully[\s\S]*disabled/,
  "automatic synchronization cannot be enabled before a successful initial manual sync");
assert.match(source, /github-sync-auto-toggle[\s\S]*role="switch"[\s\S]*githubSyncAutomationToggle/,
  "each Target card exposes a direct Auto Sync switch");
assert.match(styles, /\.github-sync-dashboard \.sub-broker-row\{grid-template-columns:minmax\(0,1fr\)/,
  "GitHub target details use the full card width rather than a compressed first grid column");
assert.match(styles, /\.github-sync-flow\{[^}]*overflow-x:auto/,
  "the phase diagram scrolls inside narrow target cards without splitting node labels");
assert.match(styles, /\.github-sync-phase-current\.error\{color:#f85149\}/,
  "a failed sync label is red");
assert.match(styles, /\.github-sync-error\{[^}]*color:#f85149!important/,
  "the error reason is visibly red");
assert.match(styles, /\.github-sync-folder-status\{[^}]*width:5px;height:5px[^}]*font-size:5px/,
  "tree Git status markers remain small and have stable dimensions");
assert.match(source, /\['fetch', 'Fetch \/ Pull'\][\s\S]*\['resolve-conflicts', 'Resolve conflicts'\][\s\S]*\['commit', 'Commit'\][\s\S]*\['push', 'Push'\]/,
  "the diagram follows Git-native runtime phases in order");
assert.doesNotMatch(source, /'merge':'Merge'|'up-to-date':'Up to date'/,
  "target cards do not expose internal reconciliation or a terminal state instead of Scheduled");
assert.match(extensionSource, /const report = \(phase:[\s\S]*githubSyncScheduler\?\.report\(targetId, phase, detail\)[\s\S]*report\(targetId, "authenticating"[\s\S]*syncGitHubTarget\([\s\S]*\n\s+report,[\s\S]*report\(targetId, "refresh-index"[\s\S]*report\(targetId, githubSyncResultIsNoChange\(result\) \? "no-change" : "scheduled"/,
  "the extension reports Git phases from the execution path through index refresh");
assert.match(extensionSource, /const credentials = await readGitHubSyncCredentials\(context, target\);\s*report\("fetch", [^\n]+\);\s*invalidateSharedContentCatalog\(\);\s*const catalog = await buildGitHubSyncCatalog\(target\);/,
  "Authentication ends before catalog loading; each Sync attempt refreshes stale source paths even when a watcher missed a rename");
assert.match(extensionSource, /await finalizeGitHubSyncServiceResult\(context, targetId, reason, result,[\s\S]*report\(targetId, "refresh-index"[\s\S]*report\(targetId, githubSyncResultIsNoChange\(result\) \? "no-change" : "scheduled"/,
  "Scheduled is reached only after materialization, inventory refresh, and retrieval refresh complete");
assert.match(extensionSource, /async function finalizeGitHubSyncServiceResult[\s\S]*reportRefresh\?\.\(\)[\s\S]*await refreshKnowledgeInventory\(context\)[\s\S]*await runAutomaticRetrievalRefresh\(context\)/,
  "normal and recovered completion share guarded inventory/retrieval postprocessing");
const noChangeDiagram = vm.runInContext("githubSyncPhaseDiagram('no-change','scheduled')", context);
assert.match(noChangeDiagram, /github-sync-no-change current" data-phase="no-change"/);
assert.match(noChangeDiagram, /done" data-phase="fetch"/);
assert.match(noChangeDiagram, /upcoming" data-phase="commit"/);
assert.match(noChangeDiagram, /upcoming" data-phase="refresh-index"/);
assert.match(styles, /github-sync-no-change[^}]*grid-column:5;grid-row:2;justify-self:start/,
  "No Change shares Resolve conflicts' stage column on the lower branch");
assert.match(styles, /github-sync-no-change:before\{left:-12px;top:auto;bottom:50%;width:12px;height:calc\(100% \+ 12px\)/,
  "the connector spans from Fetch's right edge to the left edge of the No Change dot");
context.localRepair = { id: "attempt", issues: [{
  path: "scripts/Test.script", source: "local", reason: "merge-conflict-markers", lines: [28, 30, 31], hasCandidate: true, canOpen: true,
}] };
const localRepairPanel = vm.runInContext("githubSyncContentRepairPanel('primary',localRepair)", context);
assert.match(localRepairPanel, /Remote has not been fetched/);
for (const action of ["githubSyncRepairOpen", "githubSyncRepairPreview", "githubSyncRepairApply", "githubSyncRepairRevalidate"]) {
  assert(localRepairPanel.includes(action));
  assert(coreSource.includes(`'${action}'`) || source.includes(`'${action}'`) && coreSource.includes("githubSyncOnRepairResult(data)"),
    `${action} must release its pending UI action`);
}
assert(!localRepairPanel.includes("githubSyncConflictChoose"), "local preflight repairs must not offer an unavailable GitHub version");
context.emptySkillRepair = { id: "empty-skills", issues: [
  { path: "skills/Coding.md", type: "skills", itemId: "Coding", reason: "content-validation",
    error: "Skill must have a name and non-empty body", lines: [], canOpen: true, canTrash: true, hasCandidate: false },
  { path: "skills/Project/AutoGen/Strict/strict_model_overview.md.md", type: "skills",
    itemId: "strict_model_overview.md", reason: "content-validation",
    error: "Skill must have a name and non-empty body", lines: [], canOpen: true, canTrash: true, hasCandidate: false },
] };
const emptySkillsPanel = vm.runInContext("githubSyncContentRepairPanel('primary',emptySkillRepair)", context);
for (const label of ["Edit content", "Pause sync for this item", "Move to Trash", "Revalidate only"]) {
  assert(emptySkillsPanel.includes(label), `empty Skill blockers need an actionable ${label} control`);
}
for (const command of ["githubSyncRepairPause", "githubSyncRepairTrash", "githubSyncRepairRevalidateOnly", "githubSyncRepairResume"]) {
  assert(source.includes(`'${command}'`) && coreSource.includes("githubSyncOnRepairResult(data)"), `${command} must release its pending action`);
  assert(extensionSource.includes(`case "${command}"`), `${command} must have a host handler`);
}
assert.match(emptySkillsPanel, /onclick="event.stopPropagation\(\)"/, "repair buttons do not toggle the surrounding target card");
assert(!emptySkillsPanel.includes("githubSyncRepairApply"), "empty Skills must not offer a fabricated automatic cleanup");
context.pausedTarget = { id: "primary", automation: { enabled: false },
  pausedItems: [{ type: "skills", itemId: 'A"<B' }] };
const originalEsc = context.esc;
context.esc = value => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const pausedPanel = vm.runInContext("githubSyncPausedItemsPanel(pausedTarget)", context);
context.esc = originalEsc;
assert.match(pausedPanel, /Resume &amp; revalidate/);
assert.match(pausedPanel, /githubSyncRepairResume/);
assert(!pausedPanel.includes('A"<B'), "paused identities must be HTML escaped");
assert.match(extensionSource, /target\.pausedItems = existing\?\.pausedItems/, "saving normal target settings must preserve paused items");
assert.match(extensionSource, /await trashKnowledgeFileViaMcp/, "repair Trash must use MCP, not unlink");
const revalidateOnlyHelper = extensionSource.slice(extensionSource.indexOf("async function revalidateGitHubSyncLocalContent"),
  extensionSource.indexOf("function readGitHubSyncTargets"));
assert(!revalidateOnlyHelper.includes("githubSyncScheduler.request"), "local revalidation must never queue Sync");
context.localRepair.issues.push({ path: "recipes/Examples/Legacy.recipe_legacy.json", recipeId: "recipe_legacy",
  reason: "recipe-digest", error: "Recipe executable digest is invalid", diagnostics: [{ storedDigest: "old", compiledDigest: "new" }],
  lines: [], canOpen: true, hasCandidate: false });
const mixedRepairPanel = vm.runInContext("githubSyncContentRepairPanel('primary',localRepair)", context);
assert.match(mixedRepairPanel, /local content validation/);
assert.match(mixedRepairPanel, /Open Recipe editor/);
assert.match(mixedRepairPanel, /export path, not necessarily a local source file/);
assert.match(mixedRepairPanel, /Recipe executable digest is invalid/);
assert.match(mixedRepairPanel, /compiledDigest/, "the UI retains compiler diagnostics as well as the original error");
for (const action of ["githubSyncRecipeRecompilePreview", "githubSyncRecipeRecompileApply"]) {
  assert(mixedRepairPanel.includes(action));
  assert(source.includes(`'${action}'`) && coreSource.includes("githubSyncOnRepairResult(data)"), `${action} must release pending actions`);
}
assert(!mixedRepairPanel.includes("Fetch / Pull failed"));
assert.equal(vm.runInContext("githubSyncEffectiveStatus(failedTarget,{status:'scheduled'},null,false,localRepair)", context), "needs-attention");
assert.match(extensionSource, /case "githubSyncAutomationToggle"[\s\S]*initialSyncCompleted[\s\S]*target\.automation\.enabled = enabled/,
  "the host owns the Auto Sync readiness gate and persists explicit user toggles");
assert.match(extensionSource, /case "githubSyncAutomationToggle":[\s\S]*respond\(\{ command: "githubSyncAutomationResult"[\s\S]*await githubSyncStateData/,
  "the host acknowledges the saved setting before expensive catalog/fingerprint work");
assert.match(coreSource, /action === 'githubSyncAutomationToggle'\) githubSyncOnAutomationResult\(data\)/,
  "an explicit host error releases and rolls back the optimistic toggle");
vm.runInContext(`
  var originalAutomationRender = renderGitHubSyncPane;
  var automationRenders = [];
  renderGitHubSyncPane = () => automationRenders.push(githubSyncCards());
  githubSyncData = {targets:[{id:'auto',name:'Automatic',automation:{enabled:false,initialSyncCompleted:true,intervalMinutes:5}}],runtime:{auto:{status:'scheduled'}}};
  githubSyncAutomationToggle('auto', true, {});
`, context);
assert.match(vm.runInContext("automationRenders[0]", context), /aria-checked="true" aria-busy="true"/,
  "Auto changes visually before any host response");
assert.match(vm.runInContext("automationRenders[0]", context), /Saving…/);
const toggleCount = requests.filter(request => request.command === "githubSyncAutomationToggle").length;
vm.runInContext("githubSyncAutomationToggle('auto', false, {})", context);
assert.strictEqual(requests.filter(request => request.command === "githubSyncAutomationToggle").length, toggleCount,
  "rapid clicks cannot send a second toggle while the first is pending");
vm.runInContext("githubSyncOnState({targets:[{id:'auto',name:'Automatic',automation:{enabled:false,initialSyncCompleted:true}}]})", context);
assert.match(vm.runInContext("githubSyncCards()", context), /aria-checked="true" aria-busy="true"/,
  "unrelated stale state replies cannot undo a pending visual toggle");
vm.runInContext("githubSyncOnAutomationResult({targetId:'auto',enabled:true})", context);
assert.match(vm.runInContext("githubSyncCards()", context), /aria-checked="true" aria-busy="false"/);
vm.runInContext("githubSyncAutomationToggle('auto', false, {}); githubSyncOnAutomationResult({targetId:'auto'})", context);
assert.match(vm.runInContext("githubSyncCards()", context), /aria-checked="true" aria-busy="false"/,
  "a failed toggle restores the confirmed setting rather than claiming success");
vm.runInContext("githubSyncData.runtime.auto={status:'syncing'}", context);
assert.doesNotMatch(vm.runInContext("githubSyncCards()", context).match(/<button class="github-sync-auto-toggle[\s\S]*?<\/button>/)[0], / disabled/,
  "Auto can be turned off during a run without aborting the current Git transaction");
vm.runInContext("renderGitHubSyncPane = originalAutomationRender", context);
assert.match(extensionSource, /manualVerificationCompleted[\s\S]*Fetch\/Pull, conflict resolution, Commit, Push, inventory refresh, and retrieval refresh/,
  "Auto Sync remains gated until the post-cutover manual publication cycle is verified");
assert.match(extensionSource, /case "githubSyncMigration"[\s\S]*preview[\s\S]*stage[\s\S]*verify[\s\S]*cutover[\s\S]*rollback/,
  "the host exposes the complete persisted publication migration transaction");
assert.match(source, /Start read-only check[\s\S]*Stage migration[\s\S]*Verify staged data[\s\S]*Cut over[\s\S]*Rollback/,
  "the target card exposes the ordered migration workflow and rollback");
assert.match(coreSource, /githubSyncMigration:180000/,
  "migration actions must stay visibly pending and surface backend errors instead of appearing inert");
for (const label of ["Staging…", "Verifying…", "Cutting over…", "Rolling back…"]) {
  assert(source.includes(`data-pending-label="${label}"`), `${label} must provide migration progress feedback`);
}
assert.match(source, /One-time GitHub publication upgrade[\s\S]*PKM format from before 3\.2\.1[\s\S]*Upgrade from this machine[\s\S]*Cut over \(switch to the new format\)[\s\S]*Rollback discards the staged copy; neither path changes your local files/,
  "the target card explains the migration purpose, both upgrade paths, and what Cut over and Rollback mean");
assert.match(source, /githubSyncUpgradeFromLocal\('[\s\S]*ask\('githubSyncForceUpdate', \{ targetId, publicationUpgrade:true \}/,
  "local-authority targets can finish the publication upgrade in one confirmed publish");
assert.match(extensionSource, /publicationUpgrade[\s\S]*supersedeWithLocalAuthority\(\)/,
  "the one-step upgrade retires any unfinished staged migration before publishing");
assert.match(extensionSource, /reason === "force-local-authority" \|\| \(!wasInitialSyncCompleted && !current\.publication\)/,
  "a successful local-authority publish records the current publication capability");
assert.match(coreSource, /command === 'githubSyncMigrationResult'\) \{ finishAction\('githubSyncMigration'\)/,
  "migration buttons must unlock on the migration result even if its state snapshot is superseded");
assert.match(coreSource, /is still running\. Wait for it to finish before trying again\./,
  "clicks blocked by a pending action must explain why instead of being silently ignored");
assert.match(extensionSource, /targets = readGitHubSyncTargets\(context\);\n[^\n]*\n  const snapshotSequence = \+\+githubSyncStateSequence;/,
  "GitHub Sync snapshots are ordered by read time so slow snapshots cannot hide newer migration state");
assert.match(source, /migrationCompleted = [^;]*\['cutover','rolled-back'\][\s\S]*migrationCompleted \? ''/,
  "the one-time migration panel disappears after a successful post-cutover sync");
assert.match(source, /inventory\/retrieval refresh[\s\S]*Auto Sync remains off/,
  "the cutover UI explains the required manual verification and automation gate");
assert.match(source, /restart-preview[\s\S]*Restart migration preview/,
  "an unverified cutover provides an explicit recovery preview instead of a dead-end sync loop");
assert.match(extensionSource, /action === "restart-preview" \? migration\.restartPreview\(source\)/,
  "recovery is dispatched through the fenced migration transaction");
assert.match(extensionSource, /\["stage", "cutover", "rollback", "restart-preview"\]\.includes\(action\)/,
  "restarting persists the target's disabled automation state");
const deleteHandler = extensionSource.match(/case "githubSyncDelete":[\s\S]*?case "githubSyncAutomationToggle":/)?.[0] || "";
assert.doesNotMatch(deleteHandler, /await withGitHubSyncTargetLock/,
  "deleting a target never waits for an in-flight Git operation or a Windows checkout handle");
assert.match(deleteHandler, /mutateGitHubSyncTargets[\s\S]*configureGitHubSyncScheduler[\s\S]*cleanupDeletedGitHubSyncTarget/,
  "target configuration is removed immediately before checkout cleanup continues in the background");
assert.match(source, /Stops future pull\/push operations[\s\S]*already-started push may still finish/,
  "the delete confirmation explains immediate logical removal and the in-flight Git boundary");
assert.match(source, /data-pending-label="Deleting…"[\s\S]*githubSyncDelete\('\$\{esc\(target\.id\)\}',this\)/,
  "the target delete button exposes immediate pending feedback");
assert.match(source, /function githubSyncDelete\(targetId, button\)[\s\S]*ask\('githubSyncDelete',\{targetId\},button\)/,
  "the confirmed delete request binds the original target button to the action lifecycle");
assert.match(coreSource, /githubSyncDelete:120000/,
  "slow target deletion remains visibly pending and reports timeout failures");
assert.match(source, /Manual review · explicit choice for every file/,
  "each target defaults to explicit per-file conflict resolution");
assert.match(source, /Agent-assisted Skill\/Recipe merge · review before push/,
  "Agent resolution clearly covers both Skills and Recipes without bypassing review");
assert.match(source, /Use this machine[\s\S]*Use GitHub[\s\S]*Merge manually[\s\S]*Validate merge[\s\S]*Merge with Agent/,
  "each conflict exposes understandable local, remote, manual, and Agent resolution paths");
assert.match(source, /All Use GitHub[\s\S]*All Use This Machine[\s\S]*Ask Agent for/,
  "large conflict sets expose host-backed bulk resolution actions");
assert.match(source, /Delete GitHub[\s\S]*githubSyncConflictDeleteAll/,
  "missing-local conflict sets expose an explicit destructive GitHub deletion choice");
assert.match(source, /missing-local members[\s\S]*missing-GitHub members[\s\S]*deletion safeguard/,
  "conflict summaries distinguish missing-file safeguards from content merges");
assert.match(extensionSource, /case "githubSyncConflictChooseAll"[\s\S]*selectAllGitHubSyncConflictCandidates/,
  "bulk source selection is validated and applied by the extension host");
assert.match(extensionSource, /case "githubSyncConflictAgentAll"[\s\S]*withProgress[\s\S]*unsupported[\s\S]*failed/,
  "bulk Agent merge reports progress and preserves unsupported or failed conflicts");
assert.match(source, /Apply resolutions &amp; Sync[\s\S]*Cancel resolution workspace/,
  "conflict approval and staged-workspace cancellation describe their actual effects");
assert.match(extensionSource, /file\.type !== "skills" && file\.type !== "recipes"/,
  "Agent-assisted conflict resolution supports both Skill Markdown and Recipe JSON");
assert.match(extensionSource, /file\.type === "recipes"[\s\S]*githubSyncRecipeContent\(recipe\)/,
  "Recipe conflict safety compares against canonical Project Store content instead of a synthetic filesystem path");
assert.match(extensionSource, /replaceRecipesFromSync[\s\S]*recipeCandidates/,
  "accepted Recipe candidates are persisted through the Project Store");
assert.match(extensionSource, /applyGitHubSyncRecipePulls\(result\.recipePulls\)/,
  "ordinary GitHub pulls persist Recipe content through the Project Store");
assert.match(extensionSource, /scheduleRetrievalRefresh\(context, 0\)/,
  "pulled file content explicitly refreshes retrieval instead of relying only on filesystem watcher timing");
assert.doesNotMatch(extensionSource, /Agent-assisted merge currently supports Skills only/,
  "the obsolete Skill-only Agent failure is removed");
assert.match(extensionSource, /case "githubSyncConflictOpen":[\s\S]*openGitHubSyncResolutionWorkbench\(context, targetId/,
  "Compare and manual merge open the integrated source/result decision workbench");
assert.match(extensionSource, /case "save":[\s\S]*saveGitHubSyncManualCandidate[\s\S]*case "apply":[\s\S]*acceptGitHubSyncConflict/,
  "the workbench exposes separate validated-save and final-apply operations");

const recoveredCard = vm.runInContext(`(() => {
  githubSyncData = {
    targets:[{
      id:'primary',
      name:'Primary Backup',
      repository:'https://github.com/example/backup.git',
      branch:'main',
      automation:{enabled:true,intervalMinutes:5,initialSyncCompleted:true},
      lastSync:{at:'2026-09-24T20:00:00.000Z'},
      lastFailure:{at:'2026-09-24T19:59:00.000Z',error:'stale failure'}
    }],
    runtime:{primary:{status:'scheduled'}},
    conflicts:{}
  };
  return githubSyncCards();
})()`, context);
assert.match(recoveredCard, /github-sync-flow-step current" data-phase="scheduled"/);
vm.runInContext("githubSyncData.runtime.primary.service = {pid:12345,version:'3.2.25',protocol:'pkm.service/v1'}", context);
assert.match(vm.runInContext('githubSyncCards()', context), /PKM service 3\.2\.25 · PID 12345/,
  "the dashboard exposes the actual independent service executor, not just the window version");
assert.doesNotMatch(recoveredCard, /stale failure/, "scheduled targets must not render stale persisted failures");
assert.match(recoveredCard, /githubSyncForce\('primary',this\)" disabled/, "Auto Sync disables manual Sync with Remote");
assert.match(recoveredCard, /githubSyncForceUpdate\('primary',this\)" disabled/, "Auto Sync disables Force Update");
assert.match(recoveredCard, /githubSyncRestore\('primary',this\)" disabled/, "Auto Sync disables snapshot restore");
const enabledAutoToggle = recoveredCard.match(/<button class="github-sync-auto-toggle[\s\S]*?<\/button>/)?.[0] || "";
assert.doesNotMatch(enabledAutoToggle, /disabled/, "an enabled Auto Sync switch remains available so the user can turn Auto off");
assert.match(extensionSource, /function requireGitHubSyncManualMode[\s\S]*Turn off Auto Sync/,
  "the Extension Host owns the Auto/manual exclusivity boundary");
for (const handler of ["githubSyncRun", "githubSyncForceUpdate", "githubSyncForceRemote", "githubSyncRestore"]) {
  const block = extensionSource.match(new RegExp(`case "${handler}":[\\s\\S]*?break;`))?.[0] || "";
  assert.match(block, /requireGitHubSyncManualMode/, `${handler} rejects direct Host requests while Auto Sync is enabled`);
}

const failingCard = vm.runInContext(`(() => {
  githubSyncData.runtime.primary = {status:'error',phase:'fetch',lastError:'current failure'};
  return githubSyncCards();
})()`, context);
assert.match(failingCard, /github-sync-flow-step error" data-phase="fetch"/);
assert.match(failingCard, /github-sync-phase-current error" aria-hidden="true">Fetch \/ Pull failed</,
  "the current failure stays visible when its node is scrolled out of view");
assert.match(failingCard, /github-sync-error[^>]*>\[SYNC_FAILED\] current failure No automatic retry is scheduled\./, "error targets show their current failure and truthful retry guidance");
assert.match(failingCard, /github-sync-flow-step done" data-phase="authenticating"/,
  "a Fetch / Pull failure keeps the completed Authentication stage successful");
const retryButton = failingCard.match(/<button[^>]*githubSyncForce\('primary',this\)[\s\S]*?<\/button>/)?.[0] || '';
assert.match(retryButton, /Pause Auto &amp; Retry|Pause Auto & Retry/);
assert.doesNotMatch(retryButton, / disabled/, 'failed Auto targets expose an actionable ordinary retry');
assert.match(failingCard, /githubSyncForceUpdate\('primary',this\)" disabled/, 'failure recovery never enables destructive Force Update while Auto is on');
vm.runInContext("githubSyncForcePending.clear(); githubSyncForce('primary', {}); githubSyncForce('primary', {})", context);
assert.strictEqual(requests.filter(request => request.command === 'githubSyncRun' && request.payload.pauseAutomation === true).length, 1,
  'pause-and-retry is one explicit, duplicate-safe request rather than a race between toggle and sync');
vm.runInContext('githubSyncForcePending.clear(); githubSyncPendingAfter.clear()', context);
const retryHandler = extensionSource.match(/case "githubSyncRun":[\s\S]*?break;\s*}/)?.[0] || '';
assert.match(retryHandler, /migration\.phase[\s\S]*msg\.pauseAutomation === true[\s\S]*selected\.automation\.enabled = false[\s\S]*configureGitHubSyncScheduler[\s\S]*requireGitHubSyncManualMode[\s\S]*request\(targetId, "manual"\)/,
  'host validates migration before pausing only the selected target and queueing ordinary manual Sync');
assert.doesNotMatch(failingCard, /github-sync-flow-step error" data-phase="authenticating"|Authentication failed/,
  "a Fetch / Pull failure must never paint Authentication red");
const authenticationFailure = vm.runInContext("githubSyncPhaseDiagram('authenticating', 'error')", context);
assert.match(authenticationFailure, /github-sync-flow-step error" data-phase="authenticating"/,
  "a real credential failure still marks Authentication red");
assert.match(authenticationFailure, />Authentication failed</);
const manualFailureCard = vm.runInContext(`(() => {
  githubSyncData.targets[0].automation.enabled = false;
  githubSyncData.runtime.primary = {status:'error',lastError:'authentication expired'};
  return githubSyncCards();
})()`, context);
assert.match(manualFailureCard, /github-sync-phase-current error" aria-hidden="true">Sync failed</,
  "manual failures without a reported phase use a red, non-duplicated failure label");
assert.match(manualFailureCard, /github-sync-error[^>]*>\[SYNC_FAILED\] authentication expired Auto Sync is off\. No automatic retry is scheduled\.</,
  "manual failures display the actual error even with Auto Sync off");
const missingErrorCard = vm.runInContext(`(() => {
  githubSyncData.runtime.primary = {status:'error'};
  delete githubSyncData.targets[0].lastFailure;
  return githubSyncCards();
})()`, context);
assert.match(missingErrorCard, /github-sync-error[^>]*>\[SYNC_FAILED\] No error details were recorded\. Open Sync Diagnostic Log for this attempt\. Auto Sync is off\. No automatic retry is scheduled\.</,
  'a failed target without recorded details still displays an explicit diagnostic message');
const persistedFailureCard = vm.runInContext(`(() => {
  githubSyncData.runtime.primary = {status:'error'};
  githubSyncData.targets[0].lastFailure = {error:'Local content changed during synchronization: notes/Images/diagram.png'};
  return githubSyncCards();
})()`, context);
assert.match(persistedFailureCard, /github-sync-error[^>]*>\[SYNC_FAILED\] Local content changed during synchronization: notes\/Images\/diagram\.png Auto Sync is off\. No automatic retry is scheduled\.<\/small>/,
  "a persisted failure gives the actual cause directly on the target card");
assert.match(persistedFailureCard, /githubSyncForce\('primary',this\)" >Sync with Remote<\/button>/,
  "a persisted manual failure exposes an enabled retry action instead of an unusable instruction");
const queuedCard = vm.runInContext(`(() => {
  githubSyncData.runtime.primary = {status:'error',phase:'resolve-conflicts',lastError:'old failure',lastAttemptAt:'2026-09-30T20:00:00Z',activityAt:'2026-09-30T20:00:00Z'};
  githubSyncForce('primary', {});
  githubSyncOnRunQueued({targetId:'primary',queued:true});
  return githubSyncCards();
})()`, context);
assert.match(queuedCard, /github-sync-flow-step current" data-phase="queued"/,
  "a queued manual retry immediately shows the queue instead of the previous failure");
assert.doesNotMatch(queuedCard, /old failure|github-sync-error/, "the old error is hidden while a retry is pending");
vm.runInContext(`githubSyncOnState({runtime:{primary:{status:'error',phase:'resolve-conflicts',lastError:'old failure',lastAttemptAt:'2026-09-30T20:00:00Z',activityAt:'2026-09-30T20:00:00Z'}}})`, context);
assert.match(vm.runInContext('githubSyncCards()', context), /github-sync-flow-step current" data-phase="queued"/,
  "an old failure snapshot must not cancel the newly queued sync");
vm.runInContext(`githubSyncOnState({runtime:{primary:{status:'syncing',phase:'authenticating',lastAttemptAt:'2026-09-30T21:00:00Z',activityAt:'2026-09-30T21:00:01Z'}}})`, context);
assert.match(vm.runInContext('githubSyncCards()', context), /github-sync-flow-step current" data-phase="authenticating"/,
  "a new attempt moves from the queue to Authentication");
vm.runInContext(`githubSyncOnRuntimeState({targetId:'primary',state:{status:'syncing',phase:'fetch',detail:'Validating Remote',lastAttemptAt:'2026-09-30T21:00:00Z',activityAt:'2026-09-30T21:00:02Z'}})`, context);
assert.match(vm.runInContext('githubSyncCards()', context), /github-sync-flow-step current" data-phase="fetch"/,
  "the authoritative runtime phase replaces the optimistic queue phase");
vm.runInContext(`githubSyncOnRuntimeState({targetId:'primary',state:{status:'syncing',phase:'waiting-for-lock',lastAttemptAt:'2026-09-30T21:00:00Z',activityAt:'2026-09-30T21:00:01Z'}})`, context);
assert.match(vm.runInContext('githubSyncCards()', context), /github-sync-flow-step current" data-phase="fetch"/,
  "an older runtime event cannot move Fetch back to Git lock");
vm.runInContext(`githubSyncOnState({runtime:{primary:{status:'error',phase:'resolve-conflicts',lastError:'old failure',lastAttemptAt:'2026-09-30T20:00:00Z',activityAt:'2026-09-30T20:00:00Z'}}})`, context);
assert.match(vm.runInContext('githubSyncCards()', context), /github-sync-flow-step current" data-phase="fetch"/,
  "a late stale snapshot cannot roll Fetch back to the previous failure");
vm.runInContext(`githubSyncForcePending.add('primary'); githubSyncPendingAfter.set('primary','2026-09-30T20:00:00Z'); githubSyncOnRuntimeState({targetId:'primary',state:{status:'error',phase:'fetch',lastError:'current failure',lastAttemptAt:'2026-09-30T21:00:00Z',activityAt:'2026-09-30T21:00:03Z'}})`, context);
assert.match(vm.runInContext('githubSyncCards()', context), /github-sync-phase-current error" aria-hidden="true">Fetch \/ Pull failed</,
  "a terminal runtime error replaces the optimistic queue even without a full state snapshot");
vm.runInContext(`githubSyncForcePending.add('primary'); githubSyncOnRunQueued({targetId:'primary',queued:false})`, context);
assert.doesNotMatch(vm.runInContext('githubSyncCards()', context), /github-sync-flow-step current" data-phase="queued"/,
  "a rejected queue request clears the optimistic queue phase");

const conflictCard = vm.runInContext(`(() => {
  githubSyncData = {
    targets:[{
      id:'shared',
      name:'Shared Knowledge',
      repository:'https://github.com/example/knowledge.git',
      branch:'main',
      automation:{enabled:false,intervalMinutes:5,syncOnChange:true,initialSyncCompleted:false}
    }],
    runtime:{shared:{status:'paused'}},
    conflicts:{shared:{files:[
      {path:'recipes/Examples/Shared.recipe_123.json',type:'recipes',hasBase:true,hasLocal:true,hasRemote:true,candidateSource:'unresolved'},
      {path:'skills/System/PKM/PKM Skills.md',type:'skills',hasBase:true,hasLocal:true,hasRemote:true,candidateSource:'agent',rationale:'Merged both changes.'}
    ]}}
  };
  return githubSyncCards();
})()`, context);
assert.match(conflictCard, /github-sync-flow-step conflicts" data-phase="resolve-conflicts"/, "conflicts highlight the resolution node instead of a generic Syncing state");
assert.match(conflictCard, /Choose a candidate for each file, then Apply resolutions & Sync/, "the target gives a next step even when the conflict occurs after a push");
vm.runInContext("githubSyncForce('shared', {})", context);
assert.doesNotMatch(vm.runInContext('githubSyncCards()', context), /github-sync-conflict-actions|Choose a candidate/,
  "queued manual recheck hides old conflict choices without deleting them");
assert.match(vm.runInContext('githubSyncCards()', context), /current" data-phase="queued"/);
vm.runInContext("githubSyncOnRuntimeState({targetId:'shared',state:{status:'queued',phase:'waiting-for-lock',detail:'Queued for a new attempt'}})", context);
assert.doesNotMatch(vm.runInContext('githubSyncCards()', context), /github-sync-conflict-actions/);
for (const phase of ['authenticating', 'fetch', 'resolve-conflicts', 'commit', 'push', 'refresh-index']) {
  context.recheckPhase = phase;
  vm.runInContext("githubSyncOnRuntimeState({targetId:'shared',state:{status:'syncing',phase:recheckPhase,detail:'New attempt in progress',lastAttemptAt:'2026-10-13T04:40:00Z'}})", context);
  const card = vm.runInContext('githubSyncCards()', context);
  assert.match(card, new RegExp(`current" data-phase="${phase}"`), `old conflict does not override current ${phase} phase`);
  assert.doesNotMatch(card, /github-sync-conflict-actions|Choose a candidate/, "old conflict actions stay hidden throughout a new attempt");
}
assert.strictEqual(vm.runInContext("githubSyncData.conflicts.shared.files[1].candidateSource", context), 'agent',
  "rechecking preserves saved candidates");
vm.runInContext("githubSyncOnRuntimeState({targetId:'shared',state:{status:'conflicts',phase:'resolve-conflicts',lastAttemptAt:'2026-10-13T04:40:00Z'}})", context);
assert.match(vm.runInContext('githubSyncCards()', context), /github-sync-conflict-actions/,
  "a new attempt that really finds conflicts displays resolution choices again");
assert.match(extensionSource, /if \(reason !== "force-local-authority" && reason !== "manual"\) \{\s*const conflict = readGitHubSyncConflict/,
  "manual Sync bypasses the stored-conflict auto-sync gate and executes a fresh reconciliation");
const skillConflictPanel = vm.runInContext(`githubSyncConflictPanel('shared', { files: [{
  path: 'skills/Shared/One.md', type: 'skills', hasBase: true, hasLocal: true, hasRemote: true,
  candidateSource: 'unresolved'
}] })`, context);
assert.match(skillConflictPanel, /Use this machine[\s\S]*Use GitHub[\s\S]*Merge manually[\s\S]*Merge with Agent/,
  "a divergent Skill offers Local, Remote, human merge, and Agent merge");
const imageConflictPanel = vm.runInContext(`githubSyncConflictPanel('shared', { files: [{
  path: 'notes/Images/diagram.png', type: 'notes', hasBase: true, hasLocal: true, hasRemote: true,
  candidateSource: 'unresolved'
}] })`, context);
assert.match(imageConflictPanel, /Use this machine[\s\S]*Use GitHub[\s\S]*Apply resolutions &amp; Sync/, "PNG conflicts provide a human resolution path");
assert.doesNotMatch(imageConflictPanel, /Merge with Agent|Ask Agent for/, "binary PNG conflicts do not offer an unsupported Agent merge");
const breakdown = vm.runInContext(`githubSyncResolutionDiagram({
  localFiles:12,remoteFiles:11,totalFiles:13,rules:{unchanged:8,'remote-only':2,'local-only':1,'human-required':2},generatedAt:'2026-09-30T20:00:00Z'
}, [{candidateSource:'unresolved'},{candidateSource:'agent'}])`, context);
assert.match(breakdown, /<b>12<\/b><small>On this machine<\/small>[\s\S]*<b>11<\/b><small>On GitHub<\/small>[\s\S]*<b>13<\/b><small>Assessed<\/small>[\s\S]*<b>8<\/b><small>Unchanged<\/small>[\s\S]*<b>3<\/b><small>Rules resolved<\/small>[\s\S]*<b>2<\/b><small>Conflicts<\/small>/,
  "resolution counts distinguish local, remote, unchanged, rule-resolved and true conflicts");
assert.match(breakdown, /1 still need a choice · 1 Agent prepared for review/);
assert.match(vm.runInContext('githubSyncResolutionDiagram(undefined)', context), /<b>—<\/b><small>On this machine<\/small>/,
  "reports from before the count upgrade do not invent local or remote totals");
assert.doesNotMatch(source, /github-sync-resolution-bar/,
  "the persistent resolution flow omits the percentage bar and rule legend");
assert.match(extensionSource, /target\.lastResolutionReport = existing\?\.lastResolutionReport/,
  "saving an unchanged target preserves its persistent resolution report");
assert.match(source, /Force use Local · replace GitHub\?[\s\S]*one more native confirmation/,
  "Force Update is available only through a local danger button with a first explicit confirmation");
assert.match(extensionSource, /showInputBox\(\{[\s\S]*Explain why this destructive local-authority update is required[\s\S]*A reason is required/,
  "Force Update requires a non-empty user comment before the final native confirmation");
assert.match(extensionSource, /actionLabel = publicationUpgrade \? "Upgrade from this machine" : "Force use Local"[\s\S]*Actor: \$\{actor\}[\s\S]*Reason: \$\{comment\.trim\(\)\}[\s\S]*actionLabel,\n/,
  "the final native confirmation identifies the actor and audit comment");
assert.match(source, /Recheck with Remote/, "a manual sync can re-evaluate conflicts after schema migration or remote changes");
assert.match(source, /Sync with Remote/, "the primary action names the pull-merge-push workflow");
assert.match(source, /Restore snapshot…/, "historical file selection is clearly distinguished from normal synchronization");
assert.match(recoveredCard, /githubSyncForceRemote\('primary',this\)" disabled/, "Auto Sync disables Force use Remote");
assert.match(recoveredCard, /Force use Local/);
assert.match(recoveredCard, /Force use Remote/);
assert.match(coreSource, /githubSyncRunQueued.*finishAction\('githubSyncForceUpdate'\)/, "Local cancellation releases its own action button");
assert.match(coreSource, /githubSyncForceRemoteResult.*finishAction\('githubSyncForceRemote'\)/, "Remote completion and cancellation release the action button");
let remoteModal;
vm.runInContext("state.tab = 'other'", context);
context.pkModal = options => { remoteModal = options; };
vm.runInContext("githubSyncForceRemote('primary', {})", context);
assert.match(remoteModal.message, /Local-only selected files will be deleted/);
assert.match(remoteModal.message, /backed up; GitHub is not pushed/);
remoteModal.onOk();
vm.runInContext("githubSyncForceRemote('primary', {})", context);
assert.equal(requests.filter(request => request.command === "githubSyncForceRemote").length, 1, "Remote duplicate clicks are rejected");
assert(vm.runInContext("githubSyncRemotePending.has('primary')", context));
vm.runInContext("githubSyncOnRuntimeState({targetId:'primary',state:{status:'scheduled',lastAttemptAt:'future'}})", context);
assert(vm.runInContext("githubSyncRemotePending.has('primary')", context), "unrelated scheduler updates cannot clear Remote pending state");
vm.runInContext("githubSyncOnForceRemoteResult({targetId:'primary',cancelled:true})", context);
assert(!vm.runInContext("githubSyncRemotePending.has('primary')", context));
assert.match(source, /differences found[\s\S]*Remote was fetched read-only/,
  "initial setup presents a read-only comparison before applying changes");
assert.match(source, /githubSyncDifferenceTree[\s\S]*All Use GitHub[\s\S]*All Use This Machine/,
  "initial differences are organized as a file tree with bulk remote and local choices");
assert.match(source, /Merge manually/, "modified files expose an explicit merge choice");
assert.match(extensionSource, /previewGitHubSyncTarget[\s\S]*initial-preview/,
  "saving an initial target fetches a comparison instead of immediately scheduling synchronization");
assert.match(conflictCard, /Choice required/, "unresolved files visibly require a decision");
assert.doesNotMatch(conflictCard, /Agent merge|skills\/System\/PKM\/PKM Skills\.md/,
  "selected files disappear from the working tree instead of rendering hidden cards");
assert.match(conflictCard, /github-sync-resolved-group"[^>]*><summary>Prepared candidates · approval required<small>1 · review candidates<\/small>/,
  "selected files leave only one compact opt-in review entry");
assert.doesNotMatch(conflictCard, /github-sync-resolved-group" open/,
  "the resolved group is collapsed by default");
const expandedResolvedCard = vm.runInContext(`(() => {
  githubSyncResolvedExpanded.add('shared');
  return githubSyncCards();
})()`, context);
assert.match(expandedResolvedCard, /skills\/System\/PKM\/PKM Skills\.md[\s\S]*Agent merge/,
  "completed files remain available only after the user explicitly expands them");
vm.runInContext("githubSyncResolvedExpanded.delete('shared')", context);
assert.match(conflictCard, /workspace members.*choice required.*candidates awaiting approval/, "workspace counts distinguish choice and approval");
assert.doesNotMatch(conflictCard, /changed on both sides/, "presence flags do not prove two-sided changes");
assert.match(conflictCard, /All Use GitHub/, "the conflict workspace offers one-click GitHub staging for unresolved files");
assert.match(conflictCard, /Ask Agent for 1 unresolved/, "the Agent bulk action counts only unresolved compatible files");
assert.match(conflictCard, /Apply resolutions &amp; Sync<\/button>/);
assert.match(conflictCard, /onclick="githubSyncConflictAccept\('shared',this\)" disabled/,
  "Apply remains disabled until every file has an explicit resolution");
assert.match(source, /data-pending-label="\$\{initialPreview \? 'Preparing Initial Sync…' : 'Applying resolutions…'\}"[\s\S]*githubSyncConflictAccept/,
  "Apply choices exposes immediate Initial Sync feedback");
assert.match(coreSource, /githubSyncConflictAccept:900000/,
  "Initial Sync Apply has a dedicated stalled-operation timeout");
assert.match(coreSource, /githubSyncConflictAcceptProgress[\s\S]*updateActionProgress\('githubSyncConflictAccept'/,
  "Initial Sync progress renews the timeout and updates the pending button");
assert.doesNotMatch(/command === 'githubSyncState'[^\n]*/.exec(coreSource)?.[0] || "", /githubSyncConflictAccept/,
  "ordinary state refreshes cannot prematurely clear Initial Sync Apply feedback");
assert.match(extensionSource, /case "githubSyncConflictAccept"[\s\S]*githubSyncConflictAcceptProgress[\s\S]*githubSyncConflictAccepted/,
  "the host sends dedicated progress and terminal completion events for conflict acceptance");
assert.match(source, /Delete this machine[\s\S]*githubSyncConflictDeleteLocal/,
  "local-only files can explicitly accept GitHub absence");
assert.match(source, /Delete This Machine \(\$\{localOnly\}\)[\s\S]*githubSyncConflictDeleteLocalAll/,
  "local-only files support a visible bulk deletion action");
assert.match(extensionSource, /filter\(candidate => !candidate\.deleteRemote && !!candidate\.destination\)[\s\S]*flatMap\(\(\{ source, destination, content, originalLocal \}\)[\s\S]*destination: destination!, content, guard/,
  "accepted machine-local deletions use the atomic mutation path with a source snapshot guard");
assert.match(extensionSource, /candidate\.deleteLocal && candidate\.file\.type === "recipes"[\s\S]*applyGitHubSyncRecipeDeletes/,
  "accepted machine-local Recipe deletions use Project Store trash semantics");
assert.match(source, /aria-label="Open Sync Diagnostic Log"[^>]*openGitHubSyncDiagnosticLog/,
  "GitHub Sync exposes its persistent diagnostic log directly in the pane");
assert.match(extensionSource, /github_sync\.started[\s\S]*github_sync\.phase[\s\S]*github_sync\.catalog[\s\S]*github_sync\.completed/,
  "successful GitHub Sync runs emit structured lifecycle diagnostics");
assert.match(extensionSource, /github_sync\.failed[\s\S]*stack: diagnostic/,
  "failed GitHub Sync runs persist the full error stack");

const missingLocalCard = vm.runInContext(`(() => {
  githubSyncData.conflicts.shared = {files:[
    {path:'papers/Idea.md',type:'papers',hasBase:true,hasLocal:false,hasRemote:true,candidateSource:'unresolved'}
  ]};
  return githubSyncCards();
})()`, context);
assert.match(missingLocalCard, /All Use GitHub/, "a missing-local conflict offers the available restore candidate");
assert.doesNotMatch(missingLocalCard, /All Use This Machine/, "a missing-local conflict must not offer a no-op machine candidate");
assert.match(missingLocalCard, /Delete GitHub/, "a missing-local conflict offers an explicit remote deletion choice");
assert.match(missingLocalCard, /deletion safeguard, not proof of deletion[\s\S]*Apply resolutions &amp; Sync/,
  "absence is not deletion evidence and still requires approval");

const initialResolvedCard = vm.runInContext(`(() => {
  githubSyncData.conflicts.shared = {purpose:'initial-preview',remoteSchema:3,files:[
    {path:'notes/Remote.md',type:'notes',hasBase:false,hasLocal:false,hasRemote:true,candidateSource:'remote'},
    {path:'notes/Local.md',type:'notes',hasBase:false,hasLocal:true,hasRemote:false,candidateSource:'local'}
  ]};
  return githubSyncCards();
})()`, context);
assert.match(initialResolvedCard, /github-sync-resolved-group"[^>]*><summary>Prepared candidates · approval required<small>2 · review candidates<\/small>/,
  "automatically preserved one-sided files stay collapsed even for large initial comparisons");
assert.doesNotMatch(initialResolvedCard, /github-sync-conflict-file unresolved/,
  "a fully selected initial comparison does not render expanded unresolved files");
assert.doesNotMatch(initialResolvedCard, /notes\/Remote\.md|notes\/Local\.md/,
  "collapsed completed files are not rendered into the initial comparison DOM");
assert.match(source, /const previousScrollTop = detail\?\.scrollTop \|\| 0[\s\S]*detail\.scrollTop = Math\.min\(previousScrollTop/,
  "choosing a file preserves the comparison scroll position after host state rerenders");
assert.match(extensionSource, /candidateSource === "delete"[\s\S]*pendingDeletions/,
  "accepted deletion candidates become explicit GitHub Sync tombstones");
assert.match(extensionSource, /function refreshStaleGitHubSyncConflicts[\s\S]*refreshGitHubSyncConflictLocalCandidate/,
  "opening GitHub Sync refreshes stale machine-local conflict candidates");
assert.match(extensionSource, /function refreshStaleGitHubSyncConflicts[\s\S]*recipeSyncEntries\(\)[\s\S]*githubSyncManagedContent\("recipes"/,
  "Recipe stale checks compare the same layout-free canonical content used by GitHub publication");
assert.match(extensionSource, /function applyGitHubSyncRecipePulls[\s\S]*recipeSyncEntries\(\)[\s\S]*githubSyncManagedContent\("recipes"/,
  "Recipe pull safety checks ignore machine-local editor layout without weakening executable validation");
assert.match(extensionSource, /async function githubSyncStateData[\s\S]*withGitHubSyncTargetLock[\s\S]*refreshStaleGitHubSyncConflicts\(context, record\.targetId\)[\s\S]*listGitHubSyncConflicts/,
  "stale conflict snapshots are refreshed before the resolution workspace is serialized");
assert.match(extensionSource, /function clearEquivalentGitHubSyncConflict[\s\S]*current\.equals\(remote\)[\s\S]*clearGitHubSyncConflict/,
  "identity-only conflicts are retired only when every machine-local file exactly matches its remote candidate");
assert.match(extensionSource, /completeGitHubSyncTransaction[\s\S]*clearGitHubSyncConflict[\s\S]*report\(targetId, "refresh-index"/,
  "a successful recheck explicitly retires the previous conflict workspace before post-processing");
assert.match(extensionSource, /shouldExecute:[\s\S]*clearEquivalentGitHubSyncConflict\(context, targetId\)[\s\S]*conflict-awaiting-approval/,
  "the scheduler clears proven identity-only conflicts before applying the ordinary conflict gate");
assert.match(extensionSource, /if \(waitForExpensive\)[\s\S]*githubSyncFingerprintInWorker[\s\S]*readGitHubCachedManifest/,
  "the deferred state pass computes current type/folder fingerprints against the cached last-sync commit");
assert.match(source, /fingerprintsDeferred && shield\.dataset\.status[\s\S]*continue/,
  "the lightweight state pass preserves a previously resolved tab status instead of forcing yellow");
assert.match(source, /function githubSyncFolderMarker[\s\S]*folderShields/,
  "folder markers consume the deferred folder-level GitHub Sync status payload");
const fileMarker = vm.runInContext(`(() => {
  githubSyncData.catalog = {notes:[{id:'Adhoc/changed',syncPath:'notes/Adhoc/changed.md'}]};
  githubSyncData.fileShields = {notes:{'notes/Adhoc/changed.md':'yellow','notes/Adhoc/same.md':'green'}};
  return githubSyncFileMarker('notes','Adhoc/changed');
})()`, context);
assert.match(fileMarker, /github-sync-file-status/);
assert.match(fileMarker, /data-status="yellow"/);
assert.match(fileMarker, /File notes\/Adhoc\/changed\.md differs from at least one selected target/);
assert.match(vm.runInContext("githubSyncFileMarker('notes','same','notes/Adhoc/same.md')", context), /data-status="green"/);
assert.match(source, /function githubSyncOnState[\s\S]*updateGitHubSyncFileShields\(\)/,
  "file statuses patch existing leaf markers without rebuilding the active tree");
assert.match(source, /function githubSyncOnState[\s\S]*updateGitHubSyncFolderShields\(\)/,
  "deferred folder status updates patch existing markers in place");
assert.doesNotMatch(source.match(/function githubSyncOnState[\s\S]*?\n}/)?.[0] || "", /renderList|renderGlobalRecipes/,
  "GitHub Sync status responses must not rebuild or temporarily blank the active Knowledge view");
assert.match(source, /githubSyncStatusRequested \|\| tabCacheIsFresh/,
  "knowledge navigation coalesces lazy GitHub Sync status requests");

async function verifyRetryHost() {
  const targets = [
    {id:'primary',automation:{enabled:true,initialSyncCompleted:true}},
    {id:'other',automation:{enabled:true,initialSyncCompleted:true}},
  ];
  const queued = [];
  const host = vm.createContext({
    msg:{targetId:'primary'}, context:{},
    githubSyncTargetById: (_context, id) => targets.find(target => target.id === id),
    githubPublicationMigration: () => ({status:() => host.migration}),
    mutateGitHubSyncTargets: async (_context, _reason, change) => change(targets),
    configureGitHubSyncScheduler: () => {},
    requireGitHubSyncManualMode: target => { if (target.automation.enabled) throw new Error('Turn off Auto Sync'); },
    githubSyncScheduler:{request:(id, reason) => { queued.push({id,reason}); return true; }},
    githubSyncStateData: async () => ({}), respond:() => {}, migration:undefined,
    isSkillsOnlyGitHubSync: () => false,
    observeHostWriter: (_kind, work) => work(),
  });
  const execute = () => vm.runInContext(`(async () => { switch ('githubSyncRun') { ${retryHandler} } })()`, host);
  await assert.rejects(execute(), /Turn off Auto Sync/, 'ordinary direct requests still honor the Auto/manual boundary');
  assert.strictEqual(queued.length, 0);
  host.msg.pauseAutomation = true;
  host.migration = {phase:'staged'};
  await assert.rejects(execute(), /Complete or roll back/, 'invalid migration is rejected before pausing Auto');
  assert.strictEqual(targets[0].automation.enabled, true);
  host.migration = undefined;
  await execute();
  assert.strictEqual(targets[0].automation.enabled, false, 'explicit retry pauses only the chosen target');
  assert.strictEqual(targets[1].automation.enabled, true, 'other target automation is unchanged');
  assert.deepStrictEqual(queued, [{id:'primary',reason:'manual'}], 'recovery queues ordinary Sync, never Force Update');
  const autoPauseHandler = extensionSource.match(/onAutoPaused: targetId => \{([\s\S]*?)\n      \},\n      stateDirectory:/)?.[1];
  assert(autoPauseHandler, 'the host persists automatic-pause decisions');
  targets[0].automation.enabled = true;
  targets[0].lastFailure = {error:'network unavailable', attempts:3};
  const updates = [];
  host.log = {warn:() => {},error:message => { throw new Error(message); }};
  host.panels = {instances:new Map([['primary', {}]])};
  host.postToPanel = message => updates.push(message);
  const autoPause = vm.runInContext(`targetId => { ${autoPauseHandler} }`, host);
  autoPause('primary');
  await new Promise(resolve => setImmediate(resolve));
  assert.strictEqual(targets[0].automation.enabled, false, 'automatic exhaustion persists Auto off in the host target store');
  assert.strictEqual(targets[1].automation.enabled, true, 'automatic exhaustion never disables another target');
  assert.strictEqual(targets[0].lastFailure.error, 'network unavailable', 'automatic exhaustion retains failure details');
  assert.strictEqual(updates[0].command, 'githubSyncState', 'the persisted Auto off state is sent to the visible panel');
  host.msg.pauseAutomation = false;
  await execute();
  assert.strictEqual(queued.length, 2, 'normal Sync with Remote passes the host guard after automatic exhaustion');
}
const statusLifecycle = vm.runInContext(`(() => {
  const previous = githubSyncData;
  const targetId = 'status-lifecycle';
  githubSyncData = {
    targets:[{id:targetId,name:'Status lifecycle',automation:{enabled:true,initialSyncCompleted:true}}],
    runtime:{}
  };
  const result = {};
  githubSyncOnRuntimeState({targetId,state:{status:'scheduled',lastSuccessAt:'2026-11-05T23:20:00Z'}});
  result.completed = githubSyncCards();
  githubSyncOnState({runtime:{[targetId]:{status:'syncing',lastSuccessAt:'2026-11-05T23:20:00Z',lastAttemptAt:'2026-11-05T23:21:00Z'}}});
  result.missingPhase = githubSyncCards();
  githubSyncOnRuntimeState({targetId,state:{status:'queued',lastSuccessAt:'2026-11-05T23:20:00Z',lastAttemptAt:'2026-11-05T23:22:00Z'}});
  result.queued = githubSyncCards();
  githubSyncOnRunQueued({targetId,queued:false});
  githubSyncOnRuntimeState({targetId,state:{status:'syncing',phase:'fetch',lastAttemptAt:'2026-11-05T23:22:00Z',activityAt:'2026-11-05T23:22:01Z'}});
  result.fetch = githubSyncCards();
  githubSyncOnRuntimeState({targetId,state:{status:'scheduled',lastSuccessAt:'2026-11-05T23:23:00Z'}});
  result.finished = githubSyncCards();
  githubSyncRemotePending.add(targetId);
  result.remotePending = githubSyncCards();
  githubSyncRemotePending.delete(targetId);
  githubSyncActionFeedback.set(targetId,{error:true,message:'Repair approval failed.'});
  result.repairError = githubSyncActionFeedbackPanel(targetId,'syncing');
  githubSyncActionFeedback.delete(targetId);
  githubSyncData = previous;
  return result;
})()`, context);
assert.match(statusLifecycle.completed, /Last sync completed successfully\./);
assert.match(statusLifecycle.missingPhase, /current" data-phase="phase-unavailable"/);
assert.doesNotMatch(statusLifecycle.missingPhase, /sync completed successfully|Scheduled to fetch remote changes|Next fetch after/);
assert.match(statusLifecycle.queued, /current" data-phase="queued"/);
assert.doesNotMatch(statusLifecycle.queued, /sync completed successfully/);
assert.match(statusLifecycle.fetch, /current" data-phase="fetch"/);
assert.doesNotMatch(statusLifecycle.fetch, /already queued or running|phase details unavailable|sync completed successfully/);
assert.match(statusLifecycle.finished, /Last sync completed successfully\./);
assert.doesNotMatch(statusLifecycle.finished, /Sync queued|already queued or running/);
assert.match(statusLifecycle.remotePending, /current" data-phase="remote-replacement"/,
  "Remote review keeps its own activity label rather than claiming it is queued for Git execution");
assert.doesNotMatch(statusLifecycle.remotePending, /current" data-phase="queued"|sync completed successfully/);
assert.match(statusLifecycle.repairError, /role="alert".*Repair approval failed\./,
  "suppressing old sync outcomes must not hide unrelated action failures");

verifyRetryHost().then(() => console.log("github-sync UI tests passed")).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
