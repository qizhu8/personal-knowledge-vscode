import { stat } from "node:fs/promises";
import { inspectLinuxLegacyWriterQuiescence } from "./linux-legacy-writer-quiescence.js";
import { withLinuxPrivilegedProcessInspection } from "./linux-privileged-process-inspection.js";

try {
  const [action, root, flag] = process.argv.slice(2);
  if (action !== "inspect" || !root || process.argv.length > 5 || flag && flag !== "--privileged-read-only")
    throw new Error("Usage: linux-legacy-writer-quiescence-cli.js inspect ROOT [--privileged-read-only]");
  if (!process.getuid || process.getuid() === 0 || (await stat(root)).uid !== process.getuid())
    throw new Error("Run the inventory as the non-root Knowledge Root owner; privilege applies only to its read-only observer.");
  const inspect = () => inspectLinuxLegacyWriterQuiescence(root);
  const result = flag ? await withLinuxPrivilegedProcessInspection(root, inspect) : await inspect();
  console.log(JSON.stringify({ ...result, readOnly: true, privilegedReadOnlyRequested: Boolean(flag),
    completionEvidence: false, cutoverAuthorized: false }, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
