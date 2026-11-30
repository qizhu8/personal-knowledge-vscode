import { posix } from "node:path";

const scriptId = /^script_[a-f0-9]{24}$/;
const scriptAlias = (alias: string): boolean => {
  if (/^pkm:\/\/script\/script_[a-f0-9]{24}$/.test(alias)) return true;
  if (!alias.startsWith("pkm://scripts/")) return false;
  try {
    const parts = alias.slice("pkm://scripts/".length).split("/").map(decodeURIComponent);
    return parts.every(part => !!part && part !== "." && part !== ".." && !/[\\/\x00-\x1f<>:"|?*]/.test(part));
  } catch (error) {
    if (error instanceof URIError) return false;
    throw error;
  }
};
export interface SyncScriptIdentity {
  schema: "pkm.script/v1";
  knowledgeId: string;
  aliases: string[];
}
function isIdentity(value: unknown): value is SyncScriptIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return "schema" in value && value.schema === "pkm.script/v1"
    && "knowledgeId" in value && typeof value.knowledgeId === "string" && scriptId.test(value.knowledgeId)
    && Object.keys(value).every(key => ["schema", "knowledgeId", "aliases"].includes(key))
    && "aliases" in value && Array.isArray(value.aliases) && value.aliases.length <= 10000
    && value.aliases.every((alias: unknown) => typeof alias === "string" && scriptAlias(alias));
}

export function readSyncScriptIdentity(content: Buffer): SyncScriptIdentity {
  let value: unknown;
  try { value = JSON.parse(content.toString("utf8")); }
  catch (error) {
    if (error instanceof SyntaxError)
      throw new Error("Invalid Script identity metadata; synchronization requires review.", { cause: error });
    throw error;
  }
  if (!isIdentity(value)) throw new Error("Invalid Script identity metadata; synchronization requires review.");
  return value;
}

export function syncScriptSidecarPath(body: string): string {
  return posix.join(posix.dirname(body), `.${posix.basename(body)}.pkm.json`);
}
