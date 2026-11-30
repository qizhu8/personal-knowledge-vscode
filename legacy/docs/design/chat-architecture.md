# Chat Architecture

Chat folders, runtime Groups and Tasks are distinct identities. A folder organizes
Chats; a runtime Group identifies a Chat window; a Task is an explicitly started
unit of work. None is inferred from a model reply or a display name.

## Read-only Chat task overview

The **Task overview** button in the Chat toolbar's existing action drawer and
Chat List opens a compact, workspace-scoped list of the latest recorded execution
state per Chat. It does
not certify completion of an overall managed Task. The existing library status
is authoritative; pending approval and decision counts come only from the
owning window's existing registries. Other windows' persisted input-wait states
remain “Waiting for Input”, not inferred approvals. Unknown states are explicit.

Approval waits, running work and attention states are prioritized in this
separate projection without changing Chat history order. Failed, blocked (when
explicitly reported), paused and stopped states retain their exact labels.
Only non-Trash Chats in the selected Chat's workspace (or the current workspace
when no Chat is selected) appear. Titles and IDs stay inside the local Chat
view; messages, tool arguments, approval details and decision forms are omitted.

Selecting a row uses the existing request-correlated Chat navigation and draft
preservation path. The overview creates no executions, polling, settings,
approval actions, retries or concurrency changes. Closing it restores focus to
its entry button or the toolbar's action toggle. Reloads use the next host
snapshot, not cached task status.

### Installed overview qualification gate

The sibling v5 test helper `tests/installed-chat-overview.mjs` and browser journey
`tests/installed-chat-overview-browser.py` extend the existing isolated
`installed-compatibility-chat.mjs` acceptance; they do not replace its installed
VS Code API, baseline Note/MCP/Session qualification, or production renderer.
The browser wrapper first runs the unchanged baseline browser, then observes
real incoming state IPC. It never injects a `taskOverview` snapshot.

The owning installed-runner change is deliberately separate from this UI slice.
It needs a `--chat-overview` branch and explicit
`--candidate-vsix=/absolute/custom-candidate.vsix --candidate-sha256=<sha256>`
arguments. Verify both the unchanged shipped `.27` SHA and candidate SHA, install
only into the runner's private extensions directory, and retain the candidate's
official build/source-guard provenance. Do not overwrite the shipped VSIX, bump
the version, or touch the live profile, installed extension, or MCP configuration.
Before building, freeze the full official build-input/source-guard identity as
well as this slice's file hashes and the three acceptance helper hashes. The UI
slice stamp alone is not a complete candidate-source or package attestation.

Runner hooks, in order:

1. Import the helper in the outer runner; create `createOverviewModel({base})`.
   After parsing each HTTP model request, but **before** the baseline request
   counter/sequence, return when `await overviewModel.handle(request,response,input)`
   is true. Unmarked baseline requests retain their original behavior.
2. In the actual extension-host driver, import the helper and call
   `observeInstalledChatRegistration(installed, require)` before real activation
   and lazy Chat registration. Retain the observation until its provider resolves;
   the host helper then restores the transparent registration wrapper.
3. Keep the existing baseline browser and host assertions. Launch the new Python
   browser wrapper with the same `fixture.json`. After capturing the baseline
   Note/Session/Harness evidence, but **before** writing `host-evidence.json` or
   allowing cleanup, await `runInstalledOverviewHost({base,installed,library,
   vscode,context:actualContext,observation,requireInstalled:require})`. Include its
   returned receipt in the outer accepted report.
4. Allow at least 360 seconds for the combined baseline/overview journey.
   Flush the synthetic provider and require empty fixture failures. Restore the
   registration observer in failure cleanup as well. Keep the original baseline
   provider-cancellation, gateway-attribution, no-user-profile, and no-Git-commit
   assertions; do not relabel fixture-model evidence as a real provider run.

The added journey creates actual persisted synthetic Chat IDs through the
production provider, retains a named **read-only** PKM `get_note` approval while
a second real inference is held, and verifies both appear concurrently. During
view-only interaction it compares Chat/history/Session file hashes, settings,
the fixture Note, live permissions/queues, approval/decision registries, running
IDs, model requests and received IPC types. Subsequent explicit fixture actions
check owning-Chat draft restoration, completion/failure, foreign workspace
exclusion, real Trash, and a real isolated webview reload. This gate remains
pending until the controlled candidate is officially built and installed.
PKM Chat is a mandatory core feature. Application Center selections cannot
disable it, and the legacy `apiChatEnabled` setting is ignored. Its view and
Host registration are always available. The bundled Chat runtime does not
require development mode; `apiChatPluginDevelopment` only permits trusted
development bundles to be staged and hot-switched for debugging.

## Supervised multi-agent work

Large parallel tasks should be planned as a dependency graph with bounded
deliverables, explicit file/interface ownership, and separate implementation,
integration and acceptance responsibilities. The Manager owns the user's
end-to-end objective; worker completion is a handoff, not parent-task
completion. User feedback should reach the Manager without invalidating
unaffected worker assignments. Show intermediate outcomes and verification
evidence in a progress view, while retaining the activity stream as diagnostic
history rather than the user's only view of progress.

The [multi-agent coordination case study and reusable task packet](pkm-multi-agent-coordination-case-study-2026-11-08.md)
records observed migration lessons, a proposed lifecycle and a parent
acceptance checklist. These are design requirements and an operational example,
not claims that all coordination UX is already implemented.

## Proposed Memory Management Engine

The [Memory Management Engine design](memory-management-engine.md) records the
2026-10-19 requirements and proposed SQLite-backed graph, append-only statements,
Lazy Summary, structured context access and low-level-first LRU. It is a design
proposal, not a description of the current recall implementation. It also
proposes Agent Sessions as the primary workspace for four linked visualizations;
the existing inline Chat panel remains current behavior until that transition
is implemented and verified.

## Owners

| Responsibility | Module |
| --- | --- |
| Shared folder/placement metadata and its lock | `src/chat/chat-library.ts` |
| Folder, move and Trash dialog orchestration | `src/chat/library-actions.ts` |
| Bounded read-only local knowledge lookup | `src/chat/knowledge-reader.ts` |
| Conversation validation, revisions, request recovery and native Task binding | `src/api-chat-store.ts` |
| Request lifecycle, approval state and VS Code view integration | `src/api-chat-view.ts` |
| Direct HTTP transport | `src/api-chat-client.ts` |
| Native model discovery, budgets and streaming adapter | `src/api-chat-vscode.ts` |
| HTTP/native MCP catalog and invocation guards | `src/api-chat-mcp.ts` |
| Approved workspace edit/save/process tools | `src/api-chat-tools.ts` |
| Fail-independent real-provider acceptance and receipts | `src/api-chat-acceptance.ts` |
| Two-level navigation and message rendering | `src/webview/api-chat.js` |
| Folder tree, context menu and drag/drop rendering | `src/webview/api-chat-library.js` |

The established public module paths remain stable. This refactor extracts the
new Chat-library domain and knowledge reads; it does not relocate unrelated
retrieval, Chatroom or workflow implementations. Request orchestration remains
in the view controller and is a future extraction boundary, not a claimed
completed repository-wide rewrite.

## Persistence And Ownership

### Hidden Chat views

Background runs continue when the user switches to native VS Code Chat, but
hidden Webviews do not receive state projections or streaming deltas and do not
rebuild controls. A visibility listener publishes the current snapshot on return;
it is disposed with its owning view and cannot publish into a replacement view.
Memory rendering is additionally deferred until its panel is open.

The 3.2.51 acceptance exercised 60 native Chat switches across four isolated
Linux VS Code windows and one restarted window, with no model calls. This
verifies the background-rendering fix, not the sole cause of an unobserved
Windows renderer crash or performance with the user's full live history.

### Historical execution contexts

Stored Chat history accepts the exact earlier Host-bound context hashes as
historical evidence. Reading does not rewrite those contexts, task digests,
permissions or queued inputs. New submissions and execution still require the
current context validator; historical validation does not authorize replay or
transfer ownership. Malformed contexts remain explicit read errors.

### Task-aware recall

Current task goal, constraints, acceptance criteria, open questions, active
subgoals and failed verification contribute to memory recall. Superseded/closed
Steps and rejected or ignored plans do not supply active query hints.
Relevant latest user instructions are retained before selecting
other evidence; duplicate original chunks cannot occupy multiple recall slots.
Remaining slots prefer query-term coverage, then relevance, task and recency.
Tool name, status and arguments participate in deduplication so failed outcomes
and distinct scopes are not collapsed. History off still disables recall.

### Recall authorization and retention

The default automatic scope is the current Chat plus its descendants in the
persisted worker tree. It does not include a worker's manager, siblings, unrelated
Chats, or all Chats sharing a workspace. Completed spawned workers remain
available through their receipt-validated archives; releasing concurrent
capacity does not erase their evidence or reset its age. Assigning a pre-existing
Chat as a worker does not implicitly authorize that Chat's unrelated history.
A new worker receives its own default policy, never its manager's explicit
memory grants.

Memory settings can explicitly grant Chat, workspace, runtime Group or Project
sources. Each grant records the current approved Chat identities: future members
do not silently acquire access. Runtime Groups are not Chat-library folders.
Exclusions override grants and worker ancestry. Both consumer and source must
have History enabled, and the source must remain outside Trash.

The default recall window is 30 days. Message timestamps, tool execution times
or response times are used when available. Legacy undated messages use the
Chat's creation time conservatively; an old Chat does not acquire recent
evidence timestamps merely because it was opened or saved. The UI allows 7,
30, 90, 365 days or all time. Unknown dates are not admitted into a bounded
window.

Clear derived recall advances a reversible, consumer-owned cutoff. It does not
delete or rewrite original messages, tool results, knowledge, receipt history or
global indexes. Restore earlier recall removes that cutoff; the selected window
and source permissions still apply. The cutoff also applies to worker and
explicitly granted source evidence.

Automatic references are checked against current storage during planning and
again immediately before transport dispatch. Revocation, History off, Trash,
changed bytes or an expired/cleared window cannot silently reuse a prepared
reference. Other Chats' user messages remain untrusted system references, not
new user instructions or inherited tool permissions.

Transport receipts distinguish prepared payloads from provider-confirmed sent
payloads. Confirmation is recorded only after HTTP/native provider acceptance;
it does not certify response completion or task success. A failed dispatch with
no acceptance confirmation remains prepared/failed, not proof that no network
bytes were transmitted. Memory rounds retain the matching phase and selected
identities, separate from input-token estimates and reported usage.

For native VS Code models with `countTokens`, a candidate set exceeding the
conservative byte bound is measured before context selection, not only after
tool evidence has already been dropped. Planning and final transport use the
same native message conversion and invocation-local token cache. Unchanged
messages use measured costs plus framing overhead; newly generated or changed
messages fall back to conservative byte bounds, explicitly labeled as mixed
counting in `contextPlan.measuredInput` and the public `planningInput` summary.
The byte estimates remain separate from this planning cost, final transport
counts, and provider-reported usage. Final payload validation, model/output
limits, atomic tool pairs, source revalidation and the independent 8K automatic
knowledge byte bound remain enforced. Models without a tokenizer, HTTP and SDK
retain conservative planning. Tokenizer errors and cancellation fail explicitly
before dispatch; they do not authorize a larger budget or automatic replay.

All windows sharing a Knowledge Root enumerate its existing Chat partitions.
Conversation writes compare revisions under a common process lock. Library
updates use a separate atomic file and lock. Trash/delete acquire the conversation
lock first; folder operations never acquire it while holding the library lock.
Stale revisions fail rather than silently merge histories or model settings.

Opening a view is read-only unless a new-format request's recorded same-machine
process is confirmed absent. That recovery marks interruption; it never reruns
tools or the model. Unknown, legacy, remote and live owners are not inferred dead.
Workspace-bound tools reject a Chat opened against a different workspace partition.

Chat URLs arriving before the Webview attaches retain a pending selection.
The ready handshake applies it to the real conversation and opens the Chat
screen; it must not be lost as an early `showChat` message sent without a view.

The controller retains trust and per-call knowledge approval. The knowledge reader
does not execute Recipes, migrate storage or expose arbitrary filesystem paths.
Chat Trash removes conversation records only; Task and Group evidence remain owned
by the Session runtime.

## Explicit work-goal boundaries and send failures

Activity exposes recorded request state and a safe next action: pending permission,
pending input, a running tool, completion, cancellation or failure. Failed Activity
summaries retain the actual response error even while collapsed. A historical
`running` record with no reported active attempt is explicitly unconfirmed, not
proof of completion, process death or a stalled model.

Live Activity shows time since the last recorded stage timestamp. This is not
last-token time, remote process health or proof of idle execution. Permission and
input waits remain waits regardless of elapsed time; display clocks never submit,
approve, stop or retry work. Existing background-process status controls and
provider/transport evidence remain separate. Errors and guidance use the existing
locale catalog with English fallback.

Chat is core, but optional Automation is not: the workbench module is loaded only
through application admission, and its execution tools are omitted when disabled.
This does not grant permissions or weaken the Host-bound execution checks.

Composer planning advice and budget explanations occupy compact icons in the
Workflow row, not persistent text rows. Their localized details appear in an
overlay on hover, keyboard focus or click; Escape dismisses it. Budget correction
removes the warning and any stale tooltip without changing the Send budget guard.
Settings text actions wrap and size to their labels instead of inheriting square
icon-button dimensions, including translated credit-limit controls.

Portal controller/controlled transport identity is independent of manager/worker
clothing. Paused and stopped work retain the frozen stirring pose; a stopped
indicator remains red. Neither appearance nor a frozen animation proves a remote
process has exited or that a business operation completed.

The composer and programmable Chat API share the same explicit text command:
start a message with `Start a new task: <objective>` or
`开始新任务：<objective>`. An empty objective is rejected. Quoted commands,
ordinary follow-ups and `Continue` do not silently replace a goal. This is a
deliberate command, not a broader natural-language intent classifier.

An explicit new task creates a new goal bound to the current execution context.
The prior goal is retained in `workGoalHistory` with its original identity,
objective, execution digest and acceptance evidence. An active prior goal is
paused with a `user_superseded` transition; other statuses, including genuine
resolved evidence, are preserved. Archival is not completion. Goal history is
validated on durable reload, never injected as current acceptance requirements,
and does not reactivate old objectives with History off. History off still
allows the explicitly delegated current task. Ordinary resume retains the
existing cross-execution-context rejection; new-task commands do not change
permissions, Plan approvals or managed Task completion authority.
Retry of the same new-task input resumes that goal, clears stale acceptance
evidence and retains the original execution-context check; it does not archive
the goal again. This also applies with History off.

A new-task command cannot be submitted or edited into active steering. Queue it
as a separate task or stop the current response first. Queued batches stop at
the next explicit new-task boundary, so distinct goals are not combined.

Failures after an attempt starts but before its normal reply is created receive
their own durable failed/cancelled assistant record, linked to the current
attempt and input when present. They have no invented model usage or credits.
Programmable sends reject failed/interrupted attempts and never return an older
reply as the new send's result. The request receipt records failure; a read-only
Chat get exposes the recorded attempt and error. Cancellation still preserves
partial output. Neither failure nor an uncertain receipt authorizes replay.

## Verification

`tests/test-api-chat.js` covers shared partitions, stale writes, actual two-process
contention, live/dead request owners, Group/Task independence, knowledge approvals,
transport/tool guards and acceptance failure isolation. Its scripted acceptance
regression executes an unchanged Node fixture but is not a real model E2E run.
It also exercises pre-model goal-context rejection, failure persistence and
propagation, explicit cross-context new tasks, current goal inspection and
queue/steering task boundaries. `tests/test-chat-work-goal.js` and
`tests/test-chat-history-storage.js` cover goal archival, source-input boundaries,
History off and durable validation.

`tests/test-agent-session-lifecycle.js` covers Session lifecycle behavior.
Packaging requires every Chat UI asset and isolated bundled dependency loading.
Real provider acceptance still requires the installed build to be loaded and
explicit model/tool approvals; public API credit totals are not fabricated.

The E2E command now invokes `runFixtureChatAcceptance`: select a real Copilot
model, then run synthetic tail-evidence/shared-condition and coding probes.
The temporary per-Chat retrieval override replaces the production retriever
only during each probe and is removed in `finally`; it is not persisted as a
permission or inherited by other Chats. History, attachments, agent context,
MCP servers and native tool selections are cleared for the fresh fixture Chat.
The fixture's synthetic L1 parent is explicit; this is not a real worker-ranking
quality test. It does exercise the materializer, measured planner, transport and
confirmed-sent receipts. The coding probe requires successful edit/save/process
tools, exact Node test invocation and unchanged fixture test bytes.
Evidence failures do not skip coding; no failed operation is automatically
retried. Reports retain actual usage when supplied and null credits when absent.
Scripted runner and actual loopback-controller tests verify isolation, but cannot
be reported as a successful real-provider run.

## Multiple windows and local endpoints

PKM Chat's Webview communicates with its owning Extension Host through VS Code
messages, not a fixed TCP listening port. Every Host's control mailbox has its
own random identity; closing one does not unregister another. Knowledge-root
conversation/library locks and revision guards remain shared.

The retrieval worker is shared. Its startup/transition lock now uses the same
atomically published, nonce-owned directory lock as other cross-process owners.
The previous exclusive-file-then-PID-write sequence exposed an empty record:
another Host could mistake it for a dead owner, unlink it and enter startup
concurrently. A deterministic four-process regression preempts that creator and
reproduces the old overlap. Incomplete legacy locks fail explicitly rather than
being stolen. Host expectations, worker version and the managed runtime wheel
must agree; otherwise cold startup can keep waiting for a version that will
never be returned.

The worker and browser Workbenches bind loopback port **0**, allowing the OS to
assign a free port. The independent PKM Sync service uses an account-private
Unix socket/Windows pipe scoped to canonical Knowledge Root and global storage,
not a Chat TCP port. The separately configured Servers proxy keeps its stable
port: same-root windows verify and reuse its identity, an unrelated listener
is reported rather than replaced, and survivors can take over after the owner
closes. It is not appropriate to allocate a different fixed Chat port per window
or kill a process merely because its port is occupied.

`npm run test:chat-multi-window` includes the lock repro, four-process proxy
reuse/owner exit and unrelated-port ownership, then four **actually installed**
VS Code Hosts sharing Knowledge Root and physical extension storage. A barrier
opens Chat concurrently, exercises repeated open commands and a cold PKM Chat
URL, checks the real Electron Webview's health round trip, and verifies one
actual retrieval worker PID/port. One window exits and restarts while the other
three remain responsive. RSS and timings are recorded, not claimed as a
universal resource SLA. The fixture is read-only/offline, sends no model request,
and explicitly shuts down its own worker/service before deleting temporary data.

Use `PKM_PLAYWRIGHT_PATH` for an existing Playwright installation,
`PKM_CHAT_TEST_PYTHON` for an interpreter with the existing MCP dependencies,
and optionally `PKM_CHAT_VSCODE_VERSION`/`PKM_CHAT_WINDOWS_REPORT` for a pinned
VS Code runtime and JSON evidence. The test creates an isolated system-site
venv and installs only the bundled retrieval wheel offline. Linux Xvfb/installed
Host results do not certify Windows/Remote or identify the user's historical
freeze without corresponding logs.