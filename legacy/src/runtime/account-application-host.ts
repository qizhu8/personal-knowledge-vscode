import * as path from "node:path";
import * as fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { startPortableChatBrowser } from "./portable-chat-browser";
import { HostWriterAdmission } from "./host-writer-admission";
import { bindManagedProfileHostAdmission, completeManagedProfile, managedWriterAdmissionState,
  registerManagedProfile, resolveManagedWriterSession } from "./managed-writer-session";
import { accountApplicationMemento, assertAccountApplicationBinding, readAccountApplicationJson,
  assertPublicAccountApplicationSettings, writeAccountApplicationJson, type AccountApplicationBinding } from "./account-application-state";
import { createAccountChatRetrieval } from "./account-chat-retrieval";
import { createAccountChatMcp } from "./account-chat-mcp";
import { prepareAccountPublicMcp } from "./account-public-mcp";
import { readAccountPublicMcpReview } from "./account-public-mcp-review";
import { prepareStableMcpLauncher } from "../mcp/stable-mcp-launcher";
import type { AccountPublicMcpDefinition } from "./account-application-protocol";
import { createAccountNativeSurfaces, type AccountNativeSurfaceEvent } from "./account-native-surfaces";
import { createAccountNativeCapabilities, type AccountNativeCapabilityEvent } from "./account-native-capabilities";
import { withReviewedAccountSdkHost, type ReviewedAccountSdkHostFactory } from "./account-sdk-host";
import { createAccountTaskOwnerAuthority } from "./account-task-owner-authority";
import { accountSecretAccountId, openAccountSecretStorage, readReviewedAccountSecretConfiguration } from "./account-secret-store";
import * as store from "../knowledge/filestore";
import { parsePkmLocator, resolvePkmLocator, type PkmLocatorInventoryEntry } from "../knowledge/knowledge-locator";
import { portableChatDialogs } from "../host/portable-dialogs";
import { createAccountPortalExecution } from "./account-portal-execution";
import { createAccountSystemApplications } from "./account-system-applications";
import { createAccountChatManager } from "./account-chat-manager";
import { createAccountApplicationPanel } from "./account-application-panel";
import { createAccountPanelServices } from "./account-panel-services";
import { createAccountGitHubSyncStatus } from "./account-github-sync-status";
import type { SharedBrowserBinding } from "./shared-browser-server";
import { createPresentationLifecycle } from "./presentation-lifecycle";
import { PluginLifecycleJournal } from "./plugin-lifecycle";
import { ChatRuntimeGenerations } from "../chat/chat-runtime-generations";
import { verifyChatRuntimePlugin } from "../chat/chat-runtime-plugin-loader";
import { DevelopmentTaskStore } from "../chat/development-task-ledger";
import { createDevelopmentTaskHarness, developmentTaskInputDigest, type DevelopmentTaskSettlement } from "../chat/development-task-harness";
import { createNoteDevelopmentTaskSource } from "../chat/note-development-task-source";
import { projectDevelopmentTasks } from "../chat/development-task-projection";
import { createDevelopmentTaskQueue } from "../chat/development-task-queue";
import { noteDevelopmentTaskInput } from "../chat/note-development-task-input";
import type { DevelopmentTaskVersion, DevelopmentTaskView } from "../chat/development-task-contract";
import { accountApplicationConfigurationKeys, accountApplicationSecretKey, type AccountCredentialRequest } from "./account-application-protocol";
export { accountApplicationConfigurationKeys, accountApplicationSecretKey, type AccountCredentialRequest } from "./account-application-protocol";

export type AccountApplicationStartupStage = "binding" | "writer-session" | "lifecycle-journal" | "presentation-lifecycle"
  | "browser-endpoint" | "runtime-preflight" | "public-mcp-preflight" | "secret-store" | "profile-registration" | "task-registry" | "system-services" | "portal" | "chat-controller" | "queue-runtime" | "ready";

/** Real business ownership, with only credential persistence delegated to a reviewed SecretStorage adapter. */
export async function startAccountApplicationHost(directory: string, extensionPath: string,
  credentialRequest: (request: AccountCredentialRequest | AccountNativeSurfaceEvent | AccountNativeCapabilityEvent) => void,
  payload: { assertCurrent(): void; assertResource(filename: string): void; authorizeVerifiedRuntime?(extensionPath: string): void } = {
    assertCurrent() { throw new Error("An installed application payload guard is required."); },
    assertResource() { throw new Error("An installed application resource guard is required."); },
  }, privateCapabilities: { nativeSdk?: ReviewedAccountSdkHostFactory; startupStage?(stage: AccountApplicationStartupStage): void } = {}) {
  const stage = (value: AccountApplicationStartupStage) => privateCapabilities.startupStage?.(value);
  stage("binding");
  const bindingPath = path.join(directory, "binding.json");
  const binding = readAccountApplicationJson<AccountApplicationBinding>(bindingPath);
  assertAccountApplicationBinding(binding);
  const original = JSON.stringify(binding);
  const root = binding.root;
  const workspacePins = binding.workspacePaths.map(directory => {
    const stat = fs.lstatSync(directory, { bigint: true });
    return { directory, identity: `${stat.dev}:${stat.ino}` };
  });
  assertPublicAccountApplicationSettings(readAccountApplicationJson(path.join(directory, "configuration.json")));
  stage("browser-endpoint");
  const endpointPath = path.join(directory, "browser-endpoint.json");
  type BrowserEndpoint = { schema: "pkm.account-browser-endpoint/v1"; rootIdentity: string; sessionId: string; port: number };
  let endpoint: BrowserEndpoint | undefined;
  let endpointExists = true;
  try { endpoint = readAccountApplicationJson<BrowserEndpoint>(endpointPath); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; endpointExists = false; }
  if (endpointExists && (!endpoint || endpoint.schema !== "pkm.account-browser-endpoint/v1" || endpoint.rootIdentity !== binding.rootIdentity
    || endpoint.sessionId !== binding.sessionId || !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535))
    throw new Error("Account Browser endpoint does not match the reviewed Root and session. No endpoint was changed.");
  stage("writer-session");
  resolveManagedWriterSession(root, binding.sessionId);
  const admission = new HostWriterAdmission(root, () => root);
  let closed = false, closing = false, credentialBridge: string | undefined, credentialClient: string | undefined;
  let credentialGeneration = 0;
  const credentials = new Map<string, string>();
  const pending = new Map<string, { resolve(): void; reject(error: Error): void; timer: NodeJS.Timeout;
    key: string; value?: string; generation: number }>();
  const assertRootIdentity = () => {
    assertAccountApplicationBinding(binding);
    if (JSON.stringify(readAccountApplicationJson(bindingPath)) !== original)
      throw new Error("Account application authorization changed; no operation was retargeted.");
    managedWriterAdmissionState(root, binding.sessionId);
    for (const pin of workspacePins) {
      const stat = fs.lstatSync(pin.directory, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(pin.directory) !== pin.directory
        || `${stat.dev}:${stat.ino}` !== pin.identity)
        throw new Error("An account workspace identity changed; review a new binding explicitly. No workspace was retargeted.");
    }
  };
  const assertRootBinding = () => {
    admission.assertCurrentRoot(root);
    assertRootIdentity();
    if (managedWriterAdmissionState(root, binding.sessionId) !== "accepting")
      throw new Error("Account application business admission is fenced; no new work was admitted.");
  };
  const assertRootCurrent = () => {
    if (closed || closing) throw new Error("Account application Host is closed or draining.");
    assertRootBinding();
  };
  const assertLedgerAuthority = () => { assertRootCurrent(); payload.assertCurrent(); };
  let assertDevelopmentMode: (() => void) | undefined;
  const assertCurrent = () => { assertLedgerAuthority(); assertDevelopmentMode?.(); };
  const assertPublicMcpOwnerCurrent = () => {
    if (closed) throw new Error("Account application Host is closed.");
    assertRootBinding();
    payload.assertCurrent();
    assertDevelopmentMode?.();
  };
  stage("lifecycle-journal");
  if (new PluginLifecycleJournal(directory).hasUncertainty())
    throw new Error("Historical business lifecycle receipts remain unresolved; no owner was adopted or cleared.");
  // Already-admitted UI settlement retains stable Root custody while business admission drains.
  stage("presentation-lifecycle");
  const presentationLifecycle = createPresentationLifecycle(directory, root, () => {
    if (closed) throw new Error("Stable account presentation owner is closed.");
    assertRootBinding();
  });
  stage("runtime-preflight");
  const runtimeGenerations = new ChatRuntimeGenerations(directory, root, assertRootCurrent);
  const runtimeSelection = runtimeGenerations.selection();
  if (runtimeSelection) runtimeGenerations.resolve(runtimeSelection.digest).assertCurrent();
  else verifyChatRuntimePlugin(path.join(extensionPath, "dist/chat-runtime-plugin"), payload.assertResource).assertCurrent();
  stage("public-mcp-preflight");
  let publicMcpHasActiveWork = () => admission.status().inFlight > 0;
  const publicMcpPreparation = await prepareAccountPublicMcp({
    directory, extensionPath, binding, assertOwnerCurrent: assertPublicMcpOwnerCurrent,
    assertBusinessCurrent: assertCurrent, authorizeVerifiedRuntime: payload.authorizeVerifiedRuntime,
    hasActiveWork: () => publicMcpHasActiveWork(),
  });
  let publicMcp: Awaited<ReturnType<NonNullable<typeof publicMcpPreparation>["start"]>> | undefined;
  stage("secret-store");
  const secretConfiguration = readReviewedAccountSecretConfiguration(directory);
  const accountSecrets = secretConfiguration ? await openAccountSecretStorage({ directory, assertCurrent,
    binding: { root, sessionId: binding.sessionId, accountId: accountSecretAccountId(),
      provider: secretConfiguration.binding.provider } }) : undefined;
  if (accountSecrets) {
    const key = await accountSecrets.get("personalKnowledge.aiApiKey");
    if (key) credentials.set("personalKnowledge.aiApiKey", key);
  }
  stage("profile-registration");
  const profile = registerManagedProfile(root, binding.sessionId,
    createHash("sha256").update(`account-application:${directory}`).digest("hex"));
  bindManagedProfileHostAdmission(root, profile, admission);
  const assertTaskOwnerCurrent = createAccountTaskOwnerAuthority({
    directory, root, admission, isRetired: () => closed || closing,
    assertBinding: assertRootIdentity, assertPayload: () => payload.assertCurrent(),
  });
  const assertTaskSettlementCurrent = () => { assertTaskOwnerCurrent(); assertDevelopmentMode?.(); };
  const state = accountApplicationMemento(path.join(directory, "application-state.json"), assertRootCurrent);
  const settings = accountApplicationMemento(path.join(directory, "configuration.json"), assertRootCurrent);
  const githubSyncStatus = createAccountGitHubSyncStatus({ root, assertCurrent });
  const panelServices = createAccountPanelServices({ directory, configuration: settings,
    githubSyncStatus: () => githubSyncStatus.read(),
    hasApiKey: () => { assertCurrent(); return !!credentials.get("personalKnowledge.aiApiKey"); } });
  const subscriptions: Array<{ dispose(): void }> = [];
  const panels = new Set<SharedBrowserBinding>();
  const changed = () => { for (const panel of panels) panel.postMessage({ command: "sharedDataChanged" }); };
  stage("task-registry");
  store.setStorePath(root);
  const developmentSource = createNoteDevelopmentTaskSource({ root, assertCurrent: assertTaskOwnerCurrent });
  const developmentLedger = new DevelopmentTaskStore({ directory, root, assertCurrent: assertTaskOwnerCurrent, source: developmentSource });
  const developmentDirectory = path.join(directory, "development-task-ledger");
  const reportDevelopmentTaskError = (error: Error) => console.error("PKM_ACCOUNT_DEVELOPMENT_TASK_FAILED", error.name, error.message);
  // Only preconfigured owner state activates enforcement; there is no public JSON enable switch.
  const developmentHarness = developmentLedger.hasEnabledProjects()
    ? createDevelopmentTaskHarness({ ledger: developmentLedger, assertCurrent,
      assertSettlementCurrent: assertTaskSettlementCurrent, report: reportDevelopmentTaskError })
    : undefined;
  const developmentDirectoryPin = fs.lstatSync(developmentDirectory, { bigint: true });
  assertDevelopmentMode = () => {
    if (!developmentHarness) {
      const current = fs.lstatSync(developmentDirectory, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== developmentDirectoryPin.dev
        || current.ino !== developmentDirectoryPin.ino || current.mode !== developmentDirectoryPin.mode)
        throw new Error("Development task registry identity changed; no disabled-mode fallback was admitted.");
      try { fs.lstatSync(path.join(developmentDirectory, "state.json")); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
    }
    if (developmentLedger.hasEnabledProjects() !== !!developmentHarness)
      throw new Error("Development task mode changed after account startup; new business admission is denied until an explicit owner restart.");
  };
  const assertDevelopmentTasksEnabled = () => {
    assertCurrent();
    if (!developmentHarness) throw new Error("Development task enforcement is not enabled for this account Host. Owner preconfiguration and restart are required.");
    return developmentHarness;
  };
  stage("system-services");
  const system = createAccountSystemApplications({ directory, extensionPath, root, sessionId: binding.sessionId, assertCurrent, admission });
  const nativeCapabilities = createAccountNativeCapabilities({ root, workspacePaths: binding.workspacePaths, assertCurrent,
    send: credentialRequest, markUncertain: detail => admission.markUncertain(detail) });
  const retrieval = createAccountChatRetrieval({ directory, extensionPath, root, assertCurrent,
    applications: settings.get("enabledApplications"), python: system.python, admission });
  const mcp = createAccountChatMcp({ assertCurrent,
    knowledge: (operation, args) => knowledgeApi(operation, args),
    system: (operation, args) => systemApi(operation, args),
    observe: async work => {
      const outcome = await admission.run("chat", async () => {
        try { return { value: await work() }; } catch (error) { return { error }; }
      });
      if ("error" in outcome) throw outcome.error;
      return outcome.value as Awaited<ReturnType<typeof work>>;
    } });
  const systemApi = async (operation: string, args: Record<string, any> = {}) => {
    if (operation === "retrieval-status") { assertCurrent(); return retrieval.status(); }
    if (operation === "retrieval-refresh") return retrieval.refresh();
    const result = await system.api(operation, args);
    if (["script-save", "recipe-save", "environment-add", "environment-update", "environment-remove"].includes(operation)
      || operation === "action" && ["save_graph", "definition_save", "source_save"].includes(String(args.method))) changed();
    return result;
  };
  let knowledgeApi: (operation: string, args: Record<string, unknown>) => Promise<any>;
  stage("portal");
  const portal = await createAccountPortalExecution({ directory, extensionPath, root,
    workspacePaths: binding.workspacePaths, sessionId: binding.sessionId, assertCurrent,
    taskTree: () => developmentHarness,
    observeWriter: work => admission.run("chat", work) });
  const credentialMutation = (operation: "store" | "delete", key: string, value?: string) => {
    assertCurrent();
    if (accountSecrets) {
      if (!accountApplicationSecretKey(key)) return Promise.reject(new Error("Unsupported account credential key."));
      return (operation === "store" ? accountSecrets.store(key, value!) : accountSecrets.delete(key)).then(() => {
        if (operation === "delete") credentials.delete(key); else credentials.set(key, value!);
      }, error => {
        if (accountSecrets.status().phase === "uncertain") admission.markUncertain("Account OS credential persistence is unconfirmed; no fallback or replay is safe.");
        throw error;
      });
    }
    if (!accountApplicationSecretKey(key) || !credentialBridge)
      return Promise.reject(new Error("Reconnect a reviewed credential adapter before changing account credentials. No plaintext fallback is available."));
    if (pending.size >= 32) return Promise.reject(new Error("Credential adapter request budget exhausted."));
    const bridgeId = credentialBridge, id = randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Credential persistence is unconfirmed; no retry or plaintext fallback was attempted. Reconnect and review the stored credential."));
      }, 5000);
      pending.set(id, { resolve, reject, timer, key, value, generation: credentialGeneration });
      try { credentialRequest({ type: "account-credential", bridgeId, id, operation, key, value }); }
      catch {
        clearTimeout(timer); pending.delete(id);
        reject(new Error("Credential adapter is unavailable; no plaintext fallback was attempted."));
      }
    });
  };
  stage("chat-controller");
  let developmentQueue: ReturnType<typeof createDevelopmentTaskQueue> | undefined;
  const manager = createAccountChatManager({ assertCurrent, ledger: developmentLedger, source: developmentSource,
    harness: developmentHarness, queue: () => developmentQueue, projects: () => system.projectSnapshot().projects });
  const host = await startPortableChatBrowser({
    manager,
    taskTree: developmentHarness,
    presentationLifecycle,
    presentationOwnerId: admission.status().ownerId,
    assertActivationAuthority: () => {
      assertCurrent();
      const status = admission.status();
      if (status.state !== "accepting" || status.inFlight || status.detail || pending.size
        || portal.isBusy || system.isBusy || nativeCapabilities.status().inFlight
        || mcp.status().inFlight || mcp.status().connections)
        throw new Error("The stable account authority has active or uncertain admissions; no controller publication is authorized.");
    },
    runtimePlugin: { directory: path.join(extensionPath, "dist/chat-runtime-plugin"), assertResource: payload.assertResource },
    loopbackPort: endpoint?.port,
    assets: path.join(extensionPath, "dist", "webview"),
    assertResource: payload.assertResource,
    context: { extensionPath, globalStorageUri: { fsPath: directory }, workspaceState: state, globalState: state,
      subscriptions, secrets: {
        get: async key => {
          assertRootCurrent();
          return accountSecrets ? accountSecrets.get(key) : credentials.get(key);
        },
        store: (key, value) => credentialMutation("store", key, value),
        delete: key => credentialMutation("delete", key),
      } },
    authorization: { root, assertCurrent }, workspacePaths: binding.workspacePaths,
    storageNamespace: createHash("sha256").update(`account-application:${root}`).digest("hex").slice(0, 16),
    isTrusted: () => { assertRootCurrent(); return true; },
    configuration: () => ({
      get: settings.get,
      update: async (name, value) => {
        if (!(accountApplicationConfigurationKeys as readonly string[]).includes(name))
          throw new Error("This setting is not supported by the account application Host.");
        assertPublicAccountApplicationSettings(value);
        await settings.update(name, value);
      },
    }),
    dialogs: portableChatDialogs(),
    builtinTools: portal.builtinTools,
    bindExecutionTools: portal.bindExecutionTools,
    remoteExecutionSelected: portal.remoteExecutionSelected,
    executionTargetIdentity: portal.executionTargetIdentity,
    initialBuiltinTools: () => portal.initialBuiltinTools,
    actionRequest: (method, params) => systemApi("action", { method, params }),
    memoryPython: () => ({ path: system.python(), valid: true, error: "" }),
    connectMcp: signal => mcp.connect(signal),
    nativeClient: withReviewedAccountSdkHost(nativeCapabilities, privateCapabilities.nativeSdk || nativeCapabilities.reviewedSdkHost,
      { root, workspacePaths: binding.workspacePaths, assertCurrent }),
    createSurface: async (surface, browserBinding) => {
      if (surface !== "panel") throw new Error("The separate Applications center is not migrated; open the account-owned panel.");
      const panel = createAccountApplicationPanel({ directory, extensionPath, root, binding: browserBinding,
        assertCurrent, system: systemApi, reviewSystem: system.review,
        knowledge: (operation, args) => knowledgeApi(operation, args), state, services: panelServices });
      panels.add(browserBinding);
      return { ...panel, dispose() { panels.delete(browserBinding); panel.dispose(); } };
    },
    retrieval: retrieval.retrieval,
    observeWriter: (work, cancellation) => cancellation ? admission.observeCancellation(work) : admission.run("chat", work),
    report: error => console.error("PKM_ACCOUNT_APPLICATION_OPERATION_FAILED", error.name),
  });
  stage("queue-runtime");
  developmentQueue = developmentHarness ? createDevelopmentTaskQueue({
    ledger: developmentLedger, source: developmentSource, harness: developmentHarness, assertCurrent,
    input: definition => noteDevelopmentTaskInput(developmentSource, definition),
  }) : undefined;
  if (developmentQueue) {
    try { await host.canonicalQueue.attach(developmentQueue.runtime); }
    catch (error) { await host.close(); throw error; }
  }
  if (!endpoint) {
    try {
      assertCurrent();
      const port = Number(new URL(host.connection!.origin).port);
      writeAccountApplicationJson(endpointPath, { schema: "pkm.account-browser-endpoint/v1",
        rootIdentity: binding.rootIdentity, sessionId: binding.sessionId, port } satisfies BrowserEndpoint);
    } catch (error) {
      await host.close();
      throw error;
    }
  }
  const optionalResourceRoots = [...["skills", "notes", "papers"].map(name => path.join(root, name)),
    path.join(directory, "subscriptions/cache")];
  const nativeResourceRoots = [path.join(extensionPath, "dist/webview"), path.join(extensionPath, "dist/chat-runtime-plugin/ui"),
    path.join(extensionPath, "node_modules/marked")]
    .filter(filename => fs.existsSync(filename)).map(filename => fs.realpathSync(filename)).concat(optionalResourceRoots);
  const nativeSurfaces = createAccountNativeSurfaces({ assertCurrent, assertResource: host.assertResource,
    assertReceiptAuthority: assertCurrent,
    createFrameSession: surface => host.createFrameSession(surface, "native"),
    verifiedResources: surface => surface === "chat" ? host.nativeChatResources() : undefined,
    createClient: host.createClient, send: credentialRequest,
    resourceRoots: nativeResourceRoots,
    optionalResourceRoots });
  const initialConnection = host.connection;
  const getSkill = (key: string) => {
    const direct = store.skillGet(key), value = direct || store.skillGet(key.split("/").pop() || "");
    if (!value || !direct && value._key !== key) return null;
    if (store.skillList().filter(item => item.name === value.name).length !== 1)
      throw new Error("Canonical Skill names are ambiguous; resolve duplicate names before editing.");
    return value;
  };
  const application = {
    stagePresentations: host.stagePresentations,
    preparePresentationRetirement: host.preparePresentationRetirement,
    startSingletonBrowserCutover: host.startSingletonBrowserCutover,
    stageCandidatePresentation: host.stageCandidatePresentation,
    stageCandidateDomPresentation: host.stageCandidateDomPresentation,
    async publicMcpDefinition(): Promise<AccountPublicMcpDefinition> {
      assertCurrent();
      if (!publicMcpPreparation) return { enabled: false,
        reason: readAccountPublicMcpReview(directory, binding)?.access === "disabled" ? "disabled" : "review-required" };
      if (!publicMcp) throw new Error("The reviewed account MCP owner is not ready; no legacy fallback was started.");
      const status = await publicMcp.status();
      if (status.phase !== "accepting" || status.uncertain)
        throw new Error("The account MCP owner requires review; no alternate owner was started.");
      const launch = await prepareStableMcpLauncher({ root, extensionPath, executable: process.execPath,
        writable: publicMcpPreparation.access === "writable" });
      assertCurrent();
      return { enabled: true, command: launch.command, args: launch.args, env: launch.env,
        version: "pkm.stable-entry/v1" };
    },
    status() {
      let payloadError: string | undefined, bindingError: string | undefined, taskTreeError: string | undefined;
      let memoryAvailable = false;
      try { system.python(); memoryAvailable = true; } catch { /* Runtime review remains an explicit prerequisite. */ }
      try {
        assertAccountApplicationBinding(binding);
        if (JSON.stringify(readAccountApplicationJson(bindingPath)) !== original)
          throw new Error("Account application binding changed; explicit recovery is required.");
      } catch (error) { bindingError = (error as Error).message; }
      try { payload.assertCurrent(); } catch (error) { payloadError = (error as Error).message; }
      try { assertDevelopmentMode?.(); } catch (error) { taskTreeError = error instanceof Error ? error.message : String(error); }
      return { pid: process.pid, root, connection: initialConnection, runtimePlugin: host.runtimePluginStatus(),
        nativeResourceRoots: [...nativeResourceRoots],
        busy: host.isBusy || portal.isBusy || system.isBusy || nativeCapabilities.status().inFlight > 0
          || admission.status().inFlight > 0,
        capabilities: ["canonical-chat", "skill-note-recall", "canonical-knowledge-recall", "canonical-skill-note-api", "canonical-panel",
          "account-owned-mcp", "reviewed-python-memory", "native-presentation",
          "canonical-script-api", "account-environment-registry", "canonical-recipe-api", "canonical-action-authoring"],
        fullBusinessHostCutover: false, credentialPersistence: accountSecrets?.status().provider || "reviewed-secret-storage-bridge",
        credentialStore: accountSecrets?.status(),
        credentialBridgeAttached: !!credentialBridge, admission: admission.status(), portal: portal.status(),
        memory: { available: memoryAvailable, runtime: "explicitly-reviewed-python" },
        taskTree: { enabled: !!developmentHarness, publicActivation: false, ...(taskTreeError ? { error: taskTreeError } : {}) },
        system: system.status(),
        retrieval: retrieval.status(), mcp: mcp.status(), nativeCapabilities: nativeCapabilities.status(),
        publicMcp: { configured: !!publicMcpPreparation, access: publicMcpPreparation?.access || "disabled" },
        payloadBuild: binding.payloadBuild, payloadError, bindingError, closing };
    },
    attachCredentials(bridgeId: string, initial: Record<string, string>, clientId: string) {
      assertCurrent();
      if (accountSecrets) throw new Error("A reviewed account OS credential provider is selected. No native credential override or bridge fallback was attempted.");
      if (!/^[a-f0-9-]{36}$/.test(bridgeId) || !/^[a-f0-9-]{36}$/.test(clientId)
        || !initial || typeof initial !== "object" || Array.isArray(initial)
        || Object.entries(initial).some(([key, value]) => !accountApplicationSecretKey(key) || typeof value !== "string"
          || Buffer.byteLength(value) > 65536))
        throw new Error("Invalid reviewed credential adapter.");
      if (credentialBridge && (credentialBridge !== bridgeId || credentialClient !== clientId))
        throw new Error("A credential adapter is already attached; explicit detach is required. No active adapter was taken over.");
      credentialBridge = bridgeId;
      credentialClient = clientId;
      credentialGeneration++;
      for (const [key, value] of Object.entries(initial)) credentials.set(key, value);
    },
    detachCredentials(bridgeId: string, clientId: string) {
      if (credentialBridge !== bridgeId || credentialClient !== clientId) return;
      credentialBridge = undefined;
      credentialClient = undefined;
      credentialGeneration++;
      for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("Credential adapter detached; persistence may be unconfirmed. No retry was attempted.")); }
      pending.clear();
    },
    detachCredentialClient(clientId: string) {
      if (clientId !== credentialClient || !credentialBridge) return;
      this.detachCredentials(credentialBridge, clientId);
    },
    credentialResult(message: { bridgeId: string; id: string; ok: boolean; clientId: string }) {
      const item = pending.get(message.id);
      if (!item || message.bridgeId !== credentialBridge || message.clientId !== credentialClient
        || item.generation !== credentialGeneration) return;
      clearTimeout(item.timer); pending.delete(message.id);
      if (!message.ok) { item.reject(new Error("Credential adapter refused persistence; no plaintext fallback was attempted.")); return; }
      if (item.value === undefined) credentials.delete(item.key); else credentials.set(item.key, item.value);
      item.resolve();
    },
    control: host.control,
    developmentTasks: {
      manager: {
        prepareModel(chatId: string, modelId: string, selection?: import("../chat/development-task-queue").DevelopmentTaskControlSelection) {
          assertDevelopmentTasksEnabled();
          return host.canonicalQueue.manage(() => {
            if (selection) developmentQueue!.assertControlSelection(chatId, selection, "prepareModel");
            return developmentQueue!.prepareModel(chatId, modelId);
          });
        },
        requestCheckpoint(chatId: string, selection?: import("../chat/development-task-queue").DevelopmentTaskControlSelection) {
          assertDevelopmentTasksEnabled();
          return host.canonicalQueue.manage(() => {
            if (selection) developmentQueue!.assertControlSelection(chatId, selection, "requestCheckpoint");
            return developmentQueue!.requestCheckpoint(chatId);
          });
        },
        async restore(chatId: string, selection?: import("../chat/development-task-queue").DevelopmentTaskControlSelection) {
          assertDevelopmentTasksEnabled();
          await host.canonicalQueue.manage(() => {
            if (selection) developmentQueue!.assertControlSelection(chatId, selection, "restore");
            return developmentQueue!.restore(chatId);
          });
          return host.canonicalQueue.projection(chatId);
        },
        ready(projectId: string) {
          assertDevelopmentTasksEnabled();
          return host.canonicalQueue.manage(() => developmentQueue!.ready(projectId));
        },
        enqueue(command: Parameters<NonNullable<typeof developmentQueue>["enqueue"]>[0]) {
          assertDevelopmentTasksEnabled();
          return host.canonicalQueue.manage(() => developmentQueue!.enqueue(command));
        },
        async dispatch(command: Parameters<NonNullable<typeof developmentQueue>["enqueue"]>[0]) {
          assertDevelopmentTasksEnabled();
          const selection = await host.canonicalQueue.manage(() => developmentQueue!.enqueue(command));
          await host.canonicalQueue.advance(selection.chatId);
          return host.canonicalQueue.projection(selection.chatId);
        },
      },
      project(projectId: string, view: DevelopmentTaskView = "all") {
        assertTaskSettlementCurrent();
        return projectDevelopmentTasks(developmentLedger.snapshot(projectId), developmentSource.list(projectId), view);
      },
      register(projectId: string, workItemId: string, expectedRevision: number) {
        assertDevelopmentTasksEnabled();
        return developmentLedger.register(projectId, workItemId, expectedRevision);
      },
      transition(command: Parameters<DevelopmentTaskStore["transition"]>[0]) {
        assertDevelopmentTasksEnabled();
        return developmentLedger.transition(command);
      },
      review(command: Parameters<DevelopmentTaskStore["review"]>[0]) {
        assertDevelopmentTasksEnabled();
        return developmentLedger.review(command);
      },
      execute(command: DevelopmentTaskVersion & { chatId: string; agentId: string; text: string }) {
        const harness = assertDevelopmentTasksEnabled();
        const { text, ...version } = command;
        const inputDigest = developmentTaskInputDigest(text);
        return harness.execute({ ...version, inputDigest }, () => {
          const result = host.control("send", { chatId: command.chatId, prompt: text });
          const settled: Promise<DevelopmentTaskSettlement> = result.then(value => {
            const reply = value && typeof value === "object" && "reply" in value ? value.reply : undefined;
            if (reply && typeof reply === "object" && "status" in reply && reply.status === "complete")
              return { outcome: "complete", evidence: [`chat:${command.chatId}`, `input-sha256:${inputDigest}`] };
            const error = new Error("Development task Chat has no confirmed complete reply; orchestration outcome is unknown.");
            reportDevelopmentTaskError(error);
            return { outcome: "unknown", evidence: [], reason: error.message };
          }, error => {
            const reason = error instanceof Error ? error.message : String(error);
            reportDevelopmentTaskError(error instanceof Error ? error : new Error(reason));
            return { outcome: "unknown", evidence: [], reason };
          });
          return { result, settled };
        });
      },
    },
    canonicalQueue: host.canonicalQueue,
    createSurface: host.createSurface,
    createClient: host.createClient,
    nativeSurface: nativeSurfaces.control,
    nativeCapability: nativeCapabilities.control,
    attachGitHubSyncStatus(clientId: string, directory: unknown) { githubSyncStatus.attach(clientId, directory); },
    detachNativeClient(clientId: string) {
      nativeSurfaces.detach(clientId); nativeCapabilities.detach(clientId); githubSyncStatus.detach(clientId);
    },
    portal: portal.control,
    system: systemApi,
    async knowledge(operation: string, args: Record<string, unknown>) {
      if (operation === "development-task-project") {
        if (typeof args.projectId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(args.projectId)
          || args.view !== undefined && (typeof args.view !== "string" || !["all", "active-todo", "failed", "planning"].includes(args.view)))
          throw new Error("Provide an exact development project identity and supported task-tree view.");
        return application.developmentTasks.project(args.projectId, (args.view ?? "all") as DevelopmentTaskView);
      }
      assertCurrent();
      if (["development-task-register", "development-task-transition", "development-task-review"].includes(operation))
        throw new Error("Development task writes require a reviewed task-tree owner action path; read-only knowledge requests do not grant mutation.");
      const key = typeof args.key === "string" ? args.key : "";
      if (operation === "resolve-locator") {
        if (typeof args.locator !== "string" || args.locator.length > 8192) throw new Error("Provide a bounded PKM path.");
        const parsed = parsePkmLocator(args.locator), inventory: PkmLocatorInventoryEntry[] = [];
        if (parsed.kind === "chat") return resolvePkmLocator(args.locator, inventory);
        if (parsed.kind === "local-path" || parsed.kind === "knowledge") {
          for (const area of ["notes", "skills", "papers"]) {
            if (parsed.kind === "local-path" && area !== parsed.area) continue;
            const rows = area === "notes" ? store.noteList(undefined, Number.MAX_SAFE_INTEGER)
              : area === "skills" ? store.skillList() : store.paperList();
            for (const row of rows) {
              const identity = area === "skills" ? [row.category, row.name].filter(Boolean).join("/") : row.slug;
              if (typeof identity !== "string" || !identity) throw new Error("Canonical knowledge has no navigation identity.");
              inventory.push({ area, relativePath: `${identity}.md`, slug: identity,
                title: row.title ?? row.name ?? identity, knowledgeId: row.knowledgeId });
            }
          }
        } else if (parsed.kind === "script" || parsed.kind === "script-path") {
          const script = await application.system("script-resolve", { locator: parsed.locator });
          inventory.push({ area: "scripts", relativePath: script.path, slug: script.path, title: path.basename(script.path),
            knowledgeId: parsed.kind === "script" ? parsed.scriptId : undefined, aliases: [parsed.locator] });
        } else throw new Error("This PKM locator application has not migrated to the account owner; no native Host was called.");
        return resolvePkmLocator(args.locator, inventory);
      }
      if (operation === "note-folder-pins") return { folders: store.noteFolderPins() };
      if (operation === "paper-facets") return store.paperFacets();
      if (operation === "paper-groups") return store.paperGroups();
      if (operation === "note-todo-read") {
        const note = store.noteGet(key);
        if (!note) throw new Error("Note is no longer available.");
        return { snapshot: store.noteWorkItemsRead(key), content: note.content, documentKind: note.documentKind };
      }
      if (operation === "folder-list" || operation === "folder-refresh") {
        const area = String(args.area || "");
        if (!["notes", "skills", "papers", "scripts"].includes(area)) throw new Error(`Unsupported account category tree: ${area}`);
        const category = String(args.category || "");
        if (category.length > 1024 || category.includes("\\") || category.includes("\0")
          || category && category.split("/").some(part => !part || part === "." || part === ".."))
          throw new Error("Provide a canonical category inside the Knowledge Root.");
        const areaRoot = path.join(binding.root, area), target = path.join(areaRoot, category);
        if (operation === "folder-list") {
          if (fs.existsSync(areaRoot) && fs.realpathSync(areaRoot) !== areaRoot)
            throw new Error("Category links are not an account-owned inventory target.");
          return { folders: store.folderList(area) };
        }
        let timer: NodeJS.Timeout | undefined;
        let expired = false;
        const scan = admission.run("ui", async () => {
          let handle: fs.promises.FileHandle | undefined;
          try {
            try {
              if (await fs.promises.realpath(target) !== target)
                throw new Error("Category links are not an account-owned folder refresh target.");
              handle = await fs.promises.open(target, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
              const pinned = `/proc/self/fd/${handle.fd}`;
              if (await fs.promises.realpath(pinned) !== target)
                throw new Error("Category changed during folder refresh.");
              await fs.promises.readdir(pinned);
              if (await fs.promises.realpath(target) !== target || await fs.promises.realpath(pinned) !== target)
                throw new Error("Category changed during folder refresh.");
              assertCurrent();
              if (!expired && area === "notes") store.invalidateNoteMetadataCache(category);
            } catch (error: any) {
              // An uncreated content area is an empty inventory, not a request to create it.
              if (category || error?.code !== "ENOENT" || fs.existsSync(areaRoot)) throw error;
            } finally { await handle?.close(); }
            assertCurrent();
            return { ok: true, category, changedPath: `${area}/${category ? category + "/" : ""}` };
          } catch (error: any) {
            return { ok: false, category, error: error?.message || String(error) };
          }
        });
        // A UI deadline does not cancel the underlying read or claim that admission drained.
        return Promise.race([scan, new Promise(resolve => {
          timer = setTimeout(() => {
            expired = true;
            resolve({ ok: false, category, error: "Folder scan timed out after 3 seconds" });
          }, 3000);
        })]).finally(() => { if (timer) clearTimeout(timer); });
      }
      if (operation === "note-list" || operation === "skill-list" || operation === "paper-list") {
        const offset = args.offset ?? 0, limit = args.limit ?? 100;
        if (!Number.isSafeInteger(offset) || Number(offset) < 0 || !Number.isSafeInteger(limit)
          || Number(limit) < 1 || Number(limit) > 1000) throw new Error("Use a nonnegative offset and a limit from 1 to 1000.");
        const values = operation === "note-list" ? store.noteList(undefined, Number.MAX_SAFE_INTEGER)
          : operation === "paper-list" ? store.paperList() : store.skillList();
        const items = values.slice(Number(offset), Number(offset) + Number(limit));
        return { items, total: values.length,
          nextOffset: Number(offset) + items.length < values.length ? Number(offset) + items.length : null };
      }
      if (operation === "note-get" || operation === "skill-get" || operation === "paper-get") {
        const value = operation === "note-get" ? store.noteGet(key)
          : operation === "paper-get" ? store.paperGet(key) : getSkill(key);
        return { value, digest: value ? createHash("sha256").update(JSON.stringify(value)).digest("hex") : "absent" };
      }
      if (operation !== "note-upsert" && operation !== "skill-upsert") throw new Error("Unsupported account knowledge operation.");
      if (!key || key.length > 512 || key.split("/").some(part => !part || part === "." || part === ".." || store.storeSafeName(part) !== part)
        || typeof args.content !== "string"
        || Buffer.byteLength(args.content) > 512 * 1024 || typeof args.expectedDigest !== "string")
        throw new Error("A bounded canonical key/content and expectedDigest are required.");
      const previous = operation === "note-upsert" ? store.noteGet(key) : getSkill(key);
      if (operation === "skill-upsert" && !previous && store.skillGet(key.split("/").pop()!))
        throw new Error("That canonical Skill name already exists at another path; review its stable name before editing.");
      const digest = previous ? createHash("sha256").update(JSON.stringify(previous)).digest("hex") : "absent";
      if (args.expectedDigest !== digest) throw new Error("Knowledge changed; reread and review before writing.");
      if (previous?.documentKind === "todo-board") throw new Error("Todo Boards require their structured application APIs.");
      if (args.tags !== undefined && (!Array.isArray(args.tags) || args.tags.length > 100
        || args.tags.some(tag => typeof tag !== "string" || tag.length > 128))
        || args.priority !== undefined && !["normal", "high", "highest"].includes(String(args.priority))
        || args.title !== undefined && (typeof args.title !== "string" || args.title.length > 512)
        || args.type !== undefined && (typeof args.type !== "string" || args.type.length > 64))
        throw new Error("Provide bounded canonical knowledge metadata.");
      const name = key.split("/").pop()!, category = key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : previous?.category || "";
      return admission.run("ui", () => operation === "note-upsert" ? store.noteUpsert({ slug: key,
        title: typeof args.title === "string" ? args.title : previous?.title || name, category,
        type: typeof args.type === "string" ? args.type : previous?.type || "note",
        tags: Array.isArray(args.tags) ? args.tags : previous?.tags ? JSON.parse(previous.tags) : [], content: args.content as string })
        : store.skillUpsert({ previousName: previous?.name || name, name: previous?.name || name, category,
          ...(Array.isArray(args.tags) ? { tags: args.tags } : {}),
          ...(args.priority !== undefined ? { priority: args.priority as store.SkillPriority } : {}),
          ...(typeof args.description === "string" ? { description: args.description } : {}), content: args.content as string }))
        .then(result => { changed(); return result; });
    },
    async close() {
      assertAccountApplicationBinding(binding);
      if (JSON.stringify(readAccountApplicationJson(bindingPath)) !== original)
        throw new Error("Account application binding changed; explicit recovery is required.");
      if (host.isBusy || portal.isBusy || system.isBusy || admission.status().inFlight || nativeCapabilities.status().inFlight)
        throw new Error("Account application Host has active or uncertain work; nothing was cancelled or replayed.");
      if (publicMcp && !publicMcp.isIdle())
        throw new Error("Full public MCP has connected peers or active/uncertain work; disconnect and genuinely drain before closing the account owner.");
      host.assertClosable();
      closing = true;
      try { await publicMcp?.close(); }
      catch (error) { closing = false; throw error; }
      await portal.close();
      await host.close();
      await mcp.close();
      await retrieval.close();
      await system.drain();
      nativeSurfaces.dispose();
      nativeCapabilities.dispose();
      system.dispose();
      await admission.drain();
      completeManagedProfile(root, profile);
      closed = true;
      credentials.clear();
      for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("Credential adapter closed.")); }
      pending.clear();
      for (const subscription of subscriptions) subscription.dispose();
    },
  };
  knowledgeApi = application.knowledge;
  publicMcpHasActiveWork = () => {
    const status = admission.status();
    return status.state !== "accepting" || !!status.detail || status.inFlight > 0
      || host.isBusy || portal.isBusy || system.isBusy || nativeCapabilities.status().inFlight > 0 || pending.size > 0;
  };
  if (publicMcpPreparation) publicMcp = await publicMcpPreparation.start(profile, admission);
  stage("ready");
  return application;
}
