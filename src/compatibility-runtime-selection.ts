import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, constants } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { assertOriginalMcpBrokerDirectory } from "./original-mcp-relay.js";
import { originalMcpPrivateBytes } from "./original-mcp-root-custody.js";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identity = { generation: z.uuid(), runtimeBuild: digest };
const recoveryBindingSchema = z.strictObject({
  archive: z.string().min(1), selectionSha256: digest, receiptSha256: digest,
});
const selectionRecoverySchema = z.strictObject({
  decision: z.literal("resume-exact-published-canonical-selection"), selectionSha256: digest,
  business: z.strictObject(identity),
});
export type PublishedSelectionRecovery = z.infer<typeof selectionRecoverySchema>;
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export const runtimePayloadDescriptorSchema = z.strictObject({
  ...identity, extensionPath: z.string().min(1).max(4096), version: z.string().min(1).max(128),
  catalogVersion: z.literal(1), storageVersion: z.literal("original/v1"),
  packageSha256: digest.optional(), payloadBuild: digest.optional(), payloadVersion: z.string().min(1).max(128).optional(),
});
const recordSchema = z.strictObject({
  schema: z.literal("pkm.runtime-selection/v1"), root: z.string(), device: z.string(), inode: z.string(),
  business: z.strictObject(identity), phase: z.enum(["active", "switching", "clean", "recovered"]),
  selected: z.strictObject({ ...identity, kind: z.enum(["canonical-business", "host-runtime", "payload"]) }),
  payloads: z.array(runtimePayloadDescriptorSchema).max(32), selectionRevision: z.uuid(),
  recovery: recoveryBindingSchema.optional(),
});
export type RuntimeSelectionRecord = z.infer<typeof recordSchema>;

function assertRecoveredSelection(directory: string, record: RuntimeSelectionRecord) {
  const recovery = recoveryBindingSchema.parse(record.recovery);
  if (dirname(recovery.archive) !== directory || !/^recovered-[a-f0-9-]{36}-[a-f0-9-]{36}$/.test(basename(recovery.archive)))
    throw new Error("Runtime selection recovery archive binding changed.");
  assertOriginalMcpBrokerDirectory(recovery.archive);
  const priorBytes = originalMcpPrivateBytes(join(recovery.archive, "runtime-selection.previous.json"), 262_144);
  const receiptBytes = originalMcpPrivateBytes(join(recovery.archive, "review.json"), 2_000_000);
  if (hash(priorBytes) !== recovery.selectionSha256 || hash(receiptBytes) !== recovery.receiptSha256)
    throw new Error("Runtime selection recovery audit changed.");
  const prior = recordSchema.parse(JSON.parse(priorBytes.toString()));
  const receipt = z.object({
    root: z.string(), device: z.string(), inode: z.string(), owner: z.uuid(), recoverable: z.literal(true),
    unresolved: z.array(z.unknown()).length(0),
    processes: z.array(z.object({ state: z.literal("dead") })).min(1),
    runtimeSelectionRecovery: selectionRecoverySchema,
  }).parse(JSON.parse(receiptBytes.toString()));
  if (prior.phase !== "active" || prior.recovery || prior.selected.kind !== "canonical-business"
    || !isDeepStrictEqual(prior.business, receipt.runtimeSelectionRecovery.business)
    || prior.selected.generation !== prior.business.generation || prior.selected.runtimeBuild !== prior.business.runtimeBuild
    || receipt.runtimeSelectionRecovery.selectionSha256 !== recovery.selectionSha256
    || basename(recovery.archive).slice(10, 46) !== receipt.owner
    || receipt.root !== record.root || receipt.device !== record.device || receipt.inode !== record.inode
    || !isDeepStrictEqual(record, { ...prior, phase: "recovered", recovery }))
    throw new Error("Runtime selection recovery did not preserve the exact published canonical selection.");
}

async function publish(directory: string, expected: Buffer | undefined, next: Buffer, assertHeld: () => void) {
  const filename = join(directory, "runtime-selection.json");
  const unchanged = () => {
    assertHeld(); assertOriginalMcpBrokerDirectory(directory);
    if (expected ? !originalMcpPrivateBytes(filename, 262_144).equals(expected) : existsSync(filename))
      throw new Error("Runtime selection journal changed outside its admitted owner.");
  };
  unchanged();
  const staging = join(directory, `runtime-selection-${randomUUID()}.pending`);
  const file = await open(staging, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await file.writeFile(next); await file.sync(); } finally { await file.close(); }
  try {
    unchanged();
    await rename(staging, filename);
    const dir = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await dir.sync(); } finally { await dir.close(); }
  } finally { if (existsSync(staging)) await unlink(staging); }
}

/** Owner-private preparation; publication requires the real custody recovery's guards and durable receipt. */
export function preparePublishedSelectionRecovery(root: string, input: PublishedSelectionRecovery) {
  const decision = selectionRecoverySchema.parse(input), directory = join(root, ".pkm/state/compatibility-gateway");
  assertOriginalMcpBrokerDirectory(directory);
  const filename = join(directory, "runtime-selection.json"), bytes = originalMcpPrivateBytes(filename, 262_144);
  const record = recordSchema.parse(JSON.parse(bytes.toString())), stat = lstatSync(root, { bigint: true });
  if (hash(bytes) !== decision.selectionSha256 || record.root !== root
    || record.device !== String(stat.dev) || record.inode !== String(stat.ino)
    || !isDeepStrictEqual(record.business, decision.business))
    throw new Error("Published runtime selection review changed.");
  if (record.phase !== "active" || record.recovery || record.selected.kind !== "canonical-business"
    || record.selected.generation !== record.business.generation || record.selected.runtimeBuild !== record.business.runtimeBuild)
    throw new Error("Only an exact, published active canonical selection can be recovered; interrupted switching is not supported.");
  const assertCurrent = () => {
    if (!originalMcpPrivateBytes(filename, 262_144).equals(bytes))
      throw new Error("Published runtime selection review changed.");
  };
  return {
    decision, assertCurrent,
    async preserve(archive: string) {
      assertCurrent();
      const file = await open(join(archive, "runtime-selection.previous.json"),
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
    },
    async resume(archive: string, assertHeld: () => void) {
      const receiptBytes = originalMcpPrivateBytes(join(archive, "review.json"), 2_000_000);
      const next = recordSchema.parse({ ...record, phase: "recovered",
        recovery: { archive, selectionSha256: decision.selectionSha256, receiptSha256: hash(receiptBytes) } });
      assertRecoveredSelection(directory, next);
      await publish(directory, bytes, Buffer.from(JSON.stringify(next)), assertHeld);
    },
  };
}

/** Separate authority journal; historical custody receipts are never edited or interpreted as selection. */
export function openCompatibilityRuntimeSelection(root: string, business: { generation: string; runtimeBuild: string },
  assertHeld: () => void) {
  const directory = join(root, ".pkm/state/compatibility-gateway");
  assertOriginalMcpBrokerDirectory(directory);
  const filename = join(directory, "runtime-selection.json"), stat = lstatSync(root, { bigint: true });
  let bytes = existsSync(filename) ? originalMcpPrivateBytes(filename, 262_144) : undefined;
  const binding = { root, device: String(stat.dev), inode: String(stat.ino), business };
  const read = () => {
    if (!bytes) return undefined;
    const record = recordSchema.parse(JSON.parse(bytes.toString()));
    if (record.root !== root || record.device !== binding.device || record.inode !== binding.inode
      || record.business.generation !== business.generation || record.business.runtimeBuild !== business.runtimeBuild)
      throw new Error("Persisted runtime selection authority changed; explicit qualification is required. No fallback.");
    if (record.phase === "recovered") assertRecoveredSelection(directory, record);
    else if (record.phase !== "clean" || record.recovery)
      throw new Error("Persisted runtime selection is active or UNKNOWN; explicit recovery is required. No fallback.");
    return record;
  };
  const record = read();
  return {
    record,
    async write(value: Pick<RuntimeSelectionRecord, "selected" | "payloads" | "phase" | "selectionRevision">) {
      const next = Buffer.from(JSON.stringify(recordSchema.parse({
        schema: "pkm.runtime-selection/v1", ...binding, ...value,
      })));
      await publish(directory, bytes, next, assertHeld);
      bytes = next;
    },
  };
}
