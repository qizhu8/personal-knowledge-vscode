import { build } from "esbuild";
import { cp, mkdir, readdir, rm, symlink } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as buildPortalRuntime } from "./build-portal-execution-runtime.cjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, `.account-panel-source-${process.pid}`);
const source = path.join(root, "legacy/src");
const collect = async directory => (await Promise.all((await readdir(directory, { withFileTypes: true }))
  .map(entry => entry.isDirectory() ? collect(path.join(directory, entry.name))
    : entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts") ? [path.join(directory, entry.name)] : []))).flat();
await mkdir(output, { mode: 0o700 });
await rm(path.join(root, "legacy/.account-panel-source-proof.json"), { force: true });
try {
  const check = spawnSync(process.execPath, [path.join(root, "legacy/node_modules/typescript/bin/tsc"),
    "--noEmit", "--pretty", "false", "-p", path.join(root, "legacy")], { cwd: root, stdio: "inherit" });
  if (check.status !== 0) throw new Error("Account panel source typecheck failed.");
  await cp(path.join(root, "legacy/package.json"), path.join(output, "package.json"));
  await symlink(path.join(root, "legacy/node_modules"), path.join(output, "node_modules"), "dir");
  await symlink(source, path.join(output, "src"), "dir");
  await build({ entryPoints: await collect(source), outbase: source, outdir: path.join(output, "dist"),
    bundle: false, platform: "node", format: "cjs", target: "node22", logLevel: "warning" });
  buildPortalRuntime(root, path.join(output, "dist/portal-execution-runtime.cjs"));
  await cp(path.join(root, "legacy/dist/webview"), path.join(output, "dist/webview"), { recursive: true });
  await cp(path.join(source, "webview"), path.join(output, "dist/webview"), { recursive: true });
  await cp(path.join(root, "legacy/resources"), path.join(output, "resources"), { recursive: true });
  await mkdir(path.join(output, "scripts"));
  await cp(path.join(root, "legacy/scripts/build-panel.js"), path.join(output, "scripts/build-panel.js"));
  const panel = spawnSync(process.execPath, [path.join(output, "scripts/build-panel.js")], { stdio: "inherit" });
  if (panel.status !== 0) throw new Error("Canonical panel source assembly failed.");
  const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1",
    "legacy/tests/test-account-application-panel-browser.js", "legacy/tests/test-account-application-host.js"], { cwd: root, stdio: "inherit",
    env: { ...process.env, PKM_TEST_DIST: path.join(output, "dist"),
      PKM_PANEL_SOURCE_PROOF: path.join(root, "legacy/.account-panel-source-proof.json") } });
  process.exitCode = result.status ?? 1;
} finally { await rm(output, { recursive: true, force: true }); }
