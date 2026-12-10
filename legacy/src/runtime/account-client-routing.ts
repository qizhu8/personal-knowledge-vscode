import * as path from "node:path";
import { createHash } from "node:crypto";
import { discoverManagedProfiles, resolveManagedWriterSession } from "./managed-writer-session";
import { assertAccountApplicationBinding, readAccountApplicationJson, writeAccountApplicationJson,
  type AccountApplicationBinding } from "./account-application-state";

interface Routing {
  schema: "pkm.account-client-routing/v1";
  root: string;
  rootIdentity: string;
  sessionId: string;
  reviewedAt: string;
  credentialAdapter: true;
}

export function readAccountClientRouting(directory: string): AccountApplicationBinding | undefined {
  let routing: Routing;
  try { routing = readAccountApplicationJson(path.join(directory, "client-routing.json")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  const binding = readAccountApplicationJson<AccountApplicationBinding>(path.join(directory, "binding.json"));
  assertAccountApplicationBinding(binding);
  if (routing.schema !== "pkm.account-client-routing/v1" || routing.root !== binding.root
    || routing.rootIdentity !== binding.rootIdentity || routing.sessionId !== binding.sessionId
    || routing.credentialAdapter !== true || !Number.isFinite(Date.parse(routing.reviewedAt)))
    throw new Error("Account client routing changed; no legacy business owner was started.");
  resolveManagedWriterSession(binding.root, binding.sessionId);
  return binding;
}

/** A reviewed route is persistent; neither a stopped process nor a missing client proves drain. */
export function reviewAccountClientRouting(directory: string): void {
  const binding = readAccountApplicationJson<AccountApplicationBinding>(path.join(directory, "binding.json"));
  assertAccountApplicationBinding(binding);
  resolveManagedWriterSession(binding.root, binding.sessionId);
  const ownerId = createHash("sha256").update(`account-application:${directory}`).digest("hex");
  const unresolved = discoverManagedProfiles(binding.root, binding.sessionId)
    .filter(profile => profile.profileId !== ownerId && profile.state !== "drained");
  if (unresolved.length)
    throw new Error(`Account client migration requires independent domain-drain evidence for ${unresolved.length} registered native profile(s). Stopped processes were not treated as drained.`);
  if (!binding.payloadBuild) throw new Error("Review the exact account application payload before selecting its clients.");
  const routing: Routing = { schema: "pkm.account-client-routing/v1", root: binding.root,
    rootIdentity: binding.rootIdentity, sessionId: binding.sessionId, reviewedAt: new Date().toISOString(), credentialAdapter: true };
  writeAccountApplicationJson(path.join(directory, "client-routing.json"), routing);
}
