import { build } from "esbuild";
import { cp, mkdir, readdir, rm, symlink } from "node:fs/promises";
import { build as buildPortalRuntime } from "./build-portal-execution-runtime.cjs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, `.portal-account-qualification-${process.pid}`);
const source = path.join(root, "legacy/src");
const collect = async directory => (await Promise.all((await readdir(directory, { withFileTypes: true }))
  .map(entry => entry.isDirectory() ? collect(path.join(directory, entry.name))
    : entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts") ? [path.join(directory, entry.name)] : []))).flat();
await mkdir(output, { mode: 0o700 });
try {
  const check = spawnSync(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"),
    "--ignoreConfig", "--noEmit", "--target", "ES2020", "--module", "preserve", "--moduleResolution", "bundler",
    "--strict", "--skipLibCheck", "--esModuleInterop", "--types", "node,vscode", "--ignoreDeprecations", "6.0",
    "legacy/src/runtime/account-portal-execution.ts", "legacy/src/runtime/account-portal-management.ts",
    "legacy/src/runtime/portal-node-tools.ts"], { cwd: root, stdio: "inherit" });
  if (check.status !== 0) throw new Error("Portal account-host dependency-closure typecheck failed.");
  await cp(path.join(root, "legacy/package.json"), path.join(output, "package.json"));
  await symlink(path.join(root, "legacy/node_modules"), path.join(output, "node_modules"), "dir");
  await build({ entryPoints: await collect(source), outbase: source, outdir: path.join(output, "dist"),
    bundle: false, platform: "node", format: "cjs", target: "node22", logLevel: "warning" });
  buildPortalRuntime(root, path.join(output, "dist/portal-execution-runtime.cjs"));
  await cp(path.join(root, "legacy/src/webview"), path.join(output, "dist/webview"), { recursive: true });
  for (const name of ["codicon.css", "codicon.ttf"]) await cp(
    path.join(root, "legacy/node_modules/@vscode/codicons/dist", name), path.join(output, "dist/webview", name));
  await cp(path.join(root, "legacy/resources"), path.join(output, "resources"), { recursive: true });
  const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1",
    "legacy/tests/test-account-portal-execution.js"], { cwd: root, stdio: "inherit",
    env: { ...process.env, PKM_TEST_DIST: path.join(output, "dist") } });
  process.exitCode = result.status ?? 1;
} finally { await rm(output, { recursive: true, force: true }); }
