# Unified Core and UX redesign

Status: architecture and delivery draft; not an implementation or release claim.

## Confirmed direction

- One PKM product, one canonical checkout and one authoritative writer per Root.
- Rust is the target independent Core. TypeScript remains a thin frontend and
  VS Code integration layer, not a second domain engine.
- Redesign the product information architecture and operational visualization,
  not merely the existing Chat toolbar.
- Provide four distinct capabilities: Chat messaging, lifecycle callbacks,
  programmatically enforced registration, and inspectable relationship views.
- PKM Chat implements bounded slices; the manager reviews and independently
  verifies deliveries. Do not disturb the current full-Chat-regression task.
- Previous implementations belong in Git history/branches, not permanently
  maintained parallel runtimes or installed experimental products.

## Backend topology and platform boundary

The confirmed product target is **one Backend per machine and OS account**, not
one per VS Code window, browser, workspace or knowledge Root. All local clients
attach to that Backend. It may own multiple Root sessions and supervised child
processes; each Root still has exactly one admitted writer. Account-wide service
discovery is not Root authority, and knowing an endpoint is not authorization.
Root and actor scope must be checked on every operation.

VS Code and Browser consume the same canonical UI, including Chat. Closing a
client detaches its view, not the Backend, another client's session or accepted
work. The account-level service identity must survive client/window and platform
version changes. Updates require coordinated admission/drain and immutable
runtime generations, not overwriting files used by a running owner or launching
a second writer. Reuse existing standalone-host, custody, process supervision and
receipt mechanisms rather than creating another domain engine.

Portal connects Backends across machines. The target remote mode binds ordinary
file, command, environment and debugging operations to one explicit execution
context: target Backend/account, authorized Root, working directory, environment,
session and authority generation. Tools should not require agents to construct
special SSH-like commands for every operation. This is a target contract, not a
claim that the current Portal provides transparent remote execution.

The selected target must remain visible. In-flight work stays bound to its
original target when the UI changes mode. A disconnected remote target must
report unavailable/unknown outcomes, never silently execute locally, reroute to
another machine or replay effects. Reconnect may restore observations and
sessions, not infer an operation failed. Transport credentials remain in platform
custody; remote mode does not imply consent, cross-Root authority or secret
disclosure to the agent.

| Tier | Responsibility | Distribution boundary |
| --- | --- | --- |
| Platform core | Connections, Portal/SSH, secret custody/rotation/sharing, servers, ports, multiprocess lifecycle and shared UI framework | Updated with major platform releases; cannot be replaced or disabled through marketplace apps |
| System apps | Skill, Note, Script, Env and Automation; preserve existing preinstalled Chat during migration | Preinstalled applications; maintenance and execution authorization remain distinct |
| Optional apps | Research, Prompt and Retrieval modules | Install only when selected; dependencies must be explicit, not implicit platform requirements |

Apps may contribute content and views through platform-owned contracts. They
cannot replace the shared shell, own transport credentials, control the backend
lifecycle or grant themselves execution/debug permissions. Trusted Node plugins
still run with OS-user permissions: the existing subprocess boundary is fault
isolation, not a sandbox against malicious code.

### Current bounded migration

The compatibility application policy no longer lets marketplace selections
disable the `automation`, `collaboration` or `developer-tools` groups. Those
legacy settings are normalized without enabling unrelated optional apps or
removing data. Script is independent of the optional Prompt surface. Shared
Browser/VS Code Applications separates protected platform services from
preinstalled system-app management and optional/local applications.

This does not make the legacy grouped implementations independent app packages,
remove trust/consent/MCP-domain guards, or finish the target Backend. Research
and full Retrieval runtime/dependency optionality remain to be extracted; the
existing Skill Router toggle is not proof of that extraction. The existing
per-Root Sync service and shared retrieval worker are supervised subsystems,
not evidence that all business execution already has one account-wide owner.

### Account-level process ownership increment

Source Sync and native compatibility service startup now goes through a single
account-scoped platform supervisor, rather than each window independently
spawning detached service owners. Its default private state is
`~/.pkm-platform/backend`, outside extension installations, workspaces and Roots.
Linux uses an account-scoped abstract Unix socket; Windows uses a named pipe.
The existing private-file and lifecycle-lock mechanisms are shared with Sync.
The OS listener is the final singleton admission gate, including startup races.

The supervisor runs a content-addressed snapshot of its complete small
coordinator payload. A different coordinator build cannot launch work through
the running generation or start a parallel Backend; an explicit idle stop is
required before switching. Its durable account ID survives restarts. A bounded
journal records each canonical Root's filesystem identity, subsystem and process
launch receipt, but never stores subsystem environment variables or credentials.
Only platform Sync/native service launches use this internal interface; app
contributions do not become platform lifecycle authorities.

Root services remain supervised child processes. Their existing custody,
writer fences, native predecessor drain, permission checks, business journals
and uncertain-effect handling are unchanged. The account-level launch record is
not Root authorization or evidence that a business operation completed. Client
detach does not kill a child; platform stop refuses active or unobserved work.
Observed child exit permits a subsequent Root-owned admission, not replay of its
operations. After a supervisor crash, unobserved launches remain action-required;
live workers are not automatically adopted and no receipt is inferred clean.

The shared account-management command supports explicit receipt review after
a recorded process exits. It binds the reviewed Backend PID, Root inode and
launch request, persists an audit reason, and never infers business success.
Live/unverified processes, missing process identity and stale reviews remain
blocked. Acknowledgement does not clear domain custody, adopt a worker or replay
an operation. Idle stop is fenced to the reviewed coordinator identity.

Isolated acceptance exercises independent client processes and distinct Roots
using one platform PID, exclusive same-Root/subsystem admission, native admission
IPC, work completing after client detach, account identity and receipt retention
across restart, exact-build fencing, and supervisor crash without mutation
replay. Actual Sync clients also exercise the account-owned children. Browser
acceptance still uses the real shared UI and Chat handlers.

This is process-ownership migration, **not the completed account Backend
cutover**. Existing installed owners are not silently adopted. Full browser
presentation and legacy business/configuration/credential ownership still
depend on the Extension Host; account-level supervised launch does not make
those resources independent. Persistent full Browser access after the last
VS Code window closes, independent app packaging and Portal remote execution
contexts remain delivery gates. Validate them in isolated state before installed
cutover, including target switches and disconnects during execution/debugging.

The canonical Chat controller now exposes explicit owner-supplied Node ports
and an authenticated shared-Browser composition with no `vscode` runtime import.
Its account-owned `application-host` launch remains alive after all Browser and
launch clients detach. Exact live receipts permit attachment to that process,
not new admission, adoption or inference replay. Isolated acceptance proves
proactive Note evidence in real HTTP inference and fresh-process durable
readback. Root custody/configuration/secrets are still supplied by the embedding
owner; Chat-only composition is not full product or installed-owner migration.

## Evidence and limits

The current backend is TypeScript; no Cargo manifest was found in the canonical
checkout during this planning pass. Python computation remains present.

Existing mechanisms are starting points, not proof of the target design:

- [Client contracts](../clients/vscode/contracts.ts) already expose Chat events
  and Manager progress operations.
- [Client continuity](../clients/vscode/README.md) documents cursor gaps,
  identity binding, pending writes and server-owned Chat history.
- [Managed Task foundation](./managed-chat-task-foundation.md) documents the
  existing SQLite owner, receipts, separated storage and recovery boundaries.
- [Chat controller](../legacy/src/chat/api-chat-view.ts) contains worker
  messaging and Portal review delivery. Their authorization and recipient scope
  must be assessed before reuse; Portal notifications are not a general external
  MCP completion hook.

The external Copilot manager's supported notification reception and automatic
wake capability are unverified. A server emitting an MCP notification alone is
not acceptance. Do not bypass this gate with private sockets or fabricated user
messages.

## Target ownership

The initial Host extraction keeps the current business owner unchanged. Shared
browser lifecycle, request-scoped presentation ports, browser content/events and
the canonical Chat renderer now run without the VS Code runtime; the extension
consumes them through native adapters. Plain-Node transport/presentation tests
and the real Extension Host browser regression cover different boundaries.
This does not qualify independent Chat/business execution or authorize a second
Root writer. Further composition must reuse existing standalone-host/custody
mechanisms and preserve the Rust Core target below, not start another domain
engine or maintain another UI.

| Component | Owns | Must not own |
| --- | --- | --- |
| Rust Core | Domain state, Chat/Task lifecycle, durable messages, subscriptions, receipts, delivery state, authorization enforcement and relationship projections | VS Code UI objects or implicit permission grants |
| VS Code TypeScript bridge | Native model/tool calls, account and workspace identity, SecretStorage, native consent, lifecycle binding | A second scheduler, database writer or independent business state machine |
| Web UI | Navigation, presentation, input, accessible graph/list/timeline views | Authoritative task state, callback creation by inference or direct database writes |
| Manager adapter | Authenticated event reception, acknowledgement and supported session wake | Automatic task replay or approval on the user's behalf |

Core distinguishes durable authority from bridge liveness. A disconnected bridge
must produce an explicit unavailable/interrupted observation; it must not pretend
the native model or tool operation was rolled back.

Use versioned, transport-independent contracts. Determine the concrete Rust
transport during the vertical slice: verify local authenticated IPC, cancellation,
backpressure and platform packaging before choosing libraries or bindings.
Do not introduce a new UI framework or native FFI solely to start the rewrite.

## Messaging and lifecycle callback contract

### 1. Explicit messaging

An authenticated sender targets a Chat or an admitted manager endpoint. Messages
carry stable IDs, scope, sender identity and correlation to a task where applicable.
Being able to message another Chat does not authorize running it, reading all its
history, crossing Roots or bypassing recipient permissions.

Message receipt and model execution are separate events. A system signal is not
a human instruction. Apply bounded queues and explicit overflow/rejection states.

### 2. Callback registration

A subscription binds an exact task/request, recipient, selected event kinds and
authorization context. Terminal events include completion, failure, cancellation
and interruption. Waiting for approval is a separate nonterminal event.

Support both dispatch-with-subscription and registration against an existing
request. The latter must atomically observe terminal state and enqueue any
applicable event so completion cannot race registration.

### 3. Runtime enforcement

For managed dispatch requiring a callback:

1. Validate recipient admission, permissions and event contract.
2. Commit task acceptance, callback binding and operation receipt atomically.
3. Only dispatch accepted work after this commit.
4. Return actual request/subscription IDs. Invalid binding means explicit
   rejection without dispatch, not successful work with a missing callback.

The agent does not implement these steps by remembering tool-call order.
The program enforces them. An agent's text saying "registered" is not evidence.

Commit each lifecycle transition with its durable notification outbox entry.
Deliver at least once with event-ID deduplication, bounded retry/backoff,
acknowledgement and restart reconciliation. Transport retry is not task retry.
Separate endpoint-received acknowledgement from manager-handled acknowledgement.
Never promise exactly-once external side effects.

Recipient expiry, revocation, unreachable endpoints and retention exhaustion are
visible states. Resume delivery from an acknowledged cursor; expose gaps and
reconcile authoritative state rather than silently dropping events.

Normal manager workflow contains no sleep/poll watcher. If an external host
cannot support wake, report that unsupported boundary; do not disguise polling
as completed push support.

### 4. Relationship visualization

Read relationships from persisted identities and edges, not generated summaries:

`manager -> delegated task -> Chat attempt -> subscription -> recipient`

Attach actual message, lifecycle event, delivery and acceptance records.
Task completion, signal delivery and manager acceptance remain distinct.

## UX redesign scope

Design the whole product navigation once, then replace bounded surfaces:

- **Work overview:** active work, waiting decisions, failed deliveries and
  acceptance pending; prioritize actions instead of raw logs.
- **Chat workspace:** conversations, current Task/attempt and model/tool activity,
  with direct links into the same underlying operational records.
- **Orchestration view:** switchable relationship graph, accessible table and
  event timeline; selecting an edge opens its callback/message/receipt details.
- **Knowledge and applications:** preserve existing entry points and workflows;
  inventory them before navigation changes rather than dropping less-used domains.
- **Runtime view:** actual installed/selected build, connection generation,
  bridge health and drain/switch blockers. A running connection is not proof of
  a healthy task.

Use a shared information hierarchy, spacing and interaction system. Keep action
buttons compact and icon-based with localized hover/focus descriptions and
accessible names, following the user's existing UI principle. Important failures
and required decisions must remain discoverable without hovering.

Preserve VS Code theme integration, keyboard navigation and narrow-panel use.
Large graphs require bounded loading and filtering; do not render all history at
startup. The table/timeline is a first-class alternative, not a screenshot of a
graph. Visualize unknown/stale evidence explicitly instead of showing green
success. Destructive actions still require their existing authority and review.

First design deliverables: navigation map, state vocabulary, and wireframes for
work overview, Chat, orchestration details and runtime diagnostics. Review these
before broad UI implementation; no cosmetic-only acceptance.

## Delivery order and acceptance

| Gate | Deliverable | Required evidence |
| --- | --- | --- |
| 0 | Finish existing Chat regression repair | Exact full oracle exits 0; independent manager run; no skips or increased timeout |
| 1 | Capability/data/UI inventory and versioned contracts | Existing operations and approval boundaries mapped; reuse candidates identified; navigation/wireframes reviewed; actual external manager wake feasibility demonstrated |
| 2 | Rust vertical slice in a disposable Root | Real dispatch + atomic subscription, terminal event, durable delivery, actual manager wake and relationship read model; no production cutover |
| 3 | First redesigned operational UI | Real persisted graph/table/timeline and error/approval states; keyboard, theme, narrow-panel and large-history checks |
| 4 | Incremental Core migration | Chat, task, messaging and callback domains migrated by parity gates; domain-by-domain plan for knowledge, retrieval, computation, sync and collaboration |
| 5 | Installed cutover and retirement | Supported OS packaging, migration/restart recovery and current-data parity; exactly one admitted writer; remove replaced runtime/build dependencies |

Until Gate 2, any enhancement to the current TypeScript engine is an explicitly
bounded bridge delivery, not a second permanent implementation. Keep contracts
and conformance fixtures reusable; do not implement two full callback engines.
Performance targets and supported-OS matrix must be agreed from measured baseline
before making Rust performance or portability claims.

## Failure tests and migration safeguards

- Fast completion before dispatch returns; registration after completion.
- Invalid/missing callback recipient: no task dispatch.
- Crash before/after acceptance, lifecycle commit, delivery and acknowledgement.
- Duplicate/out-of-order signals, disconnect, recipient expiry/revocation and
  unavailable manager wake, without a duplicate task or permission escalation.
- Tool/native-effect outcome unknown: retain receipts and forbid blind replay.
- UI reconnect/cursor gap: refresh snapshot and show missing-event evidence.
- Wrong account, Root, host generation or stale permission epoch: reject.

Do not allow old and new engines to write the same Root simultaneously. Validate
Rust against disposable copies and read-only comparisons; admission and schema
compatibility are prerequisites to actual cutover. Preserve durable user data,
permissions, receipts and unknown outcomes. Do not silently relocate data.

Code rollback uses Git/build selection. Data rollback requires a verified
compatible schema or an explicitly quiesced backup/restore procedure; changing
branches alone is not data recovery. Never delete user data or shared runtime
bytes as a shortcut to passing acceptance.
