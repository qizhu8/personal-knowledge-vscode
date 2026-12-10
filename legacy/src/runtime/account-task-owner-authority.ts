import * as fs from "node:fs";
import type { HostWriterAdmission } from "./host-writer-admission";

/** Terminal bookkeeping and observation only; this deliberately grants no writer admission. */
export function createAccountTaskOwnerAuthority(options: {
  directory: string; root: string; admission: HostWriterAdmission;
  isRetired(): boolean; assertBinding(): void; assertPayload(): void;
}): () => void {
  const ownerId = options.admission.status().ownerId;
  const pins = [options.directory, options.root].map(directory => {
    const stat = fs.lstatSync(directory, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== directory)
      throw new Error("Canonical account task owner/Root directories are required.");
    return { directory, stat };
  });
  return () => {
    if (options.isRetired() || options.admission.denySignal.aborted
      || options.admission.status().ownerId !== ownerId || options.admission.status().state === "drained")
      throw new Error("The exact account task owner was retired; bookkeeping authority is revoked.");
    for (const pin of pins) {
      const current = fs.lstatSync(pin.directory, { bigint: true });
      if (!current.isDirectory() || current.isSymbolicLink() || fs.realpathSync(pin.directory) !== pin.directory
        || current.dev !== pin.stat.dev || current.ino !== pin.stat.ino || current.mode !== pin.stat.mode
        || current.uid !== pin.stat.uid || current.gid !== pin.stat.gid)
        throw new Error("Account task owner/Root identity or permissions changed.");
    }
    options.assertBinding();
    options.assertPayload();
  };
}
