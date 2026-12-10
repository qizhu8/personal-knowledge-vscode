import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { attachAccountApplicationHost, inspectAccountBackend, launchAccountBackendChild,
  type AccountBackendChild } from "./account-backend";
import { assertAccountApplicationBinding, readAccountApplicationJson, writeAccountApplicationJson, type AccountApplicationBinding } from "./account-application-state";
import { assertLoadedAccountApplicationCode, readAccountApplicationPayload, reviewAccountApplicationPayload } from "./account-application-payload";
import { discoverManagedProfiles, enrollExistingManagedWriterSession } from "./managed-writer-session";
import { withServiceLifecycleLock } from "./service-private-state";
import type { DevelopmentTaskSnapshot } from "../chat/development-task-contract";
import { readAccountPublicMcpReview } from "./account-public-mcp-review";

/** Explicit operator review at a real stopped/drained boundary; never an in-band execution grant. */
export async function reviewAccountDevelopmentTree(directory: string, extensionPath: string,
  projectId: string, expectedRevision: number): Promise<DevelopmentTaskSnapshot> {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(projectId) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    throw new Error("Development tree review requires an exact project identity and nonnegative ledger revision.");
  assertLoadedAccountApplicationCode(extensionPath);
  return withServiceLifecycleLock(directory, async () => {
    const filename = path.join(directory, "binding.json");
    const binding = readAccountApplicationJson<AccountApplicationBinding>(filename);
    assertAccountApplicationBinding(binding);
    const publicMcp = readAccountPublicMcpReview(directory, binding);
    if (publicMcp && publicMcp.access !== "disabled")
      throw new Error("Disable full public MCP admission before enabling task-tree enforcement; its aliases cannot bypass the canonical Harness.");
    const original = JSON.stringify(binding);
    const backend = await inspectAccountBackend();
    const previous = backend?.roots.find(item => item.root === binding.root && item.subsystem === "application-host");
    if (previous && (previous.state !== "stopped" || previous.exitCode !== 0 || previous.signal))
      throw new Error("Development tree review requires a cleanly stopped account owner. Running or uncertain work was not migrated.");
    const assertCurrent = () => {
      assertAccountApplicationBinding(binding);
      if (JSON.stringify(readAccountApplicationJson(filename)) !== original
        || enrollExistingManagedWriterSession(binding.root) !== binding.sessionId
        || discoverManagedProfiles(binding.root, binding.sessionId).some(profile => profile.state !== "drained"))
        throw new Error("Development tree review requires the exact managed session and independently drained writers.");
    };
    assertCurrent();
    if (!binding.payloadBuild) throw new Error("Review this exact account payload before enabling development tree enforcement.");
    readAccountApplicationPayload(directory, binding.payloadBuild, extensionPath);
    const { ProjectStore } = await import("../workflows/project-store");
    if (!new ProjectStore(path.join(binding.root, ".pkm/state")).list().projects.some(project => project.projectId === projectId))
      throw new Error("Development tree review requires an existing project in this exact account Root.");
    const { createNoteDevelopmentTaskSource } = await import("../chat/note-development-task-source");
    const { DevelopmentTaskStore } = await import("../chat/development-task-ledger");
    const store = await import("../knowledge/filestore");
    const previousRoot = store.getStorePath();
    store.setStorePath(binding.root);
    try {
      const source = createNoteDevelopmentTaskSource({ root: binding.root, assertCurrent });
      const ledger = new DevelopmentTaskStore({ directory, root: binding.root, assertCurrent, source });
      return ledger.enable(projectId, expectedRevision);
    } finally { store.setStorePath(previousRoot); }
  }, "application-owner.lock");
}

/** Explicit reviewed switch only; a process-exit receipt is not a domain drain certificate. */
export async function reviewAccountApplicationUpgrade(directory: string, extensionPath: string): Promise<string> {
  assertLoadedAccountApplicationCode(extensionPath);
  const filename = path.join(directory, "binding.json");
  const binding = readAccountApplicationJson<AccountApplicationBinding>(filename);
  assertAccountApplicationBinding(binding);
  const backend = await inspectAccountBackend();
  const previous = backend?.roots.find(item => item.root === binding.root && item.subsystem === "application-host");
  if (previous && (previous.state !== "stopped" || previous.exitCode !== 0 || previous.signal))
    throw new Error("Drain the current application Host cleanly before reviewing a payload switch. An uncertain or abnormal exit was not promoted to success.");
  const profileId = createHash("sha256").update(`account-application:${directory}`).digest("hex");
  if (discoverManagedProfiles(binding.root, binding.sessionId).some(profile => profile.profileId === profileId && profile.state !== "drained"))
    throw new Error("The previous application owner has no managed domain-drain evidence. Recover it explicitly; no payload switch or replay occurred.");
  const pin = reviewAccountApplicationPayload(directory, extensionPath);
  writeAccountApplicationJson(filename, { ...binding, payloadBuild: pin.build, reviewedAt: new Date().toISOString() });
  return pin.build;
}

export function accountApplicationRequest(child: AccountBackendChild, command: string, args: Record<string, unknown> = {}): Promise<any> {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const finish = (error?: Error, value?: unknown) => {
      clearTimeout(timer);
      child.off("message", receive); child.off("exit", exit); child.off("error", failure);
      error ? reject(error) : resolve(value);
    };
    const receive = (message: any) => {
      if (message?.type !== "account-application-result" || message.id !== id) return;
      finish(message.error ? new Error(message.error) : undefined, message.value);
    };
    const failure = (error: Error) => finish(error);
    const exit = () => finish(new Error("Account application Host exited before acknowledgement; no request was replayed."));
    const timer = setTimeout(() => finish(new Error("Account application result is unconfirmed; do not replay this request.")), 30_000);
    timer.unref();
    child.on("message", receive); child.once("exit", exit); child.once("error", failure);
    try { child.send({ ...args, command, id }, error => { if (error) finish(error); }); }
    catch (error) { finish(error as Error); }
  });
}

/** Reattaches only to an exact live account launch; unresolved receipts never trigger another launch. */
export async function connectAccountApplication(directory: string, extensionPath: string): Promise<AccountBackendChild> {
  return withServiceLifecycleLock(directory, () => connectReviewedAccountApplication(directory, extensionPath), "application-owner.lock");
}

async function connectReviewedAccountApplication(directory: string, extensionPath: string): Promise<AccountBackendChild> {
  const binding = readAccountApplicationJson<AccountApplicationBinding>(path.join(directory, "binding.json"));
  assertAccountApplicationBinding(binding);
  const backend = await inspectAccountBackend();
  const previous = backend?.roots.find(item => item.root === binding.root && item.subsystem === "application-host");
  if (previous && previous.state !== "stopped") {
    if (previous.state !== "running" || !previous.pid)
      throw new Error("Account application launch needs explicit process/domain recovery; nothing was adopted or replayed.");
    return attachAccountApplicationHost({ backendId: backend!.id, backendPid: backend!.pid,
      root: previous.root, identity: previous.identity, pid: previous.pid, requestId: previous.requestId });
  }
  const profileId = createHash("sha256").update(`account-application:${directory}`).digest("hex");
  if (discoverManagedProfiles(binding.root, binding.sessionId).some(profile => profile.profileId === profileId && profile.state !== "drained"))
    throw new Error("The previous application owner has no domain-drain evidence. Recover it explicitly; no owner was restarted or replayed.");
  if (!binding.payloadBuild) throw new Error("ACCOUNT_APPLICATION_PAYLOAD_REVIEW_REQUIRED: Review this application's exact payload before starting it.");
  const pin = readAccountApplicationPayload(directory, binding.payloadBuild, extensionPath);
  if (pin.schema === "pkm.account-application-payload/v1") assertLoadedAccountApplicationCode(extensionPath);
  // Validate launch bytes without modifying this native adapter's module loader.
  const entry = "dist/runtime/account-application-entry.js";
  if (createHash("sha256").update(fs.readFileSync(path.join(pin.sourceRoot, entry))).digest("hex") !== pin.files[entry])
    throw new Error("ACCOUNT_APPLICATION_UPGRADE_REQUIRED: The reviewed application entry changed; drain and review a switch.");
  const env = Object.fromEntries(Object.entries({
    ELECTRON_RUN_AS_NODE: "1", PATH: process.env.PATH, HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE, SystemRoot: process.env.SystemRoot,
    PKM_MANAGED_WRITER_SESSION: binding.sessionId,
    ...(process.env.PKM_SERVICE_TEST_EXTENSION_ROOT ? {
      PKM_SERVICE_TEST_EXTENSION_ROOT: process.env.PKM_SERVICE_TEST_EXTENSION_ROOT,
      PKM_SERVICE_TEST_BACKEND_DIRECTORY: process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY,
    } : {}),
  }).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  return launchAccountBackendChild({ root: binding.root, subsystem: "application-host",
    command: fs.realpathSync(process.execPath),
    args: [fs.realpathSync(path.join(pin.sourceRoot, "dist/runtime/account-application-entry.js")),
      "--account-application", directory, pin.sourceRoot],
    cwd: directory, env, log: path.join(directory, "application.log") });
}
