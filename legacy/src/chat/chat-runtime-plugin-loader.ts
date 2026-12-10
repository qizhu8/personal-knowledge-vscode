import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { builtinModules } from "node:module";
import { Script } from "node:vm";
import { UnsupportedChatHostCapabilityError } from "./chat-controller-runtime";
import type { ChatRuntimePluginExports, ChatRuntimePluginIdentity, ChatRuntimeOwnerCapabilities } from "./chat-runtime-plugin-contract";

const inventory = ["controller.cjs", "ui/api-chat.html", "ui/api-chat.js", "ui/api-chat.css", "ui/api-chat-library.js"].sort();
const capabilities = ["knowledge-store", "knowledge-storage", "transactions", "build-identity", "application-policy",
  "harness-authority", "baseline-events", "portal-authority"].sort();
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Existing owner modules, not copies inside the business artifact. No Host Chat module is loaded here. */
function pick<T, K extends keyof T>(owner: T, names: readonly K[]): Pick<T, K> {
  return Object.freeze(Object.fromEntries(names.map(name => [name, owner[name]]))) as Pick<T, K>;
}
function ownerCapabilities(assertEffect?: () => void): ChatRuntimeOwnerCapabilities {
  const owner: ChatRuntimeOwnerCapabilities = {
    "knowledge-store": pick(require("../knowledge/filestore") as typeof import("../knowledge/filestore"),
      ["getStorePath", "noteList", "noteGet", "skillList", "skillGet", "paperList", "paperGet",
        "noteWorkItemCommand", "noteWorkItemNotes", "noteWorkItemsRead", "todoBoardCreate"]),
    "knowledge-storage": pick(require("../knowledge/storage") as typeof import("../knowledge/storage"), ["scriptList", "scriptGet"]),
    transactions: pick(require("../runtime/cross-process-lock") as typeof import("../runtime/cross-process-lock"),
      ["withCrossProcessLock", "withCrossProcessLockSync"]),
    "build-identity": pick(require("../runtime/extension-host-runtime") as typeof import("../runtime/extension-host-runtime"), ["loadedExtensionBuild"]),
    "application-policy": pick(require("../runtime/application-policy") as typeof import("../runtime/application-policy"), ["applicationEnabled"]),
    "harness-authority": pick(require("../runtime/native-harness-actions") as typeof import("../runtime/native-harness-actions"),
      ["recordedActionReferences", "readHarnessActions"]),
    "baseline-events": pick(require("../runtime/pkm-baseline") as typeof import("../runtime/pkm-baseline"), ["recordBaselineEvent"]),
    "portal-authority": pick(require("../chatroom/portal-runtime") as typeof import("../chatroom/portal-runtime"),
      ["onPortalChanged", "portalChatRemoved", "portalState", "portalToolAllowed", "validPortalReview", "validPortalSource"]),
  };
  if (!assertEffect) return owner;
  const effects = new Set(["noteWorkItemCommand", "todoBoardCreate", "recordBaselineEvent", "portalChatRemoved"]);
  return Object.fromEntries(Object.entries(owner).map(([name, facet]) => [name,
    Object.freeze(Object.fromEntries(Object.entries(facet).map(([key, value]) => [key,
      effects.has(key) ? (...args: unknown[]) => { assertEffect(); return Reflect.apply(value as Function, undefined, args); } : value,
    ]))),
  ])) as unknown as ChatRuntimeOwnerCapabilities;
}

/** Verification never evaluates candidate business code. */
export function verifyChatRuntimePlugin(directory: string, assertResource?: (filename: string) => void) {
  if (!path.isAbsolute(directory) || fs.realpathSync(directory) !== directory)
    throw new Error("Chat runtime plugin requires a canonical absolute directory.");
  const safe = (filename: string, directory = false) => {
    const stat = fs.lstatSync(filename);
    if (fs.realpathSync(filename) !== filename || stat.isSymbolicLink()
      || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024)
      || process.getuid && stat.uid !== process.getuid() || process.platform !== "win32" && (stat.mode & 0o022))
      throw new Error("Chat runtime plugin must contain only owner-controlled regular artifacts.");
  };
  safe(directory, true); safe(path.join(directory, "ui"), true);
  const roots = fs.readdirSync(directory).sort();
  const files = roots.includes("chat-process-runtime.js") ? [...inventory, "chat-process-runtime.js"].sort() : inventory;
  const rootInventory = ["controller.cjs", "manifest.json", "ui", ...(files.includes("chat-process-runtime.js") ? ["chat-process-runtime.js"] : [])].sort().join();
  if (roots.join() !== rootInventory
    || fs.readdirSync(path.join(directory, "ui")).sort().join() !== inventory.filter(name => name.startsWith("ui/")).map(name => name.slice(3)).join())
    throw new Error("Chat runtime plugin directory inventory is incompatible.");
  const read = (name: string) => {
    const filename = path.join(directory, name);
    safe(filename); assertResource?.(filename);
    return fs.readFileSync(filename);
  };
  const manifestBytes = read("manifest.json");
  if (manifestBytes.length > 8192) throw new Error("Chat runtime plugin manifest exceeds its budget.");
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (!manifest || Object.keys(manifest).sort().join() !== "abi,capabilities,files,id,schema,uiAbi,version"
    || manifest.schema !== "pkm.chat.runtime-plugin/v1" || manifest.id !== "pkm.first-party.chat-runtime"
    || manifest.abi !== "pkm.chat.controller/v1" || manifest.uiAbi !== "pkm.chat.ui/v1"
    || typeof manifest.version !== "string" || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(manifest.version)
    || !Array.isArray(manifest.capabilities) || manifest.capabilities.join() !== capabilities.join()
    || !manifest.files || Object.keys(manifest.files).sort().join() !== files.join())
    throw new Error("Chat runtime plugin identity, capability ABI or inventory is incompatible.");
  const bytes = new Map<string, Buffer>();
  for (const name of files) {
    const value = read(name);
    if (typeof manifest.files[name] !== "string" || !/^[a-f0-9]{64}$/.test(manifest.files[name])
      || hash(value) !== manifest.files[name]) throw new Error(`Chat runtime plugin digest mismatch: ${name}`);
    bytes.set(name, value);
  }
  const signatures = new Map<string, string>();
  const assertCurrent = () => {
    safe(directory, true); safe(path.join(directory, "ui"), true);
    if (fs.readdirSync(directory).sort().join() !== rootInventory
      || fs.readdirSync(path.join(directory, "ui")).sort().join() !== inventory.filter(name => name.startsWith("ui/")).map(name => name.slice(3)).join())
      throw new Error("Chat runtime plugin inventory changed. Drain and review a new generation; nothing was replayed.");
    for (const name of ["manifest.json", ...files]) {
      const filename = path.join(directory, name);
      safe(filename); assertResource?.(filename);
      const stat = fs.statSync(filename, { bigint: true });
      const signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
      if (signatures.get(name) === signature) continue;
      if (hash(fs.readFileSync(filename)) !== (name === "manifest.json" ? hash(manifestBytes) : manifest.files[name]))
        throw new Error("Chat runtime plugin generation changed. Drain and review; running-task migration is unsupported, nothing was replayed.");
      signatures.set(name, signature);
    }
  };
  assertCurrent();
  const html = bytes.get("ui/api-chat.html")!.toString("utf8");
  if (!html.includes('id="pkm-chat-loading"') || !html.includes("{{hostHealthScript}}") || !html.includes("{{script}}"))
    throw new Error("Chat runtime plugin UI ABI is incompatible.");
  const applicationDeclarations = html.match(/<meta name="pkm-application-producers"[^>]*>/g) || [];
  if (applicationDeclarations.length > 1 || applicationDeclarations.length === 1
    && applicationDeclarations[0] !== '<meta name="pkm-application-producers" content="pkm.presentation.application-sources/v1:state,delta">')
    throw new Error("Chat runtime plugin application producer declaration is incompatible.");
  const replacementDeclarations = html.match(/<meta name="pkm-state-projection-producer"[^>]*>/g) || [];
  if (replacementDeclarations.length > 1 || replacementDeclarations.length === 1
    && replacementDeclarations[0] !== '<meta name="pkm-state-projection-producer" content="pkm.presentation.state-replacement/v1">'
    || replacementDeclarations.length && !applicationDeclarations.length)
    throw new Error("Chat runtime plugin state replacement producer declaration is incompatible.");
  const textDeclarations = html.match(/<meta name="pkm-text-append-producer"[^>]*>/g) || [];
  if (textDeclarations.length > 1 || textDeclarations.length === 1
    && textDeclarations[0] !== '<meta name="pkm-text-append-producer" content="pkm.presentation.text-coverage/v1">'
    || textDeclarations.length && !replacementDeclarations.length)
    throw new Error("Chat runtime plugin canonical text producer declaration is incompatible.");
  const terminalDeclarations = html.match(/<meta name="pkm-terminal-text-producer"[^>]*>/g) || [];
  if (terminalDeclarations.length > 1 || terminalDeclarations.length === 1
    && terminalDeclarations[0] !== '<meta name="pkm-terminal-text-producer" content="pkm.presentation.terminal-text/v1">'
    || terminalDeclarations.length && !textDeclarations.length)
    throw new Error("Chat runtime plugin terminal text declaration is incompatible.");
  const dialogDeclarations = html.match(/<meta name="pkm-host-dialog-producer"[^>]*>/g) || [];
  if (dialogDeclarations.length > 1 || dialogDeclarations.length === 1
    && dialogDeclarations[0] !== '<meta name="pkm-host-dialog-producer" content="pkm.presentation.host-dialog/v1">')
    throw new Error("Chat runtime plugin host dialog declaration is incompatible.");
  const uiDeclarations = html.match(/<meta name="pkm-ui-state-producer"[^>]*>/g) || [];
  if (uiDeclarations.length > 1 || uiDeclarations.length === 1
    && uiDeclarations[0] !== '<meta name="pkm-ui-state-producer" content="pkm.presentation.ui-state/v1">')
    throw new Error("Chat runtime plugin UI-only state declaration is incompatible.");
  const recoveryDeclarations = html.match(/<meta name="pkm-ui-input-recovery-producer"[^>]*>/g) || [];
  if (recoveryDeclarations.length > 1 || recoveryDeclarations.length === 1
    && (uiDeclarations.length !== 1 || recoveryDeclarations[0] !== '<meta name="pkm-ui-input-recovery-producer" content="pkm.presentation.ui-input-recovery/v1">'))
    throw new Error("Chat runtime plugin UI-only input recovery declaration is incompatible.");
  const transferDeclarations = html.match(/<meta name="pkm-ui-transfer-producer"[^>]*>/g) || [];
  if (transferDeclarations.length > 1 || transferDeclarations.length === 1
    && (recoveryDeclarations.length !== 1 || transferDeclarations[0] !== '<meta name="pkm-ui-transfer-producer" content="pkm.presentation.ui-transfer/v1">'))
    throw new Error("Chat runtime plugin UI-only transfer declaration is incompatible.");
  const stagingDeclarations = html.match(/<meta name="pkm-ui-staging-producer"[^>]*>/g) || [];
  if (stagingDeclarations.length > 1 || stagingDeclarations.length === 1
    && (recoveryDeclarations.length !== 1 || applicationDeclarations.length !== 1
      || stagingDeclarations[0] !== '<meta name="pkm-ui-staging-producer" content="pkm.presentation.ui-staging/v1">'))
    throw new Error("Chat runtime plugin UI staging declaration is incompatible.");
  const candidateDeclarations = html.match(/<meta name="pkm-candidate-readonly-producer"[^>]*>/g) || [];
  const retirementDeclarations = html.match(/<meta name="pkm-ui-retirement-producer"[^>]*>/g) || [];
  if (retirementDeclarations.length > 1 || retirementDeclarations.length === 1
    && (stagingDeclarations.length !== 1 || retirementDeclarations[0] !== '<meta name="pkm-ui-retirement-producer" content="pkm.presentation.ui-retirement/v1">'))
    throw new Error("Chat runtime plugin source retirement declaration is incompatible.");
  const adoptionDeclarations = html.match(/<meta name="pkm-production-adoption-producer"[^>]*>/g) || [];
  if (adoptionDeclarations.length > 1 || adoptionDeclarations.length === 1
    && (retirementDeclarations.length !== 1 || adoptionDeclarations[0] !== '<meta name="pkm-production-adoption-producer" content="pkm.presentation.production-adoption/v1:plain-text">'))
    throw new Error("Chat runtime plugin production adoption declaration is incompatible.");
  if (candidateDeclarations.length > 1 || candidateDeclarations.length === 1
    && (applicationDeclarations.length !== 1 || candidateDeclarations[0] !== '<meta name="pkm-candidate-readonly-producer" content="pkm.presentation.candidate-readonly/v1:plain-text">'))
    throw new Error("Chat runtime plugin read-only candidate declaration is incompatible.");
  const renderDeclarations = html.match(/<meta name="pkm-presentation-only-producer"[^>]*>/g) || [];
  if (renderDeclarations.length > 1 || renderDeclarations.length === 1
    && (applicationDeclarations.length !== 1 || renderDeclarations[0] !== '<meta name="pkm-presentation-only-producer" content="pkm.presentation.render-only/v1:plain-text">'))
    throw new Error("Chat runtime plugin presentation-only declaration is incompatible.");
  const domDeclarations = html.match(/<meta name="pkm-candidate-dom-producer"[^>]*>/g) || [];
  if (domDeclarations.length > 1 || domDeclarations.length === 1
    && (renderDeclarations.length !== 1 || domDeclarations[0] !== '<meta name="pkm-candidate-dom-producer" content="pkm.presentation.candidate-dom/v1:plain-text">'))
    throw new Error("Chat runtime plugin candidate DOM declaration is incompatible.");
  const custodyDeclarations = html.match(/<meta name="pkm-candidate-ui-custody-producer"[^>]*>/g) || [];
  if (custodyDeclarations.length > 1 || custodyDeclarations.length === 1
    && (domDeclarations.length !== 1 || custodyDeclarations[0] !== '<meta name="pkm-candidate-ui-custody-producer" content="pkm.presentation.candidate-ui-custody/v1:plain-text">'))
    throw new Error("Chat runtime plugin candidate UI custody declaration is incompatible.");
  for (const name of ["ui/api-chat.js", "ui/api-chat-library.js"])
    new Script(bytes.get(name)!.toString("utf8"), { filename: name });
  new Script(bytes.get("controller.cjs")!.toString("utf8"), { filename: "controller.cjs" });
  const processWorker = bytes.get("chat-process-runtime.js");
  if (processWorker) new Script(processWorker.toString("utf8"), { filename: "chat-process-runtime.js" });
  return { bytes: new Map([["manifest.json", manifestBytes], ...bytes]), assertCurrent,
    identity: Object.freeze({
      id: manifest.id, abi: manifest.abi, version: manifest.version, digest: hash(manifestBytes), uiRoot: path.join(directory, "ui"),
      presentationApplications: Object.freeze(applicationDeclarations.length ? ["state", "delta"] : []),
      stateReplacementSupported: replacementDeclarations.length === 1,
      textCoverageSupported: textDeclarations.length === 1,
      terminalTextSupported: terminalDeclarations.length === 1,
      hostDialogsSupported: dialogDeclarations.length === 1,
      uiStateSupported: uiDeclarations.length === 1,
      uiInputRecoverySupported: recoveryDeclarations.length === 1,
      uiTransferSupported: transferDeclarations.length === 1,
      uiStagingSupported: stagingDeclarations.length === 1,
      uiRetirementSupported: retirementDeclarations.length === 1,
      productionAdoptionSupported: adoptionDeclarations.length === 1,
      candidateReadonlySupported: candidateDeclarations.length === 1,
      presentationOnlySupported: renderDeclarations.length === 1,
      candidateDomSupported: domDeclarations.length === 1,
      candidateUiCustodySupported: custodyDeclarations.length === 1,
    }) as ChatRuntimePluginIdentity };
}

export function loadChatRuntimePlugin(directory: string, assertResource?: (filename: string) => void, assertEffect?: () => void): {
  plugin: ChatRuntimePluginExports; identity: ChatRuntimePluginIdentity; assertCurrent(): void;
} {
  const verified = verifyChatRuntimePlugin(directory, assertResource);
  const { bytes, identity, assertCurrent } = verified;
  const owner = ownerCapabilities(assertEffect);
  const module = { exports: {} as ChatRuntimePluginExports };
  const filename = path.join(directory, "controller.cjs");
  const load = (name: string): unknown => {
    if (name.startsWith("pkm-owner:")) {
      const capability = name.slice("pkm-owner:".length);
      if (!Object.prototype.hasOwnProperty.call(owner, capability))
        throw new Error(`Chat runtime requested an undeclared owner capability: ${capability}`);
      return owner[capability as keyof ChatRuntimeOwnerCapabilities];
    }
    if (name.startsWith("pkm-unsupported:")) throw new UnsupportedChatHostCapabilityError(name.slice("pkm-unsupported:".length));
    if (builtinModules.includes(name) || name.startsWith("node:") && builtinModules.includes(name.slice(5))) return require(name);
    throw new Error(`Chat runtime attempted an unbundled dependency: ${name}. No Host Chat module was loaded.`);
  };
  const execute = new Script(`(function(require,module,exports,__filename,__dirname){\n${bytes.get("controller.cjs")!.toString("utf8")}\n})`,
    { filename }).runInThisContext();
  execute(load, module, module.exports, filename, directory);
  if (module.exports.id !== identity.id || module.exports.abi !== identity.abi || typeof module.exports.create !== "function")
    throw new Error("Chat runtime artifact did not export the reviewed controller ABI.");
  return { plugin: module.exports, assertCurrent, identity };
}
