import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { readSyncScriptIdentity, syncScriptSidecarPath } from "../dist/sync-script-identity.js";

const knowledgeId = `script_${"a".repeat(24)}`;
const metadata = aliases => ({ schema: "pkm.script/v1", knowledgeId, aliases });
const bytes = value => Buffer.from(JSON.stringify(value));

test("native Script identity reads existing IDs and encoded path aliases without the old Extension", async t => {
  const directory = await mkdtemp(join(tmpdir(), "pkm-native-script-identity-"));
  t.after(() => rm(directory, { recursive: true }));
  await writeFile(join(directory, "package.json"), '{"type":"module"}\n');
  await copyFile(new URL("../dist/sync-script-identity.js", import.meta.url), join(directory, "identity.js"));
  const native = await import(pathToFileURL(join(directory, "identity.js")).href);
  const original = metadata([
    `pkm://script/${knowledgeId}`, "pkm://scripts/tools/old%20name.py",
    "pkm://scripts/tools/%E6%B5%8B%E8%AF%95.py",
  ]);
  assert.deepEqual(native.readSyncScriptIdentity(bytes(original)), original);
  assert.equal(native.syncScriptSidecarPath("scripts/tools/new.name.py"), "scripts/tools/.new.name.py.pkm.json");
});

test("native Script identity refuses malformed metadata, unknown fields and unsafe alias paths", () => {
  const invalid = [
    null, [], {}, { ...metadata([]), schema: "pkm.script/v2" },
    { ...metadata([]), knowledgeId: "script_untrusted" },
    { ...metadata([]), extra: "unreviewed" }, { ...metadata([]), aliases: null },
    metadata([42]), metadata(Array(10001).fill("pkm://scripts/old.py")),
    ...["pkm://scripts/", "pkm://scripts/tools//old.py", "pkm://scripts/%2e%2e/old.py",
      "pkm://scripts/tools/%2Fold.py", "pkm://scripts/tools/%5Cold.py", "pkm://scripts/%00.py",
      "pkm://scripts/%ZZ.py", "pkm://scripts/tools/old?.py", "file:///scripts/old.py",
      "pkm://script/script_untrusted"].map(alias => metadata([alias])),
  ];
  for (const value of invalid)
    assert.throws(() => readSyncScriptIdentity(bytes(value)), /Invalid Script identity metadata/);
  assert.throws(() => readSyncScriptIdentity(Buffer.from("{")), /Invalid Script identity metadata/);
  assert.equal(syncScriptSidecarPath("single.py"), ".single.py.pkm.json");
});
