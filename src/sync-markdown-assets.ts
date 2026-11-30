import * as path from "node:path";
import { isMarkdownAssetDirectory, rewriteMarkdownAssetReferences } from "./domain/markdown-assets.js";

export function skillAssetPaths(document: string, markdown: string, paths: Iterable<string>): Set<string> {
  const all = new Set(paths);
  const owned = new Set([...all].filter(file => file.startsWith(document.replace(/\.md$/i, ".assets/"))));
  rewriteMarkdownAssetReferences(markdown, reference => {
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(document), reference));
    if (!resolved.startsWith("skills/")) throw new Error("Skill reference escapes the Skills area.");
    if (all.has(resolved) && resolved.split("/").slice(1, -1).some(isMarkdownAssetDirectory)) owned.add(resolved);
    return reference;
  });
  return owned;
}
