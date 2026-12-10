import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, readlink, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { inspectRecoveryProcessState, syncRecoveryDirectory } from "./compatibility-gateway-recovery.js";
import { assertLinuxLegacyWritersQuiescent } from "./linux-legacy-writer-quiescence.js";
import { acquireLinuxRootWriterFence } from "./linux-root-writer-fence.js";
import { assertOriginalMcpColdComponentFixture, type OriginalMcpColdComponentFixture } from "./original-mcp-component-recovery.js";
import { originalMcpPrivateBytes } from "./original-mcp-root-custody.js";
import { assertOriginalMcpBrokerDirectory, originalMcpBrokerProcessPin } from "./original-mcp-relay.js";

const schema = "pkm.managed-writer-session/v1";
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const maximumJournalRecords = 32_768;
const maximumUnresolvedOperations = 1_024;
const maximumReceiptBytes = 8 * 1024 * 1024;
const processSchema = z.strictObject({ pid: z.number().int().positive(), bootId: z.uuid(),
  pidNamespace: z.string().regex(/^pid:\[\d+\]$/), startTicks: z.string().regex(/^\d+$/) });
const operationSchema = z.strictObject({
  schema: z.literal(schema), sessionId: z.uuid(), operationId: z.uuid(), phase: z.enum(["pending", "complete"]),
  kind: z.enum(["profile-host", "github-sync", "sync-service", "mcp-server", "mcp-existing",
    "retrieval-request", "retrieval-build", "environment-refresh"]),
  profileId: hex.optional(), process: processSchema.optional(),
  protocol: z.literal("pkm-managed-profile-successor/v1").optional(),
  launchId: z.uuid().optional(), generation: z.uuid().optional(),
  instanceId: z.string().regex(/^[a-f0-9]{32}$/).optional(), runtimeBuild: hex.optional(),
  revisionHash: hex.optional(), workerHash: hex.optional(),
});
const decisionSchema = z.strictObject({
  decision: z.literal("archive-unknown-without-replay"), sessionId: z.uuid(),
  operationIds: z.array(z.uuid()).min(1).max(maximumUnresolvedOperations).refine(ids => new Set(ids).size === ids.length),
  reason: z.string().trim().min(1).max(4096),
  acknowledgeUnknownEffects: z.literal(true), acknowledgeNotDrained: z.literal(true),
  acknowledgeSeparateCutoverReview: z.literal(true),
  maintenanceScope: z.literal("session-metadata-only").optional(),
  acknowledgeNotRootQuiescent: z.literal(true).optional(),
  unattributedOperations: z.array(z.strictObject({
    operationId: z.uuid(), kind: operationSchema.shape.kind.exclude(["profile-host"]),
    acknowledgeProducerIdentityUnavailable: z.literal(true),
    reason: z.string().trim().min(1).max(512),
  })).max(maximumUnresolvedOperations).refine(items => new Set(items.map(item => item.operationId)).size === items.length).optional(),
}).refine(value => Boolean(value.maintenanceScope) === Boolean(value.acknowledgeNotRootQuiescent),
  "Metadata-only recovery requires both its explicit maintenance scope and acknowledgement that Root quiescence is not established.");
export type NativeWriterRecoveryDecision = z.infer<typeof decisionSchema>;
export type NativeWriterRecoveryScope = "root-offline" | "session-metadata-only";
type AdmissionLock = { assertHeld(): Promise<void>; release(): Promise<void> };

async function privateDirectory(directory: string) {
  const stat = await lstat(directory, { bigint: true });
  if (await realpath(directory) !== directory || !stat.isDirectory() || stat.isSymbolicLink()
    || stat.uid !== BigInt(process.getuid!()) || stat.mode & 0o022n)
    throw new Error("Native recovery requires unchanged owner-controlled real directories.");
  return stat;
}

async function reviewNativeWriters(root: string, ownedLock?: AdmissionLock,
  archived?: { namespace: string; directory: string }) {
  if (process.platform !== "linux") throw new Error("Native offline recovery is qualified only on Linux.");
  const identity = await privateDirectory(root);
  await privateDirectory(join(root, ".pkm"));
  const state = join(root, ".pkm/state");
  await privateDirectory(state);
  const entries = (await readdir(state)).sort();
  if (archived && entries.includes("managed-writer-session") && entries.includes("managed-writer-session-compatible"))
    throw new Error("Ambiguous current native namespaces cannot authorize an owner rebind.");
  const names = archived ? [archived.namespace]
    : entries.filter(name => name === "managed-writer-session" || name === "managed-writer-session-compatible");
  if (names.length !== 1) throw new Error("Exactly one native session is required; ambiguous or missing journals were not adopted.");
  const namespace = names[0]!, directory = archived?.directory ?? join(state, namespace);
  const pin = await privateDirectory(directory);
  assertOriginalMcpBrokerDirectory(directory);
  const files: Record<string, string> = {};
  const read = (relative: string) => {
    const bytes = originalMcpPrivateBytes(join(directory, relative), 4096);
    files[relative] = hash(bytes);
    return JSON.parse(bytes.toString()) as unknown;
  };
  const session = z.strictObject({ schema: z.literal(schema), id: z.uuid() }).parse(read("session.json"));
  const children = (await readdir(directory)).sort();
  if (children.some(name => !["session.json", "operations", "fenced"].includes(name)))
    throw new Error("Rotated, interrupted or unfamiliar native journals need owner-specific review; nothing was archived.");
  const reasons: string[] = [], producerReviewReasons: string[] = [];
  if (!children.includes("fenced")) reasons.push("Native admission is not persistently fenced; a separately approved maintenance closure is required.");
  else {
    const fence = z.strictObject({ schema: z.literal(schema), sessionId: z.uuid() }).parse(read("fenced"));
    if (fence.sessionId !== session.id) throw new Error("Native admission fence belongs to a different session.");
  }
  if (ownedLock) await ownedLock.assertHeld();
  else if (entries.includes("managed-writer-session.lock")) reasons.push("Native admission lock is present; its ownership must be resolved separately.");
  if (entries.some(name => name.startsWith("managed-writer-session-init.")
    || name.startsWith("managed-writer-session.lock.")))
    reasons.push("Incomplete native bootstrap or admission evidence requires separate recovery.");
  const operations = join(directory, "operations");
  const operationsPin = await privateDirectory(operations);
  assertOriginalMcpBrokerDirectory(operations);
  const records = (await readdir(operations)).sort();
  if (records.length > maximumJournalRecords)
    throw new Error(`Native recovery inventory exceeds its bounded record limit (${maximumJournalRecords}).`);
  const pending = new Map<string, z.infer<typeof operationSchema>>();
  const completed = new Map<string, z.infer<typeof operationSchema>>();
  for (const name of records) {
    const match = /^([a-f0-9-]{36})\.(pending|complete)$/.exec(name);
    if (!match) throw new Error("Unrecognized native operation evidence; retain it for manual review.");
    const value = operationSchema.parse(read(`operations/${name}`));
    if (value.sessionId !== session.id || value.operationId !== match[1] || value.phase !== match[2])
      throw new Error("Native operation evidence changed identity.");
    const expectedFields = ["schema", "sessionId", "operationId", "phase", "kind",
      ...(value.kind === "profile-host" ? ["profileId", "process", "protocol"]
        : value.kind === "mcp-server" ? ["launchId"]
          : value.kind === "mcp-existing" ? ["generation", "instanceId", "runtimeBuild"]
            : value.kind === "retrieval-build" ? ["revisionHash", "workerHash"] : [])];
    if (Object.keys(value).some(key => !expectedFields.includes(key))
      || value.kind === "profile-host" && (!value.profileId || !value.process)
      || value.kind === "mcp-server" && !value.launchId
      || value.kind === "mcp-existing" && (!value.generation || !value.instanceId || !value.runtimeBuild)
      || value.kind === "retrieval-build" && (!value.revisionHash || !value.workerHash))
      throw new Error("Native operation lacks its exact producer binding.");
    (value.phase === "pending" ? pending : completed).set(value.operationId, value);
  }
  for (const [id, value] of completed) {
    const original = pending.get(id);
    if (!original || !isDeepStrictEqual({ ...original, phase: "complete" }, value))
      throw new Error("Native completion has no identical pending producer record.");
  }
  const namespacePin = await readlink("/proc/self/ns/pid");
  const processes = [];
  const unresolved = [];
  const unattributed = [];
  for (const [id, value] of pending) {
    if (value.kind === "profile-host") {
      const owner = value.process!;
      const state = owner.pidNamespace !== namespacePin ? "unverifiable-namespace"
        : await inspectRecoveryProcessState({ pid: owner.pid, bootId: owner.bootId, startTimeTicks: owner.startTicks });
      processes.push({ operationId: id, profileId: value.profileId!, process: owner, state });
      if (state !== "dead" && !(state === "live" && completed.has(id)))
        reasons.push(`Native profile ${id}: ${state}; its producer cannot be archived.`);
    }
    if (!completed.has(id)) {
      unresolved.push({ operationId: id, kind: value.kind, effects: "UNKNOWN" as const });
      if (value.kind !== "profile-host") {
        unattributed.push({ operationId: id, kind: value.kind, producerIdentity: "UNAVAILABLE" as const });
        producerReviewReasons.push(`Unresolved ${value.kind} ${id} lacks an independently pinned producer; separate exact operator risk review is required.`);
      }
    }
  }
  if (!processes.length || !unresolved.length) reasons.push("No unresolved native profile scope; use ordinary drain/handoff instead.");
  if (unresolved.length > maximumUnresolvedOperations)
    reasons.push(`Unresolved native scope exceeds the bounded explicit-decision limit (${maximumUnresolvedOperations}).`);
  // Detect a changing inventory as well as edited bytes before publishing a review.
  if (!isDeepStrictEqual(records, (await readdir(operations)).sort())
    || !isDeepStrictEqual(children, (await readdir(directory)).sort()))
    throw new Error("Native evidence changed during review.");
  for (const [name, digest] of Object.entries(files))
    if (hash(originalMcpPrivateBytes(join(directory, name), 4096)) !== digest)
      throw new Error("Native evidence changed during review.");
  for (const [name, expected] of [[root, identity], [directory, pin], [operations, operationsPin]] as const) {
    const current = await privateDirectory(name);
    if (current.dev !== expected.dev || current.ino !== expected.ino)
      throw new Error("Native recovery directory identity changed during review.");
  }
  const binding = { root, device: String(identity.dev), inode: String(identity.ino),
    namespace, journalDevice: String(pin.dev), journalInode: String(pin.ino), sessionId: session.id };
  const allReasons = [...reasons, ...producerReviewReasons];
  return { schema: "pkm.native-writer-recovery-review/v1" as const, ...binding, files, processes, unresolved, unattributed, reasons: allReasons,
    reviewSha256: hash(JSON.stringify({ ...binding, files, processes, unresolved, unattributed, reasons: allReasons })),
    archiveEligible: allReasons.length === 0,
    manualProducerReviewEligible: reasons.length === 0 && unattributed.length > 0, requiresOfflineInventory: true,
    effects: "UNKNOWN" as const, automaticReplay: false as const,
    registeredWritersDrained: false as const, cutoverAuthorized: false as const };
}
export async function inspectNativeWriterRecovery(root: string) {
  return reviewNativeWriters(root);
}

function assertReviewedScope(review: Awaited<ReturnType<typeof reviewNativeWriters>>, decision: NativeWriterRecoveryDecision) {
  const producerReviews = decision.unattributedOperations || [];
  const producersReviewed = producerReviews.length === review.unattributed.length
    && review.unattributed.every(item => producerReviews.some(entry =>
      entry.operationId === item.operationId && entry.kind === item.kind));
  if (!review.archiveEligible && !(review.manualProducerReviewEligible && producersReviewed))
    throw new Error(`Native recovery refused:\n${review.reasons.join("\n")}`);
  if (!producersReviewed) throw new Error("Producer risk review must name exactly the unattributed operations and their kinds.");
  if (decision.sessionId !== review.sessionId || decision.operationIds.length !== review.unresolved.length
    || !review.unresolved.every(item => decision.operationIds.includes(item.operationId)))
    throw new Error("Explicit decision must name exactly this native session and all unresolved operations.");
}

async function inspectArchivedProfile(root: string, archive: string, reviewSha256: string,
  sessionId: string, profileId: string, scope: NativeWriterRecoveryScope, fixture?: OriginalMcpColdComponentFixture,
  disposition: "original-completion" | "abandoned-unknown" = "original-completion") {
  z.enum(["root-offline", "session-metadata-only"]).parse(scope);
  z.enum(["original-completion", "abandoned-unknown"]).parse(disposition);
  if (disposition === "abandoned-unknown" && scope !== "session-metadata-only")
    throw new Error("Abandoned owner UNKNOWN requires explicit session-metadata-only recovery.");
  hex.parse(reviewSha256); z.uuid().parse(sessionId); hex.parse(profileId);
  const parent = join(root, ".pkm/state/native-writer-recovery");
  await privateDirectory(parent);
  if (!archive.startsWith(`${parent}/${sessionId}-`)
    || !/^[a-f0-9-]{36}$/.test(archive.slice(`${parent}/${sessionId}-`.length)))
    throw new Error("An exact archive inside this original Root is required.");
  await privateDirectory(archive);
  assertOriginalMcpBrokerDirectory(archive);
  if (!isDeepStrictEqual((await readdir(archive)).sort(), ["journal", "review.json"]))
    throw new Error("An intact native archive and its original review are required.");
  const receipt = z.object({
    schema: z.literal("pkm.native-writer-recovery-review/v1"),
    namespace: z.enum(["managed-writer-session", "managed-writer-session-compatible"]),
    reviewSha256: hex, decision: decisionSchema, componentOnly: z.boolean(),
    effects: z.literal("UNKNOWN"), automaticReplay: z.literal(false),
    registeredWritersDrained: z.literal(false), cutoverAuthorized: z.literal(false),
    requiresSeparateOwnerReconfiguration: z.literal(true),
  }).parse(JSON.parse(originalMcpPrivateBytes(join(archive, "review.json"), maximumReceiptBytes).toString()) as unknown);
  if (receipt.componentOnly !== Boolean(fixture) || receipt.reviewSha256 !== reviewSha256)
    throw new Error("Component-only or mismatched native review is not live rebinding authority.");
  if ((receipt.decision.maintenanceScope ?? "root-offline") !== scope)
    throw new Error("Archived maintenance scope requires an explicit matching owner rebind review.");
  const assertScope = async () => {
    if (fixture) await assertOriginalMcpColdComponentFixture(fixture);
    else if (scope === "root-offline") await assertLinuxLegacyWritersQuiescent(root);
  };
  await assertScope();
  const review = await reviewNativeWriters(root, undefined, { namespace: receipt.namespace, directory: join(archive, "journal") });
  if (review.reviewSha256 !== reviewSha256 || review.sessionId !== sessionId)
    throw new Error("Archived native bytes, process identities or Root review changed; no owner was rebound.");
  assertReviewedScope(review, receipt.decision);
  const profiles = review.processes.filter(item => item.profileId === profileId);
  const unresolvedProfiles = profiles.filter(profile => review.unresolved.some(item => item.operationId === profile.operationId));
  if (!profiles.length || disposition === "original-completion" && unresolvedProfiles.length)
    throw new Error("The original account profile has no independently recorded completion; UNKNOWN cannot authorize an owner rebind.");
  if (disposition === "abandoned-unknown" && (!unresolvedProfiles.length
    || unresolvedProfiles.some(profile => profile.state !== "dead")))
    throw new Error("Abandoned owner review requires exact archived unresolved profiles whose pinned processes are dead.");
  await assertScope();
  return { root, sessionId, profileId, reviewSha256, effects: "UNKNOWN" as const,
    originalProfileCompletionRecorded: unresolvedProfiles.length === 0,
    profileUnknownExplicitlyAbandoned: disposition === "abandoned-unknown",
    abandonedProfilePids: disposition === "abandoned-unknown" ? unresolvedProfiles.map(profile => profile.process.pid) : [],
    cutoverAuthorized: false as const,
    maintenanceScope: scope, rootQuiescenceEstablished: scope === "root-offline" && !fixture,
    componentOnly: Boolean(fixture), ...(fixture ? { fixtureDirectory: fixture.directory } : {}) };
}

/** Reads preserved completion records; never reconstructs an original in-process drain proof. */
export async function inspectArchivedNativeWriterProfile(root: string, archive: string,
  reviewSha256: string, sessionId: string, profileId: string, scope: NativeWriterRecoveryScope = "root-offline",
  disposition: "original-completion" | "abandoned-unknown" = "original-completion") {
  return inspectArchivedProfile(root, archive, reviewSha256, sessionId, profileId, scope, undefined, disposition);
}

export async function inspectArchivedNativeWriterProfileComponent(fixture: OriginalMcpColdComponentFixture,
  archive: string, reviewSha256: string, sessionId: string, profileId: string,
  scope: NativeWriterRecoveryScope = "root-offline",
  disposition: "original-completion" | "abandoned-unknown" = "original-completion") {
  await assertOriginalMcpColdComponentFixture(fixture);
  return inspectArchivedProfile(fixture.root, archive, reviewSha256, sessionId, profileId, scope, fixture, disposition);
}

async function acquireNativeAdmissionLock(root: string): Promise<AdmissionLock> {
  const filename = join(root, ".pkm/state/managed-writer-session.lock"), nonce = randomUUID();
  const staging = `${filename}.${nonce}.entry`, pin = originalMcpBrokerProcessPin();
  const bytes = JSON.stringify({ pid: process.pid, nonce, acquiredAt: Date.now(),
    owner: "Native offline recovery", purpose: "recovery",
    process: { pid: pin.pid, bootId: pin.bootId, startTicks: pin.startTimeTicks,
      pidNamespace: await readlink("/proc/self/ns/pid") } });
  const file = await open(staging, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
  try { await link(staging, filename); } finally { await unlink(staging); }
  await syncRecoveryDirectory(join(root, ".pkm/state"));
  const identity = await lstat(filename, { bigint: true });
  const assertHeld = async () => {
    const current = await lstat(filename, { bigint: true });
    if (current.dev !== identity.dev || current.ino !== identity.ino
      || originalMcpPrivateBytes(filename, 4096).toString() !== bytes)
      throw new Error("Native admission recovery lock changed; preserve it for review.");
  };
  return { assertHeld, async release() {
    await assertHeld();
    await unlink(filename);
    await syncRecoveryDirectory(join(root, ".pkm/state"));
  } };
}

async function archiveNative(root: string, reviewSha256: string, input: NativeWriterRecoveryDecision,
  fixture?: OriginalMcpColdComponentFixture) {
  const decision = decisionSchema.parse(input);
  const maintenanceScope = decision.maintenanceScope ?? "root-offline";
  if (!/^[a-f0-9]{64}$/.test(reviewSha256)) throw new Error("An exact native recovery review SHA-256 is required.");
  const assertOffline = async () => {
    if (fixture) {
      if (fixture.root !== root) throw new Error("Cold component Root changed.");
      await assertOriginalMcpColdComponentFixture(fixture);
    } else if (maintenanceScope === "root-offline") await assertLinuxLegacyWritersQuiescent(root);
  };
  const check = async (lock?: AdmissionLock) => {
    const review = await reviewNativeWriters(root, lock);
    if (review.reviewSha256 !== reviewSha256) throw new Error("Native recovery review changed; inspect and confirm again.");
    assertReviewedScope(review, decision);
    return review;
  };
  await check();
  await assertOffline();
  const fence = await acquireLinuxRootWriterFence(root, 1000);
  let lock: AdmissionLock | undefined;
  try {
    lock = await acquireNativeAdmissionLock(root);
    const review = await check(lock);
    await assertOffline();
    const receiptBytes = JSON.stringify({ ...review, decision, reviewedAt: new Date().toISOString(),
      maintenanceScope, rootQuiescenceEstablished: maintenanceScope === "root-offline" && !fixture,
      componentOnly: Boolean(fixture), requiresSeparateOwnerReconfiguration: true }, null, 2);
    if (Buffer.byteLength(receiptBytes) > maximumReceiptBytes)
      throw new Error("Native recovery receipt exceeds its bounded readback limit; nothing was archived.");
    const parent = join(root, ".pkm/state/native-writer-recovery");
    try { await mkdir(parent, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    assertOriginalMcpBrokerDirectory(parent);
    const archive = join(parent, `${review.sessionId}-${randomUUID()}`);
    await mkdir(archive, { mode: 0o700 });
    const receipt = await open(join(archive, "review.json"),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      await receipt.writeFile(receiptBytes);
      await receipt.sync();
    } finally { await receipt.close(); }
    await syncRecoveryDirectory(archive);
    await syncRecoveryDirectory(parent);
    await syncRecoveryDirectory(join(root, ".pkm/state"));
    await assertOffline();
    await check(lock);
    fence.assertHeld();
    fence.renameNoReplaceWithinRoot(join(root, ".pkm/state", review.namespace), join(archive, "journal"));
    await syncRecoveryDirectory(archive);
    await syncRecoveryDirectory(join(root, ".pkm/state"));
    return { archived: true as const, archive, reviewSha256, effects: "UNKNOWN" as const,
      maintenanceScope, rootQuiescenceEstablished: maintenanceScope === "root-offline" && !fixture,
      automaticReplay: false as const, registeredWritersDrained: false as const, cutoverAuthorized: false as const,
      componentOnly: Boolean(fixture), requiresSeparateOwnerReconfiguration: true as const };
  } finally { try { await lock?.release(); } finally { await fence.release(); } }
}

export async function archiveNativeWriterSession(root: string, reviewSha256: string, decision: NativeWriterRecoveryDecision) {
  return archiveNative(root, reviewSha256, decision);
}

/** Newly created private cold fixtures are component qualification, never live writer inventory authority. */
export async function archiveNativeWriterSessionComponent(fixture: OriginalMcpColdComponentFixture,
  reviewSha256: string, decision: NativeWriterRecoveryDecision) {
  await assertOriginalMcpColdComponentFixture(fixture);
  return archiveNative(fixture.root, reviewSha256, decision, fixture);
}
