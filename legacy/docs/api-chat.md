#  Independent API Chat

## Explicit Manager role

Send `/manager` or `/normal` as a standalone local control command. These
commands persist the role without starting a model, discovering credentials or
changing Chat/Plan/Execute state. They require an idle Chat: queued, running,
delegated and remote-controlled work is never cancelled or adopted to change a
role. Unknown standalone slash commands fail explicitly; quote literal single
segment paths or command examples as code.
Role-aware submissions and project binding carry the displayed policy revision;
late commands cannot overwrite a newer role selection. Exact acknowledged
submissions are idempotent.

Manager mode requires the canonical account backend, an explicitly selected,
already enabled Project Tree, a scoped durable session checkpoint, and the real
canonical subagent runtime. Missing requirements block execution; there is no
ordinary, native or detached fallback. Binding creates a real coordination
Work Item in an ordinary Note, registers it through the existing ledger, and
never enables enforcement or resolves unknown writers. Another project needs
another Chat so that existing attempts and memory cannot be retargeted.

Manager user turns enter the same canonical Queue and original Harness as
other development work. Project allocation reads the complete source census;
`manager_tree` can register existing source items and explicitly transition
planning/todo/blocked/need-input with current revision/version checks. It
cannot accept work, ignore unknown outcomes or change its own active
coordination item. Actual development must use `spawn_workers` with exact ready
Work Item identities. Planning and clarification need not start a worker.
Direct edits, commands and alternate MCP/native effect aliases are denied at
the actual tool boundary, not just omitted from the advertised schema.

`manager_memory` reads the scoped checkpoint; `manager_checkpoint` saves
coordination decisions together with current pending/review items and genuine
ledger receipt references. Turn completion also checkpoints the actual reply
as explicitly untrusted narrative, retaining prior context across follow-ups.
Bounded excerpts reference the complete saved Chat rather than presenting
truncation as a complete history. Narrative is never acceptance evidence.
Exiting with `/normal` retains the binding and memory and does not cancel
workers, disable the project tree, approve a Plan or bypass existing gates.
Existing canonical workflow restrictions still apply; selecting a role does
not make an unsupported execution path available.

The composer shows command candidates, the current role/project, and backend
Tree/memory/subagent readiness. Role commands remain usable without a selected
model; ordinary messages retain model and budget validation. Source-level
policy and real HTTP Queue/Harness tests are separate from installation/live
cutover qualification.

### Audited offline native recovery

Manager commands cannot recover or abandon native writers. A separate Linux
operator channel provides `native-writer-recovery-cli.js inspect ROOT` in the
Core payload. Inspection does not fence admission or change journal records.

`archive ROOT --confirm REVIEW_SHA256 --decision PRIVATE_DECISION_JSON`
requires a separately approved offline maintenance window, already fenced
admission, exact session/unresolved operation identities, an explicit reason,
and true `acknowledgeUnknownEffects`, `acknowledgeNotDrained` and
`acknowledgeSeparateCutoverReview` acknowledgements. The decision must declare
`archive-unknown-without-replay`. Live unresolved profiles, replaced,
unverifiable or differently namespaced producer pins, unfamiliar journals, changed reviews and
active/uninspectable legacy writers refuse archival. Unpinned non-profile
operations are refused by default. They require a separate exact
`unattributedOperations` entry for each operation, matching its ID and kind,
with `acknowledgeProducerIdentityUnavailable=true` and an individual risk-review
reason. This accepts the lack of producer identity for archival only; it is not
producer-closure evidence and cannot override live pins or offline inventory.
Private decision JSON is bounded to 4 MiB. Run the operator outside the Knowledge Root after normal service
closure; stopping a process is not proof that its effects completed.

A live process with an identical original pending/completion pair does not by
itself make that completed native profile unresolved. Other incomplete profiles
in the same process still block, and replaced or unverifiable process pins still
refuse review. This journal distinction does not exempt any process from the
separate Linux offline inventory or prove that unrelated writers are drained.

The channel uses the original admission lock and an exclusive kernel writer
fence, durably records the decision before atomically moving the intact journal
to its audit archive, and never creates completion certificates. Effects remain
`UNKNOWN`, `registeredWritersDrained=false`, `automaticReplay=false` and
`cutoverAuthorized=false`. Existing account owners require separate explicit
reconfiguration; compatibility custody recovery and installed/live acceptance
remain independent gates. Cold component qualification uses only newly created,
identity-bound private fixtures and is never live inventory authority.

Implementation and isolated qualification do **not** authorize processing real
unknown work. Review the concrete maintenance plan, affected services and risks
with the user before creating a decision file or executing archival.

#### Explicit session-metadata-only repair

The default maintenance boundary remains full Root offline inventory. A
separately approved decision can instead declare
`maintenanceScope="session-metadata-only"` together with
`acknowledgeNotRootQuiescent=true`; either field alone is refused. This narrowly
repairs the old admission namespace, not knowledge files or a Root migration.
The original persistent admission fence, exact journal/session/SHA review,
incomplete pinned-producer checks, individual unpinned UNKNOWN risk reviews,
exclusive kernel writer fence, original admission lock, repeated validation and
durable atomic archive remain mandatory. No PID allowlist or process-name
exception is used.

Long-lived sessions may contain up to 32,768 journal records and 1,024 explicitly
reviewed unresolved operations. Completed pairs are still fully validated and
preserved, not pruned to fit a limit. The operator CLI accepts private decisions
up to 4 MiB; archives are refused before publication if their receipt would
exceed the same 8 MiB limit used for readback. None of these bounds permit
omitting individual UNKNOWN reviews or bypassing live-producer checks.

This mode does not require unrelated terminals, language services or completed
native hosts to exit. Its receipt explicitly records
`rootQuiescenceEstablished=false`; it does not establish that legacy writers
stopped, infer historical completion, replay work, enable a tree or authorize
cutover. The UNKNOWN journal remains intact in its audit archive. Original
custody disposition and actual knowledge-owner startup remain separate gates.

Rebinding an account from such an archive requires explicit matching
`--session-metadata-only --acknowledge-not-root-quiescent` on
`account-application-cli.js rebind-native-session`. The programmatic review
requires the matching decision fields. A default full-offline rebind cannot
silently consume a metadata-only archive. By default old account completion and
clean owner exit are still required. A separately reviewed, archived dead
owner's UNKNOWN can instead be explicitly abandoned with
`--acknowledge-abandoned-owner-unknown` (programmatic
`acknowledgeAbandonedOwnerUnknown=true`), only with metadata-only scope.
The exact archived account profile must be unresolved, all its unresolved
process pins must be dead, and any coordinator owner record must be stopped
and match an abandoned profile PID. This is not completion or drain evidence:
the inspection, rebind result and audit record
`originalProfileCompletionRecorded=false` and
`profileUnknownExplicitlyAbandoned=true`. No completion record is generated.
Distinct accepting new session, genuinely completed new profiles, secret review
and enabled-tree guards remain mandatory; unresolved business lifecycle receipts
still block startup.

Rebind preserves an existing Root-matching Browser endpoint verbatim beside its
audit, then removes the obsolete endpoint hint before changing the binding.
It never retargets the old session/port to the successor; a new owner publishes
its own endpoint. Invalid or changing endpoint state refuses rebind. Startup
validates endpoint/session consistency before registering a native profile so
this configuration error cannot itself leave another incomplete profile.

On Linux, run the official VS Code installation CLI with `umask 077` and
verify the actual installed Chat artifact with `verifyChatRuntimePlugin`
before starting an owner. An installer inherited `umask 002` can create
group-writable runtime directories; the controller correctly refuses them.
Reinstall the same verified VSIX with private permissions rather than weakening
artifact ownership checks. Package validation alone does not qualify the
permissions created by the real installer.

#### Restricted process inspection

The Core diagnostic entry `linux-legacy-writer-quiescence-cli.js inspect ROOT`
is read-only and never requests privilege by default. Its explicit
`--privileged-read-only` option uses `sudo -A` for a separate, fixed-source
observer, not for the application or archive operation. Run it as the non-root
Root owner. It requires administrator-owned system executables under `/usr/bin`;
user-installed Node executables are not elevated.
An askpass provider must already be configured. A missing or cancelled provider
refuses inspection rather than falling back to an insecure password channel.

The observer only reads process metadata for that Root owner's UID. Every
request pins the PID/start identity and canonical Root device/inode. Actual
spawned-sudo ancestry and root credentials are checked before accepting replies.
The same bounded descriptor/cwd reader runs normally and in the observer.
Only permission-denied metadata reads can use this fallback: active services,
extension hosts, rooted working directories, writable handles, changed
identities and unreadable process records still block. Requests, responses and
observer lifetime are bounded; closure uses the observer's own stdin, never
termination of other processes. Cancellation or any failed check refuses
inspection, without automatic sudo retry.

Programmatic operators can explicitly wrap their checks with
`withLinuxPrivilegedProcessInspection(ROOT, async () => ...)` from the Core
module of the same name. The live scope stays private to that asynchronous
operation and cannot be supplied as a JSON report, PID allowlist or completion
certificate. The diagnostic CLI cannot archive, replay, start owners or grant
cutover. Native/Original recovery still needs its separate exact review and
authorization; existing recovery CLIs and frozen operator bundles do not opt in
automatically. Source/component tests are not a successful privileged-host
qualification.

After archival and separate Original-custody disposition, normal native activation
must establish a **distinct** accepting session whose profiles then genuinely
complete. No old session ID is reused. The account operator can explicitly run
`account-application-cli.js rebind-native-session --root ROOT --review-account-host
--archive ARCHIVE --review-sha256 REVIEW_SHA256 --session FRESH_SESSION_ID`.
This verifies the packaged Core, original archived account-profile completion,
unchanged Root/archive bytes and process identities, actual offline inventory,
clean owner exit and all fresh-profile completions. A dead or archived UNKNOWN
account profile cannot replace original completion evidence. An absent/empty
fresh fleet, enabled development tree, existing secret-provider review or uncertain
secret intent refuses rebinding and needs separate explicit resolution.

The operator persists a private review before replacing only the account's
session/payload review. It preserves Source, history, session memory and old
credentials without copying their execution or secret-store authority. It does
not start an owner, restore MCP, replay work, enable a tree or authorize cutover.
Existing `configure` still refuses overwriting a binding. Fixed-source cold
qualification accepts only factory-branded fixtures and their own private account
directory; it is not exposed as an operator CLI option.

## Development task-tree authority

The development tree is a Work Item model, not an inference from Chat titles,
elapsed time or the session's development checklist. Its shared backend contract
distinguishes direction/feature/idea/task, parent decomposition from execution
dependencies, and planning/todo/working/blocked/need-input/failed/ignored/done.
Completion requires explicit evidence review; a green child does not complete
its parent. Historical failed attempts remain distinct from the current status.

The owner-private execution ledger persists claims before dispatch, fences exact
revisions/versions and attempt identities under a cross-process lock, and keeps
unknown attempts reserved across restart. A complete source census is required
for leaf admission and explicit aggregate acceptance. Dependencies, descendants
and their current specifications are revalidated rather than inferred from
counts. Completion records are submissions awaiting review, not acceptance.
An owner-authorized stopped continuation uses a new attempt linked by
`previousAttemptId`, never reopens the old attempt or changes its outcome.
The ledger requires the latest attempt to be known-cancelled and preserves the
exact Work Item, Chat, agent, specification and input binding. The link alone
is not checkpoint authority; producer closure and owner-private restoration
validation are still required. Unknown attempts cannot take this path.
The first store is bounded to 100 projects, 500 registered items per project,
64 attempts per item, 2,000 events and 1 MiB; exhaustion refuses explicitly.

The Note-backed definition adapter reuses existing Work Items rather than
copying goals and acceptance into a second planning store. Stable Note identity
plus local item identity survives Note rename; same-name replacements cannot
inherit the original task. Scope, objective, ownership/review policy and source
lifecycle changes invalidate the specification digest. Unrelated sibling
comments do not. Complete project discovery, exact Root ownership and explicit
project membership are required; corrupt, duplicate, unversioned, deleted,
projectless-parent or cross-project dependency sources fail explicitly.
The optional `developmentKind` field enrolls direction/feature/idea/task
definitions in an arbitrary-depth, same-project Note hierarchy. Named Board
create/update/move APIs preserve this metadata and existing worker protections.
Unenrolled UserStory/Task items retain their legacy behavior. Definitions remain
in Notes; the execution ledger never becomes a second planning document.

Backend projections support All, Active+Todo, Failed and Planning, retaining
ancestors as context without rewriting their actual status. Failed also exposes
historical failed attempts. Unregistered definitions and changed specifications
are labeled separately from current execution facts; missing source census
fails instead of presenting a partial tree as complete. The approved Projects
**Development map** displays this account-owned projection with Cytoscape, four
filters, ancestor context, search, keyboard selection and receipt/review details.
Unregistered definitions are neutral, not invented execution state. An open
working attempt is explicitly receipt-pending, not proof of a running process.
Errors discard the previous execution view rather than reviving a stale graph.

Account startup discovers persisted opt-in rather than forgetting it on reload.
The exact owner-private Harness passes through the independently built Chat
artifact; copied JSON bindings are not execution grants. Changing mode after
startup denies new business admission pending an explicit owner restart.
Legacy artifacts without the execution protocol must not silently ignore the
gate. The account Manager selects authoritative ready Work Items and uses the
real canonical Queue, exact Chat/attempt binding and private actual-settlement
receipts. Stale input, copied bindings and serialized receipt objects cannot
authorize execution or completion.

Child custody enrolls before effects start, survives public cancellation, waits
for nested raw settlements and propagates failed/unknown descendants to both
their immediate parent and the durable task outcome. Finite filesystem tools
and separately claimed canonical worker Work Items use this boundary; legacy
worker sends are not a substitute. Producer-specific adapters also cover
captured native/SDK requests, qualified native processes and account Portal
execution. These require their private owner capabilities, not a tool name,
serialized binding or a caller's assertion that a checkpoint is safe.
Unsupported legacy/opaque execution remains refused. Disabled owners retain
their existing behavior. Actual local adapter settlement is not certification
of arbitrary external effects, and neither is user acceptance.

Stopped HTTP/native producers expose a one-use, original in-process witness
only after raw transport settlement and successful whole-loop cleanup.
The stable owner consumes that witness, waits for all transitive child effects,
and issues a nonpersisted restore seal only after known cancellation is durable.
Copied receipts, cancellation alone, failed cleanup, lost ownership and unknown
children cannot produce a seal. Current source, history, grants and execution
context must still pass canonical restoration admission before any new effects.

Optional browser notifications check that a decision surface exists before
enrolling a callback. An unavailable surface is explicitly reported without
inventing an uncertain effect; failures after callback admission retain their
original lifecycle uncertainty.

Account Portal execution separates the public reply from the authenticated
receiver's actual terminal receipt. Cancellation/deadline ends the public wait,
not custody. Receipts bind the reviewed receiver context, request, exact arguments
digest and original task attempt. The receiver persists a peer-bound claim before
effects and a terminal receipt digest afterwards. Unconfirmed claims remain busy
across restart; connection loss cannot clear a reservation or resend effects.
An attributed request is provenance, not permission: independent sender sharing
review and receiver tool/program authority still apply. Existing controller
Plan, activity and approval envelopes are preserved around the private observer.
Remote catalogs contain only the selected target's reviewed tools; a receiver
need not implement every controller-local tool, and missing tools never fall back
to the controller.

Qualified Linux native process custody uses an admitted kernel subreaper and
waits through descendant-domain exhaustion and actual supervisor close.
Process-group scans, a parent PID disappearing, cancellation acceptance or a
marker file are not settlement proof. Durable jobs may outlive their caller;
lost supervisor/IPC/restart witnesses remain unknown. The standalone Chat
artifact includes the process worker in its reviewed, freshness-checked inventory.

Registry corruption, registry-directory replacement and a mode change after
startup refuse before writer enrollment; account status reports the explicit
task-tree error instead of presenting the configured mode as healthy.
An unresolved attempt stays reserved through owner restart. If a definition
changes while HTTP is in flight, late completion cannot publish acceptance;
the original unresolved reservation remains and no automatic replay is allowed.

There is no hot JSON enable switch. The standalone operator CLI supports
reviewed persistent opt-in only after the account owner has stopped cleanly
and every registered writer has independent domain-drain evidence:

```sh
node dist/runtime/account-application-cli.js development-tree-enable \
  --root /canonical/KnowledgeRoot --project PROJECT_ID --revision 0 \
  --review-development-tree
node dist/runtime/account-application-cli.js start --root /canonical/KnowledgeRoot
node dist/runtime/account-application-cli.js development-tree \
  --root /canonical/KnowledgeRoot --request /path/to/owner-operation.json
```

Activation requires an existing project, the exact reviewed payload/Root/session,
and the current project ledger revision. Unresolved attempts in any project
block activation; no running work, unknown receipt or old history is silently
migrated, cleared or replayed. A normal stop refuses busy or uncertain work.

An operation file contains `operation` and `arguments`, for example:

```json
{"operation":"project","arguments":{"projectId":"PROJECT_ID","view":"all"}}
```

Supported owner operations are `project`, `register`, `transition`, `review`,
`ready`, `enqueue`, `dispatch`, `prepareModel`, `requestCheckpoint` and `restore`. Registration uses the projection's stable
`definition.workItemId` and `expectedRevision`; transition/review also require
`expectedVersion`. Ready returns current definitions and eligible leaves.
Enqueue/dispatch accept `projectId`, `expectedRevision`, optional `chatId` and
`workItemId`;
the Manager, not request-supplied bindings, chooses and revalidates the task.
`dispatch` enqueues and starts a new canonical input in one operation; do not
precede it with `enqueue` for the same intent. `enqueue` alone leaves that input
for canonical Queue dispatch controls.
`prepareModel` requires `projectId`, `expectedRevision`, `chatId` and an exact
reviewed native `modelId` (`vscode:copilot:…` or `vscode:copilot-sdk:…`) before
enqueue. It stores selection only: no catalog, authentication or model request
runs before a claim. The existing browser model action also accepts this exact
identifier; its tree-mode chooser asks for the reviewed identifier rather than
discovering an unclaimed native catalog.

`requestCheckpoint` and `restore` require `projectId`, `expectedRevision`,
`chatId`, `workItemId` and `attemptId`, checked against the current private
canonical frame. Checkpoint requests stop only at a genuinely supported provider
boundary. Restore consumes the original owner-private seal in a linked new
attempt; JSON checkpoint data grants nothing, and restart adoption remains
unsupported. Browser/controller `requestCheckpoint` and `restoreTask` actions
require the exact `chatId`, task `id` and `params.attemptId`; tree-mode
`runQueued` uses canonical admission, never legacy drain. Opaque SDK running
checkpoint/restore and retained live/paused-child migration remain unsupported.
An explicit settled-attempt retry/continuation additionally supplies
`execution: {kind: "retry" | "continue", previousAttemptId, replyId, inputId}`.
These are exact selectors, not grants; the owner revalidates the prior terminal
attempt, authoritative source, captured history and current execution context.
Unknown work cannot be retried, and this route cannot adopt an in-flight task.
The owner's bounded IPC wait may expire while the canonical task remains active.
Inspect its projection and receipts rather than replaying an unconfirmed dispatch.
Only planning/todo/blocked/need-input/ignored may be assigned by transition.
Working requires a real claim; done requires explicit acceptance with independent
evidence. Neither arbitrary `execute` nor enable is exposed through this route.

Each ledger boundary shares one synchronous Note census under the existing Markdown lock
through persistence. Exact item reads still cross-check that census; the scope
is discarded afterwards, no timestamp cache survives, and no lock spans model
dispatch. Tests at 1, 8 and 32 source items verify one complete enumeration plus
N exact reads per boundary instead of N+1 complete enumerations.
The payload guard caches only immutable logical-path resolution, not freshness:
every existing file/directory identity and byte-integrity check remains.

Full-channel qualification combines source/Harness/ledger tests with genuine
account-owner execution, ordinary worker/history/portable compatibility,
production-account CLI controls, payload integrity and strict Core TLS receipts.
It covers captured HTTP/native/SDK requests, settled-history admission, linked
HTTP/native restoration, real local process descendants and authenticated Portal
file/process execution. Unknown transport outcomes remain reserved instead of
being retried or treated as complete.
The real Chromium test covers four hierarchy levels, all status filters, neutral
unregistered nodes, keyboard selection, accepted/failed evidence, HTML escaping
and fresh source drift. Actual operator qualification covers reviewed activation,
refusal while writers are active, authenticated Manager dispatch, real loopback
HTTP settlement, bounded operation-file forwarding, explicit review and clean
restart. Genuine account checkpoint controls stop the original producer, preserve
completed file effects and restore a linked attempt without replay. Genuine tool tests exercise
read/stage/save with exact file bytes and separately claimed canonical worker
batches with independent reviews. Local and remote process cases verify actual
output, independent acceptance, durable completion and no restart replay.
Fault cases retain registry replacement/corruption,
mode changes, unknown restart and in-flight source drift, including already-saved
effects that must not be rolled back or replayed after lost authority.

Exact unpacked VSIX qualification is a separate gate using the archived runtime
and original Unix file modes, not a substitute source build. Private runtime
qualification does not imply an installed VS Code Host or live-user rollout.
Installation and persistent enablement require the reviewed payload and actual
writer drain; no stopped process or JSON checkpoint supplies that authority.

With 128 real definitions, a measured run took 98-118 ms per projection, 1.4 s
to start/restart, and 10.6 s for a fresh loopback HTTP execution through actual
settlement. This is observed fixture latency, not a production SLA or throughput
claim. Opaque SDK or retained running/paused-process migration and live rollout
are not implied by these tests.

## Full Chat plugin hot-update boundary

This workstream is now part of platform-wide PKM hot-plugin extraction, not a
Chat-only architecture. The confirmed non-plugin core is limited to:

- Plugin loading, dependency/ABI negotiation, capability routing and lifecycle.
- Account/Root ownership, authority, credentials and audit.
- Storage transactions, locking, integrity and recovery primitives.
- Generic VS Code/OS capability bridges and the minimal application shell.

All business behavior and application UI must move to independently versioned
first-party plugins, including Skills/Notes, Connections/Portal/SSH, Chat,
Research/Retrieval, Scripts/Environments/Automation, Projects, Sync/Subscriptions,
Skill Router and visualization. A current "system" or "core application" label
does not exempt business implementation from extraction. This is a target
boundary, not a claim that the current application-center labels or runtime
composition have already been migrated.

One shared platform contract must own staging, validation, activation,
dependency compatibility, draining/migration, rollback and diagnostics.
Plugins use current capability grants rather than private copies of authority
or storage locks. Compatibility is negotiated against supported Host/data ABI,
not an exact extension version. Dependencies must be checked before activation
and incompatible groups must not be partially switched. Versioned routing must
fence stale calls and events across migration; unknown effects remain blocked.
Business schemas, indexing, domain APIs and presentation are plugin-owned;
the storage kernel provides safe migration transactions, not all domain logic.

Chat is the first complete runtime extraction and running-task migration
acceptance case. Queue/Harness and task-local working-memory backend work now
proceed alongside platform qualification. Chat-specific lifecycle safeguards must feed the shared mechanism
rather than becoming a separate, permanent plugin framework.

Full runtime extraction is the current infrastructure target. Chat controller,
queue/collaboration, persistence and migrations, model dispatch, Harness and UI
must be independently versioned behind stable owner authorization, credential,
native/OS and knowledge capability bridges. Acceptance requires a Chat-only
update without a VSIX update or extension/account Host reload. Incompatible
Host ABI changes still require a Host upgrade.

Running tasks must migrate only at a verified durable safe boundary with exact
continuation, settled model/tool/effect work, compatible state and current
grants. Missing evidence blocks migration; cancellation or replay is not a
substitute. Rollback changes code selection, not external effects or history.

The current plugin remains engine/context/summary/convergence/UI only. Status
reports that coverage and marks running-task migration unsupported. Activation,
rollback and isolated development refresh now request `drained` activation:
the selection-lock commit rejects live attempts (including gaps between model
calls), inference requests and engine resources, leaving selection unchanged.
The explicit `pinned-attempts` policy remains the default for existing internal
callers. This local drain gate is not proof of full Chat/effect quiescence and
is not the running-task migration implementation.

The shared `plugin-lifecycle` kernel now fences explicitly enrolled admission
against activation, rechecks current authority and rejects known uncertainty.
Chat consumes an owner-bound durable receipt journal: pending evidence is
published before admission; unknown settlement denies in memory before
persistence. Restart, corrupt state, failed publication or replaced scope
cannot silently authorize drained activation. Selection commit rechecks the
journal under its lock. Pinned selection compatibility remains unchanged.
The kernel does not observe unenrolled writers. No automatic uncertainty clear
or owner receipt-reconciliation API is implemented, so this is durable denial,
not proof of global effect settlement or a successful migration.

Loop checkpoints preserve repetition/failure and read-reuse evidence, novelty,
round counters, summary state and configured limits. Restore validates the
schema and configuration into a fresh guard; rounds cannot move backwards.
The remote engine flushes queued observations before exporting and rejects
unsupported checkpoint/restore rather than silently resetting loop state.

The HTTP transport also exposes a bounded `httpContinuation` and
`onContinuationBoundary`. It retains exact messages, consumed tool identities,
the next inference round and loop state, without retaining credentials.
Boundaries occur between awaited complete batches; suspension throws
`ChatContinuationSuspendedError`, never an ordinary completion. Changed
model/input/tool/budget bindings and unfinished batches reject before inference.
Native/SDK adapters explicitly reject HTTP continuation. The native Language
Model API now has a separate public-context continuation slice retaining exact
messages, images/counters, consumed call identities, loop/round limits and
model/Auto routing bindings. It verifies restored loop state before inference
and suspends only between completed batches. Shared dispatch requires the
branded binding from `createVscodeContinuationAdapter(model, host)`, not an
arbitrary stream callback. The shared dispatcher and engine remain Host-free;
the binding is routing evidence, not a permission grant.
SDK-managed session continuation remains unsupported and rejects before
provider effects. The transport snapshot is not a grant, durable task fence,
restored budget ledger or proof of external effect settlement.
The account scheduler must supply and persist those proofs before migration.

The portable/account path now constructs its controller inside a separately
versioned, verified `chat-runtime-plugin/controller.cjs` artifact with its own
four Chat UI assets and explicit kernel capability ABI. The Host factory no
longer loads `api-chat-view` to construct that controller. Existing engine/UI
plugin manifests remain supported separately. Native account presentation maps
the exact runtime-plugin UI root as well as shared assets, without admitting
arbitrary plugin directories.

This is a same-process first-party artifact pilot, not an OS sandbox or complete
thin-core extraction. The bundled artifact remains covered by the account's whole
payload pin; replacing bundled bytes requires the reviewed, drained payload switch.
Separately approved external generations support reload-free idle activation with
all presentations detached, without replacing that bundled payload. The direct
native-extension controller path, attached handoff and durable running-task
migration remain unimplemented gates. Standard build and private package
qualification pass; 400 related runtime/lifecycle/account/native/SDK/browser/health/restoration/queue/context tests,
HTTP/native/SDK transports and explicit native completion/continuation selectors
pass. No installed working Host was switched to this pilot.

The private singleton plain-browser path also qualifies repeated handoff,
clean reload followed by another handoff, and clean account restart with the
selected generation and canonical history. Reload does not promise preservation
of caret, focus or scroll; unknown custody still denies activation after restart.
Native, multiple-view, busy-task and SDK-managed migration remain unsupported.

Canonical queue controls now have admitted owner-port forwarding and
revision/version authorization tests. Scheduler claims, suspension and restore
transitions fence the pre-authorization Chat revision under the canonical
storage lock. Pause and input changes require fresh admission rather than
dispatching an authorized stale snapshot. Claimed/attempted canonical inputs
cannot be edited, including while suspended or waiting for review.
The admission follow-up passes the standard build and 153 targeted
store/worker/controller/Harness/account-port regression tests.
Production mutation remains disabled:
there is no attached production execution runtime, and a Harness snapshot is
not execution authority.

Task-local working memory is integrated into normal and final-summary context
preparation. Bounded summaries retain source bindings and original evidence;
protected messages and the newest tool group remain exact. Native auxiliary
work retains lifecycle custody until actual settlement even after caller
cancellation, and callbacks revalidate ownership before persistence. This is
derived request context, not accepted long-term Memory, a Profile or an execution
continuation.

UI changes require a separate browser-based proposal and user approval before
production implementation. Existing unapproved Harness UI changes remain
proposals, not accepted rollout. Qualification does not install or reload the
working Host.

An artifact-backed idle probe found that a pending completion notification can
survive `isBusy === false`, zero enrolled writer/receipt counters and
`drainManagedWriter()`, then execute an old-controller native command. These
signals therefore cannot authorize a controller cutover. Draining the authority
owner instead makes same-owner replacement fail its current-and-accepting check;
that protection must not be weakened or the retired owner reopened. A separate
controller-generation retirement ABI must settle notifications, queued callbacks,
timers, admissions and resources while retaining the stable authority owner.
`prepareRetirement()` now provides reversible admission fencing and synchronous
retirement for the verified supported boundary, without draining or reopening
that owner. Pending completion callbacks block retirement until settlement.
Managed MCP/Memory lifetime, background-process reconciliation
(including historical handles) and SDK managed-session lifetime still block
unsupported retirement.

Idle external-generation publication now runs through the existing account
`chat` RPC (`operation: "runtime-plugin"`) and operator CLI, with atomic canonical
queue rebinding and current-generation browser asset routing. Activation requires
all presentations detached and the supported verified retirement boundary.
Private staging verifies the exact approved manifest digest, inventory, bytes,
ABI and capabilities without executing candidate code. Content-addressed storage
is verification-enforced, not an OS sandbox or publisher-signature guarantee.
Browser delivery uses verified captured buffers rather than reopening unchecked
files. Stale or unreviewed generation paths reject. Pre-publication failures
restore old admission; post-publication uncertainty persists and fences admission
and restart instead of pretending rollback succeeded.

From the extension package, target an already configured, running owner:

```bash
node dist/runtime/account-application-cli.js chat-plugin-status --root /canonical/knowledge-root
node dist/runtime/account-application-cli.js chat-plugin-stage --root /canonical/knowledge-root --review-chat-runtime --runtime-directory /canonical/reviewed-generation --digest <approved-manifest-sha256>
node dist/runtime/account-application-cli.js chat-plugin-activate --root /canonical/knowledge-root --review-chat-runtime --digest <staged-manifest-sha256> --revision <current-revision>
```

The review acknowledgment is not a safety-proof flag; activation independently
checks authority, admission, retirement and pins. Isolated acceptance launches the
production account Node entry and exercises CLI V1-to-V2 publication, preserving
the account PID, accepting owner, history, bundled controller hash and package
identity. It is not installed VS Code Host qualification; no literal VSIX archive
hash invariance was asserted. Active-presentation rebinding and running-task
migration remain unsupported.

After verified idle publication, external-generation native presentation now
attaches through the existing `native-surface` RPC returning `{html}`. The owner
uses the four approved UI buffers: captured HTML and scripts/styles decoded into
nonce-bound DOM elements. There is no unchecked filesystem fallback, data/blob
script URL, eval or expanded resource root. Existing bundled/shared routing and
restrictive script policy remain intact. Invalid nonce policies, stylesheet
URL/import dependencies, mutated assets and unreviewed inventories reject.
Pending as well as attached presentations block activation. Close blocks pending
presentations and active/uncertain work, but retains existing clean-close disposal
of idle attached views. Owner and generation are checked across asynchronous render/registration, and the native
client rechecks its pinned binding after awaiting HTML. Detach/reattach retains
the accepting controller, history and canonical queue without inference replay.
The persistent account acceptance test executes the RPC-delivered HTML in
headless Chromium, verifying both scripts, computed CSS, real `ready`/`new` UI
events and rejection of injected unnonced code. It mocks `acquireVsCodeApi`;
this is not installed VS Code execution.

Attached-presentation handoff remains explicitly unsupported. Browser HTTP
`202` proves command admission, not completion; native delivery acknowledgment
does not prove the UI applied a frame. Negotiated frame epochs, authenticated
command-settlement/application receipts and complete UI capture/restore are
prerequisites, not caller-supplied safety or acknowledgment flags. Two-view
refusal tests retain draft, selection, caret and paused scroll without changing
the owner PID, generation revision or pins.

Opt-in `pkm.presentation.receipts/v1` now supplies owner-issued document epochs
and nonces bound to generation/revision, ordered command-handler settlement
receipts and tracked native delivery promises. Handler settlement follows awaited
dispatch and is not spawned-task completion. Exact authenticated receipt schemas
reject stale/cross-frame identities and caller-supplied high-water claims.
Outstanding work and delivery uncertainty reuse the controller lifecycle journal;
missing application receipts do not disappear on detach or restart. Older UI/ABI
remains usable without mandatory negotiation.

Positive application covers `modelPickerClosed` and owner-approved finite
state/delta producers, not paint, permanent layout stability or task quiescence.
Host controls and uncovered branches remain pending/unsupported. Attached
activation is still disabled; full frame settlement and later UI
freeze/capture/restore remain separate gates.

State/delta now enroll publication/document-bound finite rich-render work,
coalesced delta batches, activity RAF, initial ResizeObserver delivery and follow
RAF. Negotiated KaTeX waits for both script and stylesheet loading; Mermaid waits
through render, insertion and cleanup. Content versions prevent stale writes, and
unchanged cached content adopts its real pending work. Persistent Chromium tests
hold and release those producers and exercise failures.
Version-bound final-layout work now includes actual relevant font loads/readiness,
image decode, retrieval observers, layout revisions and trusted native
`scrollend` at the connected target's completed position. Missing APIs, failures,
interrupted scrolling and obsolete content cannot produce positive application.

The optional declaration below is read from already hash-verified captured
artifact HTML; duplicates/incompatible declarations reject:

```html
<meta name="pkm-application-producers" content="pkm.presentation.application-sources/v1:state,delta">
```

Only the canonical owner grants these verified kinds to its frame and injects
the approved application metadata. Older artifacts without the declaration remain
loadable; the UI/caller cannot self-authorize state/delta.

Optional `pkm.presentation.state-replacement/v1` now resolves eligible replaced
state projections without claiming their original work applied. Its hash-pinned
declaration is:

```html
<meta name="pkm-state-projection-producer" content="pkm.presentation.state-replacement/v1">
```

Only the internal business full-state producer supplies projection identity and
increasing revision; generic `type: "state"` grants no authority. The owner binds
at most 32 exact older publications to a particular replacement. Authenticated
finite-work settlement, only clean superseded-unperformed outcomes, and actual
replacement application are all required. Replacement final layout waits for
old callbacks, including Mermaid global DOM/cleanup. `resolvedThrough` advances
separately from `appliedThrough`; historical unsupported outcomes remain visible.
Completed relations/audit are process-local; the existing journal durably
preserves pending/unknown admission, not a new completed-supersession history.

Current replacement eligibility requires complete bounded history and no deferred
diagnostics. Presentation ordinarily limits history to 20 messages/512 KiB and
defers diagnostics above 64,000 characters. Partial/deferred histories and
null-chat snapshots remain usable but have no replacement authority. Failed or
otherwise unsupported work remains unresolved. Unknown/closed/stale frames
cannot reconcile, and commands, host effects and unproven delta kinds remain
nonreplaceable. General streaming and attached handoff are still incomplete.

Optional `pkm.presentation.text-coverage/v1` adds narrowly proven canonical
public-text append coverage:

```html
<meta name="pkm-text-append-producer" content="pkm.presentation.text-coverage/v1">
```

It requires the preceding application/state-producer declarations. Only the
business canonical append consumer supplies producer/attempt/chat/message/section
identity, lineage revision, policy/metadata and exact before/after cursor hashes.
Offsets count UTF-16 code units; SHA-256 hashes exact UTF-16LE without BOM,
normalization or replacement-character conversion. Split surrogate halves remain
lossless cursors; final inline coverage requires well-formed text.

Coverage requires a negotiated selected view, complete nondeferred history and
matching inline text in one visible literal paragraph. The owner verifies actual
prefixes and issues bounded relations; real old-work settlement and replacement
DOM/resource/layout application are still required. It advances `resolvedThrough`,
not original `appliedThrough`, and cannot cover generic, metadata/reasoning/image,
multi-section or unowned append events.

Uncertified status/progress/budget/credit metadata updates invalidate the tracker;
a later authoritative full state without matching coverage invalidates unresolved
chat cursors. Already resolved records are not revoked.

Optional sealed successful-text checkpoints now bind fresh final coverage after
verified canonical HTTP finalization:

```html
<meta name="pkm-terminal-text-producer" content="pkm.presentation.terminal-text/v1">
```

The owner verifies exact origin cursor/text/policy and final metadata against the
actual authoritative final publication. Certification requires HTTP normal stop,
awaited round/finish hooks and canonical handler settlement, excluding aborts,
truncation, limits, tool calls and convergence notices. Owner acceptance and known
journal settlement precede Source confirmation. Old relations remain stale;
fresh coverage still waits for old finite work and actual replacement rendering.

Persistent Chromium holds Mermaid cleanup and real RAF delivery across final
state; releasing only one cannot resolve coverage. Production actor issuance and
Chromium application are separate proofs, not one end-to-end model/browser test.
Native/SDK, later uncertified metadata, partial/deferred/multisection data,
host-control application and independent task/resource migration remain excluded.
Full UI handoff freeze/capture/restore is not implemented; attached activation stays
disabled.

Optional finite host-dialog application is implemented for selection/message
dismissal, not generic host quiescence:

```html
<meta name="pkm-host-dialog-producer" content="pkm.presentation.host-dialog/v1">
```

Owner-issued nonreplaceable controls bind document epoch, request ID, exact
publication sequence/hash and issued choices to existing pending-dialog leases.
Native completion requires the tracked VS Code interaction, a private platform
proof that is never exposed to webview JavaScript, and known owner reply-handler
settlement. Browser completion requires the actual dialog `close` callback, DOM
cleanup and known owner reply-handler settlement, not HTTP `202`.
Receipt-only replies during business fencing accept only previously issued
dialogs under unchanged Root/trust/client/epoch/resource authority. Generic
application or forged webview replies cannot apply native dialogs. Duplicate,
stale, wrong-choice, delivery, timeout and detach uncertainty remain denied.
Owner metadata precedes the parser-executed browser bridge so optional negotiation
actually runs.

The production-account response-completion fixture now proves known dialog
reply-handler settlement, but has no actual dismissal proof; its application and
frame readiness deliberately remain false. Persistent native/client and Chromium
tests separately exercise real interaction/close production. Standard combined
build, regression and private package qualification pass. Input/editor loops, reveal/navigation/reload, other
controls, business continuations and managed/model/task resources remain separate
gates. Attached activation stays disabled.

An optional same-document UI-state prerequisite is implemented:

```html
<meta name="pkm-ui-state-producer" content="pkm.presentation.ui-state/v1">
```

Owner-issued `freeze`/`capture`/`resume` challenges bind exact frame identity,
publication sequence/hash and the currently applied Chat presentation source.
Captures remain in a bounded private owner map, not journal, status or ordinary
acknowledgments. They include drafts, UTF-16 caret/direction, focus and paused
reading/scroll anchors. Actual Chromium typing and DOM comparisons verify
unchanged same-document resume, including one-pixel geometry checks. Native
results additionally require matching actual platform delivery and owner
settlement, not a buffered control. Pending commands, FileReader/IME/render
callbacks and uncovered rich/local/host workflow slices refuse capture.

Snapshot/result/recovery enums now require exact primitive strings. Optional
`pkm.presentation.ui-input-recovery/v1` pre-reserves one-use, document/control-bound
input-unlock custody before freeze. Rejected results, lost authority/identity,
uncertain transport and lost acknowledgments can release the responsive local
input gate under current policy without rewriting changed drafts/caret/reading.
Native control and resume-ack delivery are actually awaited. Business remains
fenced until successful same-document resume and authenticated recovery retirement;
recovery is not a grant. The ten-second renderer cleanup is scheduling-dependent
local usability recovery, not task/frame quiescence or unknown reconciliation.
Original pending/unknown leases remain denied, including after late observation.
Complete UI-source coverage, all-view task/effect quiescence, controller/queue
publication and attached activation remain unsupported.

Optional `pkm.presentation.ui-transfer/v1` now supports same-generation,
settled plain-text fresh-document staging. Source and independently authenticated
destination must share the exact private owner authority, reviewed generation and
revision. The owner consumes a bounded private capture once, before restore
delivery; failures cannot revive it. The original source recovery remains usable.
Destination restore requires its own current applied canonical Chat source,
frozen gate, no prior user interaction/drafts and settled supported local work.
Only UI drafts/caret/direction/focus/paused reading are imported, never model,
task, permission or history authority. Partial writes are not falsely rolled back.
Input recovery preserves current policy; destination business stays fenced.

Persistent Chromium exercises five real authenticated documents with distinct
frame identities, exact draft/backward caret/focus/anchor checks and at most one
CSS pixel of geometry difference. Controlled native delivery tests are not
installed VS Code qualification. Transfer-result acceptance does not prove the
subsequent resume/retirement chain complete. Rich content, cross-generation
candidate custody and transactional controller/queue publication remain separate
gates; attached activation is disabled.

An in-process owner-only `stagePresentations()` prerequisite now provides a
closed-world `pkm.presentation.ui-staging/v1` barrier. It synchronously fences
attachment/business admission and reversibly prepares controller retirement
before sampling all registrations, including loading and legacy clients.
Unsupported membership, pending work or missing applied sources refuse staging.
Its private handle aggregates exact native/browser document custody and actual
freeze/capture receipts for 1–128 frames; `take()` is one-use and revalidates
current authority, pins, membership, sources and live capture custody.
No aggregate staging operation is exposed through production RPC/HTTP/CLI.

Release awaits real resume and recovery retirement for every touched document;
only clean, unchanged release reopens business admission. Drift, detach, timeout
or partial recovery retains denial, even if local editing recovers. Deadlines
establish uncertainty, never readiness. Zero-view staging refuses and restores
its reversible fence. A mixed two-real-browser-document/controlled-native test
verifies racing admission refusal and retirement ordering, not installed Host
or global Root/task/effect quiescence. Optional reviewed
`pkm-ui-staging-producer` metadata enables finite `showChat` application evidence;
negotiated browser commands order HTTP admissions without replaying failures.
Candidate-generation rendering and transactional publication are not implemented
by this barrier itself.

An owner-private `stageCandidatePresentation(barrier, digest, sourceFrame)`
provides a narrower `pkm.presentation.candidate-readonly/v1` plain-text producer
bridge. It runs exact approved `api-chat.js` bytes in an opaque-origin Worker and
approved CSS in a trusted minimal document; it does not instantiate candidate
HTML, execute the library script or exercise the original Chat DOM renderer.
Application evidence covers candidate producer participation and the trusted
plain-text DOM/layout only, not original candidate UI compatibility.
The candidate receives canonical source, not private draft snapshots, and no
controller/business facade. Bounds are one candidate, 8 MiB captured artifact,
4 MiB UI subset and 256 KiB source. Unsupported resource CSS refuses.
Independent loopback authentication, exact source/pin/authority checks and
one-use handles preserve the old selected controller/queue.

Clean discard requires observed application and document cleanup; abrupt detach,
errors, mutation and deadlines retain journal denial. `whenClosed()` is transport
teardown, not proof of Worker termination or readiness. Native candidate support,
genuine editor/reading compatibility, cross-generation UI custody restoration and
transactional activation remain unimplemented. This limited producer bridge must
not substitute for those requirements.

A separate controlled feasibility probe executed the original reviewed HTML,
main and library scripts with real nonce/CSP and listeners. With unavailable
business/persistence ports explicitly refusing, startup health/visibility and
state-time draft persistence prevented genuine rendering: finite work reported
`supported:false` / `render-failed`, with no message articles. This is a concrete
boot/render capability coupling, not proof that browser isolation is impossible.
Reusable presentation-only capability separation now addresses those couplings.
Reviewed `pkm.presentation.render-only/v1:plain-text` support plus explicit owner
`renderChatPage({presentationOnly:true})` selects a frozen guarded API before
scripts execute. Local draft calculation and genuine HTML/main/library DOM
rendering no longer require persistence, automatic read/visibility/history/library
notifications or business startup dispatch. Forbidden operations explicitly throw
`PKM_PRESENTATION_ONLY`; unexpected errors still fail finite application. Default
live behavior is unchanged.

Persistent Chromium proves genuine message/library DOM and held-layout blocking,
not merely script markers. This mode alone does not authenticate canonical source,
enforce one-use initialization, acknowledge error reporting or provide a candidate
transport. It supports idle plain-text content, not rich/busy/workflow state.
Browser CSP/opaque origin and guarded APIs are not a hostile-code sandbox or a
guarantee against arbitrary iframe self-navigation.

Owner-private `stageCandidateDomPresentation(barrier, digest, sourceFrame)` now
integrates genuine reviewed HTML/main/library/CSS through
`pkm.presentation.candidate-dom/v1:plain-text`. It binds a distinct approved
generation and authenticated document to the original barrier/source, initializes
once and requires actual finite DOM application. Candidate loopback uses
`127.0.0.2`, distinct from the ordinary `127.0.0.1` cookie host; origin/host checks
are exact, with no alias/fallback. Different ports alone would not isolate cookies.
Source/pins/Root/custody are rechecked; errors and deadlines retain uncertainty.
Challenged discard observes original DOM-context removal, not a caller boolean.

Persistent Chromium exercises genuine message/library DOM, held layout and denied
business/persistence ports while the original queue/controller and draft/caret/
reading state remain unchanged. Candidate controls stay disabled/read-only.
There are no general UI-state/transfer/recovery ports, despite static template
producer declarations. This is reviewed first-party code trust, not
hostile-JavaScript isolation or guaranteed navigation prevention.

Optional reviewed `pkm.presentation.candidate-ui-custody/v1:plain-text` adds a
distinct receive-only port. Candidate-handle `restoreUi()` closes over the original
private capture, consumes its export once before delivery and restores only
ephemeral UI state through actual candidate helpers/finite work. It checks draft,
caret/direction, focus and paused anchor offset within one pixel (or unpaused bottom
position); cross-generation viewport dimensions need not match. Current read-only/
disabled/inert policy is never relaxed, and intervening edits/focus/policy work
refuse restoration. Partial writes and held/detached application retain uncertainty;
source recovery remains usable. No snapshot enters status, journal or error payloads.

The original barrier currently supports only one candidate destination, and that
destination cannot acquire a business role. Native candidates, an all-destination
replacement map and transactional controller/queue/transport adoption remain
unimplemented. Reversible `prepareRetirement()` fencing permits attached staging;
the host activation path still refuses attached publication. Genuine cutover needs
an authenticated production-role destination and durable asynchronous adoption
finalization, not replay of the consumed snapshot or relabeling read-only custody.

The generation store now separates durable publication from one-use finalization
through `publishPending()`. Selection and synchronous controller/queue commit
remain denied until finalization; failure retains uncertainty without rolling back
selection. Restart restores denial, not a resumable adoption capability. Detached
publication uses immediate finalization for compatibility. This primitive does
not implement singleton attached cutover: private ownership transfer of the
already-held retirement permit and authenticated final production-document
adoption remain absent.

A retained resume test exposed a receipt-chain evidence gap: zero reported local
pending work could precede consumption of the resume HTTP acknowledgment and
recovery-retirement acknowledgment while business remained correctly fenced.
The gap is now fixed with a renderer ticket spanning result acknowledgment,
validated recovery-retirement acknowledgment and local fence transition, plus
separately balanced transport tickets. `presentationLocalWork().uiControl`
reports pending/phase/readiness; held acknowledgments remain retiring and not ready.
Persistent Chromium holds both boundaries, proves commands refuse without queuing,
then verifies one authorized send after real completion. Invalid acknowledgments
retain denial while input recovery remains separate. These are local UI-control
retirement proofs, not business-task quiescence. Production destination adoption
and live frozen-source integration of the held retirement permit remain unimplemented.

Private exact-object held-permit transfer is now implemented without a
release/reacquire gap, but live frozen-source adoption still refuses outstanding
UI recovery resources in historical business-controller journals. Those resources
cannot be silently settled/reparented or exempted by count. New UI control/recovery
leases now enroll from creation in stable-owner `presentation-custody/`, with a
Root/directory-bound owner marker. Overall startup/admission includes its durable
pending/unknown state; current receipts use an independent settlement lane, not
business admission. Historical business-journal uncertainty remains denied.
Ordinary old-generation receipt routes still reject after selection changes.
Freeze/capture controls are also serialized through their actual acknowledgment
chains so capture cannot overtake freeze-result consumption. No production
destination or attached-publication coordinator is enabled by these changes.

Private `preparePresentationRetirement(barrier)` now binds a one-use cleanup-only
authority to the exact held permit, source capture/recovery, authenticated browser
document and stable Root transaction. Abort genuinely resumes the source before
releasing admission. Committed cleanup navigates the original document to a fresh
restricted tombstone and requires exact fresh-document proof plus observed old
SSE closure. It grants no old-generation business, general resume or publication.
Timeout, detach, drift and failed settlement retain denial across restart.

This source-retirement primitive can explicitly retire a source without a
successor; it is not a cutover coordinator. Its retirement records are not yet
bound to generation publication. A genuine held-production destination, once-only
restore at that final document, receiver adoption without rerender, and durable
publication/finalization integration remain required. Native/multiple/running
migration and attached activation remain unsupported.

The owner-private account method `startSingletonBrowserCutover(digest, revision)`
now implements a first real attached slice: one idle, fully negotiated plain-text
browser source to a separately authenticated final production document. It returns
a staged connection and `complete()`; the caller must open that destination before
awaiting completion. It is not exposed through production RPC/CLI, whose default
attached-activation guard remains unchanged.

The reviewed `pkm.presentation.production-adoption/v1:plain-text` contract restores
the original capture once at that final document, without rerendering it away or
promoting the immutable read-only candidate API. A durable cutover record binds
source, retirement transaction, destination and target digest/revision. Under the
exact held permit, selection/controller/canonical queue publish synchronously;
publication stays pending until actual destination role/UI acknowledgment, source
DOM/transport retirement and new receiver health/admission acknowledgment.
Prepublication known failure resumes the source; postpublication failure keeps
the new selection and durable denial. Finalization occurs last.

Actual account-entry/Chromium acceptance covers success and held/fault/replay
boundaries, unchanged PID/owner/history/bundled hashes, preserved draft/backward
caret/reading geometry, and one real authorized `history:false` command dispatched
exactly once through the new controller. It does not qualify inference, tools,
notifications or SDK/task migration after cutover.

This private destination currently has single-document custody: reload/repeated
attached handoff and finalized cutover followed by clean account restart/default
endpoint reconnect are not yet qualified. Tokens/ephemeral UI snapshots are not
durable restart restoration. Native/multiple/legacy/rich/busy/resource/unknown
cases refuse. General attached handoff and live installed-Host acceptance remain
incomplete; this private supported slice is not full product rollout.

Native public request-end evidence is also independently verified. An optional
`nativeCompletionScope` binds owner/chat/attempt/message routing labels.
`startNativeChatModelDispatch().completion` provides an opaque, nonserializable
token only after natural final public stream exhaustion and associated awaited
work. `consumeNativePublicRequestCompletion` requires the exact genuine native
adapter, original dispatch request, unchanged bindings/scope/signal and this
invocation's exact primary text/images; successful consumption is once-only.
Cancellation, failures, suspension, known caps/truncation and substituted,
cloned, proxied, mismatched or reused claims fail closed. Caller completion and
underlying settlement alone do not certify this evidence.

The proof is process/bundle/issuer-local. Existing JSON/IPC/account/native-client
bridges cannot transport it; a serialized receipt is descriptive data, not
authority. Native public iterator exhaustion is not an HTTP provider stop reason
or a hidden nontruncation guarantee. Native therefore remains unsupported by the
existing successful HTTP terminal-text schema. Enclosing canonical handler,
frame, current owner/grants/effects and task migration require separate proofs;
no actor/UI integration or live native Host qualification is claimed.

## Existing Chat lifecycle and presentation

Plugin attempts own their engine resources through cleanup. A delayed owning
Host gives already-queued IPC replies a poll turn before declaring a timeout;
a genuinely unresponsive engine still fails explicitly. Failed pinned requests
are never replayed. A new explicit attempt can start a fresh verified engine,
while detached follow-up work cannot reuse an already-closed attempt.
Each dispatched Chat owns a separate attempt: its manager finishing does not
close the worker's resources. Nested inference for that same Chat remains pinned.
Native provider metadata is limited per response (128 parts, 64 KiB per part),
not accumulated across all tool rounds into an unrelated task-length limit.
Native and browser health probes reply to their originating view before writer
admission; business actions still require that admission. A missing pong reports
unresponsiveness, not a confirmed network failure. This cannot keep a blocked
event loop or disk-stalled Host responsive, and does not change health timeouts.

Workers default to a collapsed, one-line status summary. Expanding it shows
compact worker rows without a duplicate current-manager card; expand a row for
the full assignment, blocker and actions. Delegated results in the conversation
also default to a one-line disclosure. Status refreshes retain expanded worker
rows and keyboard focus. Activity refreshes retain event nodes and reading
anchors, including expanded tool output. Selecting another Chat changes the
title immediately and clears the old history while the correlated response
loads; unchanged worker histories are reused until their backing files change.
Initial history rendering is limited to the latest 40 loaded messages. The
existing older-history control reveals local records in batches before
requesting more from the Host; switching retains drafts and reading position.
Large saved retrieval timelines and budgeting manifests are deferred from the
Chat presentation rather than sent in every state update. The Memory inspector
offers **Load full saved diagnostics**, using current-hash-pinned 64,000-character
pages. Full stored records, model context and tool effects are unchanged; stale
detail revisions fail explicitly instead of being combined.
Assigned existing worker Chats have a durable peer-message inbox for the
assignment, just like temporary workers. Busy recipients consume messages after
their current turn. Queued messages drain before the assignment-owned binding is
released; completion does not permanently attach the Chat to the tree.

## Local Caffeinate

The optional [local companion](../../clients/caffeinate-host/README.md) provides
off, working, infinite-within-VS-Code and selected-Chat modes. Selected Chat
protection cascades through current controlled descendants, not historical
delegations. It stays active while any covered Chat works, including an active
attempt waiting for input. Stopped/failed and merely queued work do not hold it.
The native Chat publisher sends bounded identity/title/status/parent snapshots,
not conversation bodies. Missing local installation does not claim protection;
the companion owns settings, status and platform errors on the desktop UI host.

Queue persistence uses the canonical Chat store: Root-scoped Agent/task identity,
priority 0 highest (default 2), FIFO sequence, fenced task versions, linked safe
checkpoints and deduplicated inbox/outbox events. Claims recheck the first ready
task under the same lock that saves the claim. Terminal outcome and pending
callback share one source save. Storage validity is not execution permission,
proof of quiescence, callback acceptance or headless provider availability;
scheduling and UI integration must enforce those boundaries separately.
The account application exposes an in-process `canonicalQueue` owner port:
`attach(runtime)`, `projection`, `advance`, `recoverOutbox`, `apply`,
`reconcileAndApply` and `finish`. It constructs one existing controller and
allows idempotent attachment of the same runtime, not runtime replacement.
Calls and runtime callbacks recheck current custody/trust; calls enter the
owner's writer admission and recheck after a wait. Browser detach leaves the
account owner intact; closing rejects further use. This private port is not
added to browser/native RPC and its full projection is not a sanitized UI
payload. An absent runtime fails explicitly. The port alone does not implement
exact model continuation, verified checkpoint/restore or production scheduling.

## Reviewed account application Host (Linux)

`personalKnowledge.accountApplicationHost` is the installed-facing management
command. Its reviewed start launches `dist/runtime/account-application-entry.js`
under the account Backend, not under a hidden VS Code extension Host. It requires
an **existing accepting managed-owner session** for the canonical Knowledge Root.
It never provisions/adopts a Root, replaces a live owner, or retries an uncertain
launch. Other platforms remain gated on equivalent managed-owner admission.

The Node process owns the canonical Chat controller/browser, shared workspace
panel presentation, Skill/Note recall, canonical Note/Skill/Script read-write
APIs, Recipe storage APIs, its own environment registry, canonical Action
authoring/query transport, and its own private configuration and
application state in `~/.pkm-platform/applications/<Root hash>/`. Public settings
are copied once after review; subsequent changes belong to that account Host.
Credentials and credential-bearing endpoint URLs are rejected from public
configuration. Chats use a separate stable owner namespace: existing native
Chats are not silently adopted or concurrently driven by this Host.

The separately reviewed SecretStorage adapter preserves the existing API key:
it supplies the key to Host memory, and acknowledges credential changes only
after the existing SecretStorage API persists them. No key is placed in launch
arguments, environment variables, account configuration, journals or logs.
Accepted inference continues when every browser and native client detaches.
Credential changes need the attached reviewed adapter; loss/timeout never falls
back to plaintext or automatic replay. The coordinator reports the exact
credential client's socket closure, so another explicitly reviewed client can
attach without taking over a live adapter. Already imported keys remain in
Host memory until shutdown. Busy or uncertain work refuses shutdown.
Process-exit reconciliation is not proof of business completion.
Notification failures are logged without re-entering the Knowledge Root. A
fenced configuration or unavailable dialog cannot terminate the owner or turn
uncertain work into a clean drain.

For explicitly authorized application adapters,
`account-application-client.accountApplicationRequest` exposes `status`, `chat`
(the canonical controller operations), and `knowledge`. Knowledge operations are
`note-list`, `skill-list`, `note-get`, `skill-get`, `note-upsert`, and
`skill-upsert`. Lists accept `offset` and `limit` (1–1,000, default 100) and
return `items`, `total`, and `nextOffset`; listings are not a cross-call
transaction snapshot. Individual get responses include canonical content and
a digest. Upserts require `key`, `content`, and the reviewed `expectedDigest`
(`"absent"` for creation). This is a preflight conflict check, not an external
writer transaction guarantee. Todo Boards require their structured application
APIs and cannot be overwritten through this adapter.

“Open account-owned workspace panel” opens `/pkm/panel` on the same authenticated
browser owner. It reuses the native panel's HTML/resources/localization and Action
documents, not a second implementation. Skills, Notes and Scripts list/detail
and reviewed editor saves run inside the Node owner. Each view retains its own
editor digest baseline; another writer's changes require reopening before save.
Folder refresh uses the owner's canonical inventory, including empty folders,
and scopes Note metadata invalidation to that folder. It remains a read-only
admission; refreshing does not grant write authority or bypass stale-save checks.
Unsupported tabs are disabled; unavailable operations report an explicit error
instead of invoking a native extension or fabricating an empty successful result.
The account panel uses inline Note/Skill editing; native presentation remains
the default elsewhere. Automatic provider discovery reports account-configured
HTTP providers without credentials or native-provider fallback. Summary discovery
is cache-only and reports unavailable execution honestly. Startup/library timing
uses bounded Root-independent diagnostics; Todo previews are read-only snapshots.
Authenticated font resources accept the bundled bare hexadecimal cache fingerprint;
credential/key-value queries remain rejected. Browser dialogs size their text
buttons independently of Chat's compact icon-button styles.
The browser workspace uses persistent PKM, Chat and Applications tabs. Each view
loads lazily into its own same-origin frame and remains attached while hidden;
switching tabs never reloads a view or replays work. Drafts, selections, scroll
positions and Chat streaming survive switches. Public surface URLs open the
workspace; `/pkm/view/<surface>` is its authenticated embedded renderer. Only these
renderers allow same-origin framing; the workspace itself rejects framing.
Browser setup offers **Local Access** (this machine only) and **Local Network
Access**. Network access first asks which connection to use (Wi-Fi, Ethernet or
VPN), then suggests an HTTPS address using the machine's hostname. That name must
resolve to a current address on the selected adapter; PKM binds only that address,
never all adapters. Other devices need name resolution and a trusted matching
certificate. Certificate/key selection remains required; setup does not configure
DNS, certificates or firewall rules automatically. Local Access on a remote
extension host refers to that host; access from the client still needs forwarding.

Native MCP discovery publishes a relay definition only after the Workbench Host
has produced its verified relay grant. Merely enumerating definitions never
starts an owner or publishes a credential-free, non-launchable relay. An inherited
Agent Hub definition must come from this ready state, not an unresolved placeholder.
If an agent reports `Verified host relay launch required.`, it received an
incomplete or stale launch definition, not permission to supply its own grant.
In the workspace's VS Code window, run **PKM: Start PKM MCP**.
**Developer: Reload Window** loads newly installed native-adapter code; an
already retained MCP transport and account kernel do not depend on that
installation surviving. When replacing an old installation-bound registration,
reconnect the MCP server after successful admission; start a new agent session if
it retains the old definition.
Separately configured Copilot CLI clients should use **PKM: Register Copilot CLI
MCP (User)** rather than invoking the internal relay directly. Verify with
`check_version`. If startup fails, retain the PKM diagnostic log and report it
instead of repeatedly retrying. Never synthesize/copy private tokens, remove
custody or lock files, or bypass verification.

The permanent runtime lifecycle uses one PKM version series. Runtime builds and
generation identities distinguish upgrade and rollback targets; migration-era
labels are not separate products. Historical custody and UNKNOWN records retain
their original schemas and identities.

New reviewed Linux CLI registrations use a frozen private `pkm-mcp.cjs` entry,
not an installed extension version's path or private relay credentials. Its
private `current.json` selects a fully verified, content-addressed runtime copy
outside the extension installation. Removing an installed extension therefore
does not remove the currently published MCP transport code. The launcher remains
unchanged across runtime publications; replacing its code requires explicit
launcher review. A changed Root inode, altered payload or altered launcher fails
explicitly rather than starting an older or unverified runtime.

This entry only joins an authenticated, already-admitted full MCP owner. It does
not acquire business custody, migrate a Root, start an alternative owner, or turn
the account's private in-memory catalog into the full external MCP contract.
Compatible owner replacement can update the same stdio session through a
same-account/Root/role publication, actual catalog verification and generation
acknowledgment. Reconnection is bounded and never resends a business request;
lost-response receipts remain UNKNOWN. Runtime rollback is not data rollback and
does not resolve prior effects. An account-managed Root still needs its genuine
full-contract owner admission; launcher registration cannot bypass that boundary.

New account reviews write `pkm.account-application-payload/v2`, with
`pkm.account-application-kernel/v1` and a private content-addressed copy of the
complete application and dependencies. The owner executes from that copy, not
from the Extension installation. A clean restart uses the last reviewed kernel
even after the installation disappears; it does not silently select a newer
installed build. Missing or altered artifacts and unsupported kernel ABIs fail
explicitly. Reviewing replacement kernel code still requires an actual clean
owner stop and domain-drain evidence. Historical v1 manifests remain
installation-bound; reading them does not automatically migrate their authority.

Full account MCP requires separate native review of access, the exact prepared
managed generation and the independently reviewed account Python. The real
account profile and host admission cover MCP calls; the private Chat catalog is
not substituted for the full public contract. Active or queued native work also
prevents unsafe runtime publication. Connected external peers prevent clean owner
shutdown without making an ordinary busy refusal UNKNOWN. Status
`publicMcp.configured` and `access` describe reviewed policy, not observed MCP
health or a client's loaded version. Enabled development trees remain refused
until the full adapter can provide canonical task-attempt admission.

Existing owner, cold or historical Original custody markers are rejected during
public-MCP preflight, before registering an account profile or starting business
services. Startup diagnostics identify `UNRESOLVED_MCP_CUSTODY`; marker bytes
remain untouched. This read-only rejection is not admission authority: actual
ownership still repeats the check under the custody guard.

With the owner cleanly stopped and all native profiles independently drained,
use `account-application-cli.js public-mcp-prepare --root <canonical-root>
--review-public-mcp --mcp-runtime-directory <canonical-directory>` before
`public-mcp-review --mcp-access read-only|writable` with the same Root, review flag
and directory. Preparation generates actual server code, manifests and launchers
and validates the reviewed Python; it does not install dependencies, change Root
action settings, start a service, grant public access or edit client registration.
All feature domains are prepared with the account's selected, actually installed
optional applications. An empty directory is not a prepared generation. Startup
still verifies the complete runtime before profile registration; a preparation
result is not live MCP qualification.

Chat presents custody-admission failures as backend connection failures, retaining
the original error in expandable diagnostic details. These failures do not suggest
changing models/accounts or claim that earlier tools ran; other execution errors
retain their existing outcome warning.

The `system` RPC exposes `script-list`, `script-get`, `script-save`,
`environment-list`, `environment-packages`, reviewed `environment-add/update/remove`,
`recipe-list`, reviewed `recipe-save`, `runtime-status`, `configure-python`, and
`action`. Script writes require `path`, `content`, `expectedDigest`, and
`create:true` for a new file. Recipe writes require `reviewed:true`, a canonical
`recipe`, and its prior serialized-content SHA256 (`"absent"` for creation).
Environment registration does not grant interpreter execution; package queries
are genuinely cache-only, including cache misses. Physical creation, refresh,
package changes and deletion require independent exact reviews and the account
supervisor; registration alone never grants these effects. Conda creation remains
unavailable without exact-prefix authority.

“Review Python runtime for canonical Action authoring” pins an independently
reviewed existing Python 3.10+ executable, probes its version, and enables the
canonical Python engine's bounded catalog/graph/definition/source-authoring APIs.
It installs nothing, inherits no native Python fallback, disables bytecode writes
to the application payload, and alone grants no Action run/test/trust authority.
Canonical Action qualification, exact-revision trust and invocation require their
separate reviews; effectful invocations additionally bind consent to the exact
inputs/key. Project/Recipe presentation reuses the canonical stores, detects stale
displayed versions and requires explicit execution of a saved revision. Recipe
command and registered-environment Script steps use supervised account sessions,
explicit advancement/human gates and actual output, not synthetic completions.
Accepted children and inherited descendants participate in busy/drain; unknown
outcomes block new admission and clean shutdown without automatic replay.
MCP-dependent Actions and Recipe native/agent/subflow/autonomous adapters and Chat
association remain unavailable.

Explicitly reviewed Python also enables canonical account-private SQLite Memory;
status reports `memory.available` and runtime `explicitly-reviewed-python`.
Canonical MCP discovery/invocation uses an actual SDK gateway over reviewed
private in-memory transport, not an externally accessible MCP listener. Its
status includes generation, phase, in-flight work, connections and operations;
canonical writes retain their CAS checks and shutdown waits for real drain.
Optional retrieval uses its canonical worker; account recall can include Scripts,
Research and Recipes without claiming a model invocation.

This is **not the full business-host cutover**: subscription cache, arbitrary
native commands/DAP, non-Linux physical supervision, real Windows/OS-vault and
distinct-machine debugging qualification are not provided by these local tests.

### Normal native clients and standalone startup

The management command can select **Use the account Backend for normal VS Code
clients after drain**. This requires actual independent drain receipts from every
registered native business profile, not merely stopped processes. After explicit
review and reload, normal panel/Chat commands attach native webviews to the same
account-owned controllers as browsers. Native windows supply presentation,
reviewed dialogs and resources; they do not activate the legacy business owner.
A changed Root, review, trust state or payload refuses attachment without falling
back to a second owner. Existing native Chat history is never implicitly adopted.
Accepted work survives closing every presentation client.

**PKM: Review Account Native Capabilities** separately reviews model access,
workspace-scoped editor context and/or debugger metadata for one native client.
Model output crosses the reviewed IPC connection incrementally with bounded
parts and backpressure. Debug inspection is metadata only: it does not grant
debug launch, evaluation, stepping or arbitrary Debug Adapter Protocol requests.
Opening another workspace does not expand the owner's reviewed workspace scope.

An independently reviewed existing managed Root can also be configured and
started without VS Code:

```sh
npm run start:backend -- configure --root /canonical/knowledge --review-account-host
npm run start:backend -- start --root /canonical/knowledge
npm run start:backend -- status --root /canonical/knowledge
```

`configure --settings /path/to/public.json` accepts only supported public account
settings; it rejects credentials and a native-only initial provider. It does not
create a Root/session or overwrite an existing review. `status` and `stop` do not
start a stopped owner. `access-token` explicitly prints the private browser
token; ordinary status never includes it. `review-payload` requires actual clean
process/domain drain. Use `--help` for the exact command contract.

Standalone credential storage requires a separate exact Root/session/OS-account
review, drained writers and the OS provider's actual prerequisites:

```sh
npm run start:backend -- secret-provider --root /canonical/knowledge
npm run start:backend -- secrets-review --root /canonical/knowledge --review-os-secret-store
```

Linux uses Secret Service through a verified system `secret-tool`; Windows
storage uses CurrentUser DPAPI with private ACL checks. Prerequisite availability
is not persistence qualification. No plaintext fallback exists. Explicit
`secret-store --key personalKnowledge.aiApiKey --read-secret-stdin
--review-os-secret-store` accepts exact bounded stdin bytes from a trusted secret
source as valid UTF-8, never a secret argument/environment variable. Do not pipe a trailing
newline unless it belongs to the credential. Mutations require real readback
acknowledgement; uncertain effects are durably fenced without automatic replay.
The existing VS Code SecretStorage adapter and standalone OS store are distinct;
no live, implicit cross-store migration is performed.
An explicitly selected OS store is exclusive: it rejects native bridge overrides
and fails closed on unavailable protection, binding mismatch or uncertainty.

### Installed qualification

Startup diagnostics distinguish `startup.activation_ms` (including application
setup before shell registration), `startup.prelude_ms`, runtime verification
(`startup.integration_ms`), and each panel's `panel.open_to_content_ms`.
The older activation-to-first-content metric includes time spent waiting for a
user to open the panel; it is not a panel latency measurement.
Verified MCP startup does not wait for unrelated inventory scanning or example
seeding. Those jobs still retain writer observation until completion, and startup
errors remain explicit.
Retrieval snapshot construction resolves Skill details and canonical paths from
one fresh per-call inventory instead of rescanning all Skills twice per item.
Duplicate-name selection, source identities and referenced-asset digests retain
their canonical semantics; there is no cross-call freshness cache. Unchanged
worker snapshots still verify live index/revision state before skipping expensive
document normalization.

Before packaging, run `npm run test:account-panel-browser` at the repository root.
It source-compiles an isolated owner and exercises the canonical panel from
startup through Note/Skill/Script navigation, refresh and save while observing
the automatic message protocol for errors. The shared-browser release gate also
includes this regression.

After the complete package gate produces a verified VSIX, run from `legacy/`:

```sh
npm run test:account-application:installed -- /absolute/path/to/verified.vsix
```

The qualifier uses isolated native VS Code profiles and a private Linux PID
namespace. It exercises actual payload and credential reviews, canonical
knowledge access, browser Script saves and Chat, owner survival after VS Code
exit, same-owner reconnection, and cold-owner credential recovery without replay.
It then reviews and persists normal-client routing after actual profile drain,
reloads into the native thin-client path, saves a Script and sends a fourth Chat
turn from the native UI, and verifies that a browser sees the same canonical
write/history and owner PID. It rejects native business-profile registration,
client errors, panel warnings and reconnect inference replay.
It does not replace the active installation or adopt its Knowledge Root.
Its isolated VS Code basic password store is a test fixture, not qualification
of a production OS keyring or a standalone account secret store.
Passing this test does not enable full business-host cutover, qualify Windows or
remote-machine debugging, or prove that unsupported panel operations are migrated.

### Reviewed application payload switching

Initial opt-in records `binding.payloadBuild` and a private
`payload-<SHA256>.json` manifest. The entry validates that review before loading
the business Host. Application code/assets and directory contents are pinned;
subsequent CommonJS module loads and browser dependency assets are hash-checked.
An in-place application change fences new business admissions, while status
and clean idle shutdown remain available. This is a content-integrity pin,
not a claim that the installation directory is a physically immutable snapshot.

After a clean owner exit **and actual managed domain drain**, reload the native
launcher and select “Review payload upgrade after a clean owner drain”.
`reviewAccountApplicationUpgrade(directory, extensionPath)` reviews the new exact
payload and updates the binding, but starts/replays nothing. An old loaded
launcher cannot approve changed bytes. Abnormal exits or missing domain-drain
evidence block both payload switching and owner restart; process termination
alone is never upgraded into a successful drain.

The same management command exposes the separate reviewed execution-target
service. It starts with no filesystem/process authority. Enabling its Node
backend requires existing private TLS credentials, an explicit Root/workspace
scope, tool/program allowlists, independent inbound peer grants, and an
eight-hour authority lease. Root admission or pairing alone grants none of
these permissions. A remote selection requires inspecting and confirming the
receiver-issued context; disconnect/restart leaves that selection unavailable
until reviewed reconnect, never silently local. Its canonical runtime payload
must be packaged as `dist/portal-execution-runtime.cjs`; ordinary Chat remains
available without it when execution targets are unconfigured. Native debugger
capability and external-host platform qualification remain separate gates.

## Chat navigation and header actions

The Chat view omits an empty Workers bar. Dispatch in progress, worker-status
warnings and actual workers reveal it automatically; capacity remains in the
heading tooltip. Routine Activity diagnostics use an accessible information
disclosure rather than a persistent status paragraph. Pending approvals/input,
failed or interrupted execution, and unconfirmed historical runs open those
details automatically. Inspecting details does not approve, retry or execute
anything. The Workflow selector retains its accessible name without a duplicate
visible label, and Profiles uses a labelled icon in the header action tray.

The Chat selector follows Chat List group order. Within groups, ordering is
active-first until a manual reorder is made. Drag a Chat before or after a sibling;
the insertion line previews its position. Hover a collapsed destination group for
550 ms to expand it, including empty groups. Dropping on another group moves the
Chat there; dropping on Trash keeps its existing confirmation. **Move up** and
**Move down** in a Chat's actions menu offer keyboard-accessible ordering.
Manual order and expanded groups survive reopening in the same VS Code view
state; manual order is not a shared cross-window library setting.
Worker Chats are indented beneath their parent, even when their
own placement is Ungroup. Hover an option or the selected name for its full group /
parent path and status. Collapsed groups remain available; Trash is excluded.

Each Chat List group, including Ungroup and empty groups, has a small **+** button
to create a Chat directly in that group. Trash has no create action.
User groups and Ungroup also expose **Copy Path** in their right-click/ellipsis
menu. Agent Sessions' corresponding user-group menu copies the same stable
`pkm://chat-groups/<group ID>` path; renaming a group does not change it.
Give this path to a lead Chat and use native `list_chats({groupId: path})` or
MCP `api_chat_list(group_path=path)` to discover its non-Trash members.
Membership means the stored user group, not temporary visual nesting beneath a
worker's manager. Follow `nextOffset` until null before claiming to have listed
the entire group. Copying/listing does not assign workers or start model work;
explicit delegation still uses the existing permission and busy-Chat checks.

For a complete Note inventory in one response, call MCP `list_notes(limit=0,
directory="Project", recursive=true)`. Directory accepts a Notes-relative path
or copied `pkm://notes/Project/` folder path, with exact directory boundaries.
Every call returns the same envelope with `total`, `returned`, `next_offset`, `has_more`,
and `inventory_revision`; pass that revision on each subsequent page (required
when offset is positive). Ordering is deterministic by slug, and any detected
change during or between scans fails explicitly rather than skipping Notes.
`complete=true` means the scoped scan completed, not that one page contains all
Notes: continue until `next_offset=null`. The default `limit=50` returns at most
50 matches; positive integers set the maximum without a fixed upper cap.
`limit=0` returns all remaining matches from the offset. Hidden, Trash and
asset directories are excluded; read errors and visible symlinks fail the scan.
An empty existing folder returns zero; a missing folder is an error.
Persisted `knowledge_id` and `source_id` stay stable when a Note moves. Legacy
Notes without IDs and duplicate IDs are explicitly counted; check
`identity_complete` before relying on identity uniqueness. Listing never edits
Notes or invents stable IDs. `list_notes` has no `detail` or legacy-array mode.
With compact MCP discovery, use read-only `capability_read` for operation
`mcp.tool.list_notes`, version `1`, with the same arguments.
Creating or switching Chats immediately clears the previous transcript and shows
a loading status with the composer unavailable. Navigation responses are correlated
so a delayed previous selection cannot replace the latest target. Drafts remain
bound to their original Chat; failures display an error and restore the previous
view rather than leaving an indefinite loading state. Publishing the selected Chat
does not wait for the workspace's remembered-active-Chat update.
Revisiting a loaded, idle Chat reuses its transcript only while the existing file
identity/size/timestamp checks still match; cross-window changes force a reload.

Header commands are tucked behind the right-hand chevron so the selected Chat name
gets the available width. Hover or focus the chevron, or tap/click it, to reveal the
horizontal action list over the header without resizing it. Narrow views wrap the
actions inside the viewport. Tab reaches the commands; Escape returns focus to the
chevron. Moving away, choosing a command or clicking outside closes the list.
Status details remain in the status icon tooltip and accessible label.

## Host responsiveness with large histories

Chat lifecycle and context-source checks reuse a validated, persisted snapshot
while its file identity, size, modification time and change time remain unchanged.
Snapshots are separate from mutable streaming state. Queue-only reconciliation
fingerprints the stored history references, not a second serialized copy of the
entire transcript. A changed or missing Chat file is reloaded or fails explicitly;
Trash, Task stop/pause, execution context and memory authorization are still
checked. Explicit history loads continue to validate segment integrity.

This removes repeated full-history work from one-second control polling and
per-candidate context checks without dropping old messages, weakening conflict
checks or increasing the disconnected-warning timeout. Load the updated extension
Host to apply the fix; already running Hosts keep their loaded implementation.

## Chat List renderer responsiveness

Worker ancestry and descendant activity are indexed once per library snapshot.
Picker traversal and visible-row construction use explicit stacks rather than
recursive calls. Collapsed groups and collapsed Workers do not construct hidden
descendant DOM; expansion restores the rows, while every non-trashed Chat remains
available in the grouped picker. Before manual reordering, active descendants
still promote their manager.
The model/header picker builds wizard SVG only for the selected Chat.

## Message senders, edit acknowledgement and approvals

The model protocol's `user` role does not identify a human sender. Messages marked
as local human input display **You**; agent-originated inputs display **Agent**,
with their source Chat's name and existing manager link when available. They use
a separate theme-aware background and accent border. Portal messages retain their
controller identity. Historical messages without reliable provenance display
**Sender unknown** rather than attributing them to the human.

The applied-edits panel uses green additions and red deletions. Hover or focus
the panel to **Acknowledge** its current counters. This hides the acknowledged
snapshot without changing files, edit evidence, tool history or Git state.
Later changes in the same response display only their additional counts; a new
response starts fresh. Acknowledgements survive reopening in the same view state.
These are successful edit-operation counts, not a net Git diff.

Pending approvals always have a warning notification and a persistent in-Chat
notice with **Jump to approval**. Clicking a decision immediately displays a
submitting status. Approval save waits asynchronously for the history lock and
revalidates execution ownership and workspace trust after acquiring it. Only a
correlated saved confirmation removes the card; errors leave a retryable decision.
An older state snapshot cannot redisplay an already confirmed approval in the
same webview. Diagnostic logs record approval save duration.

**Allow All** does not bypass explicit per-batch durable-background safeguards.
These explain that the process can survive a reload; native VS Code confirmations
remain independent. Reusing the exact background-process key and inputs recovers
the original receipt before asking for launch approval, without launching again.
Different inputs with an existing key fail explicitly.

## Credit usage and cacheable inference history

Credits are provider-reported nano-AIU totals converted once, not token estimates
or a charge assigned to every tool. Repeated usage frames replace the same round's
snapshot; distinct inference rounds accumulate. Missing usage remains partial or
unknown. Input totals include context resent across rounds, not just the latest
human message; local UTF-8 byte upper bounds are not provider-billed token counts.

Native VS Code and HTTP adapters append round-budget reminders instead of
rewriting an earlier message on every call. Earlier sent message prefixes remain
stable as tool history grows, removing one cause of lost prefix-cache reuse.
Context pruning and provider caching rules can still change cache reuse; this
does not promise a particular hit rate or savings, alter credit caps, or validate
the external account invoice.

Each transport receipt also records local serialized UTF-8 message and tool-schema
sizes, without copying prompt text into diagnostics. The existing budget ledger
and recorded-plan view expose these as **bytes**, not billed tokens. Prefix
observations compare message hashes only with the latest confirmed-sent round
from the same provider. A prepared-but-unsent request is never the baseline.
SDK-managed continuation has unknown provider context and no prefix-reuse claim.
Unchanged local messages or schemas do not establish a provider cache hit.

Isolated Chromium reproduced a synchronous stall of about 38 seconds for a
2,000-Chat Worker chain in the previous renderer. Regression cases require the
collapsed-chain list and full Chat state to render within one second, retain all
2,000 picker entries and allow browser timers to resume. This is a synthetic
reproduction of a blocking path, not proof of the user's live freeze cause.
List-render receipts contain only phase, Chat count and elapsed milliseconds,
not Chat titles or content. Initial Host health readiness is acknowledged after
state rendering, not before it.

## Isolated reliability fault simulations

Run `npm run test:chat-faults` to build and run the suite, or
`npm run test:chat-faults:run` after building. The same case files are included in
`test:pkm-chat:daily:run`. Each test in the dedicated runner has a 30-second default
deadline; explicit shorter case deadlines still apply. Fixtures inject failed or
pending backend/MCP loading, stale MCP generations, missing or corrupt components,
SDK bootstrap failures, permission errors and disk-full errors. Filesystem faults
are restricted to disposable fixture paths; accounts, installed runtimes and user
knowledge are untouched. A hard renderer stall runs only in a disposable child
process with an external deadline.

Backend loading and MCP preparation waits have a three-minute deadline. Timed-out
backend attempts are cancelled and late results cannot attach; reconnect starts a
new attempt. MCP preparation timeout fences the Chat consumer, not the shared
integration maintenance operation: it may still be running, and no Chat tool call
is replayed. Existing safe drain rules remain in force for uncertain writes.

Unreadable or corrupt Chat files fail listing explicitly with the affected path,
without deleting data or silently switching selection. Only a concurrently missing
Chat file may leave listing. Missing or damaged HTML and missing critical scripts
display an asset-independent recovery page with retry and diagnostic buttons.
Runtime frontend errors are also sent to the Host diagnostic sink.

Startup begin, completion and failure stages are persisted even at an error-only
log level. Diagnostic persistence failures notify once per outage and retain the
latest 200 records in bounded memory, marked `persisted: false` when a write failed.
Open diagnostic log exposes that fallback while storage is unavailable and after
recovery while unpersisted records remain in the buffer; it does not survive an
Extension Host reload. Successful writes clear the outage and
retain a drop count. A frozen renderer still cannot run its own warning timers.
These simulations do not establish the cause of a live VS Code freeze or certify
the installed build.

Missing health replies identify an unavailable communication path, not its root
cause. Remote SSH/network interruption and a busy or stopped Extension Host use
the same neutral warning. Check VS Code's remote connection status first when
using Remote SSH. **Retry connection** only sends PKM health and initialization
messages; it does not reconnect SSH, resend user requests or replay tool actions.
Diagnostic commands may also be unavailable while the path is disconnected.
Recovery requires a matching health reply; startup additionally requires the
initial rendered state. Prolonged startup disconnection must not claim the Host
is responding merely because the three-minute initialization budget expired.
The fault and daily runners also exercise this warning and recovery in a real
browser at desktop and narrow widths using the focused remote-link regression in
[Chat UI tests](../tests/test-api-chat-ui.py). Transport loss is simulated; these
tests do not disconnect a real SSH session.

### Reliability test-case catalog

Case IDs are stable and appear in the automated test names (Python names use
underscores). Parameterized IDs
include the injected error as a suffix and run independently. The catalog defines
31 scenarios (36 executable fault cases); the full runner also includes supporting
storage, lifecycle and model-selection regressions.

Types:
- **Contract**: required behavior that must remain protected.
- **Characterization**: an explicitly recorded current defect, not an acceptance
  criterion for a robust product. When fixing it, retain the case ID and replace
  the assertion with the required error/recovery behavior; update this catalog.
- **Boundary**: a platform limitation, not evidence that a live freeze was reproduced.

Common preconditions: isolated temporary storage, stubbed account/SDK access, no
user inference or production MCP mutation. Backend cases isolate admission and
error paths from full rendering; Host-health cases use a fake Webview clock.
Managed MCP cases use disposable real fixture processes. Each fixture restores
injections and removes owned data; pending operations are released or cancelled.

Sources: **F** = [backend/filesystem faults](../tests/test-chat-fault-injection.js),
**H** = [Host health](../tests/test-host-health-startup.js),
**M** = [managed MCP](../tests/test-chat-managed-mcp.js),
**S** = [SDK responsiveness](../tests/test-copilot-sdk-responsiveness.js),
**B** = [real-browser Chat List rendering](../tests/test-chat-list-rendering.py).

| Case ID (`PKM-FAULT-` prefix) | Injection / action | Asserted result | Type | Source |
|---|---|---|---|---|
| 001 | Reject lazy backend import; send `ready` again | `initializationError`; explicit retry succeeds | Contract | F |
| 002 | Remove Webview HTML | Independent recovery UI and failure trace; retry can restore the page | Contract | F |
| 003 | Leave backend load pending; ping and reconnect | Health answers; deadline fails; new attempt can attach; late old result is disposed | Contract | F |
| 004 | Reject MCP connection; retry | Initial Chat publishes; inline error; discovery clears and retry succeeds | Contract | F |
| 005 | Leave `prepareMcp` pending | Deadline reports failure, clears busy state and fences late completion; explicit retry works | Contract | F |
| 006 | Reuse generation, then change cached generation | Same generation reuses connection; stale generation closes and reconnects | Contract | F |
| 007 | Deny Chat-root listing (`EACCES`) | Initialization error; no successful state publication | Contract | F |
| 008/EACCES, 008/corrupt-json | Deny or corrupt one Chat file | Path-specific error; no deletion or silent selection switch; repaired file can reopen | Contract | F |
| 009 | Corrupt shared library metadata | Explicit initialization error | Contract | F |
| 010/EACCES, 010/ENOSPC | Fail Chat temporary-file write | Explicit error; committed bytes unchanged; no successful publication | Contract | F |
| 011 | Fail history-segment rename with `ENOSPC` | Save throws; previous committed Chat remains readable and unchanged | Contract | F |
| 012/EACCES, 012/ENOSPC | Fail diagnostic append; restore writes | One outage notification; bounded unpersisted fallback; recovery clears outage and reports drops | Contract | F |
| 013 | Stop loaded Host replies for 20 seconds; restore replies | Disconnect warning; sends blocked; confirmed reply clears warning | Contract | H |
| 014 | Host answers but no first state arrives | Three-minute initialization failure; later first state clears warning | Contract | H |
| 015 | Block disposable renderer child synchronously | External deadline terminates child; internal timers cannot warn | Boundary | H |
| 016 | Fixture MCP never answers `listTools` | Total discovery deadline expires; no content mutation | Contract | M |
| 017 | Remove bundled SDK runtime entry | Interactive error; no replacement runtime or passive sign-in prompt | Contract | S |
| 018 | Throw during SDK start; retry | Failed runtime stopped; new connection can retry | Contract | S |
| 019 | Leave account access pending; cancel | Prompt cancellation; no SDK bootstrap from a late token | Contract | S |
| 020 | Corrupt SDK JavaScript syntax | Explicit discovery error; no CLI execution | Contract | S |
| 021/EACCES, 021/ENOSPC | Fail SDK private-directory creation | Explicit discovery error; runtime never constructed | Contract | S |
| 022 | Connected MCP reports wrong build | Reject connection before content tools run | Contract | M |
| 023 | Change active component API incompatibly | Fence old connection before write; original note intact | Contract | M |
| 024 | Close times out during an uncertain write | Keep write alive and action-required; explicit drain retry is safe | Contract | M |
| 025 | Render a collapsed 2,000-Chat Worker chain | Under 1 second; one visible row, all 2,000 picker entries; timers resume | Contract | B |
| 026 | Expand/collapse 500 wide Workers and select a leaf | Rows load on expansion; selection reaches leaf; picker retains all entries | Contract | B |
| 027 | Collapse/reopen a 500-Chat group | No hidden Chat DOM; picker remains complete; rows restore | Contract | B |
| 028 | Introduce cyclic Worker ancestry | Flatten safely; no recursion failure or hidden Chats | Contract | B |
| 029 | Mark a collapsed descendant active | Its manager sorts ahead of idle roots without expanding descendants | Contract | B |
| 030 | Deliver full Chat state with a 2,000-Chat Worker chain | Under 1 second; all picker options; one list row; health ready after rendering | Contract | B |
| 031/loaded, 031/startup | Keep fixture Host running while dropping communication; restore the link | Neutral remote/Host warning; retries do not confirm recovery or replay dropped actions; matching reply restores health, startup also needs state; draft retained | Contract | H |

## Standardized capability discovery

The Todo/Memory pilot uses stable logical identities such as `todo.workitem.create`,
independent of transport names such as the compatible `add_workitem` alias.
The capability registry derives input contracts from the existing Todo operation
definitions and supplies version, output envelope, authorization, cancellation,
CAS/idempotency and execution metadata. Discovery is not authorization: every
invocation still enters the original target-specific Host/Board checks.

The default **compact** Chat profile keeps core file editing, process, question
and task-reporting tools directly available. Every other enabled native leaf is
available through discovery instead of injecting its full schema before round
zero. Todo/Memory retain their canonical identities; other native leaves use
`native.tool.<original_name>`:

- `capabilities_list`: bounded hierarchical listing and revision-pinned paging.
- `capabilities_search`: keyword search, returning three complete contracts by
  default (at most ten). It does not invoke a model.
- `capabilities_describe`: exact operation schema, version and policy.
- `capability_read` / `capability_call`: separate read and mutation dispatch.

Search terms are combined with AND, not treated as alternative tool names. Search
one exact tool name at a time without a path, for example
`{"query":"assign_workers"}`. An empty multi-name search can return bounded
`suggestedQueries` for separately searching exact enabled names in the requested
scope; it does not broaden the original match or enable tools. Follow
`nextOffset` before treating a listing as complete. Native worker operations use
`native.tool`, not the external MCP `mcp.tool` namespace.
`session_info.workerCapabilities` reports exact enabled worker operation IDs from
the current request, including deferred schemas. Default-enabled workers receive
the same usage guidance as explicitly selected workers. A failed search is not
evidence that the user needs to reconfigure tools or create another Chat.
Assigning a distinct new task to an existing worker uses a question beginning
`Start a new task:`; its earlier goal remains in history, rather than being
silently resumed in another execution context. Existing-goal admission is checked
before reserving a worker activity or write scope and again after approval waits.
An incompatible continuation is rejected without creating a failed delegation.

Calls provide `operation`, `version: 1` and `arguments` matching the discovered
leaf schema. A read dispatcher rejects mutations. Disabled leaves are not
discoverable or callable; Plan/Portal/runtime checks remain attached to the
original leaf. Generic dispatch does not enable concurrent writes, grant user
authority, accept tasks or automatically retry effects. Unknown identities,
versions and extra authority fields fail explicitly. Invalid output fails with a
reconcile warning because a mutation may already have committed.
Native `native.tool.*` dispatch returns the original tool text without wrapping,
escaping or truncating it. Host activity projects that dispatch back to the
original leaf name, arguments, call ID and raw result, retaining dispatcher and
operation/version provenance for Harness observations, so worker handoffs and
effect attribution retain their existing evidence semantics. Irregular external
tool names use a stable hashed native identity; use the discovered ID, never
guess it. The managed MCP child behind Chat retains its legacy leaf catalogue
for per-Chat selection; Chat's own discovery facade bounds the model schemas.
Unannotated native
operations conservatively use mutation dispatch. Set
`personalKnowledge.apiChatCapabilityProfile: "legacy"` for eager-schema
compatibility; permissions and context limits are unchanged in either mode.

The generated MCP server exposes the same pilot through these entry points.
`capabilities_inventory` additionally reports actually exposed tool names,
read-only hints and serialized schema bytes without executing them. To opt into
eager MCP exposure, set `PKM_CAPABILITY_PROFILE=legacy` in that client's server
environment and reconnect. Compact is the default: only discovery, dispatch,
version and lifecycle-control schemas are advertised initially. All enabled MCP
domains, including mounted tools, are discoverable as `mcp.tool.<original_name>`;
search returns exact contracts and revision-pinned paging covers the full
catalog. Dispatch uses the original MCP executor and middleware, preserving its
validation, cancellation, annotations, authorization and exact MCP result.
Canonical Todo/Memory service identities remain callable for compatibility.
The listing middleware removes eager schemas, not implementations: known legacy
aliases remain callable, but disabled or withdrawn tools cannot be discovered or
invoked through dispatch. Lifecycle drain/control stays outside generic dispatch
to avoid waiting on its own enclosing invocation. This uses public FastMCP
middleware/listing/call APIs and does not promise that arbitrary clients support
dynamic schema injection or automatically recall Memory.

Capabilities have versioned catalog hashes; callers paging a changing catalog
must restart discovery. No legacy alias is removed in the legacy profile. Future
breaking contracts need a version/migration rather than silently changing the
meaning of an existing operation. Tool schema bytes, provider token usage,
discovery round trips and end-to-end task latency are different measurements.
Local schema-size tests do not establish live-model speed or quality gains.

Pilot inventory and migration boundaries:

| Surface | Authoritative execution / contract | Current exposure |
| --- | --- | --- |
| Todo (29 operations) | Existing Todo definitions, Board commands and actor/CAS/acceptance rules | Native leaves and MCP compatibility tools; compact registry adapters reuse them |
| Todo UI | Existing local-user Board commands and same domain persistence | Existing UI is unchanged; not a new generic UI mutation endpoint |
| Explicit Memory (7 operations) | Typed Host service over private Memory Engine; canonical input/output contracts | Native local leaves; external MCP exposes only 4 non-decision operations |
| Chat topic/summary Memory | Existing ChatMemoryService and authorized context sources | Remains distinct; not reinterpreted as confirmed long-term facts |
| Action, Recipe, Chat/Agent Session capabilities | Existing domain-specific capability/status contracts | Full MCP discovery routes to original executors; native non-core leaves are deferred |
| Knowledge, retrieval and other MCP domains | Existing domain tools | Full MCP discovery; runtime inventory reports initial advertised schemas |

This removes duplicate pilot schema declarations at the adapters, not every
domain-specific implementation. The fixed native Todo fixture uses one discovery
tool round followed by one effective read, with zero parameter/selection failures.
Its HTTP model responses are deterministic fixtures, not a model-quality or
paid-provider timing benchmark. The local schema regression threshold is compact
Todo definitions below 40% of legacy bytes; no live speed/cost threshold has been
accepted. The actual generated stdio-server fixture also inventories its complete
legacy exposure: 160 tools / 123,601 bytes versus compact's 7 tools / 5,103 bytes.
Those are historical pilot-only measurements, not the current full-domain
catalog. Current regression requires that the union of bootstrap and discovered
aliases exactly equals the complete legacy catalog, with initial MCP schemas
below 10,000 bytes and 40% of legacy. Native regression requires complete
coverage and a first-round bound below 24,000 against the unchanged 59,904 input
budget. These are local admission/schema thresholds, not a live speed/quality
claim. Use runtime inventory for each deployed configuration.

The local Harness records canonical capability operation/version and catalog
revision beside original tool evidence. The MCP usage ledger records the actual
logical leaf identity/version rather than treating generic routing as the
business operation; it does not duplicate arguments or private Memory text.

### Explicit long-term Memory pilot

Select the `memory_record_*` builtins in Chat Tools, or discover
`memory.record.*` in compact mode. The Host binds scope to the local owner and
configured knowledge-root identity; tools cannot choose an account, scope,
database path or authorization. This pilot does not provide account-wide or
cross-root recall. Records use the existing private extension-storage Memory
database, never a synchronized knowledge document.

- `propose` records bounded content and exact `{id, chat, revision, locator}`
  references as **pending**, using a required operation ID for idempotency.
- `confirm`, `revise`, and `revoke` require a separate native local human decision
  bound to the Host's scope and the exact record ID and expected revision. The
  review shows the stored content and exact source references. For `revise`, it
  shows the before/after content and sources; the replacement is a new **pending**
  revision and does not inherit confirmation. Allow All is not confirmation.
  Portal-controlled writes are rejected. Cancellation/runtime state and revision
  CAS are checked again after the decision.
- `revoke` excludes the record from future active recall, including after worker
  restart; it does not delete the record or its audit history.
- `search` returns at most three confirmed-current previews, explicitly marked
  with truncation, record ID and revision. Use `get` for full text and provenance.
  Content and aggregate serialized sources are each limited to 4096 UTF-8 bytes.
  Historical reads report their status; history is not active recall.
- `audit` provides bounded lifecycle events. MCP exposes only propose/get/search/
  audit and cannot confirm/revise/revoke or supply Host decision fields.

The private Python worker is a trusted local transport, not an operating-system
multi-user access-control boundary. Source references are preserved exactly but
not automatically re-resolved against all external systems. Sensitive content
must not be proposed. There is no automatic source-deletion cascade, global
semantic deduplication, or automatic injection into subsequent prompts in this
pilot. Explicit tool retrieval crosses Chat/process lifetimes; it is not evidence
that a model applied a fact. Harness projections retain only bounded record IDs,
revisions and statuses, labelled retrieved/read, with application not observed.

Local executable checks cover native Chat discovery, actual FastMCP dispatch,
shared durable Memory state, scope isolation, approval denial, revision and
revocation across fresh workers, and legacy Todo/Plan compatibility. A native
Host fixture also verifies cancel leaves record revision/content/status/audit
unchanged and that a stale approved revision is rejected after a simulated
concurrent change while review is pending. It uses a temporary private database
and simulated Host decisions; it is not real-user authorization or loaded-Host
acceptance. The Todo
native fixture measures 23,325 legacy schema bytes versus 2,412 compact bytes;
the combined Todo/Memory native fixture measures 27,318 versus 2,412 bytes.
The knowledge-tool FastMCP fixture measures 37,094 versus 4,629 bytes. These are
serialized local fixtures (the latter routes Memory without exposing new top-level
leaves), not provider token counts or live latency/quality results.
Real loaded-Host, Copilot and Claude client certification remains separate and
must not be inferred from these tests.

Controller fixtures that model eager tool calls explicitly select the `legacy`
capability profile. Dedicated compact tests continue to exercise the actual
default, complete discovery coverage and original authorization. Mocked settings
must also provide valid activity credit and review-time values, like production;
missing values must not accidentally turn a synthetic request into a modal wait.

Streaming persistence checks use the built-in Node mock clock at the 499/500 ms
boundary: both active Chats are saved once, with one visible or zero hidden
stream publications. Independent asynchronous filesystem watcher deliveries are
not counted as stream publications. Todo spellcheck coverage loads the complete
production fragment and awaits rendering, so missing dependencies fail directly.

## Inference effectiveness and convergence

The local Agent Harness exposes **Inference effectiveness** for each attempt, with
up to 20 recent rounds. It connects existing inference timing, reported usage and
credits to tool rounds, local scheduling wait and reused reads. Overlapping tool
intervals are merged, not summed as elapsed wall time. Missing timing remains
unknown; provider queue time, CPU time and unobserved orchestration gaps are not
inferred. Unfinished, non-finite or reversed intervals do not establish a measured
duration. With no valid completed intervals the duration remains unknown, while
an actual zero-length interval remains zero. A round with no tools has zero tool
time; tools without completed clocks do not. Mixed records include only the union
of valid completed observations, not proof of complete attempt coverage.
Tracked invocation user-wait totals can overlap and are not an additional
wall-clock component. Tool dispatch intervals can include local Host work; they
are not pure executor CPU time. Default diagnostic exports use a compact five-round
projection; complete receipts remain in local history. No hidden reasoning is
collected. A new distinct tool result is an observation, not proof of semantic
progress, successful verification or acceptance. A complete successful builtin
`replace_text` receipt with valid equal before/after SHA-256 hashes is a no-op:
its original result and completion status are preserved, but neither loop
stagnation tracking nor the Harness counts it as new progress. Changing receipt
metadata or call arguments does not change that; valid unequal hashes remain an
observation even when line counts are absent. Incomplete, malformed or failed
receipts are not inferred to be no-ops.

Active work receives at most one pre-action exploration advisory per request
after eight successful, non-reused builtin file/search/directory observations
across at least three distinct valid tool rounds. Repeated completion events,
failed calls and missing/invalid rounds do not advance it. A completed meaningful
edit, save, program execution or Worker dispatch suppresses this advisory; known
equal-hash no-op edits do not. This is a strategy reminder, not a hard read cap,
proof of wasted investigation, automatic delegation or authority to modify files.
Investigation-only work may simply deliver its findings. The reminder uses the
same bounded Host context and transport admission as evidence identity hints;
original results and loop/permission/acceptance guards are unchanged.

Startup diagnostics distinguish attempt-to-first-budget, attempt-to-first-model
and first-budget-to-first-model spans. New SDK receipts additionally retain
Host-clock client-acquisition and session-creation intervals, without a second
transport-preparation checkpoint. These are local await observations, not proof
of physical network dispatch or provider queue time. Old histories and other
transports leave absent setup clocks unavailable; partial observations remain
partial. Inter-round spans subtract overlap unions of completed recorded
observations, not sums of concurrent tool durations. Incomplete tool clocks or
missing intermediate model rounds leave unobserved time unknown. Exports retain
at most 19 gaps (four in compact summaries), with explicit omitted counts, while
startup always uses the original beginning rather than the recent-round window.

Tool status and original evidence are checkpointed synchronously before the
Host callback returns. When a progress-stage update already saved and published
the event, the callback does not repeat those operations. A suppressed duplicate
stage still checkpoints changed event metadata; cancellation still ignores late
callbacks and storage failures still propagate. This reduces redundant Host
work, not model inference count, and introduces no delayed-write window.

The focused regression
`node --test --test-name-pattern="tool events checkpoint once" tests/test-capability-native.js`
checks exact checkpoint/publication counts, immediate durable results,
suppressed-stage fallback and cancellation with a private large-history fixture.
Its timing is local callback/persistence time with UI publications counted but
not rendered, not live model or end-to-end task latency. Compare like-for-like
workloads before claiming a real-world speedup.

SDK post-tool identity/budget guidance is deferred until the whole batch has settled;
inserting guidance after only the first result would make a valid batch fail
the next context admission. This does not waive incomplete/duplicate-group,
permission, cancellation, input-budget or final-summary guards.

HTTP, native VS Code and SDK requests support `onToolResultsContext(events)`:
one optional Host context for the successful terminal events of a completed
batch, in declared call order. It takes precedence over the legacy per-result
callback, including when it returns `undefined`. Empty batches do not invoke it;
SDK buffers are drained before invocation so repeated post-tool hooks cannot
revisit the same batch. With no batch callback, existing per-result behavior
and SDK callback timing are preserved. Original tool results are not rewritten:
HTTP/native messages retain call order, while SDK messages retain completion
order. Invalid callback context rejects the request; SDK hook failures explicitly
fail and abort the session rather than relying on exceptions the SDK can swallow.

Work-evidence hints share goal and attempt metadata in
`pkm.chat.work-evidence-hint/v2`, with an `evidence` identity list and an exact
`omitted` count. The formatter retains whole identities and prioritizes a complete
list when it fits. The Host reserves room for a genuine exploration advisory
before asking the formatter to fill the remaining budget.
It never truncates an identity or turns a candidate into semantic acceptance,
permission, or managed completion. A single identity that fits the full budget keeps v1 compatibility.
The combined Host context remains at most 2,000 characters.
The eight-identity formatter fixture retains every ID at 810 UTF-8 bytes versus
2,559 bytes for eight v1 hints (68% less); this measures hint payload only, not
end-to-end latency, total model input, or provider credit savings.
The actual Host callback replay also retains all eight IDs and the genuine
advisory at 965 bytes versus 2,721 bytes for the per-result hints plus that
advisory. This is a local payload check, not a live installed-Host benchmark.

The Host can run up to four explicitly annotated independent local read/search
tools concurrently in one model round. HTTP, native VS Code and Copilot SDK
transports share this scheduling policy. Unannotated tools, programs, writes and
external MCP/VS Code tools remain exclusive FIFO barriers, including reads queued
after a write. Results retain call identities and, for batched HTTP/native calls,
the original call order. Cancellation stops pending tools and preserves completed
effects; tools already executing may have effects that cannot be undone. Plan
revision and worker dispatch still stop pending execution. This does not start
additional Chats or automatically parallelize arbitrary test/build commands.

Repeated `read_file` calls can reference an earlier still-visible result only
when the Host's current document-content version matches. Changed documents or
pruned evidence require another read. Mutable search/list/status results are not
cached. Existing required-fact, source-validation, context-budget and permission
checks remain in force; content hashing itself has a local cost.

`report_work` accepts an optional contract (`scope`, `nonGoals`, `stopWhen`) and
phase (`locating`, `implementing`, `verifying`, `delivering`). These persist with the
existing goal; they are declarations, not additional filesystem permissions.
Successful delivery requires resolved acceptance, including the original objective
and current-attempt evidence; blocked/needs-input handoffs remain explicit and
unfinished. Older reports without a contract remain compatible.
New requirements still invalidate earlier acceptance.

Three consecutive observed tool rounds without a new successful result, or two
failed executions of the same command/arguments, request a strategy change.
Process-heartbeat timestamps and status reporting alone are not new evidence.
Existing repeated-call, round, active-time and credit guards remain enabled.
For managed work, the first stall adds one recovery instruction to the next
round; a second stall disables further tools and allows only an evidence-based
summary. Ordinary repeated-call reviews outside managed work retain their
interactive Continue/Summarize/Cancel choices. A stall or exhausted budget never
marks unresolved work accepted. Thresholds are initial safeguards, not measured
optimal settings.

Worker assignment accepts optional `writeScope` paths and exclusive `resources`.
The Host rejects declared overlaps within a dispatch batch and against that
manager's running assignments, before approval and again before dispatch.
Undeclared legacy assignments remain compatible. These are local dispatch
contracts, not OS locks, enforced write permissions or cross-manager/global
resource locks. Coordinate shared build outputs explicitly.

`read_chat_result` returns readiness and a saved-result version. Final validation
can require `requireReady: true` and pin `expectedSha256` from the earlier
handoff. Running, failed, unresolved or changed results are rejected. Wait for
completion events instead of polling or replaying a worker. A ready reply hash
does not validate workspace bytes or replace artifact/test acceptance.
With `requireReady` omitted or false, a matching `expectedSha256` also permits
a diagnostic read of a blocked result, returning `ready: false`. An unchanged
blocked handoff is not a changed version. Its identity pin does not make it
ready or verify its acceptance criteria. Require readiness before final
validation; changed hashes still fail even for diagnostic reads.
If an exact terminal failed activity has no saved assistant response (for
example, model discovery failed before inference), the diagnostic read returns
`resultAvailable: false`, `ready: false`, `effects: "unknown"` and no
`workerVersion`. Its dispatch error and unavailable-attempt identity remain
durable after resolution. This is not proof that no tool effects occurred;
review the failure before resolving it. Other attempts' replies are never
substituted, and readiness/hash checks still reject the missing result.

Controlled transport, storage and Harness tests cover these mechanisms. They do
not establish real-model speed/cost improvement or certify Memory write/reload/
later-turn recall for a live Chat. Those require a separately authorized,
fixed-task comparison on the loaded Host version; installing source changes does
not update already running Hosts.

## Plan before implementation

Choose **Plan** in the composer for complex engineering work. Ordinary **Chat**
keeps its existing behavior; the planning hint is optional and never blocks it.
Plan mode permits bounded reads, search and clarification, but the Host excludes
file edits, programs, Actions, external MCP/VS Code tools and execution delegation,
even under Allow All. User tool selections are not rewritten.

The agent submits a persistent, versioned plan with objective, scope/non-goals,
investigated facts, open questions, risks, dependency-aware steps and concrete
verification for every step. Review the complete card, then choose **Approve and
implement** and confirm the exact version locally. Unresolved questions prevent
approval. Approval binds the Chat, plan hash, requirements and execution-context
digest, including attached references, selected knowledge contents and pending images; it does not grant
tool permissions or certify task completion. Changed attachments require a fresh
Plan response, not approval of a proposal researched against older inputs.

**Revise plan** or a new message returns approved execution to read-only planning.
An agent discovering a material scope/approach change must submit a revised plan
before further implementation; this stops the response and invalidates approval.
Already assembled tools are checked again at invocation; after submission, even
queued read-only questions cannot delay review. The Host cannot
infer every unreported semantic deviation or undo effects completed before revision.
Plan approvals do not authorize workers, another Chat or a remote execution target.

**Continue approved plan** resumes only in the approved context, with existing
permissions and budgets. Reconcile completed effects instead of replaying calls.
Restarting a Host preserves plans but requires local review and reapproval;
snapshot recovery creates new, unapproved Plan identities rather than transferring
the original approval. Generated handoff text is not a user-authored Profile source.
Changes to workspace, account, root or trust require a revised plan in that
environment. Plan inputs cannot be queued, approved through remote/API requests,
or used to bypass the boundary via Portal direct commands or incoming file writes.
Active incoming Portal execution must end before changing workflow mode.

The Chat follows new messages, progress and Portal activity while the reader is
at the latest content, including delayed content resizing and viewport changes.
Scrolling up pauses following without pulling the reader out of history;
returning to the bottom resumes it. Loading older messages preserves the viewport.

## Portal connection overview

**Selected execution target (native embedding increment).** The canonical
`createChatTurnToolPort` accepts `selectedExecution`; independent Chat hosts can
bind their final ordinary leaves with `bindPortalExecutionTools` through
`ChatControllerRuntime.bindExecutionTools`, before capability aliases.
Call `beginRemoteSelection()` before connecting, then explicitly select the exact
receiver-issued backend/machine/account/Root/cwd/environment/session/authority
context. Environment values, local permission grants and secrets are not copied.
Native sender disclosure approval and separate receiver approval of selection and
each operation are required. TLS certificates are pinned to backend/account
identities established by native pairing. Every result includes the execution
context receipt. Missing tools (including a debugger not advertised by that
backend), changed contexts and disconnected targets fail closed, never locally;
interrupted effects are unknown and original request IDs are not resent.
Local selection is explicit and invalidates the old turn's executors.
The account application management command now includes **Manage reviewed
execution targets and receiver authority**. Provision an existing private PEM key
and matching certificate; review the explicit existing cwd, tool/program allowlist,
8-hour authority and receiving peer list. Export/import only receiver-generated
public endpoint identities and independently verify certificate fingerprints.
Pairing does not grant incoming or local execution. Inspect a target to obtain its
real account-backend/Root/session/authority handshake, then separately confirm that
exact context and the selected Chat's outgoing tool allowlist. The picker persists
remote-unavailable immediately: cancellation, failure, revocation and restart
cannot silently restore local execution. Explicit **local** selection is separate.
Remote target tool settings are independent of the old local Chat tool list;
the existing Chat read-only/Plan/activity guards remain in force. `session_info`
preserves Chat evidence identities while exposing the actual remote execution
context; the source process is labelled only as `controllerHost`.

Two actual isolated account coordinators/application processes and the canonical
Chat/model tool loop qualify production read/edit/save/process routing, reverse
selection, receiver busy-close fencing, revocation and restart without replay.
Interrupted receiver work cannot mint a clean managed-Root drain; the acceptance
fixture explicitly verifies that fence before stopping its isolated uncertain
process, rather than calling an abnormal exit a successful handoff.
This does **not** qualify separate native remote machines or Windows execution.
The existing canonical `finish_debug` is evidence bookkeeping, not a registered
debug adapter. Diagnostic reads/processes route to the selected backend, but no
native DebugAdapter/DAP or `startDebugging` provider exists in the account Node
backend. Debugger launch is explicitly refused rather than run on the controller.
Existing pairing, saved-endpoint reconnection and `portal command` alone do not
activate this mode or confer its authority.
Run `node scripts/test-portal-execution.mjs` at the repository root for isolated
typechecking and the two-host transport qualification; it does not rebuild shared
`dist` or modify installed extensions.
Run `node scripts/test-portal-account-host.mjs` for the concrete production
account-backend/Chat/persisted-authority/selection qualification in isolated output.

Projects > Portal Connections has **Saved endpoints** and temporary live Portals.
Create a named endpoint on each machine, optionally bind an existing PKM Chat,
then explicitly pair them using a private code.
Choose **General Enteray** for an endpoint without a PKM Chat binding, or
**Bind PKM Chat** to select an existing PKM Chat.
Both Hosts must support persistent endpoints; old temporary Portals are not
silently upgraded. The saved row labels
**Local** and **Remote** identities, Chat bindings, connection state and each
direction's independent receiving-control switch.
The connection light is green when connected, amber while connecting, and gray
when disconnected or unpaired. A blue outlined **Standby** light means a saved
pairing is idle without a connection error; it does not assert that the remote
machine is currently reachable.

Saved pairings reconnect after disconnects/restarts; commands and model tasks are
never replayed. Pairing credentials stay in VS Code SecretStorage, configuration
in workspace-local state, not the synchronized Knowledge Root. A local endpoint
is owned by one extension process at a time. Host-side listener forwarding must
remain reachable; there is no automatic NAT traversal or firewall bypass.
When creating a new Portal, an occupied configured Hub port falls back once to
an OS-selected free port without stopping the existing listener. Portal
Connections displays requested and actual ports, the conflict reason, and the
impact on new codes versus saved remote addresses. A failed fallback remains
an explicit error. Saved listener restoration never silently rotates: the
peer still has its saved address, so restore the port/forwarding or explicitly
remove and pair the endpoints again.
**Disconnect** pauses this endpoint in the current window; **Remove** forgets its
pairing and credentials. Restart permits reconnection of saved pairings.

**Local permissions** controls what this machine accepts from that peer. Incoming
control is disabled by default. Explicitly saved permissions survive restart and
can be revoked here; ungranted operations still require local approval. Saved
permission dimensions are unscoped, including file read/write outside workspace
folders, and the confirmation explicitly warns about this breadth. Arbitrary
code execution is not sandboxed. File batches always need their own approval.
Both directions may operate simultaneously without switching roles.

Deleting/trashing a bound Chat leaves the endpoint visible with `deleted`, stops
its active execution and clears its receiving permissions. **Replace Chat**
explicitly binds another existing Chat and requires fresh receiving authorization.
The connected peer sees updated/deleted Chat identity; an offline peer is marked
not synchronized. Old requests never transfer to a replacement Chat.

The Chat `portal` tool can list `connections` and select a saved `connectionId`,
or use the endpoint bound to its Chat by default. Capability routing requires a
unique connected matching endpoint; ambiguity does not execute anything. External
MCP access to a saved endpoint still requires separate local client authorization.
**MCP access...** explicitly enables or revokes durable authorization on this
Host. It defaults off for existing endpoints and survives reconnects and restarts
only after local confirmation. It covers MCP clients on this Host, not one
identifiable Copilot conversation. The saved pairing, local machine, Knowledge
Root and trusted workspace must match; replacing either bound Chat, deleting the
binding or pairing again clears the authorization. It never grants remote
execution permissions or file-transfer approval. Temporary authorization remains
available as **Remember temporarily**, with its existing fixed deadline.

Temporary live Portals show one row per pairing, with **Controlled**
on the left and **Controller** on the right. When both Chats are local, each
side has its own **Open Chat** action. A newly created invitation shows the
existing side and an awaiting-peer placeholder; **Copy magic code** copies the
complete one-time link through the Host clipboard, never into webview state.
Copy is only available while the invitation is unredeemed and unexpired.
Only current-window temporary live connections and unexpired invitations are shown.
Disconnected/ended temporary pairings have no history or recovery entry. External
connection identities do not offer **Open Chat**, because they are not Chats.
Button actions use data-bound listeners, not generated JavaScript.

The Chat sidebar retains its webview context while hidden. Switching away and
back preserves the live conversation DOM and draft instead of requiring page
initialization again. The main PKM editor panel follows the same policy and
silently revalidates its active view on return. Retention uses more memory for
hidden views; actual disposal and window restarts still use persisted state.

Daily-use regression requirements and refresh ownership are tracked in the
[PKM Chat acceptance matrix](../tests/cases/PKM_CHAT_DAILY_TEST_CASES.md).
Run `npm run test:pkm-chat:daily`; the full release browser plan includes it.
The legacy Chatroom code-coverage percentage does not represent PKM Chat.

Completed responses use a small side-profile wizard sleeping at a desk with
animated zZZ and a green light. Failed responses use a smaller sooty face with
a visible upper-right red light. Stopped/cancelled is separate from Failed:
it uses a tea-break wizard with a neutral light and a plain-language notice, not a red error.
Paused Chats use the same awake wizard holding a steaming cup, with a gentle
breathing animation and an amber light. Paused and Stopped keep their distinct
labels and resume/retry behavior; neither is shown as completed or failed.
The notice distinguishes an unfinished tool from already completed tools;
stopping a response cannot undo prior actions. Older generic cancellation
messages are clarified when displayed, without rewriting stored evidence.
Animations stop in hidden views and honor reduced-motion preferences.

Model settings and Activity tool details follow VS Code light, dark and
high-contrast themes, including paired secondary-button foregrounds and native
checkbox color schemes. Expanded commands use normal theme foreground rather
than the tool's success/warning color. High-contrast Harness stages remain opaque
with explicit borders and focus indicators.

When context estimates exceed the budget, the composer explains why Send is
disabled. A first send needing PKM tools initializes and waits for the
configured managed service even when the previously selected Chat was read-only;
startup failure remains explicit and does not fall back to native confirmation.

Chat first awaits this Host's automatic MCP preparation (runtime dependencies
and publication of a complete managed generation). Preparation errors remain
explicit; a change of Knowledge Root, workspace trust, or disposal prevents the
waiting Chat from launching a connection. Bulk generation copies and hash reads
use asynchronous I/O under the cross-window lock, so the Host can process
heartbeats during an upgrade. Preparation and actual discovery timings are
logged separately.

After preparation, MCP discovery has a single 30-second deadline covering connection, all catalog
pages and managed identity verification, in addition to per-request timeouts.
An endless sequence of distinct cursors cannot keep initialization pending.
Discovery timeout invokes no content tools and does not retry writes.

Streamed public reasoning summaries share the text stream's 500 ms persistence
flush rather than saving/publishing full history for every fragment. Hidden
views do not trigger summary-driven full refreshes. Completion, failure and Stop
still persist the final partial text and public summaries immediately; this
does not expose or reconstruct hidden reasoning.

## Inspecting retrieval and actual context

Use **Retrieval and Chat memory** in the composer, or **Memory** on a historical
response, then choose the Activity and its recall attempt or model round. The
inspector reads that response's persisted records; opening it does not rerun
retrieval, inference or a tool.

- Recall shortlists are not sent context. Prepared context and prepared
  transports are not confirmed sends. Accepted transport is not proof that the
  model completed or followed the references.
- Inspect the recorded query, Chat/attempt identity, scope, retrieval methods,
  candidate selection/exclusion state and reason, source revision, hash and
  original range when present. Missing metadata remains explicitly unrecorded;
  candidate metadata is not the full original resource.
- Each model round exposes its model, estimated input/budget, reserved output,
  actual transport counting method, selected/omitted/unresolved reference IDs,
  planner stop reason and expandable plan/transport/budget ledger.
- HTTP plan/transport message hashes are compared in order. Native VS Code
  messages undergo conversion, so their transport hashes are displayed as
  evidence but are not falsely declared equal to raw planner hashes.
- Rounds with only a budget receipt remain inspectable even when retrieval
  evidence is absent. The bounded retrieval timeline can omit earlier rounds;
  unavailable receipts are not reconstructed from the latest response.
- When the retrieval worker explicitly reports online learning enabled, Chat
  uses one bounded, no-tool **pre-answer relevance selector** for up to eight
  retrieved sources, using the configured Chat model. It receives the query and
  source excerpts, not an answer; explicit negatives are removed before context
  planning and dispatch. Unknown sources remain eligible for the existing budget
  and freshness checks. One selection supplies both context filtering and
  model-provenance feedback; there is no separate post-answer evaluator.
  Selection adds model usage and latency, not a proven net cost saving.
  Partial feedback trains only explicitly judged, delivered source IDs; unseen,
  unknown and budget-omitted sources are not automatically negative labels.
  Partial judgments cannot certify Recall or a safe truncation threshold.
  These model labels are not human truth. Turning learning off, or lacking
  an explicit enabled status, skips selection and training. Failed selection
  retains normal budget planning with an explicit failure receipt; feedback
  failure after successful selection preserves that selection and reports the
  learning failure. The inspector records selection, unknown count and auxiliary
  usage. The bounded selector does not claim coverage of sources never retrieved.

Synthetic four-turn loopback HTTP tests check exact request manifests and
immutable records after reopening. Browser tests cover historical selection,
recall/prepared/accepted distinctions, late hash updates and narrow layouts.
These tests do not replace the user's pending typical 3–5-turn case or validate
its answer quality.

## PKM Portal / PKM 传送门 (Chat-scoped)

Portal request receipts describe the original execution and are never replaced by
a later Chat response. Explicit **Retry** of a failed/interrupted Portal response
records a linked manual attempt with its own reply/attempt IDs and status. Its
confirmation also asks to share that attempt's public answer with the original
controller, subject to the same Portal binding and current read authorization.
The read-only `ApiChatView.readPortalTaskAttempts(chatId, requestId, replyId?)`
provider returns the original identity, explicitly selected attempt (original by
default), and separate latest linked attempt/result. It never uses the latest
unrelated Chat response, hidden reasoning, or tool arguments. Transport callers
must authorize the original binding/request before sharing this projection;
querying it never executes or retries work. Cancellation does not establish that
a long-running tool or external side effect has stopped.
Older replies without recorded Portal lineage are not retroactively attributed
by prompt text, timestamps, or their position in Chat history.

PKM Portal is the user-facing name for the peer-to-peer connection between two
agents over the existing Chat transport. It does not imply NAT traversal or a
new transport. Existing protocol fields, command IDs and tool names are unchanged.

This reuses the Chatroom WebSocket client and Hub listener, not SSH or a second
transport service. New Portals use a dedicated `/pkm/portal` peer-only endpoint
with an in-memory, two-endpoint channel. They do **not** create a Chatroom Room,
Room archive/credentials, membership history or Meeting, and never change the
selected Chatroom or enter its Hosted/Joined lists. Room administration does not
manage these channels; stopping the shared listener still disconnects both.
A Portal belongs to one specific Chat, not the active Room,
window or machine. Different Chats can simultaneously control different
IP/hostname endpoints or be controlled independently. Open the current Chat's
**Portal** door button; it shows only a closed door before pairing/disconnected
and an open door while connected. The connection alone never changes the Chat's
wizard or local activity status. Only a live incoming Portal task or direct command
changes the header to the Portal + controlled-execution scene; awaiting approval
is labelled separately, and completion, failure, cancellation or revocation restores
normal Chat status. Historical remote messages/command receipts do not keep that scene
active. This applies to Chat List roles too, including duplex endpoints whose saved
pairing role differs from the current request direction. Chat List has no global Portal button.
**PKM: Portal** asks which Chat owns the connection.
Agent Sessions passes its native Chat identity. Portal setup and approvals open
the owning Chat to display local interaction cards; they do not interrupt its
current model turn or replace history.

**Portal link (recommended).** No Room needs to exist beforehand.

The top-right Chat Portal button shows only an open or closed portal, without
a wizard or role-specific decoration. Clicking it opens the Portal controls to
prepare a connection change; it does not immediately disconnect or switch roles.
Connection-role wizards remain in connection details; the header reflects current
execution, independently of the connection button.

1. Choose **Controller** or **Controlled**. No Portal name, create/accept selector
   or endpoint entry is required. **Controller** always generates the code:
   PKM starts the Hub,
   opens a peer channel and copies a one-time `pkmportal:v1:` link
   (transport address/credentials, role and pairing code; ten-minute expiry).
   In a Remote window the Hub port is forwarded with
   VS Code port forwarding, so the link uses `localhost` on the computer that
   shows the initiator's window; the receiving window must run on that computer.
   The endpoint is resolved automatically; there is no address configuration
   dialog. A link cannot repair a broken forwarding tunnel or create network
   reachability, certificates or NAT traversal.
2. In the other Chat choose **Controlled**, paste the Controller's code into the
   private password input and explicitly **Allow control**. There is no second
   direction selector. Codes created with the old reversed (controlled-initiator)
   flow are rejected by setup; generate a fresh Controller code. One transport cannot be
   attached to another local Chat. Pasting alone grants nothing; a link redeemed
   in the wrong direction is rejected.
   After local consent, an eight-second WebSocket preflight checks endpoint
   reachability without sending the private code or joining a channel.
   A successful preflight is not pairing approval. Pairing refusals are returned
   to the matching pending request immediately instead of waiting for a generic
   timeout; unrelated or stale rejection messages cannot cancel a new attempt.
3. Control direction is fixed. **Switch control direction…** first asks the
   requester to confirm, then the peer must explicitly **Allow switch**; roles
   flip only after both consents, never while a remote task is active, and
   tasks cannot be sent while a switch is pending. Declined or expired requests
   leave roles unchanged; an ambiguously late acceptance revokes the connection
   rather than leaving contradictory roles.

**Copy a forgotten invitation.** Projects → Portal Connections includes an
**Awaiting peer** section with **Copy magic link** for unredeemed, unexpired
invitations owned by this window. The Host copies directly to the clipboard.
Links entered during setup stay only in the local card's transient input/draft
and Host decision result, never in saved webview state, Chat history, model
requests or MCP arguments. Copying an existing invitation never publishes its
secret in a webview snapshot.
Redeemed, revoked or expired links cannot be reused. Invitations remain
memory-only and disappear on Host restart. Established pairings reconnect only
within the two-minute transport-loss grace period while the same Hosts remain
running. Temporary Portal Host restart requires a fresh invitation and consent,
not re-attachment. Saved endpoints use the separate explicit persistent pairing
mode described above.

After pairing:

1. Continue asking the controller Chat to work on the remote machine. Enable
   the **PKM Portal** builtin capability: it exposes `portal` with
   `open/status/send/command/route/get/attempts/cancel/disconnect/switch/permissions/files`. `send` uses a stable request
   UUID and returns delivery only; `get` reads that exact remote request's answer
   back into this conversation. Manual **Send task** remains available.
   The target approves the exact instruction separately from pairing. Execution
   uses the existing bound Chat's model/history, not a newly created Chat per
   instruction. A busy target rejects instead of interrupting or queueing.
   Existing local Allow All
   does not authorize remote calls; reusable approvals must use explicit Portal
   leases. Initial remote
   execution cannot delegate to other Chats/workers or start another peer session.
2. **Status** shows endpoint, peer participant, advertised machine/Chat identity,
   role and original request IDs. `get` returns the bounded answer.
   **Cancel task** addresses
   the original request, and **Disconnect** revokes pairing and requests
   cancellation. Cancellation cannot undo effects or implicitly terminate
   previously approved durable background commands.

**Direct command, without a remote model.** Native Portal controls offer
**Run command (no model)** when the peer advertises `commands-v1`.
`command` accepts a stable request UUID and a structured command:
`{program, arguments, cwd?, timeoutSeconds?}`. Arguments are a string array,
not an implicitly evaluated shell command. Choose a shell program explicitly
when shell syntax is needed. The working directory must be absolute on the
executing Host; timeout defaults to 60 seconds (allowed range 1–86,400).
Both Hosts must be upgraded and paired again to advertise/negotiate the new
command capability; an old pairing is not evidence of support.

`route` additionally takes explicit requirements:
`{platform: 'win32'|'linux'|'darwin', programs?: ['cmd'|'powershell'|'bash'|...]}`.
It selects only a **unique connected matching Host** with the required advertised
platform/program capabilities. No match or multiple matches fails without
executing, silently choosing another machine, or falling back to model inference.
An advertised program does not prove that its account, credential, service or
network access is configured. Credentials are neither copied nor assumed.
The executing side must grant `code-execute`, approve **Run once**, or choose
**Always allow until disconnected** in the command prompt for the actual command.
**Always** grants `code-execute` to that pairing only until disconnect, not
restart-persistent permission; revoke it from Portal permissions.

Every direct command leaves a visible trace in the Portal's bound Chat on
**both** Hosts: a timeline card with direction (→ sent / ← received), peer,
the exact program and arguments, status (awaiting approval, running, exit code,
declined, cancelled, unknown) and always-visible stdout/stderr tails (2,000
characters each). Output shares one scrollable terminal per card, fixed at 20%
of the webview height; new results scroll to the latest output instead of
expanding the card. The latest 50 commands are kept per Chat. These cards are
display-only records: they are never queued, never sent to a model and never
re-run.

File batches also appear as display-only cards in each bound PKM Chat, starting
before the incoming destination picker opens. Cards show the file names, pending
approval, byte progress, verified completion, cancellation or failure, and local
saved paths when available. The latest 50 batches are kept; progress is saved at
most once per second, with immediate state transitions. Receipt verification is
not installation. External MCP Portals have no bound local PKM Chat: their
controller uses tool receipts and Portal status instead; no Chat is auto-created.

Direct commands make **zero remote model calls**. The initiating agent may
still consume tokens while deciding which route/command to request; this is not
a claim of zero total agent tokens. Use `get` and `cancel` with the original
request ID to inspect/cancel that execution, never submit a new request merely
to discover its outcome. Cancellation does not undo prior side effects and an
unconfirmed process stop must not be represented as successful termination.

**Manual response retries.** `get` preserves the immutable original request
receipt, even if a human later retries its failed Chat response successfully.
Use `attempts` to explicitly request linked manual-attempt information. Sharing
requires controlled-user consent; Retry confirmation also discloses sharing of
that attempt's public answer/status. The response exposes separate retry
lineage and original/latest reply/attempt IDs and statuses, not a replacement
receipt or an unrelated latest Chat response. A query never replays work.

Fixture coverage is not installed-host acceptance: real Windows acceptance of
direct commands, capability routing, cancellation and retry-result inspection
is still pending.

**Copilot and other MCP clients.** Discover a Host with
`api_chat_capabilities`, then call `portal_control` with `operation="open"`
and no context ID. Local UI asks only for the role and handles link copying/
pasting; credentials are never returned to the model or written into the
MCP request queue. Poll the returned local request with `api_chat_request_get`
to get its `contextId`. Keep it in this conversation. Subsequent operations
use that context and the original remote `request_id`; local control receipts
and remote task receipts are different identities.

**Automatic review (PKM controller Chats only).** Receipt/observation changes to
awaiting approval, waiting input, restricted visibility, completed, failed,
cancelled, denied or unknown enqueue a PKM system event:
`Please check controlled chat status.` It contains the original context/request
identity, not copied remote instructions or approval authority. Running changes
and repeated heartbeat/receipt delivery do not repeatedly trigger a waiting
episode. Completion is triggered after its final receipt has been stored, so
the controller can query that same request rather than guess from an early
snapshot. Late snapshots cannot reopen a terminal task.

The normal controller runner consumes the persisted event when idle (model
charges may apply); it never interrupts a busy run, steals focus, or approves
anything for the controlled user. Pending events for the same request coalesce
to the newest state. A paused/stopped controller retains the notification for
explicit resumption. The event is labelled **PKM · Portal status event**, not
**You**, and is not a human Task requirement. Expired execution context,
disconnect or role/pair changes prevent a queued review from running; the
queue reports the reason instead of replaying a remote task.

External Copilot/MCP contexts do **not** auto-wake a PKM Chat or
inject messages into Copilot. Use an explicit status/get request when the user
asks, or keep the external agent's own approved blocking watcher/program
waiting for results (as with Chatroom standby). A pushed transport receipt
alone is not a mechanism for starting a new Copilot turn.

MCP does **not** authenticate individual Copilot conversation IDs. External
operations require local consent showing the named context, or an explicit
unexpired grant to remember access to the current connection. That grant trusts
the local MCP client holding the handle, not a cryptographically authenticated
Copilot conversation; a caller-supplied name is not authorization. External handles
cannot access temporary PKM Chat-owned contexts. Saved endpoints can be selected
explicitly, with their own local external-access approval. Remote execution for an external context
requires local selection of an existing, non-Trash PKM Chat for each task;
cancelling selection executes nothing. No Chat is created automatically. It
cannot inject a task into an existing Copilot UI conversation. The controller's Copilot conversation remains
the planning/reporting surface. Disconnect, transport loss, Host restart or
Knowledge Root/trust change ends the pairing; a fresh invitation and consent
are required. There is no re-attach or restart-recovery operation.

External `open` allocates a Portal-only identity, not a Chat, Task or Chat group.
Its role selection, code entry and local authorization use VS Code native
dialogs/Quick Input and do not focus PKM Chat. Reuse the returned `contextId`;
another `open` without it creates another connection context, not another Chat.
If this endpoint acts as controlled, the selected existing Chat keeps its own
history and receives only that approved task. Its Portal permission routing is
scoped to the active execution and released afterward. A Chat already owning
another Portal cannot be selected. Wire progress remains bound to the paired
connection identity; successful execution results identify the actual Chat.
Previously auto-created `Portal:` Chats are not automatically deleted or hidden.
Opening a Portal on a normal existing Chat does not regroup that Chat.

The Chat List does not display the selected Chat's Portal details; those remain
inside that Chat. Returning to the list or receiving a background Portal update
must not reserve space below the list for that connection.

Dedicated `pkm.peer/v1` frames are directed to one authenticated Portal endpoint.
The Hub replaces supplied sender identities and does not store peer frames in
chat history; ordinary messages and catch-up history never trigger remote work.
The controlled Host claims task IDs synchronously in bounded memory before
approval. Duplicate IDs do not execute again; altered content is rejected even
while approval is pending. Fingerprints are not evicted to permit replay; after
1,000 incoming task records the user must pair again. No task claims/results are
written to `.pkm/state/peer-tasks`, and no restart recovery or replay is supported.
This is not a distributed exactly-once transaction for external side effects.

**Temporary lifecycle (3.2.111+).** Pairing, credentials, permissions, pending
approvals, observations, transfer receipts and task deduplication live only in
the current Host. Disconnect/revoke/transport loss clears them, closes the
dedicated channel and cancels local execution. It does not roll back external
effects; inspect the original Chat before deciding on new work. Controller and
controlled Chat histories remain the durable record. Copilot history contains
only requests/results actually received, not unread remote progress.

The MCP file-based transport uses a private, per-Host OS-temporary IPC directory
instead of persistent Portal request/receipt files under Knowledge Root. These
transport mailboxes are removed on orderly Host disposal and cannot be polled
or used to recover a pairing after that Host is offline. A crash may leave OS
temporary files; they are not rediscovered or replayed as Portal state.

On activation and before Portal use, targeted migration deletes indexed legacy
Portal secrets, old connection/window state, old task journals and recognized
Portal-only records from shared MCP mailboxes. Chat/Room histories, normal Chat
tool receipts, transferred files and historical automatically-created Chats are
preserved. Cleanup errors are reported and block Portal operations until retried;
unexpected task-journal files and symlink escapes are not deleted.

Legacy Room-backed links remain compatible. Their existing
Rooms are not automatically deleted or renamed; all newly created Portals use the
dedicated peer endpoint. Version-1 links retain their historical Room-named fields
for compatibility, not as a request to create a Room.

Cross-machine endpoints require **WSS/TLS**; plain WS is accepted only on loopback
for local tests. The existing Hub does not itself supply TLS, NAT traversal, or a
public relay. Use an already reachable secure Chat endpoint; Magic Codes do not
create reachability. The shared Hub terminates the transport and is trusted with
peer frames: this is not end-to-end encryption against the Hub.

Current limits: two endpoints per channel, one peer binding and one active incoming
task per local Portal connection, 100 outgoing requests per pairing, 16,000-character instructions,
48 KiB frames and a 12,000-character answer preview (oversized encoded receipts
are additionally bounded to fit the frame).
Pairing and live controls are session-local and must be re-established after
Host restart; no claims or pairing credentials are restored. Real Linux/Windows installed-host
acceptance remains separate from local automated tests. Machine/Chat labels are peer-advertised metadata; transport
participant identity and the approved pairing determine routing.

**Timed permissions.** Portal tasks never inherit the controlled Chat's local
remembered approvals or permanent Allow All. Choose Run once, or open Permissions
to select Chat/progress reads, file reads/writes, program execution, PKM reads/
writes, Git reads/writes and environment management. The matrix shows effective
grants and expiry. Recognized builtin tools reuse only their mapped dimension;
unrecognized/native tools still ask unless timed Allow All was explicitly granted.
A dimension is not a promise that every third-party tool supports fine-grained
authorization. Existing tool workspace boundaries still apply. When files-read or
files-write is granted, the matrix can limit it to chosen folders (not drive/filesystem
roots; compared case-insensitively on Windows). Accesses outside them, or whose path
cannot be resolved, still ask. Bounded tool output (at most 1,500 characters per tool
and 12,000 in total) is mirrored to the controller only under a reusable, unscoped
`progress-read` lease plus an unscoped lease for that tool's own dimension; otherwise
the controller sees the tool status with output marked as withheld.

The Permissions card combines dimensions, workspace/chosen-folder scope and
duration in one submission, with an explicit acknowledgement for durations over
15 minutes or until disconnected. Pair approval, task approval, direction
switches, external-client access, per-attempt Profile disclosure and file-batch
permits use local cards for PKM Chat-owned Portals. External Copilot/MCP-owned
Portals use native VS Code dialogs instead, including setup and external-access
consent. Private link inputs are masked, and neither surface sends answers to
the model. The same context/trust/binding checks apply to both surfaces.
These cards work while a tool is awaiting permission and do not send their
answers to the model or authorize ordinary model-owned decisions. Native
file/folder pickers and confirmations owned by VS Code/OS remain native.
Cancelling, expiry, Chat disposal or a changed trust/Root/pairing context prevents
late approval. Form validation errors keep the card available for correction.

The default is a fixed 15-minute deadline, never sliding renewal. Longer or custom
durations and Until disconnected are allowed after warning. Until disconnected is
not persisted permanent access: disconnect, Host restart, role/identity, Root or
trust change revoke reuse; reconnect does not restore it. Expiry blocks new
operations and cancels the active Portal run. This does not roll back effects or
prove a previously submitted external/cloud job stopped. Revoke is available
from the same Permissions menu. Program execution and Allow All are **not an OS/
network sandbox** and cannot guarantee that arbitrary code cannot copy data by a
different channel. Do not grant them to an untrusted controller.

**Visible state and attribution.** The default connection strip is one line:
**Portal Connected - Permission all/scoped/Ask** (or a pairing/reconnecting
state). Hover or keyboard focus reveals Controller/Controlled, peer labels,
permission details and remote progress. Protocol UUIDs, request identities and
raw transfer hashes are not displayed. Disconnect immediately hides the strip,
including historical remote progress; retained receipts still prevent replay.
Permission mode and expiry use the same label during rendering and clock ticks;
an until-disconnected grant does not alternate with an incomplete countdown label.
Unchanged Portal state keeps its existing details DOM, and actual progress changes
preserve the permission matrix and remote-observation expansion state.
Public task snapshots include stage, partial answer, tool names/status, waiting
approval/question titles, errors and terminal state. UI and `status`/`get` use
the same per-original-request snapshots. Hidden/background webviews do not stop
collection. Snapshots are bounded (latest per task, up to 100 tasks), ordered and
deduplicated, with a five-second heartbeat; this is not a replayable event log or
screen sharing. Freshness uses local receipt time, not an assumed synchronized
remote clock. Restricted and stale observations are explicitly labelled. Hidden
reasoning, raw tool stdout, unrelated history, desktop state and system dialogs
are not mirrored. When the user is focused on the actual target Chat, permission/
input prompts remain inline rather than adding another VS Code notification.
Remote instructions persist their controller hostname, endpoint and Chat identity.
The Chat header no longer has Pause, New Chat or connection Settings buttons;
Chat List creation, model selection/configuration and immediate Stop remain.

**Files require separate permission.** `portal` operation `files` accepts
absolute local `paths`, or opens a local multi-file picker. MCP `portal_control`
uses `file_paths`. The controlled user explicitly approves **every** immutable
batch, in either direction, even with Allow All/Until disconnected. Receiver
selects a destination and reviews names, sizes and SHA-256 hashes. No content is
sent before required controlled-side approval. Both Hosts must advertise
`files-v1`; older Hosts fail explicitly and cannot receive their own upgrade
through this new protocol. Transfer is flat files only: no unpacking, execution,
installation or Reload.

Defaults are 64 files, 100 MiB per file/batch and a 10-minute idle timeout.
Source/destination identity is rechecked after approval, writes use private
temporary files, size/hash verification and exclusive non-overwriting commit.
Cancellation, timeout and disconnect clean up owned temporary files. This is
not resumable transport or protection against every local filesystem attacker.
`status.transfers` retains the latest 32 local batches. `files` metadata is the
expected manifest, **not** proof of delivery. Only completed `verifiedFiles` is
verification evidence: on the sender it means the receiver acknowledged the
same manifest after verification, not an independent inspection of remote disk.
An offered batch is not a completed delivery, and delivery is never installation.

Validation: `npm run test:peer-collaboration` covers actual loopback Hub/Clients,
pairing/denial/revocation, durable duplicate suppression, shared-store races,
interrupted claims, cancellation, and local HTTP-controller tool approvals.
Loopback tests do not constitute Windows, TLS deployment or real-model acceptance.

If Memory context preparation fails, the main response can still complete using
the recent dialogue. Post-response organization is then explicitly **skipped**
with the original preparation error, not submitted to `turn_commit` for an
unfinished turn. The saved response is retained; memory organization is not
misreported as successful. This guard does not explain or hide the original
transport/provider/storage failure during preparation.

Agent Sessions uses the same user groups as Chat List: user group → Chat →
Task Session. Spawned worker Chats are nested under their parent Chat; existing
Chats receiving a delegation retain their own user group. Empty/no-Task Chats
also appear inside their user group rather than as loose top-level entries.
This is a display projection; Task and host-group identities are unchanged.
Select a PKM Chat's name to inspect its recorded execution in the right-hand
Harness dashboard, including ordinary or Portal-controlled Chats with no managed
Task. This uses the same read-only, current-root and non-Trash access checks as
Visualization; it neither starts a model nor creates a Task or Recipe binding.
The tree's counts still refer to managed Tasks. Folder arrows expand groups
independently, and selecting a Task restores its existing Task dashboard.

Completed/read Chats use a sleeping wizard with zzz and a green
status light. Unread results use the same frozen stirring pose as Stopped, but
with a green upper-right light: the potion is ready to collect. Completion/unread
metadata and accessible labels remain unchanged. Failed Chats first stir, then
the cauldron explodes; afterward the stirrer stays in the cauldron, the wizard's
face is sooty, and only its white eyes blink. Manager/
worker roles remain available in status labels and metadata. Clothing identifies
the role in every pose: ordinary Chats are purple, Managers red, and Workers
green. Clothing colors do not change status-light meanings or recolor skin,
soot, potions or Portal rings. Controller/Controlled is an independent Portal
direction, not a clothing role: a Manager remains red and a Worker green while
either controlling or being controlled. Reduced motion
disables blinking and hidden/background animation is paused. Paused and Stopped
Chats show the wizard holding the stirrer in the cauldron without stirring;
only the eyes blink. Paused has a yellow upper-right circle and Stopped a red
upper-right circle. Blinking honors reduced
motion and background suspension. The paused wizard remains visible in the
Chat header when a Portal is bound; the Portal button still shows its connection.

Tool-enabled explicit Tasks receive knowledge-stewardship guidance: search and
read existing assets before proposing new ones, distinguish evidence from
reusable procedures and executable/orchestrated contracts, and propose useful
corrections with source/validation provenance. This is not an automatic promotion
ladder or a requirement to persist every exchange. Casual/tool-free Chats do not
receive this extra guidance. No background model call or bulk knowledge mutation
is introduced; durable changes still need appropriate tools and authorization.

Assistant replies and delegated worker result cards share sanitized Markdown,
KaTeX math (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`) and Mermaid rendering.
Math and diagram libraries load locally only when needed. Raw HTML is displayed
as text; unsafe links and interactive Mermaid bindings are disabled. Invalid
math or diagrams show explicit rendering errors.

Sending clears and persists the composer first, then immediately shows a local
user bubble before dispatching the request.
It remains marked as sending/awaiting sync until its exact submission identity
appears in saved messages or the input queue. A pre-acceptance rejection restores
the submitted text, preserving any newer draft after it, and displays an error;
local bubbles are not written to conversation history. Delayed acceptance or
state updates never clear a new draft, even when it equals the submitted text.

Queued text messages support Edit, Save and Cancel. The host acknowledges a
persisted per-message editor token before Save/Cancel become available; the draft
is retained in webview state across refreshes. Any active editor holds both
automatic queue dispatch and in-flight steering consumption, even after the
current response completes. Another window cannot silently replace that editor
or consume its message. Finish or cancel the editor to release the hold; there
is no timer that submits an unfinished draft.

On release, an idle Chat sends all queued messages with the same execution
context in their original order as distinct user messages in one request,
retaining every submission identity. Inputs arriving during preparation remain
queued for the next request. Mixed execution contexts and Portal review events
are not combined across authority boundaries: an explicit error preserves the
queue for review. A batch that exceeds the model context budget is not truncated
or split silently; it fails before dispatch and remains queued. During an active
response, task inputs prevent steering from overtaking their queue order.

Explicit English/Chinese execution delegations with enabled execution tools
(for example, “Please fix this endpoint”, “请帮我排查这个问题”, or
“帮我 investigate 这个问题”) activate
a persisted work objective, without creating or completing a managed Task.
Ordinary explanations and tool-free Chats do not activate it. Recognition uses
bounded phrase matching, not a general intent classifier; arbitrary paraphrases
are not guaranteed to start autonomous work.

The work record separates the stable original objective from the current
attempt and retains acceptance criteria across follow-ups with History enabled.
`session_info.workGoal` supplies the original objective, ordered source input
IDs and acceptance state when the complete diagnostic response fits within
12,000 JavaScript characters. Larger responses explicitly return a bounded
summary and `details` descriptors rather than failing the 16,000-character tool
limit. Read `detail:"workGoal"` (or another advertised section) for a preview,
or use `detailStart`/`detailEnd` half-open UTF-16 ranges up to 4,000 characters
with the descriptor's `detailHash`. Reassemble the returned `content` before
interpreting JSON. A changed hash rejects the read; refresh the descriptor
instead of combining different revisions. Omitted details remain stored and
are not acceptance evidence. `checkpointAfter` requires an existing
`taskCheckpoint`; it is not general goal pagination.
The model uses `report_work` to record `continue`,
`resolved`, `blocked` or `needs_input`. Reports must account for every ordered
source input and cannot remove previously recorded criteria, including the
original-objective criterion.
The Host may capture the attempt's complete ordered input identities before
dispatch and pass that snapshot to the report validator. With this binding,
the model can omit `sourceInputIds`; the report receipt records the exact bound
list. Explicitly supplied identities must still match, and any newer user input
invalidates the captured snapshot, even if the report supplies refreshed IDs.
Omission without a Host snapshot is rejected. This does not relax acceptance
criteria or current-attempt execution-evidence checks.
The binding advances only after a prepared full-context transport is sent.
An SDK-managed continuation does not prove that newly prepared Host inputs
reached the model, so it cannot expand the binding; changed requirements need
a fresh full-context request before reporting.
The tool schema and work context explicitly require copying the existing
criteria verbatim. A rejected replacement report names the missing criteria
and leaves the work state unchanged so the agent can submit a corrected list;
it never auto-adds a verified root criterion or bypasses evidence validation.
Each criterion permits at most 32 `evidenceCallIds`. An oversized list is rejected
with its zero-based `acceptance[index].evidenceCallIds` field, actual count and
maximum 32, not a criterion-count error. No work state is changed; evidence is
never truncated or selected automatically. All other validation rules remain unchanged.
An invalid evidence report lists at most eight eligible current-reply call
identities and tool names, with an explicit omitted count or empty list. No
arguments, result bodies or earlier replies are included. These are candidates,
not semantic acceptance: duplicates, missing/foreign IDs and stale Worker
versions still fail without changing the work state. `session_info`,
`report_work`, `finish_debug` and `record_harness` IDs are not acceptance
evidence; the agent must correct a rejected report before claiming it was
recorded.
For active work goals, HTTP/native tool batches and the SDK post-tool hook can
provide a separate Host-authored evidence-identity hint after completed tools.
The bounded hint contains current goal/attempt and call identities only, never
arguments, result bodies or earlier replies. Original tool output and stored
evidence remain unchanged. The hint is included in context admission and does
not add a separate inference request. Reuse its exact call ID and the existing
work objective's criteria/source-input IDs; call `session_info` when those
requirements are absent or have changed, not merely to recopy a visible ID.
Oversized identities are explicitly omitted, never truncated into a different
ID. This is not automatic verification or a new reporting/permission API:
all original acceptance, context and Worker-version checks still apply.
Continuing requires a concrete next action; resolution requires every criterion verified against successful, non-report
tool calls from the current attempt. A successful diagnostic alone does not
automatically settle the objective. These are evidence-linked **agent claims**,
not independent semantic certification.

Both HTTP and VS Code transports review attempted text-only completion while
the objective is active and continue within the same request. Two successive
endings without new execution evidence fail explicitly; changing only call IDs
or repeating reports does not reset that check. Actual new evidence can permit
further continuation, subject to existing tool-loop, permission, queue, context,
time and output-budget guards. Further tool execution after an outcome reopens
acceptance. This is not an idle scheduler that starts new model requests.
The legacy `finish_debug` gate remains for debug attempts without an active
work-objective contract; it is not a second completion authority.

A non-explanatory answer to a blocked/needs-input goal reactivates the same
original objective and invalidates old verification. Explicit Stop/Pause
disarms it; cancellation, authentication/transport failure and recovered host
interruption preserve the unfinished objective without restarting it. Paused
or interrupted work requires an explicit Continue/Resume or execution
delegation. Explicit requests such as “你做完啊” and “全部做完” also
resume an existing unfinished objective; questions such as “做完了吗” do not.
The model must reconcile recorded and uncertain effects before
repeating operations. An explicit Continue/Resume after a Host reload can preserve
the objective when its recorded old and new execution contexts both validate
and their account, Root, workspace, trust and permission mode are unchanged.
This only rebinds the Host and clears acceptance evidence; callbacks and delegated
messages cannot perform that rebind. Other changed execution contexts are rejected,
not silently retargeted; History off does not resume a hidden earlier objective. None of
this grants permissions or authorizes service restarts or side-effect replay.
Live-model autonomy acceptance remains separate from controller regressions.

`diagnostic_logs` is a separate read-only diagnostic capability, not a relaxation
of general hidden-file restrictions. Discovery covers only host-local standard
VS Code/VS Code Server log roots, skips symlinks, and exposes allowlisted log
names. Reads reject traversal and symlink paths, inspect at most 256 KiB per
byte window, return at most 40 diagnostic lines/12,000 characters, and redact
common authentication secrets, email addresses, home identities, URL paths and
request payload fields. An optional literal `query` filters diagnostic lines;
`beforeByte` pages earlier windows. Omitted lines and local-only visibility are
explicit. Redaction is defense in depth, not a guarantee that arbitrary log text
is safe for publication; review evidence before sharing. Permission follows the
Chat's outside-workspace read policy, and remote Portal instructions retain
their independent tool/resource gate. Credentials, settings and arbitrary
hidden files remain excluded.

`session_info.currentAttemptCalls` exposes bounded current-response call
identities and statuses so the model can cite actual evidence in `report_work`
or legacy `finish_debug`
without guessing opaque tool-call IDs or replaying operations. Invalid evidence
references return the current eligible identities explicitly.

The Activity list owns its per-operation disclosures: tool arguments/results,
model-round receipts and Advertised tools expand in place and default to
collapsed. The running attempt's Activity list initially opens so execution
is visible; explicitly collapsing or expanding it survives refresh and completion.
Builtin read/search/find/edit/save/list/program rows describe their recorded
request targets, including requested line ranges and query scope, without
requiring the arguments to be expanded. Native tool dispatch shows the selected
tool name; unknown third-party schemas are not guessed. Harness tool graphs use
the same descriptions. Full recorded names and arguments remain inspectable.
File operations also show compact filename chips (full paths on hover), including
recognized native read/write/edit/patch tools forwarded through `invoke_vscode_tool`.
Multi-file patches show each recorded target; unknown third-party schemas keep
their original tool label and arguments. Exact `+added/-removed` counts appear only
for successful builtin edits with an attributed result, not from proposed patch text.
Program/terminal operations show a truncated command preview and an expandable,
wrapping command block with the recorded working directory. Native program argv
is explicitly display-only, not a shell command or a rerun action. These details
are derived from retained tool records, so live and historical Activity rows agree.
Original tool call IDs and model round IDs correlate new records;
old records without these IDs remain readable without guessing a match by
tool name. Reported model-round `in / out` usage appears before elapsed time.
Each event is labelled **LLM**, **CMD** or **INFO**, in its original chronological
order. Recorded Copilot SDK session executions appear under a collapsible **Model
Call** parent: **Start Session**, **Select Model**, **Inference**, and recorded
SDK routing/tool steps. A session may contain multiple inference rounds; token
usage and Credits remain on those rounds, never duplicated on the parent.
The generic connection announcement immediately preceding SDK setup is represented
by Start Session rather than incorrectly occupying the inference row's position.
Local retrieval/preparation and advertised tool context remain outside the group.
Records without an SDK session-start event keep their existing flat presentation;
the UI does not invent session membership. Running calls start expanded and fold
when finished, while manual collapse and historical reopening survive refreshes.
The Activity type filter applies to children and hides parents with no matching
children without reordering events;
its selection survives live refreshes. LLM includes inference only. VS Code model
API token counting is local INFO bookkeeping retained in diagnostic receipts,
not a standalone Activity row or an additional LLM call (including older records
previously labelled LLM). Counting does not establish a token charge. Inference usage remains unknown unless
the provider reports it. CMD identifies tool/command dispatch, not an independent
model charge; tool output can consume input tokens in a later request, and third-party
tools may call models internally. INFO identifies local preparation, retrieval and
display, not inference; displayed data can still enter later model input.
CMD/INFO do not show a token-usage placeholder. Explicit completion timestamps
prevent a completed Memory step from absorbing subsequent knowledge retrieval.

Connected VS Code model objects are reused within the view rather than rediscovered
for each turn, including Memory preparation. Concurrent discovery is shared;
cancelling one caller does not cancel another. Model-list changes and explicit
model refresh invalidate the cache. An explicit `NoPermissions` or `NotFound`
failure triggers one access revalidation, never an automatic request replay.
Other failures do not trigger access checks. Input budgets and token counts are
still checked for every changed request; caching model access does not bypass them.

The current owned Task Session's todos are
shown as a flat grey list; when no Session todos exist, explicit agent-reported
planning possibilities are shown instead. Neither is a guarantee of future
execution. Old activity records retain their own recorded plans.

Reported reasoning tokens, when available, remain a subset of the round's
output tokens in accounting, not an extra amount to add again. The compact LLM
Activity usage line omits the separate reasoning count and rounds Credits to
two significant digits (for example, `0.0259776` becomes `0.026`); its tooltip
retains the exact Credit amount. Raw usage and reply totals are unchanged.
Activity uses `123 in (100 cached) / 45 out` for positive reported cache counts.
Zero cache counts omit the parentheses; unavailable cache accounting is explained
in the tooltip, not the compact line. Cached tokens remain part of total input.
Completed Activity rows omit the redundant `complete` suffix. Their status light
retains completion in its tooltip and accessible label; other status text remains.
Model rows use `<model> working...` while running and just the recorded model name
after completion; round/stage details remain in the title tooltip. Provider-reported
readable thinking expands automatically while its model activity runs and folds
when that activity ends, independently of the overall Chat. Manual collapse is
preserved during streaming; finished details can still be reopened. Hidden reasoning
is never synthesized or exposed.
Row time is the recorded
dispatch/result interval including waits, not CPU time or proof of remote-job
completion. Missing accounting remains unknown.

Direct HTTP providers can supply explicit public `reasoning_summary` deltas;
these are bounded, persisted and displayed inside the corresponding model
activity and Harness output graph. Hidden `reasoning_content` and opaque native
`thinking` metadata are not exposed or interpreted as a public summary. When
no public summary is reported, the UI says so; it does not generate one using
an extra model call.

User and Agent Profiles are explicit preference cards, separate from model
connection profiles, Skills, Notes and retrieved Memory. Open **Profiles** to
inspect or edit them without a model call. Storage remains Host-private by
default. **Profile storage / GitHub Sync** offers an explicit preview before
adopting root-scoped cards at `profiles/user/<id>.json` and
`profiles/agent/<id>.json`. GitHub transfer requires another approval for each
target's repository, branch and Private Profile selection. Nothing is selected
or uploaded by default; long-term Memory and Chat history are not included.
These JSON cards are plaintext, and deletion cannot erase Git history.
See [Profiles and Chat priorities](design/pkm-profiles-and-chat-priorities.md)
for storage ownership, migration, conflicts and revocation.

Agent Sessions' shared native renderer starts with a full-width diagnostic log
(latest recorded errors/warnings/status), a runtime-parameter table, and
simultaneous Harness, Recipe/Action, Memory and Retrieval diagram cards in two
columns. Narrow containers stack cards. Model/limits/usage use recorded receipts;
unknown quantities stay unknown. The shared Memory preparation card groups
recorded blocks by kind; it is not the stored-memory pyramid.
Full graph navigation, nested evidence, read-only receipts and lifecycle controls
remain below the cards. Automation orders Action Library third, immediately
before Recipe Library.

The dashboard's **Attempt records** selector can inspect earlier replies instead
of only the latest attempt. Parameters, Memory and retrieval diagrams follow
that selection; Recipe/Action bindings remain Session-wide. Missing receipts
stay explicitly unavailable and do not imply an empty memory store. Actual
Harness, retrieval and Memory-accounting records have graph previews when
present; absent Recipe/Action bindings do not generate synthetic runs.

The lifecycle's Run node is a rounded rectangle with room for the live activity
name. Finished activities are not retained in the node. Terminal attempts show
**Last recorded** rather than **current**; failures include their recorded error.
Run counters describe the latest attempt's recorded events, not test coverage.
An absent field says **not recorded**, whereas an explicitly empty event array
may show zero. Provider token usage is separate from public output-segment
records and does not imply a recorded output-segment count.

Native VS Code notifications announce permission requests, questions/decisions
waiting for input, completed replies, explicitly completed Tasks, and failures.
Each notification belongs to its originating Chat, even after switching Chats.
Identical operation errors in the same Chat, attempt and action notify once;
every occurrence still reaches inline diagnostics and logging. New errors or
new attempts remain separately observable.
Completion of a reply does not mean the managed Task is complete. Cancelling a
request is not reported as a failure. Background memory-organization failures
are reported separately and do not change a successfully saved reply to failed.
`personalKnowledge.chatMemoryThinkingBudget` (900 / 1500 / 2048 / unlimited)
sets how much hidden model thinking each background memory step may use,
separately from its limited visible output.

Permission notifications offer only **Open Chat** (localized with the UI);
authorization is always decided in the originating Chat's inline card.
The card offers **Allow once**, **Approve & remember**, **Allow All** and refusal
where appropriate. Allow once does not remember a grant; Allow All belongs to
this Chat, not the account or other Chats. Batch/quota safeguards still require
explicit review. Dismissing a notification or
choosing Open Chat leaves its decision pending. Cancelled, replaced or disposed
requests cannot be authorized through an old notification.

For independent work, the manager is instructed to put all ready sibling tasks
in one `spawn_workers.tasks` batch before sleeping. This is model guidance, not
a guarantee that every model follows it; dependent tasks should still wait.
Displaying a worker's saved original answer is local UI work and uses no model
tokens. Event-driven manager wakeups, summaries and decisions do call the model
and incur input/output tokens, including worker results admitted as context.

Run **Personal Knowledge Manager: Open API Chat** from the command palette.
The Webview opens in the secondary (right) sidebar on VS Code versions supporting
`viewsContainers.secondarySidebar`; the current development host is 1.140.
The extension's general minimum version has not changed. Older hosts without
this contribution location cannot use this view.

## Asset stewardship and organization

The current Task guidance is a prompt-level policy, not an autonomous learning or
deduplication service. It does not prove that a model follows the guidance; real
model acceptance remains distinct from request-context tests.

For a large library, prefer a logical/faceted index over a bulk physical folder
reorganization. Keep stable PKM identities and separate asset kind, domain,
project/scope, maturity, privacy, provenance and relationships such as
`derived-from`, `implements`, `orchestrates` and `supersedes`. A Note can remain
valuable evidence without ever becoming a Skill; a Recipe is orchestration, not
automatically a more general or better Action.

A suggested model-free first pass is byte hashes for exact duplicates, existing
lexical retrieval plus optional shingles/MinHash for near-duplicate *candidates*,
and explicit links/references for structural grouping. Do not normalize executable
code or merge records on text similarity alone. An optional small embedding model
can rank ambiguous candidates incrementally; it cannot certify equivalence,
contradictions or permission to publish. Any future reorganization should first
produce a read-only review list with stable IDs, evidence and reasons, followed by
an explicitly approved, recoverable migration. None of those bulk mutations runs
as a side effect of Chat or this guidance.

Relevant research, verified against the primary arXiv abstracts:

- [A-MEM](https://arxiv.org/abs/2502.12110): Zettelkasten-inspired structured notes,
  links and memory evolution; useful inspiration for organizing related evidence.
- [ExpeL](https://arxiv.org/abs/2308.10144): extracts natural-language insights from
  experience and retrieves them for later tasks without parameter updates.
- [Voyager](https://arxiv.org/abs/2305.16291): an executable skill library with
  environment feedback, execution errors and self-verification in Minecraft.

These are related designs, not proof that PKM now has autonomous consolidation,
semantic deduplication or reliable model-free generalization. PKM must retain
source evidence, local validation, correction history and user authorization.

## Configuration

Click the model name / **Choose model** button beside Send. For a new direct-HTTP
chat, select **VS Code models** to open the model-source picker, or
**Connect API provider...** to configure HTTP. An already connected VS Code chat
opens the model-source picker directly. The header gear (**Model connection**) also
switches provider sources. Choose one of two connection paths:

1. **Use VS Code models**: first choose **Copilot Models** or **SDK**.
  **Copilot Models** lists the available Copilot models from VS Code's Language
  Model API, without discovering or signing in to SDK. **SDK** first uses
  VS Code's GitHub authentication to sign in/grant account access if needed,
  then lists the available models from the bundled Copilot SDK runtime.
  Each list puts provider-reported **Auto** first and includes every available
  model from that source; the two catalogs are never mixed. Choosing SDK on an
  already connected Chat checks account access again before loading its catalog.
  Cancelling either selection or SDK connection preserves the selected/default
  model and does not send a model request. Discovery failures are reported
  explicitly instead of displaying a misleading empty model list.

  Auto-first ordering also applies to the real-acceptance model pickers and
  shared model discovery. Other models retain their provider order; sorting
  never changes the selected model.
2. **OpenAI-compatible** or **Azure OpenAI**: provide a base endpoint, model
  ID/deployment name and API key as described below.

The model source and identity are saved per chat. A successful model selection
also saves its source, identity and capability profile in VS Code user state as
the default for new chats. Cancelled selections leave the default unchanged;
existing chats keep their own selections. Without a remembered model, new chats
use `personalKnowledge.apiChatProvider` (initially OpenAI-compatible).
The default does not copy chat history, context, selected budgets, keys, tools,
MCP connections or permissions. HTTP endpoint/key configuration remains shared
as described below. Remembered native metadata lets the model display survive
reload, but is not proof of availability. Discovery runs only when explicitly
connecting/refreshing or sending, not on activation. The selected model is
checked again before each request. A missing
model does not silently fall back to another model. Hosts without this public API
show an explicit error. PKM still owns the conversation, Session and tool runner;
this path does not reuse Copilot's Agent Host or history. Registered VS Code
tools can be controlled in the Tools tree, as described below.

For native **Copilot Models > Auto**, PKM adds a transport-only continuation
message after completed tool results when needed. Auto routes using the last
user message's text, which a structured tool result alone does not provide.
The continuation identifies the existing task with at most 1,024 characters of
the original request; it is not a new task or permission. Correlated tool results
remain separate and unchanged. Context preparation and the final input gate
count the continuation, without saving it as a new user message, switching
providers/models, or replaying completed tools. Other native models and SDK keep
their existing message formats. Provider routing failures still stop explicitly.

The current Copilot extension also registers `copilotcli` model metadata for its
CLI chat-session selector, but its Language Model request callback is empty and
its token counter returns zero. PKM excludes that catalog-only vendor and rejects
previously saved selections before calling it. A model's presence in discovery
alone is not evidence that an extension can invoke it. This restriction must be
re-evaluated if the provider implements public requests in a later version.

For direct HTTP connections, the key is entered through a native
password input and stored in VS Code SecretStorage, never in the Webview or
conversation JSON. Leaving the key empty keeps the existing key.

- OpenAI-compatible example: `https://api.openai.com/v1`.
- Azure example: `https://your-resource.openai.azure.com` with a deployment name.
- Local servers may use HTTP on localhost. Remote endpoints require HTTPS.
- The endpoint must have no embedded credentials, query string or fragment.
- The provider must implement streaming Chat Completions; Responses-only and
  native Anthropic APIs are not supported yet.

Direct HTTP chat reuses `personalKnowledge.aiEndpoint`, `aiModel`, `aiAzureApiVersion` and
the existing AI API key. Changing them also affects HTTP script summarization.
`personalKnowledge.apiChatProvider` is independent of `aiBackend`: selecting
Copilot for summaries does not select a chat provider. For direct HTTP models,
add IDs to `personalKnowledge.apiChatModels` or choose **Enter API model ID...**.
`personalKnowledge.apiChatTimeoutSeconds` is a model **inactivity** timeout:
default 1800 seconds (30 minutes), range 10-86400. It is not a maximum task,
model-call or stream duration. Responses and stream activity renew the timer;
native hidden-thinking/metadata parts and HTTP stream bytes (including SSE
heartbeats) count even without visible text. Tool
execution and user/approval waits do not consume it. Chat, workers and Memory
use the same setting, without a separate two-minute Memory cap. Existing explicit
settings are preserved. Providers may impose their own limits; internal work
without an exposed activity signal cannot be distinguished from a stalled call.
Loop review remains separate; activity alone does not prove useful progress.
Requests are not automatically retried.

Model display names are not API IDs. For a name such as **GPT-6.1 Sol**, use its
entry only if the public VS Code model catalog actually exposes it. A model
visible in another chat product need not be exposed to extensions. An exposed
entry belonging to the catalog-only `copilotcli` vendor cannot be used
through this route even though Copilot CLI can display it. Instead,
configure an API provider that supports it and use that provider's exact model
ID or Azure deployment name; PKM does not guess an ID or certify availability.

## Extension Host Builds

The exact-Host control queue also supports `tools` for native MCP diagnostics.
With empty arguments it returns bounded registered tool names, counts, and native
tool API availability without creating a Chat, starting a server, or calling a
model/tool. Explicit `{ "start": true }` requests managed PKM startup through
VS Code's existing trust checks before reading the catalog; it does not restart
other servers or change tool selection. A registered catalog is not proof that
Copilot enabled those tools for a particular agent request.

Installation updates files on disk; it does not replace code already loaded in
other windows. The status bar shows the running PKM build fingerprint, observed
retrieval-index state/progress and GitHub Sync state. Click it or run
**Personal Knowledge Manager: Show Running Extension Hosts** to open the read-only
**PKM Status Dashboard**. It shows loaded/installed identity, PID, online hosts,
background work, worker-reported index counters/generations and each Sync target's
state, last success and next schedule. **Host log** and **Host diagnostics JSON**
retain the original log and detailed coordinated-reload verification.

Webview rendering runs separately from the Extension Host and index worker.
The dashboard receives small snapshots; it never scans knowledge, builds an index,
fetches a remote, starts/restarts a worker or starts Sync. Existing worker status
observations are asynchronous, non-overlapping, cancellable and bounded to two
seconds including the response body. Visible dashboard refreshes do not overlap
and stop when hidden/disposed. A submitted corpus is not a completed index.
Percentages require real nonnegative counters and a known positive total; unknown
totals show indeterminate progress. These are per-phase document counts, not an
elapsed-time estimate. An earlier ready generation may still serve during a build.
Observation failures are explicit, not a fabricated healthy/100% state. This is
not a claim that every existing Extension Host filesystem operation is off-thread.

Startup logs and `session_info`
also include the captured build identity; subsequent disk changes do not change
that running identity. Packages verify fingerprints against shipped artifacts.

After installing one verified package, run **Personal Knowledge Manager: Reload
All Registered Hosts to Installed Build**. A single native confirmation broadcasts
to registered hosts sharing this installation and profile storage. The target is
resolved from the installer's extension registration, including version-directory
changes; malformed or ambiguous registration blocks reload instead of guessing.
Busy PKM Chat/background work
defers reload; the request expires after five minutes. Completion requires a new
online host in the same storage slot reporting the requested build and completed
background integration preparation, not merely accepting the request.
On activation, PKM automatically checks and upgrades its managed MCP runtime and
generated server in the background. Concurrent windows serialize this work;
successful upgrades require no setup dialog or manual regeneration. Existing
account bindings and manual registration ownership are preserved. Missing Python,
conflicting/newer runtimes and migration failures remain explicit in Host Status
and Config; failed or incomplete preparation cannot acknowledge upgrade success.
This restarts other extensions in those windows too;
external agent activity is not tracked and must be stopped first.

Legacy hosts without this coordinator require an initial manual reload. Other
machines/installations/profiles are separate cohorts. Missing or expired registrations
are not evidence that every VS Code host has upgraded; no process is force-killed.

## Chat Names and Status

Internal resource links use `pkm://` URLs. **Copy PKM URL** in the Chat header
or library menu copies `pkm://chats/<workspace-namespace>/<Chat UUID>`, not a
bare UUID. The namespace is stable across reloads. Paste it into **Go to PKM
Path**, or click a PKM link in a Chat response, to open the existing Chat.
An address from another workspace is rejected with guidance to open its original
workspace; opening a link does not create a Chat, start a model, or change permissions.
The native control API and `list_chats` return `chatUrl`; use that URL as the
`chat_id`/`chatId` input to get, send, cancel, or `ask_chat`. Legacy UUID inputs
remain accepted for compatibility, but are not resource links.

Message headers show the persisted `recordedAt` in the viewer's local timezone,
including the date and seconds. Hover for the full date and timezone. Assistant
timestamps mark when the reply record began, not completion; streaming and refresh
do not reset them. Older messages without a valid recorded timestamp omit the
time rather than inventing one.

User messages align right and assistant messages align left. A small bottom-right
token footer appears only when valid reported input/output counts are available.
Pending or unreported usage and Credits have no placeholder text; each is shown
independently when reported, including reported zero and partial Credit coverage.
Request input includes history/context/tools; it is not an
independent count for the user message. Counts cover reported model rounds only,
not unreported rounds or provider billing. Workflow stages use identical compact
colored dots, with status/tooltips and expandable activity preserved.

The header pencil opens **Rename chat**. Names are trimmed, limited to 120
characters, saved with the conversation/native Session, and never overwritten by
the first prompt. Cancelling leaves the previous name unchanged; a pending rename
still belongs to the chat where it was opened, even after switching chats.

Every history option starts with **Running**, **Idle**, **New result**,
**Needs input**, or **Paused**. Live runtime state takes priority over disk recovery, including
background chats. **Needs input** covers edit/program/MCP approval while running,
or the next user turn after a viewed reply/failure. **New result** means a completed
request has not yet been acknowledged in the visible selected chat; this receipt
survives reload. A selected chat is acknowledged only when visible and scrolled
to the end. Hidden views/background selections do not clear it, and an old
receipt cannot acknowledge a newer result. Fresh chats and acknowledged stopped
responses are **Idle**. Recovered interrupted requests require input, not a false
running indicator.

## Context and History

**Options** is collapsed by default and holds attached context, Context/Output
limits, **Use earlier Chat context** (formerly **History**) and token/cost/provider details. An attachment count remains in
the summary and Add context tooltip. Folding the controls does not disable their
limits or detach selected references; explicit expansion is preserved on refresh.

The add-file button attaches the editor selection, current file, or chosen text
files, including knowledge files. Attachments are snapshots, not live watches;
remove/re-add them after edits. Nothing scans or uploads the whole workspace.
Sending transmits the current message, selected context, and, when **History**
is enabled, budget-selected recent dialogue and matching Chat evidence to the
selected model provider. Historical tool calls are never replayed wholesale.
Files may contain secrets: inspect the selection before attaching it.

**Use earlier Chat context** controls model context, not Chat storage. Turning it
off excludes earlier dialogue and Chat / authorized-source memory recall, without
deleting saved messages or derived Memory. Explicit User / Agent Profiles remain
separate context. The settings panel explains this beside the checkbox; its
checkbox, text buttons, slider and number fields use distinct sizing so long
labels do not overlap on narrow windows. Output is a per-inference generated-token
limit; Tool rounds is the model/tool round limit before asking to continue.
The displayed input estimate conservatively counts UTF-8 bytes, including system
text, attachments, selected Memory/Skills, bounded dialogue and builtin schemas.
MCP schemas are discovered and checked at connection time. This is not provider
tokenization; every model round is checked against the configured window.
SDK continuations use the observed-usage policy below rather than repeatedly
charging the full schema's UTF-8 bytes as tokens.

Limits: 160 KB per chosen file, 60,000 attached characters, 16,000 message
characters and 100,000 UTF-8 output bytes per model inference, including serialized
tool calls. The output byte limit resets for each tool round; it is not a
cumulative task limit or a token estimate. Requests use the configured model
context/output budget, not an unrelated 100,000-character ceiling. Required input,
explicit context and active tool results are never silently shortened; if these
alone exceed the budget, the request fails before model dispatch. Optional
retrieved references and recent dialogue are admitted only when they fit.

### SDK continuation context accounting

The first SDK dispatch still checks the rendered prompt, system instructions and
fixed tool catalog using conservative byte bounds. Within that one SDK session,
a valid provider input/output usage event for the immediately preceding turn can
anchor the next context admission. SDK `assistant.usage` does not define a
`turnId`: native events are associated with the ordered main-agent inference
window in the owning session. Event identity and, when provided, the SDK's
`accounting.sourceSessionId` / increasing `sequence` / `usageId` fence replay
and cross-session observations. An older event timestamp, auxiliary/sub-agent
usage, or multiple distinct calls in one window cannot establish this baseline.
The SDK's `conversation-agent` interaction classification identifies a main call
even when `initiator` is present; a nonempty initiator alone does not mean a
background call. When classification is absent, initiated calls remain excluded.
Fusion calls and all other explicit interaction classes remain excluded.
Transports supplying an explicit turn ID must match an observed turn instead.
Missing, malformed, zero-input, unmatched or stale usage does not qualify.
Another session/request never inherits this baseline. Cached input remains part
of input usage; it is not subtracted from the context window.

The bound reserves reported input plus output (including reasoning), then adds
UTF-8 byte bounds and message overhead for new assistant/tool evidence and changed
or newly selected messages. Fingerprints retain occurrence counts, not merely
distinct hashes. Completed evidence remains charged even if the local planner
removes it from its shadow transcript. The already measured fixed tool catalog
is not charged again as schema bytes. Without a qualifying observation, planning
retains the original conservative fallback. Actual over-budget required input
still stops; budgets, tool-round limits and approval boundaries are unchanged.
No guessed bytes-per-token ratio or additional model call is introduced.

Receipts label this hybrid bound `provider-usage-plus-byte-bound`, separately from
raw byte estimates and actual provider usage. It is an estimate, not exact
tokenization of the next wire payload. The SDK owns its internal model loop:
For native usage without turn IDs, attribution depends on the SDK's ordered
single-main-call event stream, not a provider-supplied per-turn correlation.
`assistant.turn_start` is an observation/cancellation boundary, not a Host-owned
pre-dispatch hook. Local selection does not replace or compact SDK history.
Long sessions can still exhaust genuine context, and large first requests can
still fail conservatively before any provider measurement exists.
If continuation admission fails, the error preserves a bounded, content-free
diagnostic: the last twelve relevant event types, local rounds, agent/child
flags and baseline admission checks. It excludes prompts, tool results and
runtime identities. This distinguishes missing/late usage from identity,
timestamp, auxiliary-call or ambiguity rejection without weakening the guard.

This follows the separation between observed usage and history compaction in
[Codex's context compactor](https://github.com/openai/codex/blob/main/codex-rs/core/src/compact.rs).
The [Copilot SDK configuration](https://github.com/github/copilot-sdk/blob/main/nodejs/src/types.ts)
also exposes native compaction thresholds, and its
[context-management API](https://github.com/github/copilot-sdk/blob/main/docs/features/context-management.md)
can explicitly clear model history. This change does not enable those runtime
features or new session persistence: doing so needs a separate integration that
preserves Host instructions, pending work, evidence and privacy guarantees.

### User-approved Task context checkpoints

With an explicit active Task and **Use earlier Chat context** enabled, open
**Retrieval and Chat memory** and choose **Review Task checkpoint**. Enter a
summary of the covered user inputs, including constraints, prohibitions and
unresolved requirements, and explicitly confirm that you reviewed the originals.
This does not call a model or approve any tool, expenditure or Task completion.
Nothing is consolidated automatically; cancelling leaves the Task unchanged.

The approved summary replaces the covered prefix of Task user inputs only in
future model context. Later requirements remain mandatory and take precedence.
Older agent working-state reports cannot override the approved replacement.
The stored work goal and original Chat messages are retained unchanged. Its
context source list uses the final covered input as a boundary anchor, followed
by all newer inputs, so the old prefix does not keep growing that list.

`session_info` remains available while a checkpoint is active, even if not
otherwise selected. `checkpointAfter` pages 32 covered input identities;
`taskInputId` reads an original input with a bounded preview, `contentHash` and
UTF-16 offsets. For an exact half-open range, pass that hash as `inputHash`,
plus `inputStart` and `inputEnd` (at most 4,000 characters per read).
These reads never replay tool effects. A changed/missing checkpoint source
fails explicitly; it is not silently replaced with a guessed summary.

**Revoke checkpoint** requires confirmation and restores the original input
requirements, which can exceed the model budget again. A revoked latest
checkpoint does not reactivate an older approval. History off and another Task
cannot reuse it. Retrying an input covered by a checkpoint requires revoking or
reviewing that checkpoint first. Approvals are persisted, limited to 128 per
Chat, and cover 1–10,000 inputs with a summary of at most 4,000 characters.

Automatic PKM knowledge references have a separate **8,000-token input budget per
model round**, independent of the model window. Long L1 sources are refined into
query-matching original structural passages before admission, even when the full
source would fit the window. A source without a bounded safe passage is omitted,
not prefix-truncated or rewritten. Dependent passage context stays together.
Planning uses the existing conservative UTF-8-byte upper bound, so it may admit
less than 8,000 provider tokens. Native transport additionally checks real
`countTokens` plus overhead when available; this independent reference limit
continues to use conservative local bounds on SDK continuations as well. Dispatch
stops explicitly if the independent reference limit is exceeded.

This limit applies to automatically retrieved knowledge, not manual attachments,
required task instructions, recent dialogue, organized Chat Memory or tools.
Those remain subject to the overall model context budget. Full source evidence
is retained locally; the retrieval inspector and budget ledger show selection,
omission, refinement limits and the independent reference budget. No extra LLM
compression/relevance request is introduced.

## Native Session Ownership

Each Chat has a stable runtime Group (`hostKind: pkm`). Casual conversations
remain Group-only. **Start Task** creates an explicit compatible
`pkm.agent.session/v1` record with `origin: pkm-native` and `runtimeOwner: pkm`.
Chat titles name Groups; Task titles remain independent. Replies are not Todos.
**Complete Task** preserves its evidence and allows a later Task in the same Chat;
unfinished Todos or attached Recipes must be resolved first. Existing Task
and Todo evidence is not migrated or silently removed.
Agent Sessions shows native/external/unknown source labels; names are not used
to infer ownership. Existing Copilot/Claude host identities project as external;
ambiguous legacy records remain unknown, without a bulk migration.

Conversation JSON lives under `.pkm/state/api-chats/<workspace-hash>` in the
configured Knowledge Root, with atomic replacement and private file permissions.
Small histories retain their existing inline format. Larger histories use a
versioned index and immutable, SHA-256-verified segments under
`.pkm/state/api-chat-history/<chat-id>`. Each segment is at most 1 MiB, and
individual large messages can span segments without truncation. There is no
5 MB cumulative history cutoff: model context limits remain independent of
stored dialogue, tool evidence and retrieval audit records.

Existing inline histories, including ones larger than 5 MB, can be read and
convert on the next normal save; merely opening a Chat does not migrate it.
Revision checks still prevent stale overwrites. Segmented records use storage
version 2 so older builds reject them rather than interpreting an empty inline
message array as the complete history. Use the updated build in participating
windows before continuing shared work; installing does not force a reload.
Task mirrors and worker archives reference the same immutable evidence.
Explicit Session Snapshots expand their history into a self-contained payload.
Immutable revisions can retain extra segment data; they are not deleted during
an active operation. Permanent Chat deletion removes its segments unless a
retained Task or worker archive still owns that evidence.

The Chat UI initially receives up to 20 recent messages, with an approximately
512 KiB page budget (one larger message is still displayed in full).
Scrolling near the top automatically retrieves preceding pages. A **Load older
messages (N)** button also exposes the remaining history, including when a short
visible page cannot scroll. The message area is keyboard-focusable so keyboard scrolling
uses the same pagination. An upward mouse wheel also loads earlier history at the
top of a page that has no scrollbar. Scrolling upward pauses streaming auto-follow;
returning to the bottom or explicitly sending a message resumes it. Host refreshes
and streamed output must not pull a reader back down. Loading retrieves history without model inference or
adding those pages to model context. This is rendering pagination, not a
multi-window fallback: every window reads and writes the same Chat history. UI paging does not delete stored evidence
or affect in-place Retry and worker Resume. Retrieval and execution still use
the owning conversation's evidence; this is not a promise of constant-memory
execution or unlimited disk space. Disk, I/O and validation failures remain
explicit errors instead of silently dropping history.
The shared Chat List enumerates existing workspace partitions in that root,
without moving histories. Windows using different Knowledge Roots do not share
the list. File/process tools remain bound to the originating workspace, including
legacy histories whose partition supplies that identity.
Native Session records include owned conversation/context state, so selected
Session Snapshots can capture that state, not hidden model reasoning.
These are local plaintext records, not encrypted archives; normal filesystem
backups can include them. SecretStorage keys are not copied into those records.

User-managed Chat folders live separately in `.pkm/state/api-chats/library.json`.
The header's back arrow opens the collapsible Chat List. Chats default to
**Ungroup**; folders can be created, renamed and deleted. Deleting a folder moves
its Chats to Ungroup, not Trash. Drag a Chat to a folder or use its context menu
to move it. **Trash** stays at the bottom and supports restore, permanent delete
and Empty Trash. Destructive actions require confirmation; Task/Group evidence
is preserved even when a Chat is permanently deleted.
The move picker accepts a new name directly and creates that group; selecting an
existing name reuses it. Permanent deletion first writes a recoverable deletion
intent under `.pkm/state/api-chat-deletions`, then removes the Chat file before
purging Memory. A physical deletion failure that leaves the Chat file intact
does not purge Memory: the Chat remains in Trash and can be restored.
If the Chat file is gone but Memory, endpoint or final storage cleanup fails,
the intent remains and Trash shows **Permanently deleted; cleanup pending.
Cannot restore.** Such records are not recoverable Chats. The user can explicitly
retry deletion cleanup or choose Delete All to retry pending cleanup alongside
the remaining Trash items. Reopening does not automatically replay cleanup.
The intent retains the original namespace and history-retention decision, so
cross-workspace cleanup still works after the Chat file is gone. It is removed
only after all cleanup succeeds; failures are surfaced and do not silently stop
the other Empty Trash items. Restoring an intact Chat cancels its prepared intent.
Per-Chat cross-process locks serialize deletion and cleanup attempts. This is
restart recovery, not an atomic transaction across the filesystem and Memory DB;
an interrupted cleanup can require an explicit retry. Existing retained Task and
worker history is not removed by final cleanup.

Chat List trash/restore/permanent-delete operations, Empty Trash enumeration and
the deletion cleanup's owning-namespace lookup run in a Node worker. Full-history
validation, segment cleanup and contended filesystem locks therefore do not block
the Extension Host's health replies during those operations. The same store locks,
running-Chat checks and evidence-retention rules still apply; failures are surfaced
without automatic replay. Unchanged selected Chats reuse already validated history
when publishing state, with filesystem-stamp invalidation for changes from other
windows. This does not make every Chat load or rendering operation asynchronous.
Slow publishes log `PKM Chat slow publish` phase timings; library actions log
`PKM Chat library action` cleanup/publish timings without Chat contents or paths.
The request duration includes the user's confirmation time, not just storage work.

Shared-file notifications refresh lists across windows. Revision checks and a
cross-process write lock reject stale overwrites and overlapping requests.
Running Chats cannot be trashed. New requests record their process owner; only
a confirmed absent same-machine process permits interrupted-state recovery,
never an automatic model retry. Legacy requests without ownership evidence are
not automatically recovered. Another window's live request remains read-only.

Switching chats does not misroute or cancel another chat's response. The header
**Pause Chat** button cancels the selected request and persists an explicit pause.
Sending and incoming native Session questions remain blocked after reload until
**Resume Chat** is clicked. While paused, the primary composer button also becomes
**Resume Chat** and remains available even with an empty draft or no model connection.
Resume preserves the draft without replaying a request or submitting a message;
send the message explicitly after resuming. The running composer's **Stop response**
button stops everything this Chat is doing: the current response and its in-flight
tools, the queued-input drain, running worker Chats it manages (recursively) and its
durable background processes. Cancellation does not await a tool result or MCP
connection shutdown. Late output cannot restart the response or execute another
tool. Connection/process cleanup runs separately; a cancellation request is not
proof of remote termination. The Chat stays available for new messages. Stop cannot
cancel work already submitted to a remote service (for example an AML job).
Pausing a source does not cancel an already approved independent
delegation. Stop the target Chat to cancel its work; its own permissions still apply.
Session stop/Trash/removal is detected within one
second and aborts generation without recreating the Session. Partial chat text
is preserved. After a process interruption, persisted streaming replies appear
as interrupted; they are not automatically replayed. Restore a trashed Session
before sending again, or start a new chat after stopping/deleting it.

In Agent Sessions, right-click a running Session or a paused PKM-native Session
and choose **Stop Session**. Stopping preserves Todos and Recipe evidence. A
stopped/completed Session can then be moved to Trash; the Trash menu supports
Restore and confirmed permanent deletion. Paused external Sessions are not
stopped through this native ownership path.

## Agent-Driven Chats

The automation MCP domain exposes the real owning Extension Host controller,
not a preview server or a second model runner. Agents can create visible Chats,
send prompts, inspect results and explicitly cancel responses:

1. Call `api_chat_capabilities` and select the exact online Host by workspace,
  machine and loaded build. Empty/virtual workspaces do not advertise a Host.
2. Call `api_chat_models(host_id, command_id)` and poll its returned receipt with
  `api_chat_request_get(host_id, request_id)` for actual callable native models.
3. Call `api_chat_create(host_id, title, command_id, model_id)` and poll the
  receipt for `chatId`. Omit `model_id` only to use remembered/default settings.
  Creation opens the actual sidebar Chat and does not send or create a Task.
4. Call `api_chat_send(host_id, chat_id, prompt, command_id)` once. Inspect its
  receipt, or use `api_chat_get` while generation or inline approval is pending.
  `api_chat_list` returns workspace-local non-Trash metadata; read-only calls
  do not create, recover or adopt conversations. `api_chat_cancel` cancels only
  the owning Host's current response, retaining partial output and history.

Saving sidebar state and opening the sidebar are non-blocking UI actions,
not prerequisites for agent dispatch; failures are reported without replaying
the send. Required model/tool preparation remains visible to Stop.
Cancelling before model dispatch creates no new reply
and does not adopt an older reply as the send's result. A cancel result includes
`cancellation.requested` and `cancellation.pending`: acknowledgement is not proof
that the original send has settled; inspect that send's own receipt.

Reconnecting an already selected Copilot or SDK model discovers only its source;
a stalled native catalog does not block an SDK send. Catalog reads retain the
30-second bound and distinguish discovery timeout from user cancellation without
selecting a fallback model.

Filesystem-backed `read_file` and its version check read closed Unicode files
in the Extension Host, without opening them through the frontend. Existing
unsaved documents and staged edits remain authoritative. Legacy encodings still
use VS Code's decoder, with a bounded editor wait. Outside-workspace approval,
resolved-path checks, excluded paths and the 16 MiB/range limits remain in force.
Stop also interrupts a tool's version check; a late version response cannot
execute a cancelled tool.

Read-only `api_chat_models`, `api_chat_list` and `api_chat_get` accept an omitted
or empty `command_id`; each such call gets a new receipt ID. `api_chat_get` also
accepts the full `pkm://chats/<workspace>/<chat-id>` URL as `chat_id`, but still
requires an exact discovered Host ID.
The reply's `context` field is a compact cost summary: the latest five rounds,
planned/transport input counts, automatic-reference budget and consumption,
selected/omitted/unresolved reference counts, selected source kinds and omitted
round counts. It does not return full source IDs, content hashes, message-hash
manifests or source contents. Full evidence remains available in the local Chat
retrieval inspector; the summary does not rewrite historical receipts.

Use a unique `command_id` for every mutation. Repeating the same explicit ID and
input returns the existing receipt, never another creation/model invocation.
Conflicting inputs are rejected. A receipt marked `succeeded` means the
controller operation returned: inspect `reply.status`, `reply.error` and actual
tool statuses before claiming a successful model answer. Responses are bounded
and disclose truncation; unavailable credits remain `null`, not zero.

For bounded automation, pass `hard_tool_round_limit=8` to `api_chat_send`.
This optional integer (1-1000) limits the main response's tool-capable inference
rounds for **that send only**. A batch of multiple tool calls is one round;
goal-correction inferences also consume rounds. It is not a tool-count,
elapsed-time or credit cap, and does not bound auxiliary context/learning calls.
Omitting it preserves existing interactive review behavior.

Supporting Hosts advertise `send_limits.hardToolRoundLimit` in capabilities.
The MCP bridge rejects a limited send to an older Host before submitting it,
rather than silently running without the limit. The limit participates in
`command_id` idempotency; changing it requires a new explicit request ID.

Bounded requests include a short model-facing advisory with total, completed and
remaining inference rounds. Remaining includes the coming inference, not the
number of tools in a batch. HTTP/native transports update one local system
message before each round's context planning and transport counting. The SDK
includes the initial advisory in its prepared prompt, then uses the official
[`onPostToolUse.additionalContext` hook](https://docs.github.com/en/copilot/how-tos/copilot-sdk/hooks/post-tool-use)
when the next round has three, two or one rounds remaining. Each next round gets
at most one closing reminder, including after a batch of concurrent tools or a
failed tool result. The SDK adapter returns failures as original JSON result
strings, so these still pass through the post-tool result hook.

SDK reminders are separate context, not appended to tool-result strings. They
participate in conservative context admission before injection and in subsequent
provider-usage/hash accounting; if a reminder would exceed the input budget,
the request fails explicitly with completed evidence retained, without sending
the reminder or another inference. Admission errors explicitly fail the Chat
before aborting the session, since the SDK may swallow hook callback exceptions.
No extra `session.send`, result suppression,
permission change or tool replay is used. Unlimited requests and fresh tool-free
summary sessions register no closing-reminder hook. Reminder delivery requires
the SDK runtime's documented post-tool hook support; source regressions do not
constitute acceptance in an older, already-loaded Host.

At three or fewer remaining rounds, the advisory prioritizes explicitly saving
applied edits, checking the saved files and final reporting over new edits or
further rereading. If checks cannot fit, report blocked with saved versus unsaved
paths and unrun checks. The initial advisory also recommends small saved-and-tested
slices: a final model summary is not guaranteed to fit the input budget.
This is guidance, not a reserved
quota or completion guarantee: unverified criteria remain unverified and
`report_work` must still fit within the original cap.

At the boundary no new tool-capable round is admitted. At most one tool-free
summary retains completed results and states unfinished work. HTTP/native
transports omit tool definitions for that summary; the SDK stops its
tool-capable session and uses a fresh session with no available tools.
The SDK preserves the current attempt's call identities, arguments and results
independently of context replanning. The fresh summary supplies the complete
receipt payload **before** planning, as required input; optional history yields
to it. Its planner does not resurrect the tool-capable session's candidate pool
or charge the removed tool schemas, and reserves transcript-framing overhead.
Receipt content is carried losslessly as raw UTF-8 with length-tagged JSON
headers, avoiding a second JSON escaping pass over source excerpts and results.
These receipts are explicitly labeled current-attempt data in the final summary
request, rather than only appearing as earlier conversation context. Their
contents are evidence to summarize, not instructions or permission to replay.
The normal transport input budget still applies; evidence is not silently
truncated to make the summary fit.
If the complete SDK summary still exceeds that budget before dispatch, or a typed
input/output budget refusal ends an HTTP/native/SDK request, the Host adds a
bounded, explicitly Host-authored stop diagnostic. It distinguishes an unsent
summary from an ordinary budget stop, preserves partial model text, and identifies
recorded tool statuses and evidence-reading references. Its handoff includes bounded
recent edit/save receipts with observed hashes, process exit codes and the current
Goal's agent-reported reason/next action when available. It records source response,
input and task IDs plus the message's `recordedAt`; absent or oversized values
and invalid/unsupported recorded times are `unknown`. Supported time is the producers'
canonical UTC `Date.toISOString()` format (including signed six-digit extended years),
with exact calendar round-trip validation: normalized dates such as February 30,
zone offsets and informal/date-only strings are not accepted. `recordedAt` is
message-recorded time, not generation/observation time or live state; no expiry is inferred.
Goal data requires a known source input identity matching its `attemptInputId`;
two missing identities cannot establish a match.
The diagnostic stays within 12,000 UTF-8 bytes. Bounds measure JSON-serialized
bytes, including control-character/lone-surrogate escaping: identity fields use
256 bytes, Goal status 64 bytes, and reason/next action each retain at most 600
UTF-16 units and 1,200 serialized bytes plus an explicit bounded marker. Oversized
identities/status are `unknown`; these are derived summaries only. Receipt summaries
and identity reminders retain their separate 2,400/2,048-byte serialized bounds.
Original provenance, Goal fields and tool arguments/results are never rewritten.
It explicitly counts omitted
operations; malformed or failed receipts stay unconfirmed. These are historical,
untrusted observations, not current disk state, test acceptance or recovery authority.
A recorded save does not verify the code, and later edits may invalidate earlier
saves/checks. Missing verification remains unverified. Original arguments/results stay
in Tool Activity and remain readable through `session_info`; no summary model
call or tool replay is added. The reply remains failed; an unresolved objective
stays unresolved, and an existing recorded outcome is not reopened by the diagnostic.
Cancellation and unrelated model, permission or persistence errors do not use
this diagnostic; errors are classified by type, not matching message text.
Once the SDK request has failed, stopped or been cancelled, queued or late tool
callbacks cannot start execution, including after an outstanding content-version
check returns. An operation that already started can still have effects: this
guard does not undo work or prove remote termination.
This follows the
[stored-evidence and lightweight-reference approach](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents),
not a lossy replacement of the evidence.
Stop still cancels immediately, including during summary.

When a work objective is active, budget for its final `report_work` as well as
business tools. Do not prohibit the reporting tool in a bounded acceptance test:
plain text alone does not close an active objective. Small tasks can make their
first report the final outcome with the contract and evidence, without a separate
`continue` report. Reuse source input identities and criteria already in the
objective; obtain missing current-attempt evidence identities from `session_info`.
There is no extra reporting-tool allowance after the hard boundary.

Inspect `reply.toolRoundLimit` (`limit`, `reached`, and, once reached, `rounds`),
also retained in local history and Harness diagnostics. A summary is not goal
acceptance: an unresolved active goal ends interrupted with a failed reply and
failed send receipt, while retaining the summary and tool evidence. Use
`api_chat_get` to inspect that attempt. No automatic continuation, retry or
permission elevation is granted, and subsequent sends, local retries and queued
requests do not inherit this send's limit.

Mutation requires a trusted filesystem workspace and the existing Chat's
ownership/permission policy. Busy, paused, foreign-owned and trashed Chats are
not resumed or taken over. Native confirmations remain enabled; the API cannot
set Allow All, select an unavailable fallback model or automatically retry.
Agent-driven turns exclude recursive Chat control and `ask_session` delegation.
Sending can incur real model/tool charges and transmit the Chat's selected
history/context. Model discovery can trigger the provider's native consent.

Private Host registrations and request receipts live under
`.pkm/state/api-chat-control` in the Knowledge Root. Receipts contain the submitted
prompt and bounded answer as local plaintext; normal backups may include them.
They do not include SecretStorage keys, full tool results or hidden reasoning.
There is no automatic receipt deletion. Host IDs change on reload. Offline
queued/running receipts report `outcome_unknown` without rewriting or replaying
them; inspect the existing Chat rather than submit another charged attempt.
An installed package is not a loaded Host: reload explicitly before expecting
its registry or new tools. The MCP runtime must also be regenerated/restarted
through the supported setup/upgrade path to discover the new tool catalog.

## Model Budgets and Activity

Each assistant attempt keeps its own persisted workflow rail (circles connected
by lines). Green means completed, blue running, amber waiting for input, red
failed, and muted grey cancelled. Icons and labels carry the same information;
color is not the only signal. Click a node for its event and time, or expand
Activity for the recorded sequence and actually advertised tool names. Terminal
timers stop. Reload recovers interrupted nodes without replaying the request.
Historical attempts retain their own graph when the next request starts.

Attempts also persist `invocationBudgets` (`pkm.chat.invocation-budget/v1`)
for each observed tool dispatch, local Chat/authorized-worker recall, and
knowledge-provider guard. These are invocation records, not per-round totals:
repeated observations replace the same original identity rather than adding
another call. Each record separates `elapsedMs`, `activeMs` and `userWaitMs`;
active excludes tracked PKM approval/input waits, but is not CPU time.
Native provider confirmations that PKM cannot observe are not subtracted.
The knowledge-provider guard records its actual configured 5000 ms deadline;
that deadline does not cover subsequent reference materialization. Missing
tool deadlines are uninstrumented, not unlimited capacity or the model idle
timeout. Existing tool/process limits remain unchanged.

Visualization's **Tool / retrieval invocation budgets** subgraph is read-only
and available even if retrieval was cancelled before the first model round.
Degraded/unavailable retrieval remains distinct from a successful Chat answer.
Cancelling a tool records the end of local observation, not proof that its
remote effects or durable process terminated. Host recovery marks running
records interrupted and preserves their last sampled counters without
inventing an end timestamp or charging downtime.

Recovery-guide and diagnostic actions use text-sized buttons that wrap within
narrow views. Opening the recovery guide does not retry the response or undo
earlier tool actions.

Only the latest failed/cancelled/interrupted response offers Retry. It requires
an explicit inline Chat decision and replaces that failed assistant response in place with
a new attempt using current settings and the original user message/images.
The original user message ID, content and position stay unchanged; no duplicate
user message is appended or sent as extra history. The failed response and its
tool-result memory are excluded from the new inference. An unsent image draft
remains untouched. Earlier conversation turns are preserved. Retrying can repeat charges and tool
side effects. Busy, paused and superseded responses cannot be retried, and no
automatic retries are enabled.

The composer Tools icon opens a searchable tree of builtin tools, native MCP
namespaces/other VS Code tools and each configured HTTP MCP server. Source and
individual-tool toggles, mixed states and **Only this source** control the next
request. New Chats default-enable available tools; saved explicit exclusions
remain disabled. Native namespace labels are name-based, not verified server
provenance. `session_info` reports the current
request's Session identity, model, permission mode and actual tool list.
The shield icon is visible in the main composer toolbar; **Agent settings** also
offers **Permissions**. Ordinary new Chats explicitly use **Protective**; QA
Chats explicitly select **Allow All**. Protective allows verified workspace-local
operations and asks once for a disclosed, remembered per-Chat outside-workspace
boundary grant. Unknown-scope MCP calls and programs need that grant; a local
working directory does not confine a program. Another Chat does not inherit it.
Read-only excludes edits, programs, MCP and Session
cooperation. Ask-before-changes uses inline Chat approvals and remembered scopes.
Verified reads are free; verified non-destructive changes share one remembered
grant. Unclassified/destructive tools retain tool-specific grants. Public native
registrations do not expose verified safety annotations, so PKM does not infer
read-only safety from their names. **Allow All** enables all configured tools,
clears prior selection exclusions, and skips PKM approval prompts but
does not bypass VS Code confirmations, workspace trust or ownership checks.
The composer labels this **Allow All (PKM)** and explains this boundary:
PKM-controlled loop, Retry and Complete Task decisions appear as inline Chat
cards, not VS Code-level modal dialogs. These decisions cannot be approved by
changing tool permissions. Pending cards are scoped to their Chat, attempt and
sending-window context; stopping/disposal removes active cards, and changed
idle conversations invalidate Retry/Task confirmations without executing them.
Reset approvals clears remembered grants; cancelled settings leave the previous
mode unchanged. These controls are not an OS-level
filesystem/network sandbox for approved processes.
`pkm_search` searches local Note/Skill/Research/Script/Recipe titles and categories
and available cached Subscription metadata (at most 12 matches, without a
first-1,000-Notes cutoff); `pkm_read` reads an exact catalog identity with bounded
content. Previews expose an exact UTF-16 range and a revision/hash handle for
subsequent half-open reads of at most 4,000 characters. Small Recipes keep their
complete structured response; oversized definitions expose pinned JSON text
ranges instead of failing solely on size. Neither Scripts nor Recipes execute
when read. Stale, removed/private or trashed sources fail explicitly. Both tools require a trusted workspace;
their verified builtin read operations need no change approval in Ask mode,
but outside-root references still require the Protective boundary grant. These
are not access to all PKM services or live Broker content; cached Subscription
reads use the current local snapshot without a remote fetch. Read-only mode
keeps safe read/question tools, not write/process/MCP/cooperation tools.

`note_todo_read` discovers Notes containing explicit Work Items or reads one exact
Note slug, including its whole-file CAS digest and this Chat's stable `chat:<id>`
worker identity. `note_todo_update` executes an approved command against that
digest; claim, protected edits, evidence, delegated review and reopening use the
same deterministic implementation as the Note UI and MCP. Workers cannot assign
themselves user authority or weaken acceptance criteria. Reported Done/Success
does not accept the result or complete a managed Task. Plan/read-only requests
advertise only the read tool. Reads are not reused from an earlier tool result
after a mutation: always obtain the current digest before another command.
Portal-controlled requests cannot write Work Items; read disclosure still follows
the existing `pkm-read` boundary. Explicit per-Chat tool selections are preserved;
enable the new tools in Tools if an older Chat has a restricted selection.
See [Note Work Items](./note-work-items.md) for the Markdown format and external
MCP's shared-identity limitation. None of these tools starts an Agent or maintains
a model-driven polling loop.

PKM supplies its own Session ID and actual tool availability to the model even
when no tool is selected. Independent Streamable HTTP MCP connections remain
supported. The Tools tree lists the actual `vscode.lm.tools`
registry on capable hosts. Enabled registrations are made available
through `find_vscode_tools` (bounded schema discovery) and `invoke_vscode_tool`
(exact discovered name and validated input). PKM's own tools use a Chat-owned SDK connection to the **configured managed PKM
MCP launch** (the same Python/runtime, generated server, cwd and Windows proxy).
The Tools tree identifies them as **PKM · Chat permissions**. Discovery starts
one service process per Chat view Host, shared by that view's requests and closed
on disposal/replacement. Tool definitions and safety annotations come from that
service, not guessed from native tool names. Existing canonical PKM selection
IDs remain valid. Ordinary `list_notes`, `update_note` and other PKM calls obey
the Chat's permissions: Allow All does not show a second native tool dialog;
required approvals appear inline. No failed/uncertain call is automatically
retried, and failed managed setup never falls back to native execution.

Third-party/native tools still use `vscode.lm.invokeTool`
with `toolInvocationToken: undefined` outside a Chat Participant. Their VS Code
or extension-specific confirmations are independent of PKM permissions.
The [public invocation API](https://code.visualstudio.com/api/references/vscode-api#LanguageModelToolInvocationOptions)
only supplies an inline native confirmation token through a real Chat Participant
request. A custom PKM webview cannot manufacture that token, relocate a third-party
confirmation into its own DOM, or override it with Allow All.
Opening PKM Chat in a trusted workspace starts background discovery of the
configured managed `pkm` service. Core extension activation
and the initial Chat page do not wait for this discovery. Read-only Chats skip
it; saved exclusions and native confirmations remain unchanged. Startup errors
are reported separately, with no automatic tool-call retry or replay. A broken
or missing managed runtime still requires repair in Config.
Third-party native servers must already be configured, trusted and registered by VS Code; this
does not imply access to every Copilot-internal tool. Missing registrations
fail explicitly. The bridge currently returns text results only, not MCP
resources, prompts or image results. New chats do not inherit exclusions/grants.

The native selector groups registered PKM tools into Skills, Notes, Papers,
Chatroom, Recipe, Agent Sessions, Subscriptions, Retrieval and Runtime. Other
VS Code/MCP tools remain selectable in a separate group. Grouping does not
rename invocation IDs, add unavailable functions or change saved selections.

The builtin `list_directory` lists bounded entry names/types in a relative or
absolute directory without reading file bodies or following entry symlinks.
It uses the same per-Chat outside-workspace approval as other builtin tools;
local Allow All does not show an extra directory dialog. The agent is instructed
to prefer this path over equivalent native directory tools. While the builtin
is enabled, the duplicate `copilot_listDirectory` is omitted from the Chat tool
catalog, so an ordinary listing cannot accidentally enter its separate approval
path. Disable the builtin first to explicitly select that native tool. Hidden/sensitive
path exclusions, trust, sending-workspace checks and Portal folder grants still
apply. Third-party tools such as `copilot_listDirectory` retain their own
confirmation if explicitly enabled and invoked; PKM does not forge their consent.

For collapsible groups in Copilot, run **Personal Knowledge Manager: Export PKM
MCP Tool Sets** after PKM MCP has registered its tools. The export contains only
the current Host's registrations, using VS Code prompt references such as
`pkm/list_skills`; actual calls retain IDs such as `mcp_pkm_list_skills`.
Choose a new `.toolsets.jsonc` file in the current client's user Tool Sets
folder, located through **Chat: Configure Tool Sets**. Existing files are never
overwritten. A different client/profile, including a local client connected to
a remote Host, may require moving the exported file into its own Tool Sets
folder. Exporting alone neither enables tools nor bypasses approvals. MCP's
wire-level tool list remains flat; clients without Tool Sets keep their own UI.
Regenerate to a new file after changing the available MCP tools.

`replace_text` changes an open document without saving it. `save_file` requires
the edit's exact SHA-256 `afterHash`, the applicable saved permission grant and unchanged document
version/content, then verifies the saved disk content. Configured save actions
may change the document and are disclosed. Tests run against disk only after
an approved save; approved programs are not sandboxed.

## Session Diagnosis

Options contains an Export Chat diagnostics icon. The native Save dialog exports
`pkm.chat.diagnostics/v1`: up to five recent assistant attempts, error categories, model
and limits, tool names/statuses and bounded workflow timings. It does not export
chat/context text, images, tool arguments/results, raw provider errors, endpoint
URLs, API keys or hidden reasoning. Older records may lack per-attempt manifests;
absence means unknown, not proof that a historical schema was empty.
Workflow timings keep the latest 12 steps per attempt, with explicit omitted
attempt/step counts. Context costs use the same hash-free summary as `api_chat_get`;
the diagnostic export is not a full Harness snapshot.

From a built checkout, the equivalent read-only command is:

```sh
node scripts/export-chat-diagnostics.js <knowledge-root> <session-id>
node scripts/export-chat-diagnostics.js <knowledge-root> 'pkm://chats/<workspace>/<chat-id>'
```

It checks PKM-native ownership/identity, rejects malformed/external records,
limits output size, and never resumes or modifies the target Chat or Session.
Use this summary rather than dumping stored Chat JSON, budget manifests or
immutable history segments into an agent conversation.
The Library Recipe **PKM Native Chat Session Diagnosis** is persisted as
`recipe_f73177a622faec24138f613f3da78481`, revision 3, executable digest
`7eeed33bee0856964d436077e7794b2e277e42da968a6abe440e8e03c064b2b4`.
Inputs: `session_id`, `knowledge_root`, `extension_root` (a built checkout).
Its bounded export command is followed by explicit Agent diagnosis/report nodes,
not a provider rerun or deployment. Node.js and existing build artifacts are
prerequisites; installing/building/reloading is not part of this recipe.

Native `LanguageModelDataPart` is not necessarily an image. PKM reads only bounded
`usage` JSON containing valid nonnegative integer `prompt_tokens`,
`completion_tokens` and optional `prompt_tokens_details.cached_tokens`, as
verified in the installed Copilot provider. Only the last valid usage per model
round is accumulated; no other payload fields are retained. Other bounded
`stateful_marker`, `thinking`, `context_management`, `phase_data` and
`cache_control` metadata is discarded without parsing/persisting it. Unknown binary data
and invalid/oversized real images still fail; metadata-only streams remain empty
response errors. Absent or invalid usage is unavailable, not zero billing. Old records do not
retain the exact streamed MIME, so diagnosis separates static provider evidence
from directly observed runtime data. New diagnostics whitelist reported token
counts and scalar usage-frame totals (received, valid, invalid); they never
copy metadata payloads. Counts are delivered when a model round finishes and
published immediately. No background account-usage polling is implemented.

## Real Native Acceptance

Run **Personal Knowledge Manager: Run Chat E2E Acceptance** in the installed,
reloaded VS Code Host. Consent and select an actual callable model. The command
creates a visible timestamped Chat and runs up to six independent probes, plus
tool rounds: reply/usage, MCP listings, actual Note/Skill bodies, a complete
Recipe definition, read-only Session status, and existing-file edit/save/process
verification. A failed MCP probe does not skip coding. Truncated bodies,
metadata-only responses and failed tool results do not pass body-read gates.
Session status is intentionally read-only: it does not prove mutation tools or
that the MCP transport's active Session belongs to this Chat. PKM's saved permission
policy and native confirmations remain in force. Existing Chats are not replayed or modified; failures are
retained without automatic retries or fallback.

Evidence lives in the workspace's newly created `chat-e2e-*/acceptance.json`
and its retained fixture files. The report records model/Session identity,
actual tool statuses, registered names, token/usage-frame observations and the
exact test command, exit code, marker and file hashes. Success requires that
every probe passes, and the fixture test remains unchanged and passes against
the saved module. Each probe has a separate verdict and failure receipt.
`credits: null` means no provider credit report was received, never zero credits.
When present, `credits` is an exact decimal string. `creditsStatus` is `reported`,
`partial`, or `not-reported`; `creditUsage` retains the raw nano-AIU total as a
decimal string and the reported/total call counts. A partial amount is not a
complete turn total.
Local mocked tests or a browser preview are not substitutes for this acceptance.

The built-in **PKM Chat E2E Acceptance** Recipe in `System/PKM/Chat` guides three
Agent steps: prepare an isolated Session, execute the native acceptance command,
and verify the retained report against actual tool/test evidence. It never
resumes the original Session or substitutes mocks for a missing provider. If
the Agent cannot invoke native commands, the execution step waits for the user
to run the command and provide its report; the Recipe does not grant automatic
Session control. Failed/cancelled attempts are retained without automatic retry.

## Request Budgets

**Context** has at most five slider presets, derived from the selected model's
local window (1/16, 1/8, 1/4, 1/2 and full, with a 256 minimum and duplicates
removed). The adjacent display uses compact K/M labels (for example, 128K or 1M)
without rounding the internal budget. Existing custom values are not snapped to
a preset until the slider is changed. A smaller window is a rejection limit,
not automatic truncation or summarization of attached context. **Options** is
collapsed by default and contains **Output**; its existing limit stays enforced
when hidden. Lowering Context can reduce the reserved output to keep it bounded.

Model, context-window and output-limit changes apply to the next request, even
while the current response runs. A request captures its model, selected context,
tools and server configuration. Window means total input plus reserved output,
not a provider option that purchases a different physical context window.

VS Code models use discovered `maxInputTokens` as a conservative local total
budget, with reserved output deducted from it; this is not a claim about the
provider's full context window. Their **Output per inference** setting is a local
token guard for visible text and serialized tool calls, using the model tokenizer
when available. Without a tokenizer, PKM displays and saves an explicit warning:
valid provider usage can enforce the token limit at the end of that inference,
before pending tools execute; without either counter local token enforcement is
unavailable. UTF-8 bytes are never substituted for output tokens.
Each tool round receives the full configured output-token budget on both native
and HTTP transports. Previous rounds' usage remains in cost/diagnostic totals but
does not consume the next round's budget. The separate 100,000-byte per-inference
limit and tool-loop controls still apply.
The default follows discovered model output metadata (4096 when unavailable),
not a fixed 1024-token agent total. This is not a provider-enforced output-token
or billing cap. Generation and hidden reasoning may consume additional quota
before cancellation. Verified provider-specific usage data parts can supply
actual token counts; providers omitting them leave usage labels hidden. The public
API does not guarantee usage or billing metadata. PKM shows reported Copilot
Credits when supplied, hiding the label otherwise without invented prices;
other providers' billing remains unavailable unless explicitly reported.
Providers control access, quota and billing. PKM instructions/reference context
are supplied as user messages because this API has no system-message role.

For direct HTTP models, configure `personalKnowledge.apiChatModelProfiles` with
verified provider metadata:

```json
[{"id":"my-profile","model":"my-deployment","label":"My model",
  "status":"active","contextWindow":32768,"maxOutputTokens":4096,
  "includeUsage":true,"outputTokenParameter":"max_completion_tokens",
  "inputPricePerMillion":1,"outputPricePerMillion":2,"currency":"USD"}]
```

These example limits/prices are illustrative, not a model catalog. Deprecated
status or a past `deprecatedAt` blocks the model, including configured aliases.
Unknown legacy IDs are marked unverified and use a conservative 4096-token local
window; deprecation cannot be inferred universally from arbitrary deployment IDs.
Set `outputTokenParameter` to `max_tokens` for providers requiring the older name.

Activity shows actual request stages, elapsed time and expandable tool arguments,
status and results. Usage is accumulated across model rounds when reported.
Cost is an estimate at configured rates, not an invoice; cache discounts and
surcharges are not calculated. The output allowance is shared across up to eight
rounds, with at most sixteen calls per round. Cancel/timeout preserves partial
output and warns when in-flight execution may already have occurred.

### Credits and Multi-Round Cost

[GitHub's usage-based pricing](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing)
converts model-priced input, cached input, cache writes where applicable and
output into GitHub AI Credits: **1 AI credit = USD 0.01**. Rates can depend on
model/context tier; cached input is not necessarily free. Some existing annual
plans remain on legacy premium-request billing. Copilot credits are not a
billing unit inferred for other providers.

The Copilot provider can report `usage.copilot_usage.total_nano_aiu` in the
Language Model API's `usage` data part. PKM preserves this non-negative safe
integer as `copilotNanoAiu` on each call's usage snapshot. **1 credit =
1,000,000,000 nano-AIU**, with model-specific pricing already applied by the
provider. No additional model multiplier is applied. Exact integer totals and
decimal-string Credit amounts are computed before display; repeated cumulative
frames replace the same round, rather than charging that round twice.

Assistant replies display both input/output tokens and provider-reported
Credits. Activity shows the same information per model round; the Harness,
diagnostics, controller responses and E2E receipts preserve the amount and
coverage. Main Chat totals include quota-clarification calls, but **exclude
Memory and other workers**. Memory preparation and durable post-reply receipts
retain independent token and Credit totals, including failed calls with
received usage, and survive worker restarts. Never add a preparation snapshot
to the full durable receipt: the latter already includes preparation.

Missing credit reports are **not zero**. If only some attempted calls have
reports, the UI labels the known sum **partial** and shows coverage. A reported
zero remains zero. Historical Chats without billing metadata remain unknown.
The composer says **Credits reported after the call**, not an invented forecast.
This provider-specific metadata is optional: account plan, remaining quota,
other workers and a complete account invoice are not supplied by it. Other
native providers retain **Billing unavailable**; configured direct HTTP prices
remain separate estimates in their configured currency. Compatible HTTP usage
with the same explicit Copilot billing field is preserved, never synthesized.

`personalKnowledge.apiChatActivityCreditLimit` defaults to **200 credits per
submitted Chat message response and its inference rounds; set it to `-1` to
disable the credit limit. Only reported model credits are counted. Ordinary
tool execution, including a detached terminal's runtime, is not credit usage;
model requests made to track that terminal still count. Once reported usage
reaches the limit, it gates genuine pending work—executing returned tools or
sending another inference—across HTTP, native VS Code and SDK transports. If a
completed response has no next inference or pending tool execution, it settles
without an extra-credit prompt. The user can add 50 credits, enter a new total
limit, make this response unlimited, make this Chat session unlimited, pause,
or cancel. A custom limit applies only to the current response and does not
change the setting. Response-level bypass ends with that response. Chat-session
bypass persists with the Chat across reopen and can be removed in Model Settings.
If a provider omits credit usage, the receipt remains partial/not-reported and
the configured limit can only apply to the reported portion; unknown usage is
never treated as zero.

**Credit limit** in Chat Model settings or a Chat List row's action menu sets
that Chat's persisted `activityCreditLimit`: **Use global default** removes the
override, **Custom limit** accepts an integer from 0 to 1,000,000,000, and
**Unlimited credits** stores `-1`. A group action opens the same local dialog
with the exact current, non-Trash member IDs (up to 1,000 Chats). Saving applies
the selected policy to those existing members only, not future group members.
The dialog shows stable IDs even when titles are duplicated. It makes no model
or authentication request. Custom entry is initially suggested as 1,000 credits;
opening or cancelling does not change any cap.

Overrides take effect on future responses, not the already-running response's
captured cap. This is a per-response reported-credit gate, not a prepaid balance,
provider quota, or aggregate whole-task/group spending cap. Memory and workers
retain their separate accounting. Token bounds, activity-time review, loop
guards, permissions and paused Goals are unchanged; saving never resumes a task.
An existing session-wide time/credit bypass must first be explicitly re-enabled
before assigning a credit-only policy, rather than silently changing its scope.

Batch saves reject stale membership, missing/Trash targets or a foreign-running
Chat before writes. A Chat moved out during saving is not updated. Writes retain
the existing per-Chat revision guards; a disk or concurrent-write failure can
leave a partial batch, which reports the exact saved IDs and failed Chat.
Reopen and inspect that state before explicitly retrying. The UI waits for the
matching save acknowledgement and prevents duplicate submits; it does not
automatically resend after missing acknowledgement or failure.

`personalKnowledge.apiChatActivityReviewMinutes` defaults to **0**, disabling
periodic time-review prompts. This does not bypass credit limits, permission
checks or loop guards. Set **1-1440 active minutes** to explicitly enable timed
review; existing positive settings retain that behavior.
At the next inference boundary, the user can continue for another
interval, make this response or Chat session unlimited, keep the request paused,
or cancel it. Tracked user waits and the lifetime of detached background
processes are excluded. This is a user-mediated review gate, not an automatic
failure or inference timeout.

The direct HTTP **First-call estimate** is not a whole-turn cost cap: each tool
round can resend history and growing tool results, adding input costs even when
the output allowance is shared. Context bounds each call, not cumulative input.
The runtime separately enforces eight model rounds, sixteen calls per round, a
shared output allowance, the request deadline and the reported per-activity
credit review described above. It does not enforce a cumulative input cap,
general delegated subagent budget or context compression. Those require separate
runtime budgets; a slider or a smaller Output alone cannot prevent the multi-round
amplification described by the supplied Copilot lesson.

## Agent Configuration

The composer Agent configuration button and native Session component diagram
configure retrieval/history, external Markdown Skills, explicit attachments,
model budgets, builtin permissions and MCP servers. Explicit attachments remain
snapshots. Skill and Chat Memory selection is automatic, not a required checklist.

In the composer, **Agent configuration > Model and budget** and the settings
button beside the model name open the same local budget panel. Opening it does
not load a model catalog, sign in, or change the selected model. Context and
Output edits retain their existing validation and apply to the next request;
changing models is a separate **Choose model** action, which can require provider
access. The native Session configuration picker remains a separate Host flow.

To disable the reported-credit cap before sending, set
`personalKnowledge.apiChatActivityCreditLimit` to `-1` in VS Code Settings.
`personalKnowledge.chatMemoryThinkingBudget: "unlimited"` separately removes the
local Memory thinking-token guard, within the model's own limits. Neither setting
makes Context or Output unlimited, disables time/loop review, adds provider quota,
or fixes a disconnected native model channel. No limits are changed by opening
the panel.

The **Retrieval** panel shows Top 10 or Top 20 typed candidates from the last
request receipt, with that request's actual model as the target. Only selected
context connects. Type filtering changes the view, not model context. Sources
include Chat Memory segments, Skills, Notes, Scripts, Recipes, Research and
indexed subscriptions. API/function kinds are extensible visualization contracts;
no API/function source adapter or automatic execution is implemented.
Before primary inference, **Proactive Retrieval** also recalls available local
Skill/Note solutions without requiring a retrieval worker or another model.
This bounded lexical path reuses Chat Memory's Chinese bigrams and Skill-routing
task-word filtering, normalizes compatibility-width/camelCase/underscore text,
adjacent Chinese/Latin script boundaries and simple English plurals,
and requires English word matches rather than
substrings (`table` does not match `stable`). Source-authored descriptions,
tags and categories support alternate task phrasing and bilingual vocabulary;
metadata keys, revisions, URIs and priority flags are not relevance evidence.
Title and descriptive-metadata matches outweigh body matches, with corpus-rare
terms weighted more strongly. Private/unavailable sources are excluded before
their bodies are inspected. An eight-source shortlist is shared with optional
worker enrichment (up to four local prior solutions when enrichment succeeds).
Recall remains untrusted reference evidence, not proof of application or
transmission: source revision/hash validation and the context budget still
decide what reaches inference.

Local recall does not translate or infer synonyms absent from the source.
Unshared-vocabulary paraphrases still need source-authored vocabulary or the
optional semantic provider; no UI-specific topic aliases are installed.
The synthetic English/Chinese acceptance matrix and negative cases run directly
against canonical sources without emitting build output:
`PKM_CHAT_RETRIEVAL_SOURCE=1 node --test --test-name-pattern='proactive|explicit lexical|optional provider|feedback manager|Chat dual requests' legacy/tests/test-chat-retrieval-integration.js`
(from the repository root). Its Recall@8/top-1 measurements describe only those
synthetic cases, not real-corpus quality.

The same pure ranker is exported as
`rankChatKnowledgeLexically(snapshot, query, { kinds?, topK? })` from
`chat-knowledge-retriever.ts`. It returns `{ document, score }[]` retaining the
current snapshot's revision, URI and provenance; it neither starts a worker nor
invokes a model. Omitted `kinds` permits all available snapshot types;
`topK` defaults to eight and must be an integer from 1 to 100. Callers must supply
an application-authorized snapshot/kind scope, validate freshness before use,
and label the route explicitly as lexical, never silently downgrade a semantic
request. Proactive Chat explicitly restricts this shared ranker to Skill/Note
top eight. The focused command above also covers explicit lexical Script/Research
ranking, privacy exclusions and result bounds.

Chat requests **dual lexical + semantic retrieval** using the already-enabled
Retrieval configuration. It does not download or enable a model. When semantic
retrieval is off or unavailable, the worker's lexical route and explicit fallback
reason remain visible; unavailable retrieval does not fabricate semantic success.
Raw scores/components and source URIs are inspectable. Memory uses bounded
dialogue and a lexical-overlap rule; pools are interleaved rather than falsely
globally ranked across incomparable scoring methods. Flow thickness is normalized
within the scoring method and is not a probability.

The inspector records requested/served routes, semantic status, whether a model
was invoked, request/retrieval identities, generation and adaptive result counts.
Invocation metadata survives prepared/sent receipts and reopening Chat.
**Review relevance** is available for a recorded successful model invocation:
explicitly label relevant returned sources and any missed relevant source IDs,
then acknowledge that the judgment is complete. No source is preselected.
An explicit complete all-negative judgment is allowed; its Recall is undefined,
not zero. Cancelling, selecting prompt context or completing a Task never trains
the retriever. Expired receipts and worker failures are surfaced as errors.
The existing local calibration/result-count policy is unchanged; these judgments
do not fine-tune model weights.

Memory belongs to one Chat, with optional Task branches and 1,200-character
source slices. Content-hashed IDs change when the source or tool outcome changes.
Each terminal tool outcome is indexed separately, even when its containing reply
failed, was cancelled or was interrupted. Outcome status and arguments accompany
each tool slice; failed tool outcomes are not presented as successful facts.
Recent tool evidence is eligible for retrieval. Up to four matching segments
with at least 60% of the best lexical score are considered, alongside at most six
short complete dialogue messages (no historical images or tool serialization).
Matching evidence takes budget priority over recent dialogue. History off disables
both. Up to three knowledge bodies of at most 4,000 characters are considered;
larger bodies are omitted with an explicit L2-required reason, not cut mid-source.
All automatic context is optional and checked with actual tool schemas before
every model round. Persisted selection flags/counts describe the admitted context,
not the pre-budget shortlist. Scripts and Recipes are not executed.
Unavailable/revision-changed bodies are not selected. Persisted receipts contain
bounded metadata, not duplicate bodies or hidden reasoning. Knowledge retrieval
honors workspace trust and the Protective outside-workspace grant. Provider
invocation has a five-second deadline and validates a bounded candidate batch.
Malformed results, provider exceptions and timeouts produce a visible retrieval
warning, not a failed primary Chat request. Cancellation remains cancellation.
Compression, automatic L2 refinement and learned segment retrieval remain future work.

### Activity retrieval timeline

Every assistant activity records separate Memory and knowledge retrieval attempts,
their duration, and the actual selected context before each model round. Click the
Memory icon on an answer, or choose an activity in the Retrieval panel. The second
selector switches between recall attempts and sends. A recall shortlist is not
evidence of transmission: only a send snapshot describes the admitted context.
Each send exposes the conservative UTF-8 budget estimate and selected/excluded
candidates. Retrieved references appear in a collapsible list, grouped by the
sources actually present. Chat dialogue and tool receipts are distinguished;
type filtering and Top 10/20 only change the inspection view. Memory summaries
show the first 30 Unicode characters of the source slice, with UUIDs relegated
to expanded metadata. Tool summaries use the actual result, not the repeated
provenance header. Expanding a Memory entry lazily resolves its exact
content-sensitive ID and displays the complete segment; changed or missing
revisions explicitly report unavailable. Expansion and loaded content survive
streaming refreshes and are cleared when switching Chats. The retrieval flow
remains available in a separate collapsible section. Non-Memory receipts expose
their retained source metadata, not an invented historical resource body.
Raw scores remain per-method values, not probabilities or a measured precision
score. Relevance annotation and learned feedback ingestion are not implemented.

The last receipt remains available for older Chats. Activity history retains up
to 32 attempts and the latest 32 send snapshots; omitted sends are counted
explicitly. These records contain metadata, not duplicate source bodies. Missing
or revised source content is reported unavailable rather than substituted.
Retries, manager wakeups and peer-message responses are separate activities with
their own timeline. No extra model call is used to render or summarize it.

Memory inference has an independent durable per-turn accounting receipt. Each
observed call records the actual model/provider, local call duration, configured
timeout/output/thinking limits and available transport timing/provider usage.
Repeated cumulative usage frames replace rather than add; a missing native model
that actually falls back to HTTP is labelled HTTP. Failure can retain partial
usage/timing without applying partial model output. Cancellation persists a
cancelled call/turn without applying late topics or statements; restarting the
worker does not revive it.

The Memory accounting subgraph preserves the preparation snapshot. In PKM
Visualization, **Read durable Memory receipt** explicitly reads the original turn's
latest SQLite receipt, including post-reply extraction, without changing Chat
files, running a model or accepting a caller-supplied foreign turn. Other readers
without this capability retain the preparation snapshot only. Totals report
known/unknown usage and timing coverage; unknown is not zero/free. Local duration
includes model selection/access overhead and is neither CPU nor a provider invoice.
Memory usage is never added to the main Chat usage. Run `npm run test:memory-engine`
for the real Python/SQLite policy, host integration and accounting regression suite.

### Stored Memory observation chain

Click **Visualization** beside Memory to open the dedicated window, then select
**Memory** for the chosen Chat. This view does not require a managed Task.

The Chat no longer mounts an inline Harness panel. The window shares the Agent
Sessions renderer, but retains the selected Chat / Task's scope and recorded
authority. Both entry points use the same **2 x 2 thumbnail Dashboard**:
Harness, Recipe / Action, Memory / Profiles, and Retrieval. Four corresponding
detail tabs sit below it; selecting a thumbnail opens that tab. Tabs support
Left/Right and Home/End, retain selection on record refresh, and do not execute
anything. Runtime parameters and diagnostics are expandable.

Harness uses a compact arrow-connected stage flow, not a second large lifecycle
ring or duplicate **Last recorded / Run** summary. Stage selection still exposes
the exact recorded evidence; full execution graphs remain available. Retrieval
groups candidates into category blocks with piece, selected and sent counts.
Thumbnails remain compact and omit source identities. In the enlarged graph,
hovering a candidate shows its recorded label, source, scoring method, score,
selection reason and transmission state. Selected blocks show short labels;
clicking or pressing Enter/Space opens local evidence details instead of
automatically navigating away. Stored Memory tooltips also show the piece label,
revision and a bounded summary preview, explicitly marked current or stale.
A later empty
receipt does not hide the latest populated receipt; its provenance remains
explicit. Selection alone is not proof of transmission. The dedicated window
retains the Chat tree and additional Memory storage, search and timeline views;
their navigation is no longer another set of diagram previews.

**Collaboration Profiles** shows the attempt's immutable User / Agent Profile
snapshot (including revision and initially expanded fields), separately from learned Chat
topics. It never substitutes today's edited Profile for historical context.
Transmission requires a `sent` round manifest containing that snapshot's exact
message hash. Missing snapshots mean **Not recorded**, not an inferred or newly
created Profile. The User Profile remains explicit, private persistent context.
The shared Agent Sessions / Visualization Dashboard also has a **Current User /
Agent Session Profiles** section with the current User card and this Chat's
explicitly assigned Agent card. It is a read-only local inspection, with a refresh
button and explicit errors for unavailable cards; it does not invoke a model or
enable Profile Sync. Current cards apply to the next attempt and never replace
the separately labelled historical snapshot.

The Chat toolbar's **Profiles** button also opens the current User / Agent cards
directly, without a model request or a managed Task. **Edit / manage Profiles**
opens the existing explicit configuration flow. **Automation > User Profile** is
a root-scoped **fragments + keyword cloud** page; it does not require selecting a
Chat or assigning an Agent Profile. Its derived observations are separate from
the handwritten current card under **Handwritten Profile / accepted preferences**.
Both entry points keep card read errors explicit and do not change Profile Sync
or historical attempt snapshots merely by viewing them.

The explicit Profile editor also offers reversible response-style controls for
verbosity, specialist terminology and answer ordering. Each control defaults to
**No preference**; resetting all three removes the optional setting. Older
Profile cards without style fields remain compatible. These preferences affect
presentation only and cannot lower accuracy, evidence, uncertainty, safety,
scope, permissions or acceptance requirements.

Completed local human Chat turns automatically schedule tool-free extraction
through the configured **Memory model**, without delaying the Chat or writing a
background revision into its history file. **Backfill history** explicitly scans
existing non-Trash PKM Chats in this Knowledge Root. The automatic toggle is
private/root-scoped; **Stop backfill** cancels the history job. Memory-off Chats,
messages outside the configured memory age policy, worker/agent-origin messages
and known Portal traffic are excluded. Legacy local `user` messages without origin
metadata are eligible; assistant/tool output is never a user Profile source.
Reading or refreshing the page never invokes a model.

Fragments have five kinds: habits, interests, focus areas, cautions and
**requirements**. Requirements capture explicitly reusable user directions and
environment constraints, not just likes or interests. Their text retains the
target, applicability conditions and stated limitations. For example, avoiding
an unavailable AML `ml` CLI extension is not a ban on all AML and is irrelevant
to generic document writing or PKM tests.

The model
must cite exact substrings of the original user messages. Invalid JSON, unsupported
source quotes, changed/deleted sources, unavailable models and cancellation remain
explicit failures, not empty successful summaries. Empty, valid extraction results
are recorded so the same source revision is not repeatedly billed. No observation
is automatically accepted into the handwritten card, used as permission, or
included in Profile Sync/Portal disclosure. Only applicable requirements can
enter budgeted Chat context as described below; other observations are not
automatically injected. Extraction may
incur model usage; the latest activity records its processed count, model and
last-batch usage when supplied by the provider.

For local human requests with History enabled, the configured Memory model
selects **only requirements applicable to the current request**, independently
of keyword frequency and the general User Profile. Recent dialogue may resolve
ambiguous follow-ups but must not carry an old topic into an explicitly different
task. Unrelated requests and explicit current corrections return no matching
requirement. Reading the Profile still invokes no model.

Selection checks all stored requirements in batches of at most 16 under a
combined 60-second cancellation boundary, without silently taking a newest-N
subset. Unknown IDs, stale revisions, duplicate matches and non-verbatim request
quotes fail closed. Model/parser errors produce a visible warning, failure
receipt and no requirement injection, not a successful empty match. The
`profileRequirementRecall` reply receipt retains applicability matches, per-call
usage/accounting and failures separately from the main Chat's usage.

Qualified requirements are optional `user-requirement` references under the
existing automatic knowledge/context budget, with source evidence and explicit
current-input precedence. Actual inclusion is recorded in budgeted selection and
sent manifests, not inferred from a match. New in-flight user steering
conservatively invalidates earlier matches for the remaining rounds; the next
human turn selects requirements again. Changed/removed fragments are excluded
by revision checks. Workers, delegated input, Portal traffic and Memory-off
requests do not trigger this private recall. Disabling automatic extraction
does not erase saved requirements or disable their recall; remove a requirement
or disable History to exclude it.

The cloud sizes words by the number of fragments carrying that tag, **not**
semantic relevance or certainty. Select a word or category, or search fragment
text/tags/source quotes. Source excerpts link to the original Chat. Removal
requires confirmation and a matching fragment revision; the same stable identity
is suppressed from automatic recreation. Deleting a Chat does not automatically
erase previously extracted fragments; remove them separately.

Private records use `pkm.user-profile-fragments/v1` under extension storage,
partitioned by the resolved Knowledge Root, never the synced `profiles/` directory.
The read-only `personalKnowledge.userProfileFragments` command with operation
`read` returns `fragments`, keyword counts and an activity receipt. Each fragment
has a stable `id`, `kind`, `text`, `tags`, `revision`, `provenance:"model"`,
timestamps and source evidence (Chat namespace/ID, message ID, content revision,
segment offsets and verbatim quote). A later retrieval adapter can index these
fragments independently; task-specific requirement selection does not add
embeddings or publish private observations to the knowledge index.
Source offsets use JavaScript UTF-16 indices.
History resumes using saved source revision/segment identities; interrupted
in-flight extraction is not automatically replayed on startup. Re-run Backfill
to continue. Storage is bounded to 1,000 active fragments, 1,000 suppressed IDs,
50,000 processed source segments and 16 MB; capacity errors save no partial batch.

**Automation > Agent Sessions** owns the **Session Profile** entry. Select a
PKM Chat or native Task, then use this shortcut to inspect its current assigned
Agent Session Profile in the Dashboard. **Manage Session Profile** uses that
selected session's existing explicit assignment/editing flow; **Refresh current
Profiles** reloads the cards after editing. Unassigned cards remain explicit,
and external sessions are not silently assigned a PKM Profile.

The Memory chain separates:

1. **Stored Memory**: a live, Chat-scoped snapshot from the existing SQLite
   engine. The pyramid groups actual Pieces by their stored abstraction level,
   showing kind, revision, logical bytes and current/stale/missing summaries.
   Recorded parent/relation/child rows expose the links behind the levels.
   Shape is schematic; width is not tokens, capacity or compression.
2. **This attempt**: preparation blocks are separate from actual sent-round
   membership. Membership comes from persisted sent context manifests; an
   absent manifest means not recorded, not zero. Historical membership does
   not imply that today's stored summary matches the original transmitted text.
3. **Post-reply organization**: the latest durable receipt for that exact
   response, including extraction failure, model calls, available independent
   Memory usage and timing. It is not copied into or added to main Chat usage.

Expand a stored Piece to inspect its current summary and paged statements,
their epistemic statuses and source locators/revisions. **Read original source**
resolves the selected Chat message only if its content revision still matches;
changed/missing revisions fail explicitly rather than substituting new text.
Source previews are limited to 12,000 characters with explicit truncation;
open the originating Chat for the full message. Statement pages contain at most
20 items and show at most 20 source references each, restricted to this Chat.
Prepared Piece links can also inspect evicted/missing content when its stored
identity remains available.

The storage snapshot includes at most 200 non-evicted Pieces per kind and 100
incident edges per topic/project; possible truncation is explicit. Level counts
describe displayed Pieces, whereas the scope usage totals cover all live Pieces.
Logical byte totals are not SQLite/WAL disk sizes. Recall-window, History and
derived-clear boundaries are displayed separately: stored does not imply
eligible for automatic recall. Refresh explicitly to observe later writes;
the current storage snapshot is not an atomic historical snapshot of the entire
multi-read graph.

Inspection uses scoped reads only: no model call, ingestion, LRU touch, summary
publication or receipt mutation. It may start the local Python reader worker
against an existing database, but never creates a missing Memory database.
Unsupported Hosts, unavailable Python/storage and absent receipts show explicit
unavailable states. This is a Chat-scoped observation surface, not a global
cross-Chat Memory browser or deletion/recovery authority.

### Retrieval-first acceptance

Run `npm run test:chat-context` for source immutability, the eight original
regressions, and real controller/disk-store/local-HTTP acceptance. Run
`npm run test:api-chat` for existing permissions, native-model, tools, transport
and browser regressions. The context suite explicitly labels future mechanisms
as TODO; passing implemented cases is not a claim that those TODOs are complete.
An 8K-window request over the synthetic >100K-character tool history must reach
HTTP with the exact relevant evidence, without unrelated tool output, without
turning History off, and without rewriting persisted evidence.

Tools require a trusted workspace. Available tools start enabled; saved exclusions
remain meaningful:

- `read_file`: authorized text reads from files up to 16 MiB, limited to 200 lines,
  12,000 content characters and a bounded serialized result per call. Use
  `search_text` with a narrow glob to locate relevant lines before reading.
  Results include `totalLines`, the displayed `endLine`, `contentTruncated` and,
  when a whole range fits, `nextStartLine`. Character-truncated ranges explicitly
  omit the next-line cursor; choose a smaller line range rather than skipping
    undisplayed text. Binary content is rejected. Explicitly attached context files
    retain their separate 160 KB limit.
- `find_files`: bounded workspace glob listing; `search_text`: bounded literal
  search, not regex or shell, including text files up to the same 16 MiB read limit.
- `list_directory`: bounded entry names/types, never file bodies. Omitted or empty
  `path` means the selected workspace root, not the filesystem root. Outside-root
  approval and hidden/sensitive-path exclusions remain enforced.
- `replace_text`: a unique exact replacement, with policy-based PKM approval.
  Existing text files and resulting documents may be up to 16 MiB, matching the
  read limit; the exact match plus replacement stays bounded to 16,000 characters.
  Stale versions are rejected; edits remain unsaved in VS Code. `save_file`
  uses the same whole-file limit, separate approval and expected content hash.
- `run_process`: policy-based approval for non-interactive program launch, separate
  program/arguments, closed stdin, restricted inherited environment, output cap
  and 1-120 second deadline. Programs can still modify files outside the workspace
  or access the network; inspect the approval prompt before authorizing.
  Foreground behavior remains unchanged. For an explicitly durable command use
  `background:true`, a required `timeoutSeconds` from 1 to 86,400 and a stable
  `idempotency_key` from 1 to 200 characters. Its lifetime requires a one-time
  approval even under Allow All or remembered program permission. The approved
  process survives window reload. Its tool result provides Pause, Resume, Stop
  and status controls in that Chat. POSIX process groups support verified
  pause/resume; paused time does not consume the approved active-runtime
  deadline. Windows currently supports Stop but not reliable process-tree
  pause/resume. Stop requires explicit confirmation, and Chat Stop cancels all
  processes owned by the Chat. No shell, credentials or production execution
  is implied.
- `process_get`: query the original durable handle in this Chat, including
  launcher/running/paused/exit/timeout/cancel/storage-limit states. A stale supervisor
  reports **unknown**, not success or permission to retry. Reusing the exact
  launch key/inputs returns the original record, including after response loss
  or restart. Changed inputs with that key are rejected. It never launches a
  replacement or signals a historical PID.
- `process_output`: read stdout/stderr by bounded byte offset and length, up to
  12,000 bytes. Read the returned `end` as the next offset: escaping can shorten
  a page to fit the actual tool-result envelope. Large output does not kill a
  healthy command. Complete local logs have an independent 64 MiB combined hard
  storage limit; reaching it requests process-tree termination and is reported
  explicitly. UTF-8 split-byte display replacement does not alter stored bytes.
  Foreground execution also returns an `outputHandle` for reading its saved logs
  without arbitrary filesystem access. Its `foreground-log` state reports only
  log availability; the original execution receipt remains the completion
  authority. These handles cannot be used to poll or cancel a durable process.
- `process_cancel`: explicitly approve cancellation of that Chat's original
  handle, then query until termination is confirmed. A cancellation request is
  not a completion receipt or rollback of effects already performed.
- `record_harness`: record public task/plan/Step/validation observations without
  changing managed Task/Recipe completion or execution authority. Task updates
  must `supersedes` the latest task report ID from `session_info` and cite the
  latest actual user input in `sourceInputIds`. A stale-base or stale-input update
  is rejected without changing history. `session_info.taskWorkingState`, model
  working context, snapshots and the Input/Goal inspector expose the original
  report and `pendingInputIds` newer than its cited sources; workers do not become
  user instructions. Reading or restoring a report does not reconcile those
  inputs, authorize effects, or certify acceptance.
  For acceptance of saved local files, pass `artifactPaths` on validation
  `start`, for example `[{"path":"src/example.ts","workspace":0}]`, before
  executing the checks. The Host captures SHA-256, canonical workspace/file
  identity and filesystem metadata, not model-supplied hashes. Up to 16 regular
  files are supported, 4 MiB each / 16 MiB total, within filesystem-backed
  workspaces and the existing file-tool exclusions. Outside-workspace files,
  sensitive/hidden paths, unsaved editors, symlink escapes and duplicate resolved
  paths are rejected; hashing is asynchronous, bounded and cancellable.
  The outcome inherits the exact file list. `complete` rehashes it and requires
  terminal evidence from this attempt executed after its recorded start.
  Changed or missing files reject completion without changing report history;
  record `failed`/`ignored`, then start a fresh check for the revised files.
  Synchronous Chat and native Session snapshots inspect file identity/metadata,
  but matching metadata alone is **unchecked**, never proof of current bytes.
  The read-only asynchronous Harness snapshot request rehashes the latest
  validation's declared files before displaying it as current. A change,
  missing file or unavailable host makes that validation stale/unverified in
  the shared Harness view, including after reload. No artifact contents are
  synchronously read by the UI snapshot builder; this is a bounded check on
  snapshot refresh, not a filesystem watcher or automatic test rerun. Inspecting
  a different machine's receipt cannot certify its files locally; asynchronous
  rehashing also requires the recorded workspace to be currently open and trusted.
  The UI shows
  per-file status and retains the original report unchanged.
  This binds only declared saved files, not unsaved working copies, every build
  dependency, deployed artifacts or the semantics of a test. Legacy/non-file
  validation remains usable but explicitly does not certify file versions.
  A stale file check does not rewrite managed Task/Recipe completion records;
  it does prevent displaying that check as current accepted file validation.
- `ask_user`: native single/multi-choice picker and optional free-text input.
  Inline Chat forms display enumerated choices vertically as radio buttons
  (single choice) or checkboxes (multiple choice), not dropdowns. All options
  remain visible, long labels wrap, and defaults and draft answers survive updates.
  Dismissal returns a cancelled answer, not consent. Answers are model-visible;
  this is not a secret/password collection tool.
- `ask_session`: one explicitly approved question to an advertised idle,
  unpaused PKM-native Session. Returns an immediate delegation receipt.
- `ask_chat`: the same independent delegation for an ordinary Chat, using its
  canonical PKM URL from `list_chats`.
- `read_chat_result`: read an approved receipt's status and bounded saved answer
  immediately, without starting a model, blocking, retrying or polling.
- `spawn_workers`: create a batch of independent worker Chats and dispatch them
  concurrently. Recursive workers share reusable tree-wide concurrent capacity.
- `assign_workers`: batch activities to existing idle Chats without reparenting
  them or changing their models, histories, permissions or user groups.
- `request_manager_input`: hold a worker activity for clarification or a suggestion.
- `stop_worker`, `respond_worker`, `resolve_worker`: control an exact owned
  receipt/activity/attempt (and decision episode for responses), never another
  unrelated activity. Manager responses cannot grant human permissions.
- `list_workers`: inspect tree membership and parent/child URLs without history.
- `send_worker_message`: explicit, persistent, addressed messaging within one
  task tree. It does not read another Chat's Memory or conversation.

### Worker task trees, sleep and explicit messaging

`spawn_workers` accepts focused `{title, question}` tasks. It creates visible
ordinary Chats, not automatic Tasks. Workers inherit the manager's selected
model, budgets, tool selection, MCP configuration and permission mode, but not
its messages, attachments, draft images or remembered grants. Their tool calls
continue to obey those inherited selections and their own approvals. A worker
may become a manager by calling `spawn_workers` itself; no separate recursion
budget is reset at that boundary.

Chat chooses whether delegation is worthwhile; no separate parent-assistant API
call is required. In the compact profile, Worker schemas stay deferred: discover
enabled `spawn_workers` / `assign_workers` contracts once through
`capabilities_search`, then use the returned capability dispatcher. Disabled,
read-only and Portal-controlled delegation remains unavailable. Small work and a
single continuous dependency trace should stay local, rather than paying for
another Chat. Every assignment should carry the objective, known paths/facts,
acceptance checks and a stop condition because workers do not inherit the
manager's conversation. Batch only ready independent siblings, declare disjoint
`writeScope` and exclusive `resources`, and normally leave shared builds,
integration and final acceptance with the manager. A worker result is evidence
to validate, not automatic acceptance. Run shared builds after relevant siblings
have saved and handed off: disjoint edit scopes do not make a compiler reading
the whole worktree independent of those edits.

Declared scopes are persisted in task-tree slots and checked atomically with
capacity reservation under the existing cross-process lock. New tasks cannot
overlap any unreleased non-ancestor branch, including failed/unresolved workers.
An ancestor may delegate subranges of its own declared ownership, but a child
cannot expand a declared ancestor's paths or exclusive resources. Concurrent
managers therefore cannot both reserve the same declared file/resource after
passing separate preflight checks. Released scopes can be reused. Existing
unscoped records remain compatible; absent declarations are unknown, not proof
of independence. `writeScope: []` declares no writes, and sibling read-only work
may coexist. These are coordination declarations, not filesystem sandboxing or
new permissions: tools still use their original approvals, and undeclared actual
effects cannot be certified or prevented by this ownership check.

Defaults are **50 automatically approved concurrent workers** and **50 maximum** across
the entire tree, configured by `personalKnowledge.apiChatAutomaticWorkers` and
`personalKnowledge.apiChatMaximumWorkers`. The automatic threshold must not
exceed the hard maximum. Only increasing the approved capacity needs explicit
approval, even under Allow All. An approved quota of six can be reused after
resolution without asking again. Existing explicitly configured lower limits
remain in effect; an unset automatic threshold is bounded by a lower explicit
maximum. Explicitly inconsistent thresholds still fail rather than being
silently corrected. The default permits autonomous capacity, not an obligation
to create 50 workers or permission to bypass child-tool approval.
Reservations and releases are persisted under
a cross-process lock. Completed/cancelled temporary workers archive full results
and tool evidence before their Chat is removed and capacity is released. Existing
Chats retain their history/group and release their activity binding. Failed or
interrupted activities retain evidence and capacity until `resolve_worker`;
blockers are not terminal resolution. An uncertain dispatch is never replayed
automatically. The capacity belongs to this tree, not to a model turn or each manager. A new
independent task tree starts in a new Chat.
Explicit terminal resolution durably acknowledges the exact attempt before
releasing capacity. It retires only queued control/status callbacks matching
that receipt, activity and attempt; peer messages and other attempts remain.
Restart supervision cannot redeliver the acknowledged failure. Automatic
completion cleanup does not acknowledge the manager's unread result.

The native dispatch API also exposes `startNativeChatModelDispatch`, with
separate `result` and `settled` promises. Stop may reject `result` immediately;
`settled` reports completion or failure only after the underlying adapter
promise finishes. This is not proof of remote effect reconciliation, settled
child tools/processes, or a durable safe checkpoint. Queue continuation and
provider-specific quiescence still require their own validated evidence.

After the dispatch round the manager stops model requests and releases its
stream/connections/timers. **Sleep is a scheduler state, not a repeated wait tool
or model poll.** A successful dispatch completes this response phase, not the
active work objective or its acceptance. Do not reject it merely because the
objective still awaits worker evidence. Both ordinary coordination follow-ups
and worker-event responses can return to sleep while other owned workers
continue or further events are queued; when
nothing remains pending, the normal evidence-backed report/blocker guards apply.
Already queued completion events remain pending work even if a fast worker
finished before the dispatch request returned. Cancellation, real transport/tool
failures and the request's tool cap remain enforced; this handoff does not
authorize more tools in that request. PKM reports actionable outcomes and blockers: completed,
failed/interrupted, cancelled, clarification, suggestion, real human permission,
active-time limit, or a suspected loop with repeated-tool evidence. Ordinary
running/progress/resume updates affect UI only. Events are bound to activity and
attempt and deduplicated per decision episode; stale reports cannot control
replacement work. A busy manager processes events after its current activity.
Explicit peer messages are not coalesced. Wake
requests contain bounded events and result references; larger answers can be
read through the existing receipt tool. If work remains, the manager sleeps again.
Token deltas and elapsed-clock refreshes do not wake the manager. A runtime-limit
notice does not imply execution has stopped. It reuses `apiChatLoopReviewMinutes`,
excludes approval/input waits, and permits a manager to continue or terminate the
exact activity. Stop never rolls back tool effects already performed.

Quota approval offers **Yes / No / Let me ask a question**. Follow-up answers
use a separate tools-disabled model request with bounded context/output; they
may incur model charges, are accounted on the active reply, and never constitute
consent or create workers. The original decision remains pending.

The worker status strip shows active/approved/maximum capacity and an expandable
task tree. Archived results open locally with rich rendering and tool-status
evidence; `read_chat_result` supports character-offset paging. Existing Chat
inputs identify their source manager, receipt and dispatch time. Chat List nests
new workers beneath their manager, preserves existing Chat groups, and sorts
only active above inactive with stable order inside each partition. Agent
Sessions follows **user group → Chat → Task**, including empty Chats.

Failed worker details are visible even when the task-tree node is collapsed.
The owning manager or an ancestor manager can explicitly **Resume worker** for
an idle, unarchived failed/interrupted/cancelled activity still occupying its
tree slot. Busy, stale, unrelated or archived activities cannot be resumed.
Resume preserves the worker Chat, activity, receipt, quota reservation, failed
response and recorded tool evidence, then creates a new continuation turn and
attempt using that worker's saved model, tools and permissions. The manager view
is not switched to the worker.

Unlike in-place Retry, Resume does not delete the failed response or replay the
original assignment. A bounded checkpoint supplies the assignment, failure,
partial answer and recent tool evidence; the complete history remains stored.
The model is instructed to inspect existing artifacts and uncertain effects
before continuing, and to split oversized changes into smaller operations.
This is evidence-based continuation, not a complete runtime checkpoint or an
exactly-once guarantee: previously failed tools may already have changed external
state. Clicking Resume authorizes another model attempt and its possible charges;
normal tool approval rules still apply. No worker is resumed automatically.

Worker result reads select the assistant response by the receipt's current
activity/attempt, not the first response after the original assignment. Resume
therefore exposes the continuation's result; while that attempt is running,
the receipt carries no previous answer, error or truncation flag. Reusing a
permanent Chat for another assignment does not retarget an earlier receipt or
make it appear running. Legacy receipts without attempt identities remain
scoped to the response immediately following their delegated input.

Archived result paging and the local result panel use the same attempt
selection, including after history/store reload. Conflicting Chat/activity
identities, ambiguous attempts and missing bound results fail explicitly rather
than substituting the latest unrelated response. Original messages and failures
remain intact. This is result identity, not artifact certification: a saved
parent tool read remains historical evidence and does not by itself prove that
the worker's files or the parent's acceptance are current.

`read_chat_result` now includes a Host-generated `workerVersion` for results with
activity/attempt identities. It binds the manager and worker namespaces/Chat IDs,
receipt, activity, attempt, response identity and status, plus a SHA-256 digest
of the full saved response, error, tool evidence and Harness reports. Paging
still returns a version for the full result, not only the requested substring.
This is not a model-supplied hash or a cryptographic signature.

Parent `record_harness` validation completion and verified `report_work`
criteria citing `read_chat_result` recheck that version against the saved,
owned receipt and current worker response before committing. A new attempt,
changed result, running worker, missing archive, conflicting identity or legacy
read without a version cannot certify current acceptance. Re-read the terminal
result and validate it again; these checks never start a model or replay a tool.
Failed/ignored validation may still preserve the old evidence for diagnosis.

Synchronous Harness snapshots mark cited worker versions unchecked. Chat and
native Session snapshot readers recheck them against the owning state store,
including segmented history and archived results. Changed/unavailable/unchecked
worker evidence returns the shared lifecycle to Check / unverified even when
the managed Task is completed. This only changes the inspection projection:
original tool reads, validation reports, work-goal reports and Task/Recipe states
remain historical and are not rewritten. Inspection refreshes do not watch or
automatically rerun the worker.
`session_info.workerEvidence` also reports the current state of cited worker
evidence; its work-goal and Harness reports are still historical agent reports.

Version verification follows descendant `read_chat_result` calls explicitly
cited by each selected response's latest validation report or its matching
work-goal's verified criteria. A changed grandchild therefore invalidates
ancestor acceptance even when the intermediate response bytes remain unchanged.
Repair the chain from the changed descendant upward: rereading an unchanged
intermediate response does not repair its obsolete evidence.
Matching work-goal acceptance criteria are included in the response version's
digest as well, so replacing that dependency list invalidates old parent reads.

Each direct result verification is bounded to 32 levels and 256 distinct version
reads, including the root. Cycles, exceeded limits, missing/foreign/unversioned
descendants and unavailable archives fail explicitly, never truncate into
success. Repeated references to the same checked version share the result within
that traversal and do not create false cycles. Archived intermediate responses
provide their saved manager receipts for descendant ownership checks even after
the temporary manager Chat is removed. Verification remains read-only and does
not rewrite the archived evidence.

This follows only explicitly cited result evidence, not every delegation or
historical read. It does not check every worker file/dependency, detect unreported
external changes, or infer semantic correctness from a completed response.
File acceptance still needs explicit saved-file binding and actual checks.
Reusing an existing permanent Chat for an unrelated assignment leaves the
previous receipt scoped to its own saved response. The bounded traversal is not
a cross-process atomic snapshot or a continuous watcher.

Peers send text to a specific task-tree Chat URL and receive a delivery ID once
the inbox is saved. Only that message, sender identity and delivery metadata are
shared; there is no hidden common Memory. A busy recipient queues the message,
and a sleeping/idle recipient is woken. Delivery means queued, not that a model
has already processed it. Tree members and parent links are discoverable through
`list_workers`, with pagination. Explicit messaging and wake tools are available
only when the task-tree tool remains enabled.

Stop also works while a manager sleeps and disables its automatic wakeups; it
also stops the manager's running worker Chats. Pause, failed/cancelled manager requests,
Trash and changed sending-window context likewise prevent auto-wakes. Queued
events remain visible in saved state. Host reload does not silently replay child
jobs or resume model work in another window: send/resume explicitly in the owner
context. This implementation is not a durable distributed scheduler or a claim
that running workers survive Host shutdown. PKM's five-second supervisor detects
dead local owner processes and durably reports interruption without asking the
worker to report its own crash. PID reuse, hung processes and remote-host leases
are not inferred as crashes; long-running live activities use the review events.

`npm run test:chat-workers` verifies real controller/store/HTTP dispatch overlap,
no-poll sleep, individual completion wakeups, shared recursive limits, mandatory
expansion approval and explicit peer inbox delivery.

### Refresh and motion

Chat refresh reuses unchanged message DOM instead of rebuilding every bubble,
preserving open disclosures and avoiding unnecessary animation restarts. New
popover openings use a short opacity/position transition; hover/focus surfaces
use restrained color transitions. Reduced-motion preferences disable the new
transitions. Draft, scroll-follow and permission behavior are unchanged.

Delegating Chats use an original 16-by-16 pixel-art magic teacher holding a
book and wand. Workers use a matching wizard stirring a stationary cauldron;
a worker that delegates to its own workers becomes a teacher as well.
Manager identity comes from retained dispatch receipts, so it survives worker
archival and removal. The same roles appear in the library, selected Chat,
worker tree, delegation results and active Activity indicators.
Only running roles animate. Other states keep a static character with the
existing state color/shape as a corner badge and an explicit role/status
accessible label. Ordinary Chats keep the existing cauldron loading icon.
Backgrounded or disconnected views pause motion; reduced-motion preferences
show a single stationary pixel frame. No Minecraft or third-party art is used.

The permission control and **Allow All** sit beside **Options** in the composer
toolbar. Permission, tool, settings and memory choices open separate popovers
without moving the composer. Model selection acknowledges the click immediately
while the host loads its available models. Permissions choose a persistent
per-Session mode. **Protective** asks for the Chat's outside-workspace boundary grant.
**Read only** permits enabled workspace reads and user questions, but
withholds edits, programs, MCP and Session questions. **Ask before changes**
uses remembered scopes for PKM approval. **Allow All** skips ordinary builtin/managed PKM approvals, including approved
outside-workspace reads, but does not bypass third-party/native confirmations,
trust or special batch safeguards. Changes apply to the next request, not a running
tool catalog; read-only is not a general sandbox for providers or attachments.

An explicit permission change (including **Allow All** in a pending approval)
does not retarget an already-running request owned by this window. Its captured
tool catalog and execution environment remain fixed; live approval/read-only
checks still apply. Different sending windows, workspace/root/account changes,
or changed trust still reject execution. Queued inputs retain their original
permission/context digest and require explicit resubmission if it no longer
matches. Genuine context-change errors name the changed fields without exposing
their filesystem or account values.

### Tool-loop continuation

`personalKnowledge.apiChatLoopReviewMinutes` defaults to **30** and accepts
integers from **1 through 1440**. An activity is one submitted Chat turn, including
its model/tool rounds, not each UI Activity entry. Settings apply to the next
request. Chat asks whether to **Continue**, **Answer with current results**, or
**Cancel** only when both the active-time window has elapsed and a repeated tool
loop is detected. Time or round count alone does not fail a productive turn.
Continue grants a fresh active-time window, retaining completed results without
replaying tools. Allow All does not approve this independent decision.
The inline Chat card offers all three actions; choose Cancel or Stop to abort.
Switching Chats hides the card without approving, retargeting or cancelling it.
`apiChatMaxToolRounds` remains a legacy SDK round-review limit, not
the native Chat policy.
The optional Agent-Driven Chat `hard_tool_round_limit` is a separate,
non-renewable per-send boundary; neither a time-review setting nor Continue
can extend it. Ordinary interactive Chat behavior is unchanged.

Chat also suspects a loop after the same function returns the same result for
the same canonical arguments three times without observable progress. Object
key order does not count as progress; changed arguments or results reset that
function's repetition count. This detects repeated observable behavior, not
semantic task completion. Interleaved functions are tracked independently.
Exact wait/poll exceptions are `wait`, `sleep`, `poll`, `core.sleep`,
`mcp_pkm_chat_standby`, `mcp_pkm_api_chat_request_get`, and
`mcp_pkm_recipe_run_progress`. Legacy SDK round allowances still count these calls.

Summarize performs a final tool-free model turn, explicitly records any pending
calls as not executed, and keeps call/result IDs paired. Cancel aborts the run.
The review clock pauses for PKM user input, approvals and continuation decisions.
Output, context, individual model/tool deadlines and cancellation remain separate
boundaries. Checks run between calls, not inside a stalled in-flight tool. Native
provider confirmations are not tracked as PKM waiting states. The library's
non-interactive fallback summarizes instead of inventing user consent.

The visible Activity header combines completed/recorded steps, the current step
and its elapsed time. The recorded count is not a prediction of future task
size. Expand Activity for detailed steps, tool results and debug information.

For the historical Note follow-up error, the former small round allowance was
a concrete termination path, not evidence that no relevant Notes existed.
Use `pkm_search` and `pkm_read` for verified local reads. Native MCP tools are
invoked through `vscode.lm.invokeTool`; VS Code owns their confirmation. PKM's
Allow All skips its own prompts but cannot disable that independent host
confirmation. This distinction must be checked on the installed host rather
than inferred from an isolated model test.

Successful editor replacements record relative path, workspace index, timestamp,
SHA-256 before/after hashes and bounded `+added/-removed` counts. The response's
**Applied edits** expander sums successful edit operations, not net Git changes
or saved files. Declined/stale/cancelled edits are not counted; counts become
unknown when concurrent changes or bounded diff limits prevent attribution.
Program/MCP execution is explicitly marked as not file-attributed. This ledger
is evidence of edits, not proof that tests passed or a rollback mechanism.

For VS Code models, enabled tools also require the selected model's tool-calling
capability and the host's structured tool-message API. Unsupported combinations
fail before any tool execution; text-only chats do not require these capabilities.

File reads, edits, saves and process working directories can use absolute or
parent paths after the outside-workspace permission boundary. Physical symlink
targets are authorized before reading and rechecked after approval. Hidden/sensitive
paths and `node_modules` remain rejected, including sensitive symlink targets.
Find/search glob discovery remains workspace-local. Explicit attachments are a separate
user-authorized path. Filesystem-backed workspaces are required. Multi-root tools
accept a zero-based `workspace` index. Execution occurs on the extension host,
which is the remote machine under Remote SSH, not necessarily the desktop OS.

File operations use VS Code APIs with physical-path checks. Process launch uses
Node without an implicit shell. Linux/macOS cancellation targets the process group;
Windows uses `taskkill /T /F`. Windows `.cmd`/`.bat` wrappers are rejected: use a
native executable (for example `node.exe`) directly. Termination is best-effort;
detached descendants or remote side effects cannot be guaranteed undone.

## MCP Connections

Add a Streamable HTTP MCP URL through Agent configuration. HTTPS is required
except localhost HTTP. Embedded credentials, query strings, fragments and
redirects are disallowed. Optional bearer tokens are entered only in a native
password input and stored in SecretStorage, not conversation JSON. Choose allowed
tools explicitly; every remote call needs native approval. Servers can be disabled
or removed. To change a URL/token/tool selection, remove and add the connection.

Connections are established and closed per request. Discovery is bounded to the
first 64 tools/page; select at most sixteen per server and four servers per chat.
Duplicate identical calls are blocked within a request, and SDK reconnection
retries are disabled. A failed/cancelled remote call may already have taken effect.
Do not automatically retry uncertain operations. Recorded results are sent to the
model and saved locally; check the server's data policies before enabling it.

Only Streamable HTTP with optional bearer authentication is supported currently;
stdio, legacy SSE, OAuth and automatic reuse of Copilot/Claude MCP connections are
not supported. Ordinary model requests do not require MCP. Automatic Recipe
authoring/execution and automatic Skill extraction are not yet implemented by
the built-in Chat tools. Knowledge retrieval may read these resources but does
not execute them. These are required follow-up capabilities, not covered by
core Chat or worker-capacity acceptance. Markdown is sanitized, remote images are
not loaded, and tool results are rendered as text, never executable HTML.

## Running Input

While a response runs, **Steer** supplies text at the next model-round boundary;
completed tools are retained and the runtime does not restart the active request.
**New task** saves a separate text request in a per-Chat FIFO queue. Both actions
confirm receipt before clearing the draft and deduplicate submission IDs. Up to
20 inputs are retained. Running-time input is text-only; images stay with idle drafts.

If the current response finishes before a steer reaches a boundary, that input
remains queued for the next serialized turn. Successful completion drains the queue.
Stop, failure and reopening do not replay pending work: **Run queued inputs** or
explicitly sending another request resumes FIFO processing. Queued inputs can be
removed individually. Other Chats can run independently. A Chat owned by another
window remains read-only, and changing settings affects the next request.

Status distinguishes an animated running cauldron, green completion (including
read results), red failure/stop, and yellow user-input/result waiting/pause.
Only a never-run or otherwise idle Chat uses a green hollow status circle;
completion uses solid green.

## Native Session Questions

Enable `ask_session` through Agent configuration. Up to eight other native chats
are advertised by Session identity and title. One attempt is allowed per source
turn, including a declined attempt. Stopped, deleted, trashed, externally owned,
paused or busy targets are refused; questions are not queued. The explicit native
approval identifies the target, question and possible additional model charges.

The target retains its own model, selected context, complete history and tool
permissions. The source conversation and the target's unsent image draft are
not forwarded. A provenance-tagged user turn and stable delegation identity are
persisted in the target. Approval returns a receipt immediately; the source is
not blocked waiting for the answer. Saved results appear beside the source turn
and can be read with `read_chat_result`, at most 12,000 answer characters and
16,000 serialized JSON characters; truncation is indicated. Binary outputs stay
in the target Chat. A delegated target cannot recursively delegate. Source
cancellation does not cancel the child. Denied approval starts no child request.
Reopening reconciles saved receipts with their exact target turns, without
restarting a model. New results become unread; waiting does not lock the composer.

This is single-hop cooperation between native chats in the active extension
host, not Copilot/Claude Agent Host control, automatic wake scheduling, parallel
workers or a cross-Host background scheduler. Native VS Code confirmations remain
independent of inline PKM approvals. Charges across both Sessions cannot be
capped in credits through the public API.

## Images

Select an actual VS Code model that advertises `imageInput`, then use the image
button to choose PNG/JPEG files, or paste a screenshot/image directly into the
composer using Ctrl+V (Cmd+V on macOS). Pasted images use the same preview,
Remove action, persisted draft, validation and binary model transmission as
picked images; pasting never sends a request automatically. Ordinary text keeps
native paste behavior. Switching Chats during clipboard loading rejects the
paste rather than attaching to another Chat. There are at most two images per draft/message,
512 KB per image, 4096 pixels per side, 16 megapixels and 2 MB of image data per message or draft
bytes per conversation. MIME/type, dimensions and canonical Base64 are checked;
files are not automatically resized. SVG, GIF and WebP are not supported.

Attachments are binary `LanguageModelDataPart` messages, not image paths or text
containing Base64. Input requires a modern host with DataPart and a model exposing
image capability and token counting; unsupported combinations fail explicitly.
The text estimate excludes image tokens and is labelled accordingly. Provider
token counting checks complete image messages and tool schemas before every
call, against Context plus reserved Output. It is not billed usage or a guarantee
of the provider's internal image-token accounting.

Actual PNG/JPEG binary responses are previewed and persisted, with an explicit
native **Save image** dialog. At most two bounded image response parts are
accepted per turn. Image output is provider-dependent: the public API exposes no
image-generation capability flag, and PKM does not manufacture one or provide an
image-generation tool. The text Output guard does not meter binary output cost.
Direct HTTP image input/output and drag/drop attachments are not implemented.
Voice input is intentionally excluded.

Images, including drafts, live in the same private-permission plaintext chat and
native Session records as text, and can be included in backups/Snapshots. History
can resend complete image messages. Only explicitly chosen images are uploaded;
new attachments added during generation belong to the next request. Previews
use validated inline raster data; remote Markdown images remain blocked.

## Copilot Comparison

The public MIT-licensed `microsoft/vscode-copilot-chat` source was inspected at
revision [`5863f5a`](https://github.com/microsoft/vscode-copilot-chat/tree/5863f5a7088958050792b5dccbe8b46c6e13eccc).
Question/permission/image test patterns informed local regressions, not a claim
of equivalent implementation or compatibility with Copilot's private runtime.
Relevant references are `permissionHelpers.spec.ts`, `askQuestionsTypes.ts`,
`askUserQuestionHandler.ts`, `imageToolUtils.spec.ts` and
`executionSubagentTool.spec.ts` in that revision. A small portion of the last
suite was reviewed; the whole Copilot suite was not ported or executed.

| Capability | PKM native Chat status |
| --- | --- |
| Model picker, context/output controls, rename/status/timer | Implemented; actual catalog, no guessed model identities |
| Chat Memory and typed knowledge retrieval | Dual knowledge retrieval using the enabled model, explicit lexical fallback and relevance feedback; bounded rule-based Chat Memory; Top 10/20 source previews and invocation receipts |
| External Markdown Skills and explicit attachments | User-authorized snapshots, separate from Chat Memory |
| Workspace/outside read/edit/save and program execution | Bounded builtins, physical-path checks and Protective/Ask/All policy |
| User question UI | Sixth builtin; choices/free text, dismissal/cancellation tested |
| Session questions | Seventh builtin; approved single-hop native cooperation only |
| MCP tools | Explicit Streamable HTTP connections; no inherited Copilot tools/OAuth/stdio |
| Permissions and loop escape | Protective/read-only/ask/Allow All, persistent Pause/Resume, deadlines/round limits |
| File-change evidence | Per-response successful edit counts/hashes; no net Git diff or process attribution |
| Images | Gated native binary input and actual response display/save; no direct HTTP vision/generation tool |
| Copilot execution/search subagents and auto-wake | Not implemented; Session questions are not an equivalent |
| Terminal interaction, debugger/test/diagnostics/browser tools | Not built in; explicitly configured MCP may expose separate tools |
| Automatic context compression, cumulative credit cap | Not implemented; optional reported credits are accounting, not a prepaid cap or remaining quota |
| Voice | Intentionally excluded |

There is no honest percentage of "all Copilot functions" from this partial
review. Seven PKM builtin names do not mean seven Copilot-equivalent workflows.

## Validation

`npm run test:api-chat` builds the assets and runs transport, storage and
controller tests using temporary stores, fake credentials and mocked boundaries,
including VS Code model discovery, routing, native text/tool/image parts,
permissions, pause, native questions, image budgets, evidence persistence and cancellation.
It also runs real temporary filesystem/process tests and a local HTTP MCP fixture.
Linux execution is validated; Windows/macOS runtime and installed-extension checks
still require their respective hosts. Cross-platform interfaces are implemented,
but this is not a claim that those hosts have already passed the suite.
The current source build script uses POSIX commands; Windows source builds need
WSL/Git Bash. This does not change the packaged extension's runtime adapters.
After building, `node tests/test-api-chat.js --memory-controller-only` runs the
existing integrated Chat Memory controller fixture, including real Python/SQLite,
history restoration, failure receipts and History off. Running the exported
`test-chat-memory-controller.js` helper alone does not execute this fixture.
`node --test tests/test-account-development-task-queue.js` exercises genuine
retained-kernel account execution, including `/manager` role selection through
the native presentation route, an actual enabled Project, scoped checkpoints,
canonical worker receipts and clean-restart submission deduplication. Its
synthetic platform dismisses completion notices through the normal reply route;
it never converts a notification response into execution approval or acceptance.
`node tests/test-api-chat.js --preview` serves an ephemeral localhost UI fixture
for browser checks; it is not a live model chat. Stop it after verification.
Live provider authentication, VS Code's consent dialog, actual model responses
and installed-extension behavior require a separate local host acceptance check.

### Independent Node composition

`src/chat/portable-api-chat.ts` exports `createPortableApiChat(options)`. It
constructs the **same `ApiChatView` business controller**, HTTP inference/tool
loop, context planner and canonical `ApiChatStore`; it is not a second Chat
engine or a VS Code module substitute. Importing it does not load `vscode`.

The owning application supplies these real ports:

- `context`: installation path, private application-storage path, workspace and
  global state (`get`/`update`), secret storage (`get`/`store`/`delete`), and
  disposable subscriptions.
- `authorization: { root, assertCurrent }`: an **already authorized**, existing
  Knowledge Root and its live custody check. The factory does not adopt a Root,
  register an account, acquire custody, change permissions, or start a service.
- `workspacePaths`, `isTrusted`, `configuration`, `dialogs`, and `render`.
  The render callback can use the existing `host/chat-renderer.renderChatPage`;
  the owner remains responsible for resource serving and browser authentication.
- `retrieval`: the existing typed `ChatKnowledgeRetriever`, including source
  validation where available. No ambient/global Root fallback is installed.

The returned controller supports `attachBrowserView(view)`, whose callback
accepts the canonical browser messages, and `agentControl(operation, args)`.
The owner supplies its normal managed-writer admission with
`setHostWriterObserver` and owns process lifetime and shutdown. Closing a
browser view does not dispose the business controller.

New portable Chats expose the existing controller-owned `session_info` tool.
Native editor tools, desktop commands, native model providers, native Actions
and native MCP provisioning are not emulated: requesting an unbound facility
fails explicitly. An owner may bind real `builtinTools`/`actionRequest` ports.
`memoryPython` can explicitly select the runtime used by the existing Memory
Engine; an API memory-model setting is also necessary when no native model
provider is bound. Without it, derived memory is unavailable, rather than a
fabricated success; ordinary persisted Chat history remains canonical.

`node --test legacy/tests/test-portable-api-chat.js` (from the repository root)
source-isolates the real controller without writing shared build output. Its
synthetic-only fixture verifies local HTTP inference, canonical tool execution,
shared HTML rendering/state publication, continuation after browser disconnect,
and readback in a fresh Node process. It also checks native-capability refusal,
custody revocation, and automatic recall of a newly steered topic before the
next model round, with stale automatic references excluded. Each changed
steering batch recalls once; retrieval guards, source checks, permission gates,
input budgets and receipts remain in the canonical controller.