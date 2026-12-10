import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

test("stable MCP cold startup without an admitted owner creates no business custody or profile", {
  skip: process.platform !== "linux",
}, t => {
  const directory = mkdtempSync(join(tmpdir(), "pkm-runtime-mcp-cold-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, "root"), home = join(directory, "home");
  mkdirSync(root, { mode: 0o700 });
  mkdirSync(home, { mode: 0o700 });
  writeFileSync(join(root, "sentinel"), "unchanged");
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL("../dist/runtime-mcp-cli.js", import.meta.url)), "--root", root, "--writable",
  ], { env: { ...process.env, HOME: home }, encoding: "utf8", timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^Error: No (?:live|verified|current)[^\n]*owner/im);
  assert.deepEqual(readdirSync(root), ["sentinel"]);
  assert.equal(readFileSync(join(root, "sentinel"), "utf8"), "unchanged");
  assert.deepEqual(readdirSync(home), []);
});
