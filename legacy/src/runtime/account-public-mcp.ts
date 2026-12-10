import { createHash } from "node:crypto";
import { retainVerifiedMcpRuntime } from "../mcp/stable-mcp-launcher";
import { assertAccountPublicMcpTreeDisabled, readAccountPublicMcpReview } from "./account-public-mcp-review";
import { assertManagedProfileHostAdmission, assertManagedProfileHostObservation, type ManagedProfileRegistration } from "./managed-writer-session";
import { assertReviewedAccountPython } from "./account-system-applications";
import type { AccountApplicationBinding } from "./account-application-state";
import type { HostWriterAdmission } from "./host-writer-admission";

export async function prepareAccountPublicMcp(options: {
  directory: string;
  extensionPath: string;
  binding: AccountApplicationBinding;
  assertOwnerCurrent(): void;
  assertBusinessCurrent(): void;
  hasActiveWork(): boolean;
  authorizeVerifiedRuntime?(extensionPath: string): void;
}) {
  const { directory, extensionPath, binding } = options;
  const review = readAccountPublicMcpReview(directory, binding);
  if (!review || review.access === "disabled") return;
  if (!options.authorizeVerifiedRuntime)
    throw new Error("Full public MCP requires the genuine account payload module-admission capability.");
  const authorizeVerifiedRuntime = options.authorizeVerifiedRuntime;
  const reviewed = JSON.stringify(review);
  const assertCurrent = () => {
    options.assertOwnerCurrent();
    if (JSON.stringify(readAccountPublicMcpReview(directory, binding)) !== reviewed)
      throw new Error("Account public MCP review changed; no operation was retargeted.");
  };
  assertCurrent();
  assertAccountPublicMcpTreeDisabled(directory, binding.root, assertCurrent);
  const retained = await retainVerifiedMcpRuntime({ root: binding.root, extensionPath });
  authorizeVerifiedRuntime(retained.extensionPath);
  const { createBundledCompatibilityRoute } = await import("../mcp/bundled-compatibility-route");
  const route = createBundledCompatibilityRoute({
    extensionPath,
    storage: directory,
    root: () => binding.root,
    managed: () => review.managedRoot,
    python: () => assertReviewedAccountPython(review.python),
    writable: review.access === "writable",
    assertAllowed: assertCurrent,
  });
  await route.retainRuntimePayload();
  await route.assertInProcessOwnerAvailable();
  route.describeLaunch().assertCurrent();
  assertCurrent();
  let started = false;
  return {
    access: review.access,
    async start(profile: ManagedProfileRegistration, admission: HostWriterAdmission) {
      if (started) throw new Error("The account public MCP owner was already started.");
      const expectedProfile = createHash("sha256").update(`account-application:${directory}`).digest("hex");
      const assertAllowed = () => {
        assertCurrent();
        if (profile.sessionId !== binding.sessionId || profile.profileId !== expectedProfile)
          throw new Error("Full public MCP requires this exact account owner's issued profile.");
        assertManagedProfileHostObservation(binding.root, profile, admission);
      };
      assertAllowed();
      assertManagedProfileHostAdmission(binding.root, profile, admission);
      started = true;
      return route.prepareInProcessOwner({
        assertAllowed,
        hasActiveChatWork: options.hasActiveWork,
        observeBusinessWork: async work => {
          options.assertBusinessCurrent();
          assertAllowed();
          assertManagedProfileHostAdmission(binding.root, profile, admission);
          const outcome = await admission.run("mcp", async () => {
            try { return { ok: true as const, value: await work() }; }
            catch (error) { return { ok: false as const, error }; }
          });
          if (!outcome.ok) throw outcome.error;
          return outcome.value;
        },
        onBusinessUncertain: () => admission.markUncertain(
          "Full public MCP has an unresolved operation; retain original receipts and do not replay."),
        onOwnerUncertain: () => admission.markUncertain(
          "Full public MCP owner custody or publication is unresolved; retain recovery inhibition and do not replay."),
        authorizeVerifiedPayload: authorizeVerifiedRuntime,
      });
    },
  };
}
