import { inspectCompatibilityGatewayRecovery, recoverCompatibilityGateway } from "./compatibility-gateway-recovery.js";

const [action, root, confirmation, digest, abandonFlag, operationIds, reasonFlag, reason] = process.argv.slice(2);
try {
  const abandonment = process.argv.length === 10 && abandonFlag === "--abandon-unknown"
    && Boolean(operationIds) && reasonFlag === "--reason" && Boolean(reason);
  if (!root || action !== "inspect" && action !== "recover"
    || action === "inspect" && process.argv.length !== 4
    || action === "recover" && (process.argv.length !== 6 && !abandonment || confirmation !== "--confirm" || !digest))
    throw new Error("Usage: compatibility-gateway-recovery-cli.js inspect ROOT | recover ROOT --confirm REVIEW_SHA256 [--abandon-unknown OPERATION_UUIDS_COMMA_SEPARATED --reason REASON]");
  const result = action === "inspect" ? await inspectCompatibilityGatewayRecovery(root)
    : await recoverCompatibilityGateway(root, digest!, abandonment ? {
      decision: "abandon-without-replay", operationIds: operationIds!.split(","), reason: reason!,
    } : undefined);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
