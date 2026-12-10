import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { inspectAccountBackend } from "./account-backend";
import { assertAccountApplicationBinding, readAccountApplicationJson, writeAccountApplicationJson,
  type AccountApplicationBinding } from "./account-application-state";
import { assertLoadedAccountApplicationCode, reviewAccountApplicationPayload } from "./account-application-payload";
import { discoverManagedProfiles, enrollExistingManagedWriterSession } from "./managed-writer-session";
import { privateServiceDirectory, withServiceLifecycleLock } from "./service-private-state";
import { verifyNextPayload } from "./next-payload-verifier";
import { DevelopmentTaskStore } from "../chat/development-task-ledger";

interface ArchivedProfileInspection {
  root: string; sessionId: string; profileId: string; reviewSha256: string;
  originalProfileCompletionRecorded: boolean; effects: "UNKNOWN"; cutoverAuthorized: false;
  profileUnknownExplicitlyAbandoned: boolean; abandonedProfilePids: number[];
  componentOnly: boolean; fixtureDirectory?: string;
  maintenanceScope: "root-offline" | "session-metadata-only"; rootQuiescenceEstablished: boolean;
}
interface RecoveryApi {
  inspectArchivedNativeWriterProfile(root: string, archive: string, sha: string,
    sessionId: string, profileId: string, scope: "root-offline" | "session-metadata-only",
    disposition: "original-completion" | "abandoned-unknown"): Promise<ArchivedProfileInspection>;
  inspectArchivedNativeWriterProfileComponent(fixture: unknown, archive: string, sha: string,
    sessionId: string, profileId: string, scope: "root-offline" | "session-metadata-only",
    disposition: "original-completion" | "abandoned-unknown"): Promise<ArchivedProfileInspection>;
}
export interface AccountNativeSessionReview {
  archive: string;
  reviewSha256: string;
  sessionId: string;
  maintenanceScope?: "session-metadata-only";
  acknowledgeNotRootQuiescent?: true;
  acknowledgeAbandonedOwnerUnknown?: true;
}
const importPayload = new Function("url", "return import(url)") as (url: string) => Promise<unknown>;
function isRecoveryApi(value: unknown): value is RecoveryApi {
  return !!value && typeof value === "object"
    && "inspectArchivedNativeWriterProfile" in value && typeof value.inspectArchivedNativeWriterProfile === "function"
    && "inspectArchivedNativeWriterProfileComponent" in value && typeof value.inspectArchivedNativeWriterProfileComponent === "function";
}

async function rebind(directory: string, extensionPath: string, options: AccountNativeSessionReview, fixture?: unknown) {
  if (!options || Object.keys(options).some(key => !["archive", "reviewSha256", "sessionId",
    "maintenanceScope", "acknowledgeNotRootQuiescent", "acknowledgeAbandonedOwnerUnknown"].includes(key))
    || typeof options.archive !== "string" || !path.isAbsolute(options.archive)
    || !/^[a-f0-9]{64}$/.test(options.reviewSha256) || !/^[a-f0-9-]{36}$/.test(options.sessionId))
    throw new Error("Native rebind requires an exact archive, review SHA-256 and fresh managed session.");
  if (options.maintenanceScope !== undefined && options.maintenanceScope !== "session-metadata-only"
    || options.acknowledgeNotRootQuiescent !== undefined && options.acknowledgeNotRootQuiescent !== true
    || Boolean(options.maintenanceScope) !== Boolean(options.acknowledgeNotRootQuiescent))
    throw new Error("Metadata-only rebind requires its explicit scope and acknowledgement that Root quiescence is not established.");
  const scope = options.maintenanceScope ?? "root-offline";
  if (options.acknowledgeAbandonedOwnerUnknown !== undefined
    && (options.acknowledgeAbandonedOwnerUnknown !== true || scope !== "session-metadata-only"))
    throw new Error("Abandoned owner UNKNOWN requires explicit metadata-only scope and acknowledgement.");
  const abandoned = options.acknowledgeAbandonedOwnerUnknown === true;
  const disposition = abandoned ? "abandoned-unknown" : "original-completion";
  assertLoadedAccountApplicationCode(extensionPath);
  const component = fixture !== undefined;
  const modulePath = component
    ? path.resolve(__dirname, "../../../dist/native-writer-recovery.js")
    : path.join(verifyNextPayload(extensionPath).root, "server/dist/native-writer-recovery.js");
  const api = await importPayload(pathToFileURL(modulePath).href);
  if (!isRecoveryApi(api)) throw new Error("The verified native recovery payload lacks profile inspection; nothing was rebound.");
  return withServiceLifecycleLock(directory, async () => {
    const filename = path.join(directory, "binding.json");
    const binding = readAccountApplicationJson<AccountApplicationBinding>(filename);
    assertAccountApplicationBinding(binding);
    const original = JSON.stringify(binding);
    if (binding.sessionId === options.sessionId)
      throw new Error("Native rebind requires a distinct fresh session; an old scope was not reused.");
    const profileId = createHash("sha256").update(`account-application:${directory}`).digest("hex");
    const inspect = () => component
      ? api.inspectArchivedNativeWriterProfileComponent(fixture, options.archive, options.reviewSha256, binding.sessionId, profileId, scope, disposition)
      : api.inspectArchivedNativeWriterProfile(binding.root, options.archive, options.reviewSha256, binding.sessionId, profileId, scope, disposition);
    const reviewed = await inspect();
    if (reviewed.root !== binding.root || reviewed.sessionId !== binding.sessionId || reviewed.profileId !== profileId
      || reviewed.reviewSha256 !== options.reviewSha256 || reviewed.originalProfileCompletionRecorded !== !abandoned
      || reviewed.profileUnknownExplicitlyAbandoned !== abandoned
      || !Array.isArray(reviewed.abandonedProfilePids)
      || abandoned && (!reviewed.abandonedProfilePids.length
        || reviewed.abandonedProfilePids.some(pid => !Number.isSafeInteger(pid) || pid <= 0))
      || reviewed.effects !== "UNKNOWN" || reviewed.cutoverAuthorized !== false || reviewed.componentOnly !== component
      || reviewed.maintenanceScope !== scope || scope === "session-metadata-only" && reviewed.rootQuiescenceEstablished !== false)
      throw new Error("Archived profile inspection does not match the exact account scope.");
    if (component && (!reviewed.fixtureDirectory || fs.realpathSync(directory) !== directory
      || !directory.startsWith(reviewed.fixtureDirectory + path.sep)))
      throw new Error("Cold component rebinding is restricted to that fixture's private application directory.");
    const backend = await inspectAccountBackend();
    const previous = backend?.roots.find(item => item.root === binding.root && item.subsystem === "application-host");
    const assertStoppedOwner = async () => {
      const current = await inspectAccountBackend();
      const record = current?.roots.find(item => item.root === binding.root && item.subsystem === "application-host");
      if (JSON.stringify(record) !== JSON.stringify(previous) || current?.id !== backend?.id)
        throw new Error("Account owner changed during native rebind; nothing was retargeted.");
      if (record && (record.state !== "stopped" || record.identity !== binding.rootIdentity
        || (abandoned ? !record.pid || !reviewed.abandonedProfilePids.includes(record.pid)
          : record.exitCode !== 0 || record.signal)))
        throw new Error("Native rebind requires a cleanly stopped account owner or the explicitly abandoned archived owner; live or uncertain owners were not retargeted.");
    };
    await assertStoppedOwner();
    const assertCurrent = () => {
      assertAccountApplicationBinding(binding);
      if (JSON.stringify(readAccountApplicationJson(filename)) !== original
        || enrollExistingManagedWriterSession(binding.root) !== options.sessionId)
        throw new Error("Account binding or fresh native session changed; nothing was retargeted.");
      const profiles = discoverManagedProfiles(binding.root, options.sessionId);
      if (!profiles.length || profiles.some(profile => profile.state !== "drained"))
        throw new Error("The fresh session requires original completed profiles; stopped processes are not drain evidence.");
      if (fs.existsSync(path.join(directory, "account-secret-provider.json"))
        || fs.existsSync(path.join(directory, "account-secret-intent.json")))
        throw new Error("Explicitly resolve/revoke the old session's secret-provider review first; no credential review or uncertain secret intent was copied or deleted.");
    };
    const sourceUnavailable = () => { throw new Error("Native rebind cannot read, execute or rewrite Work Item Source."); };
    const ledger = new DevelopmentTaskStore({ directory, root: binding.root, assertCurrent,
      source: { read: sourceUnavailable, list: sourceUnavailable } });
    const assertRebind = () => {
      assertCurrent();
      if (ledger.hasEnabledProjects())
        throw new Error("An enabled development tree requires separate execution-ledger migration; no old execution authority was inherited.");
    };
    assertRebind();
    const payload = reviewAccountApplicationPayload(directory, extensionPath);
    const successor = { ...binding, sessionId: options.sessionId, payloadBuild: payload.build, reviewedAt: new Date().toISOString() };
    const audits = path.join(directory, "native-session-reviews");
    fs.mkdirSync(audits, { recursive: true, mode: 0o700 });
    privateServiceDirectory(audits);
    const audit = path.join(audits, `${randomUUID()}.json`);
    const browserPath = path.join(directory, "browser-endpoint.json");
    const readBrowser = (): { schema: string; rootIdentity: string; sessionId: string; port: number } | undefined => {
      try {
        const value = readAccountApplicationJson<{ schema: string; rootIdentity: string; sessionId: string; port: number }>(browserPath);
        if (!value || typeof value !== "object" || Array.isArray(value))
          throw new Error("Invalid account Browser endpoint; no endpoint was retired or retargeted.");
        return value;
      }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return undefined; }
    };
    const browser = readBrowser(), browserOriginal = JSON.stringify(browser);
    if (browser && (browser.schema !== "pkm.account-browser-endpoint/v1" || browser.rootIdentity !== binding.rootIdentity
      || !/^[a-f0-9-]{36}$/.test(browser.sessionId) || !Number.isInteger(browser.port) || browser.port < 1 || browser.port > 65535
      || Object.keys(browser).some(key => !["schema", "rootIdentity", "sessionId", "port"].includes(key))))
      throw new Error("Invalid account Browser endpoint; no endpoint was retired or retargeted.");
    const retiredBrowserEndpoint = browser ? `${audit}.browser-endpoint.json` : undefined;
    writeAccountApplicationJson(audit, { schema: "pkm.account-native-session-review/v1", previous: binding, successor,
      archive: options.archive, reviewSha256: options.reviewSha256, componentOnly: component,
      maintenanceScope: scope, rootQuiescenceEstablished: reviewed.rootQuiescenceEstablished,
      effects: "UNKNOWN", originalProfileCompletionRecorded: reviewed.originalProfileCompletionRecorded,
      profileUnknownExplicitlyAbandoned: abandoned, abandonedProfilePids: reviewed.abandonedProfilePids,
      retiredBrowserEndpoint, browserEndpoint: browser, registeredWritersDrained: false,
      automaticReplay: false, cutoverAuthorized: false });
    await inspect();
    await assertStoppedOwner();
    assertRebind();
    if (JSON.stringify(readBrowser()) !== browserOriginal)
      throw new Error("Account Browser endpoint changed during review; nothing was retargeted.");
    if (retiredBrowserEndpoint) {
      fs.linkSync(browserPath, retiredBrowserEndpoint);
      const auditDirectory = fs.openSync(audits, "r");
      try { fs.fsyncSync(auditDirectory); } finally { fs.closeSync(auditDirectory); }
      fs.unlinkSync(browserPath);
      const applicationDirectory = fs.openSync(directory, "r");
      try { fs.fsyncSync(applicationDirectory); } finally { fs.closeSync(applicationDirectory); }
    }
    writeAccountApplicationJson(filename, successor);
    return { rebound: true as const, root: binding.root, previousSessionId: binding.sessionId,
      sessionId: successor.sessionId, payloadBuild: payload.build, audit, componentOnly: component,
      maintenanceScope: scope, rootQuiescenceEstablished: reviewed.rootQuiescenceEstablished,
      originalProfileCompletionRecorded: reviewed.originalProfileCompletionRecorded,
      profileUnknownExplicitlyAbandoned: abandoned, retiredBrowserEndpoint,
      effects: "UNKNOWN" as const, automaticReplay: false as const, started: false as const, cutoverAuthorized: false as const };
  }, "application-owner.lock");
}

export async function reviewAccountNativeSessionRebind(directory: string, extensionPath: string, options: AccountNativeSessionReview) {
  return rebind(directory, extensionPath, options);
}

/** Source qualification only; the fixed Core factory must recognize this newly created fixture. */
export async function reviewAccountNativeSessionRebindComponent(fixture: unknown, directory: string,
  extensionPath: string, options: AccountNativeSessionReview) {
  if (fixture === undefined) throw new Error("A genuine cold component fixture is required.");
  return rebind(directory, extensionPath, options, fixture);
}
