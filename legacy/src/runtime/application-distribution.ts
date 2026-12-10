import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";

export type DistributedApplicationId = "research" | "retrieval";
export interface ApplicationDistribution {
  schema: "pkm.application-distribution/v1";
  kind: "legacy" | "base";
  applications: Record<DistributedApplicationId, boolean>;
}

export function loadApplicationDistribution(extensionPath: string): ApplicationDistribution {
  const marker = path.join(extensionPath, "application-distribution.json");
  if (!fs.existsSync(marker)) return {
    schema: "pkm.application-distribution/v1", kind: "legacy",
    applications: { research: true, retrieval: true },
  };
  const distribution = JSON.parse(fs.readFileSync(marker, "utf8"));
  const version = JSON.parse(fs.readFileSync(path.join(extensionPath, "package.json"), "utf8")).version;
  if (distribution.schema !== "pkm.application-distribution/v1" || distribution.kind !== "base"
    || distribution.hostVersion !== version || !/^[a-f0-9]{64}$/.test(distribution.baseBuildId))
    throw new Error("Invalid PKM application distribution. Restore a verified matching package.");
  const applications = { research: false, retrieval: false };
  for (const id of ["research", "retrieval"] as const) {
    const manifestPath = path.join(extensionPath, "applications", id, "manifest.json");
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (manifest.schema !== "pkm.optional-application/v1" || manifest.id !== id
      || manifest.hostVersion !== version || manifest.baseBuildId !== distribution.baseBuildId
      || !manifest.files || !Object.keys(manifest.files).length)
      throw new Error(`PKM ${id} application does not match this base package. Reinstall its matching application package.`);
    for (const [relative, digest] of Object.entries(manifest.files)) {
      if (!relative || path.isAbsolute(relative) || relative.includes("\\") || relative.split("/").some(part => !part || part === "." || part === "..")
        || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest))
        throw new Error(`Invalid PKM ${id} application file manifest.`);
      const file = path.join(extensionPath, relative);
      if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()
        || createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== digest)
        throw new Error(`PKM ${id} application integrity check failed: ${relative}. No application was started.`);
    }
    applications[id] = true;
  }
  return { schema: "pkm.application-distribution/v1", kind: "base", applications };
}
