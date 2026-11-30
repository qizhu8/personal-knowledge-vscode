# Tests

## Standard entrypoint and lifecycle

`npm test` runs the complete `ci` profile: framework, component and isolated
process/I/O regressions. It is not the release gate and does not silently admit
native hosts, live SDK/model requirements or browser runtimes. Use `test:quick`
for the short developer loop. The source catalog includes the memory-engine
module tests, standalone assertion scripts, helpers, pipeline controllers and
manual cases; it is not a list of a few hand-picked npm aliases.

```sh
npm run test:list
npm run test:check
npm run test:quick
npm run test:inventory > /tmp/pkm-test-inventory.json
npm test -- --suite framework
npm test -- --profile browser
npm test -- --profile qualification --admit-qualification --admit-native --admit-external
npm test -- --domain runtime
npm test -- --suite test:chat-context
npm test -- --file tests/test-version-order.js --timeout 60
npm test -- --file tests/runtime/test-diagnostic-log.py --test-name DiagnosticLogTest
npm test -- --profile ci --jobs 2 --json
```

### Inventory, admission and selection

The catalog reads Node syntax with the installed TypeScript parser and Python
syntax with stdlib AST. It never imports Python test modules during discovery.
Visible source entries have a role, language, owner domain, layer, dependency
evidence and content hash. Hidden generated fixture workspaces and `__pycache__`
are outside source discovery; they are neither deleted nor counted as tests.
Existing npm suites, prerequisite hooks and referenced controllers are audited
for missing paths and cycles. Case/data/helper/controller/host-actor files cannot be
selected as test programs.

Capabilities follow imports and local helpers, not words such as `windows` or
`browser` in filenames: VM Windows fixtures and synthetic DOM clients remain
ordinary regressions. Dynamic Playwright loaders and explicit native/SDK/model
requirements are conservatively admitted separately. These are execution
requirements, not proof that a live provider or production host was qualified.
Domain labels prefer imported source ownership and fall back to naming.

Profiles:

| Profile | Scope |
| --- | --- |
| `audit` | Inventory/entrypoint validation only; no assertions are claimed |
| `quick` | All framework checks, core checks and the 13 Runtime regressions |
| `ci`, `regression` | Every framework/component/integration test file |
| `browser` | Every independently runnable browser file, with managed preview bindings where required |
| `runtime` | All safe Runtime-domain regressions, not just the four reorganized files |
| `sync` | Existing coordinator wrapper plus PKM service regressions |
| `native` | Native files and native npm wrappers; explicit admission required |
| `qualification` | Files requiring historical VSIX/root/SDK assets or explicitly supplied Conda installations/caches; never synthesized |
| `release` | Existing `npm run test:release`, including its mandatory pretest hook |

Use one profile, or explicit `--file`/`--suite` selectors, or `--domain`/`--layer`.
Historical qualification is identified from explicit environment-input contracts,
not failing results or filenames. It requires `--admit-qualification`; missing
declared inputs block execution. Mixed files containing both ordinary and
historical cases are admitted as a whole; their ordinary assertions are not
silently claimed by CI. Native/live admission remains separately required.
`--dry-run` prints the executable plan without running it. Duplicate selected
entries run once; overlapping historical wrappers retain their own semantics.
An empty selection, unmatched Node test-name filter, zero-test Node runner or
all-skipped file is a failure, not a green run. Partial skip counts are reported.
Standalone programs and opaque legacy wrappers are explicitly counted as
`opaqueTasks` when they do not expose a native case-count protocol.
Native case totals currently aggregate passing test files; failed files remain
explicit task failures and are not claimed as verified passing-case coverage.

### Execution and resources

Independent jobs default to two, with `--jobs 1..4`; browser and retrieval
resources are serialized within the run. This is not a shared-host exclusive
lease. Selected Node files use one test-file worker and TAP. Existing specialized
wrappers retain their command ordering and mandatory hooks. Per-file deadlines
default to two minutes, browser files to ten minutes and wrappers/native files
to thirty minutes; `--timeout 1..3600` overrides test execution, not build setup.
JavaScript keeps Node's runner. Python uses `PKM_TEST_PYTHON`, then `PYTHON`, then
`python3`, with bytecode disabled; the supported CI environment uses Python 3.11.

The normalized entrypoint currently requires Linux x86-64/AArch64, a non-admin
user, Python 3.8+, kernel pidfd support, user/PID/mount/network namespaces, and
unprivileged OverlayFS.
Unavailable isolation fails explicitly; it never falls back to shared-machine
execution. The existing UID-preserving private-host namespace implementation is
shared with this framework.
Only the invoking UID is mapped. Other host owners, including root, appear as
the namespace overflow UID; tests requiring real root-owned executable
attestation cannot use these namespace results as host qualification.

Each plan owns repository-external scratch directories. A required full build
runs with a compatibility `.migration-test-work` parent inside its private
checkout; the deleted host directory is never recreated. Retrieval work is
bound to each case's owned temporary directory, never an inherited data path.
Compiled Root/extension paths are bound to the current source build, overriding
stale inherited paths. Selected Next-source cases additionally compile
`next-server`; runtime-package cases reuse the existing source staging helper.
This preparation neither refreshes migration provenance nor restores archived
test environments. Compilation/setup failure blocks the plan.
Install both locked Node environments with `npm ci` and
`npm ci --prefix next-server --ignore-scripts` before source-fixture CI runs;
the GitHub workflow does this before isolation. The runner does not install
dependencies inside a test.
The full build
runs once in a preparation layer; every test gets that layer as a readonly
lower directory and its own writable copy-on-write checkout. Tests cannot poison
the build for later jobs. Wrappers which already build do not receive an extra
bootstrap build; the release pretest hook owns its full build.
`--no-build` explicitly selects existing artifacts and is labelled in the report.
Source files and dependencies are not copied into duplicate full workspaces. Existing
hardcoded `.migration-test-work/`, `tests/.fixture-*`, build and cache writes go
into the disposable layer; host Git/file watchers see no generated fixture tree.
Builds performed inside a suite do not update the host checkout's `dist/`.
Temporary directories follow the per-run `TMPDIR`/`TMP`/`TEMP`. Shared development
tool caches remain separate; do not use production data or credentials as fixtures.

Private namespace processes, including detached fixture daemons, stop before
cleanup. A pidfd/subreaper supervisor detects coordinator death, terminates and
reaps only managed descendants, then validates registered directory identities
before crash cleanup. It never scans or terminates unrelated host processes.
Success, assertion failure, timeout and cancellation all reclaim the
owned scratch tree. Permission-denied fixture directories are unlocked only
after test execution and process shutdown, not during assertions. Ownership
changes or cleanup errors fail the run and identify the retained directory;
no broad stale-directory sweep or unrelated process termination is performed.

Passing runs retain no logs or scratch data. This is not a complete filesystem
or credential sandbox: fixtures must not use production data. Killing the
supervisor itself may retain scratch data; unknown or changed ownership always
requires explicit inspection rather than a stale-directory sweep.

Failures overwrite one
`last-failure.json` per checkout under `~/.cache/pkm-tests/`, with bounded output
tails and a total size of at most 64 KiB **for the entire run**, not per failure.
Each stdout/stderr stream retains at most 16 KiB. The report preserves every
task's SHA-256 reference and outcome (`p/f/b/c/t/e`: passed, failed, blocked,
cancelled, timed out, cleanup error); references resolve against inventory IDs.
At most eight failures get expanded diagnostics, and `omittedDetails` explicitly
counts omitted detail records without hiding failed identities. Completed-at
timestamps distinguish the retained last failure from a later passing run.
`PKM_TEST_REPORTS` may select another
repository-external report directory. Full environment archives and successful
test transcripts are not retained.

### Package/release and CI

The Marketplace runner installs Xvfb and downloads its pinned startup-test VS
Code into `runner.temp` before entering the private-network test environment.
Local runs must provide existing native/offline resources themselves; the
framework never downloads historical archives, models or credentials.

`npm run package` uses the same supervisor, shared build, resource scheduler and
bounded report. Group commands remain serial; declared Node test steps use one
test-file worker. Packaging is a final dependency stage: any failed/blocked/
cancelled group prevents it. The existing package script still verifies the
VSIX, and only the freshly generated requested VSIX is exported to the checkout;
build/cache/fixture trees are reclaimed. A selected group or `--no-package`
does not package. `PKM_GATE_CONCURRENCY` must be `1..4` (default `2`).

Native or external-requirement selections require `--admit-native` and/or
`--admit-external`. Admission does not enable network access or qualify a live
host. Preload offline VS Code/Chromium/model resources in an appropriate test
environment; the runner never installs dependencies, downloads models or
falls back to uncontained execution.

```sh
npm run package -- action-builtins --no-package
npm test -- --profile release --admit-native --admit-external --jobs 1
```

The [test workflow](../.github/workflows/tests.yml) runs inventory/framework gates
and complete CI/browser profiles on a Linux isolation-capable runner.
[Marketplace](../.github/workflows/publish-marketplace.yml) runs the supervised
original release lifecycle before packaging/verification/publishing. Both use
[requirements.txt](requirements.txt) and upload only bounded failure summaries.
The [three-platform Sync matrix](../.github/workflows/github-sync-coordinator.yml)
retains its native Windows/macOS/Linux commands; Linux namespace support is not
substituted for native platform coverage.

Direct legacy commands below remain available for their documented specialized
workflows, but only the normalized entrypoint provides this lifecycle. Isolated
fixture results **do not qualify production takeover, real shared-host exclusion,
native installed upgrades, live-provider behavior, or Windows acceptance**.
Keep those gates separate and do not refresh historical provenance pins from
these runs. The same framework can live at the `pkm-v5` root; its `legacy/`
compatibility snapshot is not edited or treated as the active test framework.
- Chat Activity diagnostics: after building, `node --test --test-name-pattern='Activity distinguishes|historical running|running activity|model activity uses' tests/test-chat-activity-browser.js` verifies explicit permission/tool/terminal states, exact failure visibility, elapsed waiting without execution requests, unconfirmed historical attempts, retained disclosure behavior and compact model labels. This is a rendered-state contract, not a live model/remote-process health gate. Run the full Activity suite separately; targeted success does not supersede unrelated full-suite failures.

- Built-in Applications: after `npm run build`, run `node --test tests/test-application-center.js`. The focused fixtures exercise new/existing-profile migration, explicit selections, stale changes, pending guarded reload, actual optional startup/entrypoint gates, MCP-domain intersections, and Chromium-rendered center/navigation. Use existing `PKM_PLAYWRIGHT_PATH` and `PKM_CHROMIUM_EXECUTABLE` when test tools are externally managed. These fixtures do not certify installed-host activation, live cross-window custody, or independent downloadable applications.
- `npm run test:startup` additionally checks genuine core-only and explicitly enabled optional applications in a verified, isolated VSIX fixture. Core Chat must admit its bundled plugin; disabled Action commands must refuse execution rather than merely disappearing from navigation. The runner uses the canonical packager with an explicit temporary `--out` path and owner-controlled extraction; deployed/historical VSIX archives are not overwritten. The optional-applications scenario retains the genuine Recipe Intent editor/save workflow.

- Release theme matrix: after `npm run build`, run `node --test --test-concurrency=2 tests/test-chat-activity-browser.js tests/test-native-harness-browser.js tests/test-panel-instances-browser.js tests/test-native-harness.js`. The browser fixtures share four VS Code palettes from `ui-theme-fixtures.js`: dark, light, high-contrast and high-contrast-light. Checks include theme foreground pairing, native control color schemes, visible/unobstructed Send, settings containment, reachable Dashboard tabs and narrow Panel controls after explicitly collapsing its category sidebar. Set `PKM_RELEASE_UI_SCREENSHOT` to capture the Chat/Dashboard theme fixtures. These are deterministic rendering tests, not a full accessibility certification.

- Model settings readability: `node --test tests/test-chat-activity-browser.js tests/test-persona-profile-browser.js tests/test-persona-profile-ui.js tests/test-ui-build-artifacts.js` after a full build verifies long Profile-button text containment, checkbox sizing, labels not intersecting inputs, horizontal bounds at 1280/390/280px, and unchanged History message dispatch. Set `PKM_SETTINGS_SCREENSHOT` to capture those settings fixtures.

- Four-diagram Dashboard: `npm run test:chat-report-ui` covers the shared fixed 2 x 2 thumbnails, four detail tabs and thumbnail-to-tab selection, keyboard navigation, compact Harness arrows and evidence inspection, category-only retrieval blocks (no item hashes or labels), and desktop/narrow-window parity between Visualization and standalone Agent Sessions. `PKM_RING_SCREENSHOT` and `PKM_VIS_WINDOW_SCREENSHOT` optionally capture the deterministic browser fixtures.

- Automated JavaScript and Python regressions live here and in domain folders such as `runtime/`.
- Manual test matrices and behavioral cases live in `cases/`.
- Retrieval-first Chat context uses the [context test matrix](cases/CHAT_CONTEXT_TEST_CASES.md). Run `npm run test:chat-context` for executable context regressions and mechanism checks. The current core suite passes; real encoder, installed-host, live-model quality, and broader platform acceptance remain separate gates, not results inferred from offline fixtures.
- Run the real Extension Host startup smoke test with `npm run test:startup`. It uses VS Code 1.90.0, verifies activation, command registration, Panel creation, and the Webview ready handshake. The first run downloads the test instance; Linux hosts require `DISPLAY` or Xvfb.
- Run the full release gate with `npm run test:release`.
- Directly running every top-level test file is not a substitute for the release wrappers or their prerequisites. `test-recipe-browser-ui.py` requires a preview server; `node scripts/run-recipe-browser-ui-test.js` starts and cleans up its own isolated server. For `test-agent-snapshots-browser-ui.py`, start the synthetic release preview and pass `--url http://127.0.0.1:4178/?view=agentSnapshots` explicitly (its standalone default uses a different port). Retrieval serving/solution Python tests require a dependency-complete retrieval interpreter and the pinned engine; `resources/retrieval_runtime.py` exposes `activate_engine()` to verify and activate the bundled wheel before importing the tests. The real encoder feedback gate also requires `PKM_RETRIEVAL_TEST_PYTHON` and `PKM_RETRIEVAL_TEST_MODEL` pointing to existing offline resources. Missing prerequisites must be reported, not silently counted as successful tests.
- `npm run test:browser:full` includes Router learning, feature introduction, local Portal transport, and two-machine Git fixtures in addition to Chat, Recipe, and Extension Host startup. These local fixtures are not real GitHub ACL, paid-model, or cross-platform acceptance.
- `npm run test:retrieval-learning` verifies persisted HTTP-worker calibration and cutoff behavior, the rendered graphs and polling lifecycle, read-only observation, and generated FastMCP stdio feedback/limit contracts. It requires the existing Playwright/Chromium test environment and FastMCP Python dependencies; set `PYTHON` / `PKM_RETRIEVAL_TEST_PYTHON`, `PKM_PLAYWRIGHT_PATH`, and `PKM_CHROMIUM_EXECUTABLE` when using externally managed test tools.
- After building, `node --test tests/test-chat-online-learning.js tests/test-chat-context-contracts.js tests/test-chat-retrieval-integration.js` and `python -B tests/test-retrieval-learning.py` verify the opt-in pre-answer selector: explicit negatives are absent from actual answer payloads/manifests, unknowns remain available, usage includes the selector, and only explicitly judged delivered sources train. HTTP tests cover partial labels, user overrides and unavailable/failing paths; the real-encoder audit remains a separate offline-resource gate. These contracts do not prove model label accuracy, net token savings or improved retrieval quality.
- Source ownership and migration checks are described in [Source Ownership](../docs/source-layout.md). They run in postbuild and the UI artifact gate.
- Stored Memory observation: `npm run test:memory-engine` covers real Python/SQLite reads, provenance, scope rejection (including forged ID prefixes), persistence and unchanged LRU/change streams. After a full `npm run build`, run `node --test tests/test-chat-context-contracts.js tests/test-visualization-window.js tests/test-visualization-window-browser.js tests/test-native-harness-browser.js` for the scoped bridge, missing-database no-create behavior, original-source revision checks, actual-level pyramid, statement paging, sent-versus-prepared manifests, organization errors and narrow-window rendering. Visualization browser tests also cover immutable User/Agent Profile snapshots, exact-hash sent-round proof, absent Profile records, and empty retrieval-tail preservation. `python tests/test-chat-visualization-ui.py` verifies direct window entry without an inline panel, draft loss, model calls or cross-Chat targeting. These are deterministic local/browser tests, not a new semantic-quality or paid-model acceptance. The memory-engine command runs plain `tsc`; rebuild full bundles before packaged-host checks.
- Chat debugging follow-ups keep a bounded mandatory ledger of recent executed-tool identities instead of relying only on optional lexical recall. Context regressions also check the configured model/host boundary, History-off exclusion, no side-effect replay and the existing measured 8192-context eviction thresholds. These are deterministic contracts, not a claim that every live model will choose the right diagnostic command.
- The context/controller suites also exercise bounded HTTP and native VS Code debug completion, actual local log/process diagnostics, precise blocked outcomes, cross-process queue editing holds, active-request completion while editing, ordered single-request batches, and oversized-batch preservation. The activity browser suite verifies INFO-only tokenizer classification, hidden input/output counting rows, editor focus, restored drafts and rejected-save/cancel handling. Synthetic provider decisions verify wiring and safety, not live-model reasoning quality.
- `node --test tests/test-chat-diagnostic-logs.js tests/test-chat-context-contracts.js` checks scoped host-log discovery/read, traversal and symlink denial, bounded byte windows and literal filtering, common secret/payload redaction, and model discovery of current tool-call identities before recording debug evidence. Fixtures never read real credentials. Live Copilot acceptance is recorded separately; it exposed the hidden-log and opaque-call-ID gaps these tests now cover.
- `node --test tests/test-chat-work-goal.js tests/test-chat-context-contracts.js tests/test-chat-history-storage.js tests/test-chat-transport-receipts.js tests/test-api-chat.js` checks stable original objectives, all-input acceptance, evidence-linked outcomes, blocked-answer recovery, cancellation and host-recovery disarming, and explicit resume without effect replay. The HTTP controller fixture starts with one user delegation, rejects an early diagnostic-only ending, actually repairs a local fixture and runs a symptom check; the test independently rereads the result. The provider decisions are scripted: this proves end-to-end wiring, not uncoached real-model autonomy. The helper suite is also part of `npm run test:chat-context`.
- `npm run test:action-authoring` checks the discoverable Action schema, non-persisting preflight, field-level errors, isolated grant/qualification/call, real loopback HTTP boundaries, a real fake Azure CLI executable, typed status failures, durable monitoring/restart/deadline/cancel gates, event replay/retention gaps and generated MCP stdio transport. Select an existing Python environment with FastMCP/jsonschema on `PATH` and set `PYTHON` for the JavaScript transport tests if needed. This gate never queries Azure DevOps or resumes a production monitor.

Planning documents are kept separately under `docs/planning/`.

## Runtime organization

The log-retention, diagnostic/host-coordination and JSON-file-cache regressions
now live in `runtime/`. Run them through the standard lifecycle:

```sh
npm test -- --group runtime
npm test -- --suite runtime-node
npm test -- --file tests/runtime/test-diagnostic-log.py
```

JavaScript tests use Node's test hooks and the shared
`helpers/temp-directory.cjs` fixture allocator. Python retains its own
`TemporaryDirectory` contexts. The JS diagnostic test also reads the Python
exporter; these exercise separate implementations and are not duplicate coverage
to remove. Existing assertions, retention thresholds and failure cases are kept.

Other files are catalogued and selected by domain without unsafe bulk path moves
or relabelling every test as unit coverage. Active package/release commands use
the new Runtime paths; historical migration
inventories and captures retain their recorded paths and hashes. No forwarding
test wrappers or refreshed provenance pins are introduced.