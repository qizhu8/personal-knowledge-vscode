# PKM Chat reliability case register

Initial evidence cutoff: 2026-12-05, installed version 5.0.31.
Scope: long-running tasks, multi-Agent and hierarchical collaboration.
This is a live engineering register, not a claim that the features below ship.

## Recording and closure rules

- Give each failure mode a stable ID. Record environment/build, trigger,
  expected/actual behavior, bounded evidence, impact, owner, recovery and test.
- Separate observed facts, confirmed causes and hypotheses. Deduplicate
  repeated symptoms, but retain materially different reproduction conditions.
- Track implementation, regression validation and installed acceptance
  separately. A source test passing does not prove the installed build changed.
- A blocked task must expose a concrete dependency and next action. Escalate
  authority or provider decisions; continue independent work. Do not retry
  unchanged failures indefinitely or manufacture a successful result.
- Preserve task/goal, input scope, attempt, worker version and effect identity
  through interruption. Unknown completion is not permission to replay.
- Close a case only with linked fix, relevant regression evidence and applicable
  runtime acceptance. A mitigation such as reload is not root-cause closure.
- Add focused deterministic regressions for reproducible logic failures.
  Resource, shutdown and real-provider cases also need measured integration
  qualification; mocks alone are insufficient.

## Observed failures

| ID / priority | Trigger and observation | Required handling and recovery | Current evidence / test gap |
| --- | --- | --- | --- |
| REL-001 / P1 | Manager receives a blocked worker result but does not produce effective follow-up; repeated busy dispatch and unchanged diagnostic reads do not advance the project. | Persist blocker, owner and next action; schedule independent work; bounded retries only after a changed prerequisite. Manager must not equate blocked with project completion. | Observed in the 5.0.31 collaboration run. End-to-end blocked-to-replan/dispatch regression pending. |
| REL-002 / P1 | Reading a blocked handoff with its unchanged SHA incorrectly reports that the version changed. Confirmed cause: identity validation also required semantic readiness. | Compare identity independently; diagnostic read may return `ready:false`; explicit `requireReady:true` must still reject. | Source fix and focused regression in [worker result tests](../../tests/test-worker-result-versions.js); included in prior 115/115 source Harness run. Not installed. |
| REL-003 / P1 | Model repeatedly handles opaque source-input IDs to submit `report_work`; large context increases the burden. | Host may bind omitted IDs only to the complete input scope actually transported. Reject stale or explicit mismatched scope; SDK-managed continuation cannot silently expand proof. | Source fix, [goal tests](../../tests/test-chat-work-goal.js) and real HTTP loop in [worker tests](../../tests/test-chat-workers.js). Prior source suites passed; final transport-binding focused run 7/7. Not installed. |
| REL-004 / P1 | Default 20-minute activity review interrupts an already authorized long task. | Time review defaults off; positive intervals remain opt-in. Preserve credit, permission and loop protections. | Source fix and elapsed-time tests in [worker tests](../../tests/test-chat-workers.js), plus [settings tests](../../tests/test-chat-credit-settings.js). Source validated, not installed. |
| REL-005 / P1 | `session_info` returns a large goal/objective/transition payload and can exceed tool output limits. Limit is 16,000 JavaScript characters, not UTF-8 bytes. | Bounded default projection with explicit detail/pagination; preserve identity and recovery-critical fields. Do not silently drop evidence or make the model repeat the same oversized call. | Observed failure; bounded-output implementation and exact-character-boundary tests pending. |
| REL-006 / P1 | Manager resume and worker preflight fail on 30-second VS Code model discovery timeouts; separate catalog refreshes also fail. | Persist interrupted state; retain original goal on explicit resume; surface dependency failure and retry only after recovery. No provider/model/credential fallback without authorization. | Repeated timeouts observed, including after user confirmed Copilot responds. Cause of catalog failure not established. Recovery and integration acceptance pending. |
| REL-007 / P1 | Extension Host reaches about 28.4 GiB RSS, later about 30.5 GiB, with about 389% aggregate CPU during the collaboration run. | Capture baseline and growth under bounded long-task/multi-Agent load, find retained allocations/backlog, bound the proven source and verify recovery. Reload is mitigation only. | Process measurements, not a heap attribution. No confirmed leak owner; caches, histories, message backlog and other extensions remain hypotheses. Memory budget and repeatable stress acceptance pending. |
| REL-008 / P1 | A `save_file` call remains running even though all three worker files match requested hashes on disk. Cancellation is accepted but reports `pending:true`. | Preserve original tool/effect identity and hashes; reconcile persisted effect before retry. Cancel acceptance is not quiescence. Never replay an uncertain write or force a guarded reload through active work. | Three files backed up and hashes verified. Terminal save/cancel acknowledgement unresolved at evidence cutoff. Add delayed-ack, cancel/write-race and restart reconciliation tests. |
| REL-009 / P2 | Webview displays backend-unreachable warning while the Host process still exists. Warning follows missing health pongs, not proof of SSH/network failure. | Report loss of responsiveness without asserting network cause; recover connection without replaying writes. | Health timeout behavior inspected; high Host load co-occurs but causality is not proved. Add missing/delayed/stale pong and reconnect tests. |
| REL-010 / P1 | A failed new worker preflight coexists with an older completed result in Chat progress. | Associate status/result/callback with exact receipt, activity, attempt and worker version. Never accept old completion as new task evidence. | New failed B preflight and older B result observed. Exact-attempt reconciliation acceptance pending; existing [version tests](../../tests/test-worker-result-versions.js) are relevant but not sufficient proof. |
| REL-011 / P2 | Agent/delegation UI duplicates verbose state and occupies excessive vertical space. | Compact, collapsible lists with one-line items; retain accessible detail, blockers and actionable status. Render canonical Backend state rather than invented UI events. | User screenshot and requirement recorded. Production queue projection/action contract and compact UI acceptance pending. |
| REL-012 / P1 | Profile learning can wait on its own Promise tail when Host writer admission is deferred. Confirmed and previously fixed by capturing the predecessor before reassignment. | Queued extraction must advance after admission, recover from rejected predecessors, and honor cancellation before inference. Drain acknowledgement is separate from cancellation request. | Existing deferred-admission and rejected-predecessor regressions in [fragment tests](../../tests/test-user-profile-fragments.js). Added queued cancellation/re-enable regression; record its validation below. Full native asset-learning loop remains incomplete. |
| REL-013 / P1 | Manager calls `native.tool.assign_workers` through `capability_read`; projected activity shows the leaf name, but retained dispatch proves the wrong entry point. Generic denial does not identify the correction. | Keep `ACCESS_DENIED`, name the operation and required `capability_call`/`capability_read`, and explicitly state no execution occurred. Never auto-route a mutation through a read request. | Source diagnostic fix in [capability tools](../../src/chat/capability-tools.ts); bidirectional wrong-entrypoint/no-leaf-invocation assertions in [registry tests](../../tests/test-capability-registry.js). Source-loaded suite 7/7 passed; not installed. |
| REL-014 / P1 | Two fresh installed 5.0.31 control Hosts advertise the same workspace while the old overloaded PID remains alive. Automatic unique-Host selection rejects dispatch. | Preserve the ambiguity guard. Resolve the authorized window/Host explicitly before sending; do not select newest arbitrarily or resend an uncertain request. | Both Host records observed. Debug correction was refused before submission; no manager delivery claimed. Host ownership/recovery integration remains open. |
| REL-015 / P2 | Keyboard focus enters an expanded historical Activity row without a wheel/pointer event; the next model event recenters the list and steals the reading anchor. | Entering an interactive child pauses automatic following just like pointer/wheel navigation. Retain row/list identity, focus and expanded detail; ordinary untouched live following must keep working. | Real-browser regression failed before fix and passed after the `focusin` guard in [Chat webview](../../src/webview/api-chat.js). Focused browser suite 5/5 covers historical anchors, live following, narrow LTR/RTL and compact footer. Source only, not installed; does not establish every reported jump has this cause. |
| REL-016 / P1 | Installed 5.0.35 B5 model-discovery timeout created a failed activity/attempt and error receipt but no assistant result. Later unrelated replies exist; `read_chat_result` throws "Worker result attempt is unavailable", blocking manager reconciliation and causing repeated discovery/report attempts. | Return explicitly unavailable diagnostic evidence for the exact terminal failed activity; retain its attempt identity through resolution. Never substitute later replies, certify readiness or claim no effects occurred. | Red [worker-version regression](../../tests/test-worker-result-versions.js), then built 75/75 across versions/workers/lifecycle; installed focused 6/6 including read/resolve for existing and temporary workers. 5.0.36 verified/installed, exact-slot ready successor ACK with no pending targets. Actual manager successfully used `capability_read` to inspect the old failure, `capability_call` to resolve it, and assigned a new B5 bridge activity. B5 entered a new running attempt; this proves recovery, not bridge/product acceptance. |
| REL-017 / P2 | After the manager explicitly inspected/resolved the old B5 failure and assigned a new activity, the old queued failure callback still woke another manager inference. Its exact event was consumed only by that redundant turn. | Explicit terminal acknowledgement must retire only its exact queued receipt/activity/attempt event, while retaining durable failure evidence, other outcomes and peer messages. Do not resolve or cancel the newly assigned worker in response to the stale callback. | 2026-12-06: terminal workers and settled tools verified before taking ownership. Red callback regression then source fix, built suites 78/78; verified/installed 5.0.37, exact-slot ready successor ACK, installed focused 9/9. Acknowledgement is durable before quota release; crash-before-release/reload reporting preserves other attempts and peer messages. |
| REL-018 / P1 | Native dispatch wrapper rejects on Stop while the underlying adapter stream is still unresolved. B5 correctly refused to manufacture checkpoint quiescence. Later B5 transport task and manager callback both ended on model inactivity timeout; no production bridge edits delivered. | Separate caller cancellation from actual adapter settlement; expose failures explicitly and require independent remote/tool/process effect reconciliation before checkpoint/restore. Preserve original goal and reject automatic effect replay. | New dispatch settlement contract and delayed-settlement/failure/pre-cancel tests passed in built 78/78; 5.0.37 installed focused 9/9 includes native settlement and existing HTTP Stop. This resolves the wrapper API gap only; VS Code adapter/remote effects and exact durable continuation integration remain unqualified. |

2026-12-06 live REL-017 follow-up: the manager initially chose an older,
already resolved receipt, correctly received a stale-owner rejection, then
repeated unsuccessful work reports instead of resolving the current failure.
That ineffective turn was explicitly cancelled and settled. A shorter
current-attempt-only instruction led to successful resolution of the actual
failed B5 activity, retirement of its queued callbacks, and a corrected
account-facade assignment to worker7. The manager returned to scheduler sleep
with the original goal still active; worker7 entered a new running attempt.
This validates recovery and acknowledgement behavior, not completion of the
account integration, exact continuation, compact UI or Profile reuse gates.

2026-12-06 direct account-owner follow-up: the workers' successful edit receipts
did not match the later current facade, and all three Chats had ended on model
inactivity. The outer implementation now exposes the private account queue port
in the actual runtime facade and account Host. Source build/typecheck and six
tests pass, including custody revocation during deferred admission, runtime
replacement refusal, close/detach behavior and real account-process
detach/reconnect without replay. Execution continuation and UI remain separate
gates; this is not completion of the production queue.

Installed 5.0.38 follow-up: seven account tests pass against the installed
payload. The added fixture uses the real canonical store/controller and writer
admission: a terminal event persists while dispatch is still settling, a later
advance does not replay it, and close remains denied until dispatch settles.
The active workspace Host still reports 5.0.37/busy. Scoped reload submitted no
request after the exact target failed the registry freshness check; no forced
stop or guard bypass was used. Installation is not active-Host acceptance.

## Required edge-case qualification

These are requirements to exercise, not claims that each failure was observed.

| ID | Scenario | Required invariant / regression |
| --- | --- | --- |
| EDGE-001 | Urgent task arrives while another task owns processes, tools or files. | Priority applies at a safe boundary; persist checkpoint and verify resource quiescence before switching; restore the original task once without duplicating effects. Unsafe preemption must remain visibly pending. |
| EDGE-002 | Worker succeeds, fails, cancels or becomes blocked while parent is busy/offline. | Durable terminal/blocker notification reaches the dispatcher's queue; retries deduplicate logical notifications and do not lose them on restart. A callback is not semantic acceptance. |
| EDGE-003 | Agent sends another Agent a response during inference or recipient unavailability. | Preserve message identity and task linkage; explicitly queue or report delivery blocker; consume at a defined boundary without losing current context. |
| EDGE-004 | Intermediate manager stops, restarts or receives late child results. | Preserve hierarchy and ownership; reject stale attempts without discarding useful diagnostics; no orphan active child or unresolved parent dependency hidden as success. |
| EDGE-005 | VS Code window closes or client disconnects. | Account-owned scheduler and queue persist independently. Distinguish client detach from task cancellation; explicitly report provider capability limits. Native VS Code inference must not be presented as working with every editor closed without proof. |
| EDGE-006 | Multiple clients/schedulers claim work or submit stale UI actions. | Single authoritative claim, fenced task/attempt/version updates, explicit conflict response; no duplicate execution. |
| EDGE-007 | Crash occurs between effect persistence, terminal state and callback acknowledgement. | Recover each boundary using durable identities; reconcile unknown effects and redeliver notifications idempotently. Never infer exactly-once execution from a successful enqueue. |
| EDGE-008 | High-priority arrivals continue, or one task remains blocked. | Exercise fairness and independent-task progress; define and measure starvation protection before claiming it. Never bypass permissions to unblock work. |
| EDGE-009 | Long histories, tool output and nested workers accumulate. | Bound hot-state retention and transport payloads while retaining recoverable durable evidence. Measure RSS over fixed task/round counts and post-task idle, not just startup. Select explicit budgets before resource acceptance. |
| EDGE-010 | Host identity/heartbeat changes during reload preparation. | Fail closed before submitting a mismatched request; target one authorized slot/build, require real quiescence and a ready same-slot successor acknowledgement. Other windows remain untouched. |

## Verification baseline and outstanding gates

- Prior Harness source run: 115/115 across goal, workers, credit settings and
  worker-result versions. Final transport-snapshot focused run: 7/7.
  These are historical run results, not tests rerun for this document.
- That source loader did **not** substitute the new queue store/controller.
  It does not qualify the production queue or C2 integration.
- At cutoff, C2 store changes still had five optional-task type errors;
  global typecheck, production build and installed qualification were not green.
- Production continuation bridge, durable checkpoint/restore integration,
  Backend lifecycle/callback wiring and canonical UI transport remained open.
- Runtime was still installed 5.0.31. Do not mark source fixes as shipped until
  a new immutable package is built, installed and verified.

For each follow-up, append the exact test name/command and outcome to its case,
link the implementation, and record installed version/build when qualified.
Keep large logs, raw conversations and environment-specific recovery receipts
out of this register; retain only bounded, non-sensitive supporting evidence.

### 2026-12-05 follow-up observations

- REL-007: subsequent old-Host sample was 195,837,112 KiB RSS (about 186.8 GiB);
  system available memory was about 10 GiB. This strengthens the resource
  emergency, not attribution to a particular extension or allocation.
- REL-008: official worker7 status later became stopped and persisted original
  attempt status cancelled. This does not retroactively acknowledge the original
  save tool or establish whole-Host resource quiescence.
- A responsive official control Host now has a different identity. Do not
  equate that with verified recovery or termination of the old overloaded PID.
- Profile baseline rerun: `node --test legacy/tests/test-user-profile-fragments.js`
  passed 11/11 before the additional queued-cancellation case. This uses existing
  dist and synthetic model fixtures, not installed real-model reuse acceptance.
- REL-012 follow-up: the same command passed 12/12 after adding
  `disabling automatic learning cancels admitted and queued jobs without poisoning later extraction`.
  It verifies no inference before deferred admission, cancellation of both
  pending jobs without fragment writes, visible drain, and successful extraction
  after re-enabling. No production code or installed bytes changed in this step.
- Live manager debugging additionally observed `session_info({checkpointAfter:0})`
  fail because no current checkpoint existed. This is not proof that original
  inputs are missing. Checkpoint pagination requires a real checkpoint; use the
  advertised original-input/evidence read path instead. Improved checkpoint
  diagnostics remain a follow-up, not part of the capability fix.
- Global `tsc --noEmit -p legacy/tsconfig.json` still fails on the five existing
  C2 optional-task errors at store lines 1692-1700. No type errors were reported
  in the changed capability module; global integration is not qualified.
- Manager intervention successfully reached `capability_call` assignment and
  started the new C2 worker activity. A later manager attempt still encountered
  REL-005 (`session_info` output exceeded the local limit); the wrong-entrypoint
  correction alone is therefore not full error-loop closure.
- Follow-up source integration (including store/controller/checkpoint source):
  255/255 passed across context, goals, workers, credit settings, worker versions,
  history storage and capability registry. Large Session diagnostics now expose
  explicit detail descriptors and hash-pinned ranges; the real HTTP regression
  reconstructs the original goal/acceptance below the 16,000-character tool cap,
  rejects stale hashes, and reports a missing checkpoint without a retry trap.
- Identical errors are deduplicated by Chat/attempt/action/message identity for
  notifications only; all inline/log failures remain observable. New errors or
  attempts still notify. Notification lifecycle regressions passed.
- Integration exposed a pre-existing partial-rollout hazard: ordinary Chat
  enqueue acquired canonical task metadata before a production continuation
  adapter existed. Ordinary Chat admission now explicitly chooses legacy mode;
  canonical Backend callers retain their default admission and fences. Tests
  verify legacy persistence and rejection of canonical-to-legacy downgrade.

### Installed repair qualification: 5.0.32

- New immutable package build:
  `35dffe41da896f62ee8cca30386df55c3a68c0375b147d4f6608b78e3d192393`.
  Official VS Code server installer succeeded; scoped reload received a ready,
  migration-ready successor in the exact manager window slot. Other windows
  were not reloaded.
- Actual built integration: 255/255; global TypeScript check and build passed.
  Package verifier passed metadata, fingerprints, dependency isolation and
  service lifecycle checks.
- Installed modules, not source substitution: focused HTTP/queue/capability
  regressions 6/6; installed browser Activity suite 5/5; installed notification
  lifecycle/deduplication checks passed. These qualify REL-005 bounded diagnostic
  output, REL-013 actionable routing denial and REL-015 keyboard reading anchors,
  not all possible model mistakes or visual jitter.
- REL-014 intervention now binds cancellation to a retained originating send
  receipt when necessary; normal control requires one fresh reviewed 5.0.32
  Host. Do not arbitrarily route to the newest Host. The older overloaded Host
  remains alive, so global Host lifecycle and REL-007 are still open.
- Manager was stopped while repairing and then explicitly resumed on 5.0.32.
  Production queue continuation, headless provider acceptance, full Profile asset
  synthesis/reuse and old-Host memory attribution are not closed by this repair.

### Post-install health warning investigation

- The 5.0.32 Host process was alive but sampled in disk sleep,
  `wait_on_page_bit_common`; system I/O full-stall average over ten seconds was
  about 16.6%. Available memory was about 4.5 GiB while the separate old Host
  still retained about 187 GiB. These observations do not prove which extension
  caused either condition or that SSH disconnected.
- An official read-only control request eventually succeeded, so the Backend
  was delayed, not demonstrated permanently unreachable. Manager status returned
  failed; inference recovery remains separate from transport responsiveness.
- Source follow-up makes webview health replies independent of writer admission.
  They contain only a validated probe ID, and all business messages remain gated.
  Lifecycle tests passed 7/7 and global typecheck passed. This follow-up is not
  installed in immutable 5.0.32 and cannot solve an event-loop or disk stall.

### Continued real-task recovery

- With explicit user approval, the exact old Host PID 2128901 was verified
  against its registry, slot and process command, then sent one SIGTERM.
  It reached zombie state with zero RSS; available memory recovered from
  about 4.5 GiB to about 98 GiB. No other Host was terminated, no SIGKILL
  was used, and uncertain tool effects were not replayed. This is resource
  recovery, not an identified or repaired memory leak.
- The original manager goal was explicitly resumed on 5.0.32 with the exact
  cancelled C2 receipt/activity/attempt and instructions to inspect and resolve
  the terminal activity before reassignment. Request admission is not successful
  reconciliation or acceptance of worker output.
- A browser-specific regression also reproduced health starvation behind
  deferred writer admission. Native and browser entry points now share an
  origin-only health reply path; invalid probe IDs are ignored, delivery
  exceptions remain visible, and business messages still require admission.
  The follow-up requires a new immutable build and installed qualification.

### 5.0.33 qualification and unresolved window ownership

- Built integration passed 276/276. Installed lifecycle/notification tests passed
  9/9, focused installed diagnostics/queue/dispatch tests 4/4 and real installed
  Activity browser tests 5/5. The normal VSIX verifier and installer succeeded.
- The exact manager-slot guarded reload request was submitted only after
  cancellation drained and Host migration became ready, but did not receive a
  same-slot successor ACK. The old manager PID exited. A ready 5.0.33 Host appeared
  in the *previous overloaded window's different slot*. Do not label it as the
  requested window's accepted successor or replay the reload.
- The manager's original goal was explicitly resumed on the unique fresh 5.0.33
  Host with context validation, and its prior C2 reassignment failure was traced
  to an omitted `Start a new task:` prefix: an unqualified continuation cannot
  silently move an unfinished worker goal to a new execution context.
- New Caffeinate boundary: selected managers include current recursive descendants.
  A lost publisher with previously working members is unknown, not complete;
  retain local protection until reconciliation or explicit Off. Infinite mode
  lasts only while VS Code runs. Local desktop OS acceptance remains independent
  of Linux policy/mock tests and must not be claimed from remote execution.

### Caffeinate delivery: 5.0.34

- Primary build/type-check and 159 related integration cases passed. Companion
  JavaScript passed strict Node/VS Code type-check. Nine focused companion/bridge
  cases cover recursive selection, removed links, cycles/overlap, unknown state,
  sequence fences, acquisition confirmation, explicit retry, Off during
  acquisition, Remote SSH UI-host placement and exact local acknowledgements.
- The normal package verifier now checks the fingerprinted nested companion VSIX,
  its local-only extension kind and exact allowed members. Only that nested VSIX
  is exempted from the ordinary package exclusion; no other installer is shipped.
- Official primary installation succeeded. The current slot's guarded reload
  received a same-slot 5.0.34 ready/migration-ready successor and pending=[] ACK.
  Installed native projection/bridge/lifecycle/notification tests passed 19/19.
- The primary command offers the bundled companion through VS Code's standard
  installer. Local desktop installation and a real Windows/macOS/Linux inhibitor
  receipt have not been observed; source/mock and remote installation are not
  local OS sleep-inhibition acceptance.
- The original manager was explicitly resumed after rollout and its request was
  running. Queue bridge ownership was handed back with the health/Caffeinate
  additions protected. This is admission, not completion of queue/Profile work
  or a passed multi-hour soak.

### Loading complaint and diagnostic projection: 5.0.35

- User reported roughly ten seconds on the Loading PKM Chat screen. The latest
  saved manager's last 40 messages totalled about 38.8 MB, but that is not the
  actual emitted page: the existing 20-message/512-KiB admission rule admitted
  one oversized first record, producing a 3,354,016-byte initial history page.
  Retrieval timelines and budget manifests dominated its size.
- Presentation now defers diagnostics above 64,000 characters while preserving
  full source records, message text, tool results and model context. Memory
  inspection explicitly loads correlated 64,000-character pages pinned to the
  complete diagnostic hash; changed revisions reject rather than mix pages.
- On the same saved history, the projected page was 523,174 bytes and contained
  six messages instead of one. Exact production-state serialization with
  synthetic native ports was 1,399,748 bytes; cold publish took about 1.12 seconds.
  The Memory tree still accounted for about 672 KiB. These are measured payload
  and Host costs, not proof of the user's end-to-end remote loading latency.
- Primary types/build and 105 focused cases passed. Installed browser tests 3/3
  verify explicit inspection, correlated paging, stale errors and unchanged
  reading anchors. Package verifier/official installer passed; exact same-slot
  ready/migration-ready reload ACK had no pending targets. No real-window
  post-fix first-state timing was available yet; do not claim all ten seconds
  eliminated or use reload alone as performance acceptance.
