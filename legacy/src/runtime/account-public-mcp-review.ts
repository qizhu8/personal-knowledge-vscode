import * as fs from "node:fs";
import * as path from "node:path";
import { assertAccountApplicationBinding, readAccountApplicationJson, writeAccountApplicationJson,
  type AccountApplicationBinding } from "./account-application-state";
import { assertLoadedAccountApplicationCode, readAccountApplicationPayload } from "./account-application-payload";
import { assertReviewedAccountPython, type ReviewedAccountPython } from "./account-system-applications";
import { discoverManagedProfiles, enrollExistingManagedWriterSession } from "./managed-writer-session";
import { inspectAccountBackend } from "./account-backend";
import { withServiceLifecycleLock } from "./service-private-state";
import { DevelopmentTaskStore } from "../chat/development-task-ledger";
import { createNoteDevelopmentTaskSource } from "../chat/note-development-task-source";
import * as store from "../knowledge/filestore";
import { readManagedMcpManifest } from "../mcp/mcp-lifecycle";

type ReviewBase = {
  schema: "pkm.account-public-mcp/v1"; root: string; rootIdentity: string; sessionId: string; reviewedAt: string;
};
export type AccountPublicMcpReview = ReviewBase & ({ access: "disabled" } | {
  access: "read-only" | "writable"; managedRoot: string; managedRootIdentity: string; python: ReviewedAccountPython;
});

function directoryIdentity(directory: string): string {
  const stat = fs.lstatSync(directory, { bigint: true });
  if (!path.isAbsolute(directory) || fs.realpathSync(directory) !== directory || !stat.isDirectory()
    || stat.isSymbolicLink() || stat.uid !== BigInt(process.getuid!()))
    throw new Error("Account public MCP requires an existing canonical owner-controlled runtime directory.");
  return `${stat.dev}:${stat.ino}`;
}

export function assertAccountPublicMcpTreeDisabled(directory: string, root: string, assertCurrent: () => void): void {
  const previous = store.getStorePath();
  store.setStorePath(root);
  try {
    const source = createNoteDevelopmentTaskSource({ root, assertCurrent });
    if (new DevelopmentTaskStore({ directory, root, assertCurrent, source }).hasEnabledProjects())
      throw new Error("Full public MCP requires task-attempt admission for enabled development trees. This adapter cannot bypass the canonical Harness.");
  } finally { store.setStorePath(previous); }
}

export function readAccountPublicMcpReview(directory: string, binding: AccountApplicationBinding): AccountPublicMcpReview | undefined {
  let review: AccountPublicMcpReview;
  try { review = readAccountApplicationJson(path.join(directory, "public-mcp-review.json")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  if (!review || typeof review !== "object" || Array.isArray(review)
    || review.schema !== "pkm.account-public-mcp/v1" || review.root !== binding.root
    || review.rootIdentity !== binding.rootIdentity || review.sessionId !== binding.sessionId
    || !Number.isFinite(Date.parse(review.reviewedAt)))
    throw new Error("Public MCP review does not match the current account Root/session.");
  if (review.access === "disabled") {
    if (Object.keys(review).sort().join() !== "access,reviewedAt,root,rootIdentity,schema,sessionId")
      throw new Error("Disabled public MCP review contains unsupported fields.");
    return review;
  }
  if (!["read-only", "writable"].includes(review.access)
    || Object.keys(review).sort().join() !== "access,managedRoot,managedRootIdentity,python,reviewedAt,root,rootIdentity,schema,sessionId"
    || directoryIdentity(review.managedRoot) !== review.managedRootIdentity)
    throw new Error("Public MCP runtime review changed; no owner or fallback was started.");
  assertReviewedAccountPython(review.python);
  const runtime = readAccountApplicationJson<{ python: ReviewedAccountPython }>(path.join(directory, "system-runtime.json"));
  if (JSON.stringify(runtime.python) !== JSON.stringify(review.python))
    throw new Error("Public MCP must use its separately reviewed current account Python runtime.");
  return review;
}

export async function withDrainedAccountPublicMcp<T>(directory: string, extensionPath: string,
  work: (binding: AccountApplicationBinding, payload: ReturnType<typeof readAccountApplicationPayload>,
    assertCurrent: () => void) => Promise<T>): Promise<T> {
  assertLoadedAccountApplicationCode(extensionPath);
  return withServiceLifecycleLock(directory, async () => {
    const bindingPath = path.join(directory, "binding.json");
    const binding = readAccountApplicationJson<AccountApplicationBinding>(bindingPath);
    const original = JSON.stringify(binding);
    const assertCurrent = () => {
      assertAccountApplicationBinding(binding);
      if (JSON.stringify(readAccountApplicationJson(bindingPath)) !== original
        || enrollExistingManagedWriterSession(binding.root) !== binding.sessionId
        || discoverManagedProfiles(binding.root, binding.sessionId).some(profile => profile.state !== "drained"))
        throw new Error("Public MCP review requires the exact managed session and independently drained native profiles.");
    };
    assertCurrent();
    const backend = await inspectAccountBackend();
    const previous = backend?.roots.find(item => item.root === binding.root && item.subsystem === "application-host");
    if (previous && (previous.state !== "stopped" || previous.exitCode !== 0 || previous.signal))
      throw new Error("Cleanly stop the account owner before changing public MCP authority.");
    if (!binding.payloadBuild) throw new Error("Review this exact account payload before public MCP.");
    const payload = readAccountApplicationPayload(directory, binding.payloadBuild, extensionPath);
    return work(binding, payload, assertCurrent);
  }, "application-owner.lock");
}

export async function reviewAccountPublicMcp(directory: string, extensionPath: string,
  access: AccountPublicMcpReview["access"], managedRoot?: string): Promise<AccountPublicMcpReview> {
  if (!["disabled", "read-only", "writable"].includes(access)
    || access === "disabled" && managedRoot !== undefined || access !== "disabled" && !managedRoot)
    throw new Error("Public MCP review requires an explicit access scope and, when enabled, an exact runtime directory.");
  return withDrainedAccountPublicMcp(directory, extensionPath, async (binding, payload, assertCurrent) => {
    if (access !== "disabled" && payload.schema !== "pkm.account-application-payload/v2")
      throw new Error("Review a retained account kernel before enabling full public MCP; historical kernels were not upgraded implicitly.");
    const base: ReviewBase = { schema: "pkm.account-public-mcp/v1", root: binding.root,
      rootIdentity: binding.rootIdentity, sessionId: binding.sessionId, reviewedAt: new Date().toISOString() };
    let review: AccountPublicMcpReview = { ...base, access: "disabled" };
    if (access !== "disabled") {
      assertAccountPublicMcpTreeDisabled(directory, binding.root, assertCurrent);
      if (!readManagedMcpManifest(managedRoot!))
        throw new Error("Prepare a genuine managed MCP generation before reviewing full public MCP; no empty directory was admitted.");
      const { python } = readAccountApplicationJson<{ python: ReviewedAccountPython }>(path.join(directory, "system-runtime.json"));
      assertReviewedAccountPython(python);
      review = { ...base, access, managedRoot: managedRoot!, managedRootIdentity: directoryIdentity(managedRoot!), python };
    }
    assertCurrent();
    writeAccountApplicationJson(path.join(directory, "public-mcp-review.json"), review);
    return review;
  });
}
