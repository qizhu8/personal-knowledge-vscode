import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

test("native Sync asset discovery works without Extension modules and preserves owned and shared attachments", async t => {
  const directory = await mkdtemp(join(tmpdir(), "pkm-native-sync-assets-"));
  t.after(() => rm(directory, { recursive: true }));
  await writeFile(join(directory, "package.json"), '{"type":"module"}\n');
  await mkdir(join(directory, "domain"));
  await copyFile(new URL("../dist/domain/markdown-assets.js", import.meta.url), join(directory, "domain/markdown-assets.js"));
  await copyFile(new URL("../dist/sync-markdown-assets.js", import.meta.url), join(directory, "sync-markdown-assets.js"));
  const { skillAssetPaths } = await import(pathToFileURL(join(directory, "sync-markdown-assets.js")).href);
  const { listedMarkdownAssets } = await import(pathToFileURL(join(directory, "domain/markdown-assets.js")).href);
  const root = join(directory, "library");
  for (const folder of ["skills/tools/Example.assets", "skills/_assets", "skills/tools/Other.assets"])
    await mkdir(join(root, folder), { recursive: true });
  const files = [
    "skills/tools/Example.assets/owned.bin", "skills/_assets/shared image.png",
    "skills/_assets/pkm-todo-board.json", "skills/tools/Other.assets/unreferenced.png",
  ];
  for (const file of files) await writeFile(join(root, file), Buffer.from([0, 255, 1]));
  const markdown = "![shared](../_assets/shared%20image.png?view=1#preview)\n"
    + "`![ignore](Other.assets/unreferenced.png)`\n"
    + "![remote](https://example.invalid/remote.png)\n";
  assert.deepEqual([...skillAssetPaths("skills/tools/Example.md", markdown, files)].sort(),
    ["skills/_assets/shared image.png", "skills/tools/Example.assets/owned.bin"]);
  assert.deepEqual(listedMarkdownAssets(root, "skills", "tools/Example.md", markdown).map(asset => asset.path).sort(),
    ["_assets/shared image.png", "tools/Example.assets/owned.bin"]);
  assert.throws(() => skillAssetPaths("skills/tools/Example.md", "![escape](../../notes/_assets/private.png)", files),
    /escapes the Skills area/);
  const outside = join(directory, "outside.png");
  await writeFile(outside, "not part of the library");
  await symlink(outside, join(root, "skills/_assets/outside.png"));
  assert.deepEqual(listedMarkdownAssets(root, "skills", "tools/Example.md",
    "![outside](../_assets/outside.png)\n[Board](../_assets/pkm-todo-board.json)").map(asset => asset.path),
    ["tools/Example.assets/owned.bin"]);
});
