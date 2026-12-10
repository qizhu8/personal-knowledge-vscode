import { existsSync, readFileSync, realpathSync, lstatSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const research = new Set(["list_papers", "list_research", "search_papers", "search_research",
  "get_paper", "get_research", "add_paper", "update_paper", "delete_paper", "paper_graph"]);
const retrieval = new Set(["get_knowledge", "get_script", "search_knowledge", "search_scripts",
  "retrieval_status", "retrieval_feedback"]);

/** Distribution admission is additional to native actor, operation and model permissions. */
export function installedApplicationToolFilter(root = fileURLToPath(new URL("../", import.meta.url))): (name: string) => boolean {
  const marker = path.join(root, "application-distribution.json");
  if (!existsSync(marker)) return () => true;
  const distribution = JSON.parse(readFileSync(marker, "utf8"));
  const hostVersion = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
  if (distribution.schema !== "pkm.application-distribution/v1" || distribution.kind !== "base"
    || distribution.hostVersion !== hostVersion || !/^[a-f0-9]{64}$/.test(distribution.baseBuildId))
    throw new Error("Invalid optional application distribution.");
  const installed = new Set<string>();
  for (const id of ["research", "retrieval"]) {
    const file = path.join(root, "applications", id, "manifest.json");
    if (!existsSync(file)) continue;
    const app = JSON.parse(readFileSync(file, "utf8"));
    if (app.schema !== "pkm.optional-application/v1" || app.id !== id || app.hostVersion !== hostVersion
      || app.baseBuildId !== distribution.baseBuildId || !app.files || !Object.keys(app.files).length)
      throw new Error(`Invalid ${id} application package.`);
    for (const [relative, digest] of Object.entries(app.files)) {
      if (!relative || path.isAbsolute(relative) || relative.includes("\\")
        || relative.split("/").some(part => !part || part === "." || part === "..")
        || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest))
        throw new Error(`Invalid ${id} application file.`);
      const target = path.join(root, relative);
      if (realpathSync(target) !== target || !lstatSync(target).isFile()
        || createHash("sha256").update(readFileSync(target)).digest("hex") !== digest)
        throw new Error(`Invalid ${id} application integrity: ${relative}`);
    }
    installed.add(id);
  }
  return name => !(research.has(name) && !installed.has("research")
    || retrieval.has(name) && !installed.has("retrieval"));
}
