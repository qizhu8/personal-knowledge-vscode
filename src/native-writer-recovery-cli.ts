import { archiveNativeWriterSession, inspectNativeWriterRecovery } from "./native-writer-recovery.js";
import { originalMcpPrivateBytes } from "./original-mcp-root-custody.js";

const [action, root, confirmation, digest, decisionFlag, decisionPath] = process.argv.slice(2);
try {
  if (!root || action !== "inspect" && action !== "archive"
    || action === "inspect" && process.argv.length !== 4
    || action === "archive" && (process.argv.length !== 8 || confirmation !== "--confirm"
      || !digest || decisionFlag !== "--decision" || !decisionPath))
    throw new Error("Usage: native-writer-recovery-cli.js inspect ROOT | archive ROOT --confirm REVIEW_SHA256 --decision PRIVATE_DECISION_JSON");
  const result = action === "inspect" ? await inspectNativeWriterRecovery(root)
    : await archiveNativeWriterSession(root, digest!, JSON.parse(originalMcpPrivateBytes(decisionPath!, 4 * 1024 * 1024).toString()));
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
