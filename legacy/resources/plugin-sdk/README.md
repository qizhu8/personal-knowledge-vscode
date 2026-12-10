# Developing PKM plugins

PKM's target architecture is a small framework hosting independently maintained
features. First-party and third-party **API 1 packages use the same contract**.
Being preinstalled is a distribution choice, not permission to bypass the API.

The platform itself is not a plugin: connections, Portal/SSH, credentials and
rotation/sharing, servers, ports, process lifecycle and the shared UI framework
ship with PKM platform releases. API 1 cannot replace these services. Apps may
contribute views through the platform's presentation contract, not replace the
shared shell or obtain platform authority from their installation.

## What is implemented

- Dependency-free scaffolding and package fingerprinting.
- A versioned manifest, declared commands, lazy activation and deactivation.
- One Node subprocess per activated plugin, independent of other plugins.
- Host-rendered text views, notifications and namespaced JSON storage.
- Explicit local-code trust; installation itself never executes the package.
- Immutable installed generations, independent package versions, update and
  package rollback. Neither update nor rollback rolls back user data.
- Application-center search, filtering, local installation, enable/disable,
  update, rollback, removal and command execution.
- Saved changes apply after **guarded reload in each window**. Running windows
  keep their admitted generation; active commands participate in the reload
  busy check. There is no automatic command replay.
- Managed host drain fences new plugin commands, waits for admitted commands
  and then closes plugin processes alongside the existing Chat/Retrieval drain.

This is the first usable plugin-platform slice, **not a completed extraction of
every existing feature**. The official capability cards deliberately identify
legacy compatibility adapters. They are navigation/management adapters, not
API 1 packages, and are not independently replaceable yet.

| Existing feature | Current boundary |
| --- | --- |
| PKM Chat | Existing separately versioned engine/UI bundle, verified worker, staged activation and rollback; keeps its existing specialized ABI. |
| Retrieval Models | Existing model-package schema, provider contract and staged runtime; model packages are not Node code plugins. |
| Skills, Notes, Scripts, Environments and Automation | Preinstalled system apps using existing host implementations; no optional marketplace toggle. Execution authorization remains separate. |
| Servers, Portal and connections | Platform services, not replaceable marketplace applications. |

Do not introduce a second Chat engine, a second retrieval model installer, or
rename the bundled adapters to imply their extraction is complete.

## Create and run a plugin

From the repository root, with Node 20 or newer:

```sh
node legacy/resources/plugin-sdk/bin/pkm-plugin.cjs init /absolute/path/to/hello-pkm
node legacy/resources/plugin-sdk/bin/pkm-plugin.cjs pack /absolute/path/to/hello-pkm
```

You can also use **Create plugin project** in Applications (or
**PKM: Create Plugin Project**). Choose a new directory; the installed SDK
creates and fingerprints the template without executing it or modifying
existing directories.

In the extension built from this checkout:

1. Open **PKM: Open Applications**.
2. Choose **Install local plugin** and select that directory.
3. Review its identity, version, SHA-256 fingerprint and trust warning.
4. Explicitly enable it, then use **Review & reload this window**.
5. Run **Say hello** from its card or **PKM: Run Plugin Command**.

The sample opens a text view and persists a greeting count across reloads.
Installed commands also have namespaced VS Code IDs:
`pkm.plugin.example.hello.hello`.

On Remote/SSH/WSL, paths are on the **extension-host machine**, not necessarily
the desktop. The SDK package includes the template and CLI; it has no runtime
dependency and does not need to be installed in the extension.

## Manifest and module

The generated `pkm-plugin.json` contains identity, version, API compatibility,
entrypoint, command contributions and a file-to-SHA-256 inventory. Run `pack`
after every edit. Installation validates the complete manifest and copies only
pinned files; it rejects incompatible API versions, changed files, symlinks,
hard-linked assets, unsafe paths and oversized packages.

Use your own `publisher.name` identifier. `pkm.*` is reserved for host-owned
identities; it cannot be claimed by an arbitrary local directory.

The entrypoint is CommonJS (`.cjs`) and exports:

```js
module.exports = {
  async activate(context) {
    return {
      commands: {
        async hello(input) {
          await context.ui.showMessage("Hello!");
          return { ok: true };
        },
      },
      async deactivate() {
        // Close plugin-owned resources here.
      },
    };
  },
};
```

Every returned command must be declared in the manifest, with exactly the same
local ID. Inputs and outputs are JSON. Activation is lazy: an enabled plugin
does not execute merely because the application center lists it.

The complete TypeScript contract is [index.d.ts](./index.d.ts). TypeScript
authors can import its types using a local development dependency on this SDK,
then compile/bundle the entrypoint to a self-contained `.cjs` package. The
`pack` command fingerprints files; it does not compile code or install npm
dependencies. Hidden files and `node_modules` are not packaged: bundle runtime
dependencies first.

## API 1 host services

| Service | Contract |
| --- | --- |
| `context.id`, `context.version`, `context.apiVersion` | Read-only package identity and API version. |
| `context.ui.showMessage(text)` | A notification attributed to the plugin, at most 2,048 characters. |
| `context.ui.openView({title, content})` | A script-free, text-only Host view. HTML is escaped; content is at most 64 KiB. |
| `context.storage.get(key)` | Read non-secret JSON state; a missing key returns `null`. |
| `context.storage.update(key, value)` | Replace a namespaced value. `null` is a stored value. Total namespace quota: 256 KiB. |

Storage survives disabling, package rollback and removal. Keys are bounded
identifiers. Changes are serialized with a cross-process lock and written
atomically. Registry operations also require the exact reviewed revision, so
another window cannot silently replace a selection while a dialog is open.
Abandoned lock ownership is an explicit recovery error, not automatically
discarded.

Limits: 128 installed plugins, 32 commands per package, 256 pinned files,
8 MiB per file, 32 MiB total package contents, 64 KiB command input and
256 KiB IPC messages. Activation has a 10-second deadline and commands a
30-second deadline. Timed-out processes are stopped and faulted, with no
automatic restart/retry; reload after reviewing possible effects.

## Updating and local development

1. Edit your source and increment the plugin's own version.
2. Rebuild if needed, then run `pack` on the output directory.
3. Use **Update from directory** on that plugin's card.
4. Review the new fingerprint, then safely reload the relevant window.

This is an explicit local development loop, not an unsafe filesystem watcher
that silently swaps running code. **Roll back** selects the previous installed
package; it does not restore old storage or undo effects. **Remove** removes the
saved selection but retains data and immutable generations. Other open windows
show pending changes until they reload. Package garbage collection and permanent
data deletion are deliberately not automatic.

## Trust and current extension boundaries

`trusted-node` means exactly that: **arbitrary trusted local Node code running
as the current OS user**. A child process is failure isolation, **not** an OS
security sandbox. Plugins can use Node APIs independently of the Host API;
the Host's namespaced storage is an API convention, not a filesystem sandbox.
Do not install code you do not trust.

Installation and enabling require explicit review and a trusted VS Code
workspace. The worker does not inherit the Host's entire environment, Node
inspection flags or `NODE_OPTIONS`. Host API calls and invocations also check
workspace trust. These precautions do not make untrusted Node code safe.

API 1 does **not** yet admit arbitrary plugin HTML/scripts, dynamic public MCP
tools, a shared knowledge-write API, cross-plugin dependencies, background task
contributions, online catalog downloads, cryptographic publisher verification,
or arbitrary npm installation. No manifest field can grant these capabilities.
Rich feature extraction must add versioned Host service/contribution contracts
and their admission tests before moving the corresponding official feature.
Existing PKM tool consent and specialized Chat/Retrieval contracts remain intact.

## Host implementation

- Manifest/API validation: [contracts.ts](../../src/plugins/contracts.ts)
- Immutable packages and state: [registry.ts](../../src/plugins/registry.ts)
- Process lifecycle and fault boundaries: [host.ts](../../src/plugins/host.ts)
- Worker/SDK bridge: [worker.ts](../../src/plugins/worker.ts)
- VS Code adapter: [vscode.ts](../../src/plugins/vscode.ts)
- Application center: [application-center.ts](../../src/ui/application-center.ts)

The architectural invariant is that extracted feature implementations depend
on the public plugin contract, not on imports from another feature's internals.
The framework owns admission and lifecycle; plugins own their feature code,
UI contributions, configuration, tests and release versions.
