# Personal Knowledge Manager

**Your daily-work ecosystem, inside VS Code.**

Chat with AI, reuse your Knowledge, run repeatable work, and collaborate across
machines without scattering everything across disconnected tools.

[User Guide](resources/help/en.md) · [中文使用指南](resources/help/zh-hans.md) · [Explore Features & Screenshots](FEATURES.md) · [Installation](FEATURES.md#installation-guide) · [Changelog](CHANGELOG.md)

## Plugin development

**PKM: Open Applications** manages built-in capabilities and independently
developed local plugins. **PKM: Install Plugin from Directory** installs a
reviewed package without executing it; enabling requires explicit trust and a
guarded window reload. **PKM: Run Plugin Command** lists enabled plugin commands.
The [Plugin SDK guide](resources/plugin-sdk/README.md) documents scaffolding, API 1,
versioned updates/rollback and the current migration boundary. Local code plugins
run as your OS user; a separate process is not a security sandbox.

Applications separates **platform core**, **preinstalled system applications**
and **optional applications**. Connections/Portal/SSH, credentials and rotation,
servers/ports/process lifecycle and the shared UI belong to the platform; the
marketplace cannot disable or replace them. Skills, Notes, Scripts, Environments,
Automation and the existing Chat are preinstalled. Optional Prompt tools no
longer control Scripts. Legacy `automation`, `collaboration` and `developer-tools`
selection entries are normalized on activation, preserving all other optional
choices and user data. Availability does not grant execution permission: workspace
trust, MCP domain settings, consent and writer admission still apply.

Research and full Retrieval now have separate optional runtime admission.
Research entrypoints and full/Skills-only worker creation are lazy; disabling
indexing does not fail content Sync, discard pending index recovery or label it
successful. Core Skill/Note proactive recall and ordinary file filtering remain
available without either optional runtime. Existing profiles preserve previously
available Research/Retrieval through a one-time migration; new profiles opt in.
Changes still require guarded reload, not unsafe hot-unload of accepted work.
Explicit keyword search also works without the worker, using the same normalized
source ranker as proactive recall and current-source navigation. It identifies
itself as core lexical search, not an indexed generation or semantic result.
Semantic/dual search requires full Retrieval and never silently becomes lexical.

This is not independent application distribution or the account-wide Backend
cutover. Filestore, worker/model dependencies, embedded MCP tools and packaged
model artifacts still share code or packaging requirements. See the
[confirmed platform design](../docs/unified-core-ux-redesign.md#backend-topology-and-platform-boundary).

## Proactive Retrieval in Chat

Before inference, the Chat harness automatically recalls matching prior Skills
and Notes from the current authorized Root, even with Chat History or tools off.
The built-in lexical path does not require the optional Retrieval worker or a
model to decide whether to search. An available worker can enrich the results;
its failure or four-second guard deadline retains local recall with an explicit
warning, without inventing model-invocation accounting.

The existing context planner still bounds the eight-source recall and automatic
knowledge input budget, validates source revisions and excludes revoked content.
Workspace trust and knowledge-read permission apply. Shared Browser/VS Code Chat
shows running, found, empty, unavailable, blocked and cancelled states, plus source
evidence in the existing Memory inspector. Retrieved, selected and sent evidence
remain distinct; none is a claim that a Skill was applied. Historical messages
without a proactive record are not retroactively marked successful.

## Account Backend process ownership

Source Sync and native service startup now share an account-level platform
supervisor. Its private state and immutable coordinator snapshots live under
`~/.pkm-platform/backend`, independent of windows, Roots and extension versions.
Each Root retains its own supervised subsystem processes and existing writer,
permission and recovery gates. Closing a client does not stop accepted child
work. The account ID and launch receipts persist; a lost supervisor leaves
unobserved launches action-required rather than automatically replaying them.
Different platform builds cannot start parallel Backends. An idle platform stop
is explicit and refuses active or uncertain launches.

**PKM: Account Backend** inspects the running account coordinator without starting
one, offers an explicit idle stop, and reviews unobserved launch receipts.
The same action is available in Background Tasks / Processes in the shared
Browser and VS Code interface.
Review only acknowledges a recorded process that has exited, with the same Root
filesystem identity and launch receipt. Live processes, unobserved process IDs,
stale reviews and replaced Roots are refused. The audit reason persists; no
business success is inferred and no operation is adopted, killed or replayed.
Existing Root/domain custody and uncertain-effect recovery remain authoritative.

The canonical Chat controller also has an independently embedded Node composition
and authenticated shared-Browser transport. An existing owner must explicitly
provide Root custody, private configuration/state/secrets, trust and writer
admission; the factory does not adopt a Root or start a replacement owner.
The account coordinator can own one `application-host` process per Root. Clients
can reattach using its exact launch receipt, Root identity and process identity;
disconnecting the last launch client leaves its IPC and accepted work alive.
Unknown launches after a coordinator crash are never adopted or replayed.
Native Sync startup remains observed through authenticated health before its
launch client detaches. Early child exit fails promptly without starting a
second daemon. The coordinator's executable bootstrap is separate from its
importable library so bundled platform services cannot invoke it accidentally.

Isolated acceptance runs actual HTTP inference with proactive Note evidence,
closes its Browser view and launch client, reconnects to the same Node process,
and verifies durable readback in a fresh process without another inference.
This proves independent **Chat composition and lifetime**, not full business-host
or installed-owner cutover. The independently bound surface is Chat only; the
full panel, account configuration/secret migration, portable tool bindings and
installed multi-client cutover still require qualification.

This source migration does not adopt installed running owners, modify MCP user
configuration or finish moving legacy UI/business/credential ownership out of
VS Code. In particular, full Browser access still has the Extension Host
dependency described below. It is not yet a standalone product cutover.

After building, run `node --test tests/test-account-backend.js` and
`node tests/test-pkm-service.js` for isolated ownership, actual Sync and recovery
checks. `npm run test:browser:shared` covers the existing Browser/Chat workflow.

To qualify the original native navigation against a packaged VSIX, run
`npm run test:account-application:installed -- /absolute/path/to/package.vsix --native-navigation`
on Linux with the cached VS Code, Xvfb and Playwright prerequisites. This mode
pre-reviews only its isolated fixture account, then checks real native tree
expansion, nested/empty/uncategorized folders, canonical Note/Skill/Paper content,
refresh and closing/reopening the native window against the same owner. It makes
no inference requests and does not change the live account or MCP connections.
The default four-phase account qualification remains separate and unchanged.

After building, qualify sustained public MCP access with
`PKM_TEST_MCP_STABILITY_MS=600000 node --test --test-name-pattern='genuine account owner' tests/test-account-public-mcp.js`.
This isolated test holds three real clients on the frozen entry, repeatedly checks
connection receipts and canonical content, and rejects any reconnect or unknown
effect. It also checks writes, read-only scope and clean owner restart. Health
observations do not acquire writer locks; actual business dispatch still requires
the original locked, durable Host admission.

For a production upgrade, an SDK server reporting `stopped` does not prove that
every older relay has left the shared owner. Require the existing owner's normal
stop command to return `cleanStopAcknowledged: true` before reviewing a new
payload. Do not clear custody evidence or treat process absence as a domain drain.
If older live relays remain, identify their exact process pins and obtain explicit
authorization before requesting their normal shutdown; never force termination
or discard unknown-effect receipts to complete an upgrade.

Account-native Copy Path reuses the original PKM locator format. Go to PKM Path
resolves Note, Skill, Paper and Script paths/IDs through the account owner; Chat
opening still checks the owner's actual Chat inventory. Other locator applications
remain explicit errors until their owner adapters are migrated. Environment
navigation uses the original dashboard and preserves the selected registration.

### Bookmarkable account Browser (Linux)

Use **PKM: Account Application Host** and select an account-owned Chat or workspace panel after reviewing the existing managed Root and payload. Bookmark the displayed local address. The account owner continues when VS Code windows disconnect; it is a partial migration, not full business-host cutover. The first successful account Browser start privately records its loopback port for that exact Root and session. Clean restarts reuse it; an occupied port fails explicitly instead of changing the bookmark. The access token is separate, grants full control, and changes on restart; old sessions must sign in again.

Without VS Code, use `node dist/runtime/account-application-cli.js --help` from the reviewed application payload. The `start`, `status`, `access-token` and `stop` commands require the exact canonical `--root`; `configure` requires explicit review and an existing managed session. Standalone model and credential prerequisites still apply. This does not register a system service or start automatically after reboot; restart the reviewed owner explicitly. Local Access is loopback-only; the separate window-host Local Network Access and its reviewed HTTPS adapter/certificate choices retain their existing behavior.

## Shared browser UI

The window-host entry below is temporary and closes with its VS Code host; use the account-owned entry above for independent access.

Use **Open in Browser** at the bottom of the main panel's left rail (or run
**PKM: Open Shared Browser**) in a trusted VS Code workspace and explicitly
allow full-host access. Choose loopback access (or an SSH tunnel preserving the
displayed origin), or HTTPS with a specific bind IP, exact HTTPS origin and your
certificate/private key. Use **Copy access token and open**, then paste the
token into the sign-in form. Tokens are not placed in URLs or saved as settings.
Click the button again and choose **Stop access** to revoke all its sessions.
The adjacent **Plugin Marketplace** button opens Applications to manage plugins.

The browser uses the same main-panel renderer, JavaScript/CSS, Applications
renderer, selected Chat-plugin assets and business handlers as VS Code. Only
transport, authentication, browser navigation, host dialogs and theme variables
are adapters; there is no second Notes or Chat frontend to maintain. One shared
Chat backend serves separately scoped browser/native selections. Closing a tab
detaches its presentation, not an accepted model request.

This first step requires the extension host to remain running; it is not an
independent daemon or the future multi-machine PKM Hub. VS Code file pickers,
native auxiliary editors and other auxiliary windows still require VS Code; unsupported
direct native-window actions report that limitation. Installation of local code
plugins should still be performed in VS Code. Model/input/confirmation dialogs
in the shared main/Chat handlers are presented in the browser. Knowledge Markdown
content opens in a browser text-editor adapter and saves through the same
document provider, with concurrent-edit checks; it does not open a hidden native editor.

Full-host browser access can change knowledge and run enabled tools as the host
user. It is separate from, and does not expand, existing restricted Notes/Chat
transcript grants. Remote plaintext HTTP and wildcard binds are not offered.
Sessions use HttpOnly/SameSite cookies, exact Host/Origin checks and CSRF proof;
root identity, workspace trust and writer admission remain enforced. Connection
recovery only replays bounded output events, never accepted mutations. On an
ambiguous failure, inspect saved results before repeating an action.

Focused checks: `node --test tests/test-shared-browser.js
tests/test-shared-browser-ui.js tests/test-chat-view-lifecycle.js` after the
extension build. The browser test requires Python Playwright/Chromium and uses
fixture replies, not a live model-provider inference acceptance.

### Browser-first development

From the repository root, run `npm run dev:browser` (add `-- --open` to copy the
access token and open the sign-in page). This builds and runs the **actual source
extension** in an isolated development Extension Host; it never packages or
installs a VSIX. The first run may download the VS Code test runtime. Linux without
a display needs Xvfb; Python Playwright/Chromium is required for browser tests.
Use `npm run dev:browser -- --help` for state-directory and runtime-version options.

The private state directory, knowledge root, profile, HOME, model settings and
credentials are separate from the installed extension. Configure real providers
in that development profile; production credentials, managed-writer authority
and Git configuration are not copied. The terminal prints the loopback URL and
location of the owner-only connection file; tokens never enter URLs or logs.
Keep that directory to preserve development data. Only one launcher may own it.
The Host loads byte-identical build snapshots beneath that owner-only directory,
not the potentially group-writable checkout; runtime custody/pin checks stay enabled.
Use a private directory beneath HOME, not `/tmp`. Only one development launcher
may build a checkout at a time. Stop it before packaging. After a crash, inspect
the recorded PID before removing stale `development.lock` / `.browser-development.lock` files.

Saving shared frontend sources rebuilds the canonical panel and Chat assets and
refreshes connected browser views. Chat UI updates use normal verified immutable
plugin staging/activation; running inference stays pinned. Saving backend,
localization or build sources waits for active work, drains this development
host, builds and restarts it. Backend restarts rotate credentials and print a new
URL; sign in again. Accepted mutations and inference are never automatically
replayed. Builds are serialized and failures are visible in the terminal.
Automatic UI refresh discards unsaved editor/composer DOM drafts: save or finish
editing before modifying frontend sources.
Core and extension manifests, build scripts and the local memory-engine modules
also participate in backend rebuilds. Source directories and the six
manifest/configuration files share the existing bounded PKM watcher, with a
one-second polling backstop. Saves, atomic replacement and deletion still trigger
rebuilds when shared inotify resources are exhausted; no system limits are
changed and dependency/cache trees are excluded. Every restarted development Host selects
the newly built verified Chat bundle, rather than silently retaining an older
development selection. Before a development restart, admitted work drains and
the native gateway participation is closed explicitly; fixture cleanup does not
force an account Backend to abandon active or uncertain services. Environment inheritance is restricted to OS, locale,
display, certificate and proxy settings; provider tokens and SSH agents are not
inherited.

Use this delivery sequence:

1. Iterate against the browser using `npm run dev:browser`.
2. Run `npm run test:browser:shared` from the repository root. In addition to
   transport and UI fixture checks, this launches the actual source host and
   tests browser Note creation/editing, the production document provider,
   real Chat handlers and HTTP transport, filesystem-triggered verified UI refresh, persistence after
   host restart and no inference replay. Its model endpoint is a deterministic
   local HTTP fixture with read-only permissions and earlier Chat context disabled,
   **not live-provider inference acceptance**.
3. Validate changed functionality against real providers/services in the
   isolated browser profile when the change affects those integrations.
4. Run the existing final extension build/package gate (`npm --prefix legacy run
   package`). The `shared-browser` gate runs before VSIX creation. Retain native
   smoke checks for activation, MCP registration, file pickers and auxiliary windows.

This is the first host-independent **UI/testing** step, not a claim that the
business runtime no longer depends on VS Code. Browser and native presentations
still invoke one backend; do not introduce browser-only business implementations.

### Independent Host extraction

The first extraction is used by the current extension, not a second UI or
business implementation:

- `src/runtime/shared-browser-host.ts` owns browser startup/stop, session
  lifetime and Root/scope admission rechecks without importing VS Code.
- `src/host/ui-context.ts` carries per-request UI ports without process-global
  client selection or implicit permission inheritance.
- `src/host/webview.ts` implements browser content, resource and event delivery;
  `src/ui/browser-webview.ts` supplies only the VS Code view/URI adaptation.
- `src/host/chat-renderer.ts` renders the same selected Chat-plugin assets for
  either host. Native resource schemes and verified plugin selection remain
  owned by their adapters.

`tests/test-host-presentation.js` runs directly in Node, without a VS Code mock,
using the canonical Chat assets and authenticated HTTP/event/dialog transport.
It proves this presentation boundary, not standalone Chat inference. The existing
real Extension Host browser acceptance remains the business regression gate.

Business execution, credentials/configuration, main-panel handlers and the
writer/drain lifecycle still require migration. Compose future standalone
business hosting with the existing Core standalone-host and custody APIs; do not
create a second store, transfer Root ownership on browser connection, or provide
an implicit fallback to another writer. No production service or MCP registration
is switched by this extraction.

Full retrieval refreshes allocate a generation beyond the saved manifest, event
materialization and worker ready/building generations. If an earlier submission
advanced those states without committing the manifest, refresh uses a full
canonical snapshot instead of replaying an uncertain delta or reusing its barrier.

## More Than One Solution

PKM brings **Chat, Harness, Skills, Actions, Chatroom, Projects, Research,
utilities, Servers, and Sync** into one connected workflow.

| For Your Daily Work | What You Get |
|---|---|
| **PKM Chat & Harness** | Models, tools, pasted images, persistent Tasks, and visible execution. |
| **Knowledge & Research** | Reusable Skills, Notes, papers, links, and local search. |
| **Retrieval & Router** | Keyword search, optional local embeddings, and observable retrieval behavior. |
| **Actions & Projects** | Repeatable workflows, approvals, task context, and recovery evidence. |
| **Chatroom & Portal** | Work with people and agents, including Chats on other machines. |
| **Utilities & Servers** | Prompts, Scripts, Packages, Environments, MCP, and self-hosted services. |

## Across Platforms and Machines

Use PKM in VS Code on Windows, macOS, and Linux, including remote development
hosts. Carry reusable Knowledge between machines and connect specific Chats
through Portal with explicit permissions.

## Sync, Back Up, and Share on Your Terms

Use **GitHub Sync + backup** for continuity across machines and small-team
collaboration. Choose what to share and what stays private; manage repository
and sharing access yourself.

[Sync & Access Boundaries](FEATURES.md#github-sync-and-backup) · [Portal](FEATURES.md#portal)

## Get Started

1. Install **Personal Knowledge Manager** in VS Code.
2. Choose your Knowledge Root and follow the setup guide.
3. Open PKM Chat or add a Skill, Note, or Research item.

Local model retrieval is optional. Start with the built-in keyword search.

Open **Help** (the question-mark icon at the bottom of PKM's navigation rail)
for the bundled English/Chinese user guide, feature links, and copy-only Agent
requests. Help works before Python/MCP setup and without a Knowledge Root.
Problem banners link to the relevant guide section and offer explicit setup,
environment rechecks or diagnostic actions; they do not silently replay writes.
The `pkm-help:` links inside the guides navigate within PKM; use the in-app Help
page for clickable feature navigation.

[Detailed Setup](FEATURES.md#installation-guide) · [Chat Guide](docs/api-chat.md) · [Feature Guide](FEATURES.md)

---

[MIT License](LICENSE) · [Source & Issues](https://github.com/qizhu8/personal-knowledge-vscode)
# Physical base and optional applications

The normal build/package remains the complete legacy distribution. Its enabled
Research, Retrieval, and model-backed Skill Router behavior is unchanged.
An **explicit base distribution** can instead be assembled from a newly built,
verified full VSIX:

```sh
node scripts/package-application-distribution.js personal-knowledge-VERSION.vsix ./application-release
```

This writes `application-release/personal-knowledge-base.vsix`, an extracted
`base/`, and separately installable `research/` and `retrieval/` application
packages. Old VSIX files without physical-distribution build inputs are rejected.
The base removes the Research filestore implementation and Python tools, the
Retrieval worker/model helpers, embedding requirements, and bundled retrieval
wheels, including their embedded backend copies. Bundle inputs prevent optional
implementations from leaking through Chat/Sync bundles. The packager audits the
actual emitted files, not just a list of enabled features.

Skill, Note, Script, Env, Automation, Chat, worker-free Skill/Note proactive
recall, and lexical panel search remain core. The legacy **model-backed** Skill
Router requires the Retrieval application; this does not gate core proactive
recall. Connections, secrets, SSH, ports, process ownership, and shared UI are
never replaceable application payloads.

To add an application, first close **all** hosts using the extracted base
directory, then run:

```sh
node scripts/application-distribution.js install ./application-release/base ./application-release/research --offline
node scripts/application-distribution.js install ./application-release/base ./application-release/retrieval --offline
```

Linux production-host qualification (uses an existing cached VS Code executable,
isolated installed-extension directories, profiles and Knowledge Roots; no live
installation or user Root changes):

```sh
umask 077
node scripts/qualify-application-distribution.js personal-knowledge-VERSION.vsix ./qualified-application-release
```

Use a private extraction umask so bundled Chat files remain owner-controlled.
`PKM_VSCODE_EXECUTABLE` may select another existing editor. If a checkout path
exceeds Unix IPC socket limits, `PKM_APPLICATION_QUALIFICATION_FIXTURE_PARENT`
may select a shorter existing parent for the newly created, automatically removed
isolated workspace. The qualifier checks
that all its isolated host/service processes have stopped before every install,
tests missing/corrupt payload rejection and retained legacy selections, then
restarts the actual production-installed package with Research alone, Retrieval
alone, and both optional applications.
It also starts the unchanged full legacy package and verifies that the input
VSIX remains byte-identical. Successful runs retain the distributable base VSIX,
application packages and `qualification.json`; qualification profiles are removed.

The installer requires the exact host version and base build, verifies every
payload digest, rejects links/path traversal and platform-file replacement,
publishes admission manifests last, and refreshes package inventories. It is an
offline directory installer, **not** a Marketplace extension or live-install API.
For a VS Code installation, target its extracted extension directory only while
all relevant VS Code/Backend processes are stopped. An extension update requires
new matching application packages. Installation grants no credential, model,
tool, or process authority and does not change profile selections; enable the
application using the existing guarded reload flow.

Existing profiles retain their migrated selections and stored papers/indexes.
Selections for absent packages are preserved but unavailable, with an explicit
install-required error. Missing or corrupt installed payloads fail closed.
New-profile defaults remain unchanged. The base is opt-in; replacing the default
legacy release, live-host qualification, and the final combined release/package
gates are separate integration steps.

