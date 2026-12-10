#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { accountApplicationDirectory, assertAccountApplicationBinding, assertPublicAccountApplicationSettings,
  readAccountApplicationJson, writeAccountApplicationJson, type AccountApplicationBinding } from "./account-application-state";
import { accountApplicationConfigurationKeys, accountApplicationSecretKey } from "./account-application-protocol";
import { accountApplicationRequest, connectAccountApplication, reviewAccountApplicationUpgrade,
  reviewAccountDevelopmentTree } from "./account-application-client";
import { reviewAccountApplicationPayload } from "./account-application-payload";
import { inspectAccountBackend } from "./account-backend";
import { discoverManagedProfiles, enrollExistingManagedWriterSession } from "./managed-writer-session";
import { privateServiceDirectory, withServiceLifecycleLock } from "./service-private-state";
import { reviewAccountClientRouting } from "./account-client-routing";
import { accountSecretAccountId, accountSecretProviderAvailability, createReviewedAccountSecretConfiguration,
  openAccountSecretStorage, type AccountSecretBinding } from "./account-secret-store";
import { reviewAccountNativeSessionRebind } from "./account-native-session-rebind";
import { reviewAccountPublicMcp } from "./account-public-mcp-review";
import { prepareAccountPublicMcpRuntime } from "./account-public-mcp-preparation";

const help = `PKM account Backend
Usage: node dist/runtime/account-application-cli.js <command> --root <canonical Knowledge Root>

Commands:
  configure       Review the installed payload and bind an existing accepting managed Root.
                  Requires --review-account-host; optional --settings <public JSON> and --workspace <path>.
  start           Start or reattach to that exact reviewed owner; no uncertain launch is retried.
  status          Inspect the current owner without starting one.
  access-token    Print the running owner's browser access token explicitly, never in a URL.
  stop            Request a clean idle owner exit; busy or uncertain work refuses.
  review-payload  Review an upgrade only after actual clean process and domain drain.
  public-mcp-prepare Generate the real full MCP runtime while the owner and native profiles are drained.
                  Requires --review-public-mcp and --mcp-runtime-directory; uses reviewed account Python.
                  Prepares all feature domains with the account's optional application selection.
                  Writes managed code/control only; no Root settings, install, startup or access grant.
  public-mcp-review Review full external MCP while the owner and native profiles are drained.
                  Requires --review-public-mcp and --mcp-access disabled|read-only|writable.
                  Enabling also requires --mcp-runtime-directory and the already reviewed account Python.
  rebind-native-session Review a fresh accepting session after audited native archival.
                  Requires --review-account-host, --archive, --review-sha256 and --session.
                  The old account profile must have original completion; UNKNOWN is not drain.
                  Metadata-only archives also require --session-metadata-only and --acknowledge-not-root-quiescent.
                  An explicitly archived dead owner's UNKNOWN additionally requires --acknowledge-abandoned-owner-unknown.
                  Old Browser endpoints are preserved in the audit, never retargeted to the new session.
  chat-plugin-status  Inspect the current independently versioned Chat controller.
  chat-plugin-stage   Copy --runtime-directory with the explicitly approved --digest;
                      requires --review-chat-runtime. No candidate code is executed.
  chat-plugin-activate Publish that staged --digest at --revision after verified idle
                      retirement; requires --review-chat-runtime. Detach presentations first.
  development-tree-enable Review persistent enforcement for --project at --revision.
                      Requires --review-development-tree and stopped, independently drained writers.
  development-tree    Send one bounded owner operation from --request <JSON file>.
                      Supports project/register/transition/review/ready/enqueue/dispatch,
                      prepareModel/requestCheckpoint/restore; never enable.
  clients         Select thin native clients after all registered native profiles have drained.
  secret-provider Inspect OS-provider prerequisites only; this does not qualify persistence.
  secrets-review  Review this Root/session/account's OS secret store while writers are drained.
  secret-store    Persist --key from exact stdin bytes with --read-secret-stdin.
  secret-delete   Delete the explicitly selected --key from the reviewed OS store.
                  Secret mutations/review require --review-os-secret-store and drained writers.

configure never adopts a Root, creates a managed session, imports native Chat history,
installs Python, grants remote execution, or copies credentials into public settings.
Browser access grants full control of the reviewed owner. Keep its token private.
`;

export async function accountApplicationCli(argv: string[], write: (value: string) => void = value => process.stdout.write(value)): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: {
    root: { type: "string" }, settings: { type: "string" }, workspace: { type: "string", multiple: true },
    "review-account-host": { type: "boolean" }, help: { type: "boolean", short: "h" },
    "review-os-secret-store": { type: "boolean" }, "read-secret-stdin": { type: "boolean" }, key: { type: "string" },
    "review-chat-runtime": { type: "boolean" }, "runtime-directory": { type: "string" },
    "review-development-tree": { type: "boolean" }, project: { type: "string" }, request: { type: "string" },
    digest: { type: "string" }, revision: { type: "string" },
    archive: { type: "string" }, "review-sha256": { type: "string" }, session: { type: "string" },
    "session-metadata-only": { type: "boolean" }, "acknowledge-not-root-quiescent": { type: "boolean" },
    "acknowledge-abandoned-owner-unknown": { type: "boolean" },
    "review-public-mcp": { type: "boolean" }, "mcp-access": { type: "string" }, "mcp-runtime-directory": { type: "string" },
  } });
  if (values.help || !positionals.length) { write(help); return; }
  const [command] = positionals;
  if (positionals.length !== 1 || !["configure", "start", "status", "access-token", "stop", "review-payload", "clients",
    "secret-provider", "secrets-review", "secret-store", "secret-delete",
    "chat-plugin-status", "chat-plugin-stage", "chat-plugin-activate", "development-tree", "development-tree-enable",
    "rebind-native-session", "public-mcp-review", "public-mcp-prepare"].includes(command))
    throw new Error("Choose one supported account Backend command. Use --help for its contract.");
  if (!values.root || !path.isAbsolute(values.root) || fs.realpathSync(values.root) !== values.root)
    throw new Error("Provide an existing canonical absolute Knowledge Root with --root.");
  if (command !== "configure" && (values.settings !== undefined || values.workspace !== undefined
    || command !== "rebind-native-session" && values["review-account-host"]))
    throw new Error("Public settings/workspace apply only to configure; account review applies only to configure or rebind-native-session.");
  if (command !== "rebind-native-session" && (values.archive !== undefined
    || values["review-sha256"] !== undefined || values.session !== undefined
    || values["session-metadata-only"] !== undefined || values["acknowledge-not-root-quiescent"] !== undefined
    || values["acknowledge-abandoned-owner-unknown"] !== undefined))
    throw new Error("Native session review options apply only to rebind-native-session.");
  if (command === "rebind-native-session" && (!values["review-account-host"] || !values.archive
    || !/^[a-f0-9]{64}$/.test(values["review-sha256"] || "") || !/^[a-f0-9-]{36}$/.test(values.session || "")))
    throw new Error("Native rebind requires explicit --review-account-host, --archive, --review-sha256 and --session.");
  if (Boolean(values["session-metadata-only"]) !== Boolean(values["acknowledge-not-root-quiescent"]))
    throw new Error("Metadata-only rebind requires both --session-metadata-only and --acknowledge-not-root-quiescent.");
  if (values["acknowledge-abandoned-owner-unknown"] && !values["session-metadata-only"])
    throw new Error("Abandoned owner UNKNOWN requires explicit metadata-only scope and acknowledgement.");
  if (!["public-mcp-review", "public-mcp-prepare"].includes(command) && (values["review-public-mcp"] !== undefined
    || values["mcp-access"] !== undefined || values["mcp-runtime-directory"] !== undefined))
    throw new Error("Public MCP review options apply only to public-mcp-review or public-mcp-prepare.");
  if (command === "public-mcp-prepare" && (!values["review-public-mcp"] || !values["mcp-runtime-directory"]
    || values["mcp-access"] !== undefined))
    throw new Error("Preparation requires --review-public-mcp and --mcp-runtime-directory, without --mcp-access; no access is granted.");
  if (!["secrets-review", "secret-store", "secret-delete"].includes(command)
    && (values["review-os-secret-store"] || values["read-secret-stdin"] || values.key !== undefined))
    throw new Error("Secret review/input options apply only to explicit OS-store commands; nothing was started.");
  const pluginCommand = command.startsWith("chat-plugin-");
  const treeCommand = command === "development-tree" || command === "development-tree-enable";
  if (!treeCommand && (values["review-development-tree"] || values.project !== undefined || values.request !== undefined))
    throw new Error("Development tree options apply only to explicit development-tree commands.");
  if (command === "development-tree" && (values["review-development-tree"] || values.project !== undefined || values.revision !== undefined || !values.request))
    throw new Error("development-tree requires one --request file and cannot enable enforcement.");
  if (command === "development-tree-enable" && (!values["review-development-tree"] || !values.project
    || !/^(0|[1-9][0-9]*)$/.test(values.revision || "") || values.request !== undefined))
    throw new Error("Enable requires explicit --review-development-tree, --project and current --revision; no hot switch is accepted.");
  if (!pluginCommand && (values["review-chat-runtime"] || values["runtime-directory"] || values.digest
    || command !== "development-tree-enable" && values.revision !== undefined))
    throw new Error("Chat generation review options apply only to explicit chat-plugin commands.");
  if (command === "chat-plugin-status" && (values["review-chat-runtime"] || values["runtime-directory"] !== undefined
    || values.digest !== undefined || values.revision !== undefined))
    throw new Error("Chat plugin status does not accept mutation or review options.");
  if (pluginCommand && command !== "chat-plugin-status" && (!values["review-chat-runtime"] || !/^[a-f0-9]{64}$/.test(values.digest || "")))
    throw new Error("Explicit --review-chat-runtime and an independently approved exact --digest are required.");
  if (command === "chat-plugin-stage" && (!values["runtime-directory"] || values.revision !== undefined)
    || command === "chat-plugin-activate" && (values["runtime-directory"] !== undefined || !/^(0|[1-9][0-9]*)$/.test(values.revision || "")))
    throw new Error("Stage requires --runtime-directory; activate requires the current --revision.");
  const root = values.root, extensionPath = fs.realpathSync(path.resolve(__dirname, "../.."));
  const platform = path.join(os.homedir(), ".pkm-platform");
  let directory = path.join(platform, "applications", createHash("sha256").update(root).digest("hex"));
  const emit = (value: unknown) => write(JSON.stringify(value) + "\n");
  if (command === "configure") {
    if (!values["review-account-host"]) throw new Error("configure requires explicit --review-account-host review of this Root, payload and public settings.");
    if (fs.existsSync(path.join(directory, "binding.json"))) throw new Error("This account application is already bound. Use reviewed owner settings or a drained payload upgrade; no binding was overwritten.");
    const sessionId = enrollExistingManagedWriterSession(root);
    if (!sessionId) throw new Error("An existing accepting managed-owner session is required. No Root or session was created or adopted.");
    let settings: Record<string, unknown> = {};
    if (values.settings) {
      const file = fs.realpathSync(values.settings), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("Provide a bounded public settings JSON file.");
      let parsed: unknown;
      try { parsed = JSON.parse(fs.readFileSync(file, "utf8")); }
      catch { throw new Error("Cannot parse the public settings JSON file."); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Public settings must be an object.");
      settings = Object.fromEntries(Object.entries(parsed));
    }
    if (Object.keys(settings).some(key => !(accountApplicationConfigurationKeys as readonly string[]).includes(key)))
      throw new Error("Public settings contain unsupported account application keys.");
    assertPublicAccountApplicationSettings(settings);
    if (settings.apiChatProvider === "vscode") throw new Error("Standalone startup requires an account-owned HTTP provider; no native model was silently changed.");
    const stat = fs.lstatSync(root, { bigint: true });
    const binding: AccountApplicationBinding = { schema: "pkm.account-application/v1", root,
      rootIdentity: `${stat.dev}:${stat.ino}`, sessionId,
      workspacePaths: (values.workspace || [root]).map(filename => fs.realpathSync(filename)),
      reviewedAt: new Date().toISOString() };
    assertAccountApplicationBinding(binding);
    fs.mkdirSync(platform, { recursive: true, mode: 0o700 });
    privateServiceDirectory(platform);
    directory = accountApplicationDirectory(path.join(platform, "applications"), root);
    await withServiceLifecycleLock(directory, async () => {
      if (fs.existsSync(path.join(directory, "binding.json")))
        throw new Error("Another reviewed client configured this Root; no binding was overwritten.");
      assertAccountApplicationBinding(binding);
      if (enrollExistingManagedWriterSession(root) !== sessionId) throw new Error("Managed Root authorization changed during review.");
      binding.payloadBuild = reviewAccountApplicationPayload(directory, extensionPath).build;
      writeAccountApplicationJson(path.join(directory, "configuration.json"), settings);
      writeAccountApplicationJson(path.join(directory, "binding.json"), binding);
    }, "application-owner.lock");
    emit({ configured: true, root, payloadBuild: binding.payloadBuild, credentialsImported: false, started: false });
    return;
  }
  let binding: AccountApplicationBinding;
  try { binding = readAccountApplicationJson(path.join(directory, "binding.json")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (command === "status") { emit({ root, state: "unconfigured", started: false }); return; }
    throw new Error("Review and configure this existing managed Root before starting its account application.");
  }
  assertAccountApplicationBinding(binding);
  if (binding.root !== root) throw new Error("The reviewed account Root binding changed.");
  if (command === "public-mcp-prepare") {
    emit(await prepareAccountPublicMcpRuntime(directory, extensionPath, values["mcp-runtime-directory"]!));
    return;
  }
  if (command === "public-mcp-review") {
    const access = values["mcp-access"];
    if (!values["review-public-mcp"] || access !== "disabled" && access !== "read-only" && access !== "writable")
      throw new Error("Explicit --review-public-mcp and --mcp-access disabled|read-only|writable are required.");
    emit(await reviewAccountPublicMcp(directory, extensionPath, access, values["mcp-runtime-directory"]));
    return;
  }
  if (command === "rebind-native-session") {
    emit(await reviewAccountNativeSessionRebind(directory, extensionPath, {
      archive: values.archive!, reviewSha256: values["review-sha256"]!, sessionId: values.session!,
      ...(values["session-metadata-only"] ? { maintenanceScope: "session-metadata-only" as const,
        acknowledgeNotRootQuiescent: true as const } : {}),
      ...(values["acknowledge-abandoned-owner-unknown"] ? { acknowledgeAbandonedOwnerUnknown: true as const } : {}),
    }));
    return;
  }
  if (command === "development-tree-enable") {
    const snapshot = await reviewAccountDevelopmentTree(directory, extensionPath, values.project!, Number(values.revision));
    emit({ root, projectId: snapshot.projectId, revision: snapshot.revision, enabled: snapshot.enabled, started: false });
    return;
  }
  if (command === "secret-provider") { emit(accountSecretProviderAvailability()); return; }
  if (["secrets-review", "secret-store", "secret-delete"].includes(command)) {
    if (!values["review-os-secret-store"]) throw new Error("Explicit --review-os-secret-store review is required; no credential was read or changed.");
    if (command === "secrets-review" && (values.key !== undefined || values["read-secret-stdin"])
      || command === "secret-delete" && values["read-secret-stdin"])
      throw new Error("Secret input options do not match this explicit command.");
    if (command !== "secrets-review" && (!values.key || !accountApplicationSecretKey(values.key)))
      throw new Error("Select an explicitly supported account credential key.");
    if (command === "secret-store" && !values["read-secret-stdin"])
      throw new Error("Secret values are accepted only from explicit --read-secret-stdin; never from arguments or environment.");
    const original = JSON.stringify(binding);
    await withServiceLifecycleLock(directory, async () => {
      const quiescent = () => {
        assertAccountApplicationBinding(binding);
        if (JSON.stringify(readAccountApplicationJson(path.join(directory, "binding.json"))) !== original
          || enrollExistingManagedWriterSession(root) !== binding.sessionId
          || discoverManagedProfiles(root, binding.sessionId).some(profile => profile.state !== "drained"))
          throw new Error("The exact account Root and all registered writers must be independently drained for standalone secret configuration. No stopped process was treated as drained.");
      };
      quiescent();
      const available = accountSecretProviderAvailability();
      if (!available.provider || !available.prerequisiteAvailable)
        throw new Error(`Account OS credential provider prerequisites are unavailable: ${available.requirement}`);
      const selected: AccountSecretBinding = { root, sessionId: binding.sessionId,
        accountId: accountSecretAccountId(), provider: available.provider };
      if (command === "secrets-review") {
        await createReviewedAccountSecretConfiguration(directory, selected, quiescent);
        emit({ root, reviewedProvider: selected.provider, credentialsImported: false, qualified: false });
        return;
      }
      const storage = await openAccountSecretStorage({ directory, binding: selected, assertCurrent: quiescent });
      if (!storage) throw new Error("Review this exact standalone OS credential store first; no fallback store was used.");
      const key = values.key;
      if (!key) throw new Error("Select an explicitly supported account credential key.");
      if (command === "secret-delete") await storage.delete(key);
      else {
        if (process.stdin.isTTY) throw new Error("Pipe exact credential bytes from a trusted secret source; interactive input is not echoed or read by this CLI.");
        const chunks: Buffer[] = [];
        let size = 0;
        const inputDeadline = setTimeout(() => process.stdin.destroy(new Error("Credential stdin timed out; no value was stored.")), 30000);
        try {
          for await (const input of process.stdin) {
            const chunk: unknown = input;
            if (!Buffer.isBuffer(chunk) && typeof chunk !== "string") throw new Error("Expected credential bytes on stdin.");
            const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
            size += bytes.length;
            if (size > 65536) throw new Error("Credential stdin exceeds its bounded budget.");
            chunks.push(bytes);
          }
          clearTimeout(inputDeadline);
          if (!size) throw new Error("Credential stdin is empty; no existing value was overwritten.");
          let value: string;
          try { value = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)); }
          catch { throw new Error("Credential stdin must be valid UTF-8; no value was stored."); }
          await storage.store(key, value);
        } finally { clearTimeout(inputDeadline); for (const chunk of chunks) chunk.fill(0); }
      }
      emit({ root, provider: selected.provider, operation: command, persistenceAcknowledged: true });
    }, "application-owner.lock");
    return;
  }
  if (command === "review-payload") {
    emit({ root, payloadBuild: await reviewAccountApplicationUpgrade(directory, extensionPath), started: false });
    return;
  }
  if (command === "clients") {
    reviewAccountClientRouting(directory);
    emit({ root, nativeClientMode: "account", reloadEachNativeClient: true, started: false });
    return;
  }
  if (command !== "start") {
    const backend = await inspectAccountBackend();
    const current = backend?.roots.find(item => item.root === root && item.subsystem === "application-host");
    if (!current || current.state !== "running") {
      if (command === "status") { emit({ root, state: current?.state || "stopped", started: false }); return; }
      throw new Error("No running reviewed account application is available. This command did not start or replay one.");
    }
  }
  const child = await connectAccountApplication(directory, extensionPath);
  child.on("error", () => console.error("PKM_ACCOUNT_CLI_CHANNEL_UNCONFIRMED"));
  try {
    if (command === "development-tree") {
      const requestFile = fs.realpathSync(values.request!);
      if (!fs.statSync(requestFile).isFile() || fs.statSync(requestFile).size > 65536)
        throw new Error("Development tree requests require a bounded JSON file of at most 64 KiB.");
      const request: unknown = JSON.parse(fs.readFileSync(requestFile, "utf8"));
      if (!request || typeof request !== "object" || Array.isArray(request))
        throw new Error("Development tree request must be an owner operation object.");
      emit(await accountApplicationRequest(child, "development-task", { request }));
      return;
    }
    if (pluginCommand) {
      emit(await accountApplicationRequest(child, "chat", { operation: "runtime-plugin", arguments: {
        operation: command.slice("chat-plugin-".length), directory: values["runtime-directory"],
        digest: values.digest, revision: values.revision === undefined ? undefined : Number(values.revision),
      } }));
      return;
    }
    if (command === "stop") { await accountApplicationRequest(child, "close"); emit({ root, cleanStopAcknowledged: true }); return; }
    const status = await accountApplicationRequest(child, "status");
    if (command === "access-token") {
      if (typeof status.connection?.token !== "string") throw new Error("The owner did not return a browser access token.");
      write(status.connection.token + "\n");
      return;
    }
    emit({ root, state: "running", pid: status.pid, origin: status.connection?.origin,
      payloadBuild: status.payloadBuild, busy: status.busy, capabilities: status.capabilities,
      credentialPersistence: status.credentialPersistence, fullBusinessHostCutover: status.fullBusinessHostCutover });
  } finally { child.disconnect(); child.unref(); }
}

if (require.main === module) void accountApplicationCli(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : "Account Backend command failed.");
  process.exitCode = 1;
});
