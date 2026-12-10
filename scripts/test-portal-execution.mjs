import { buildSync } from "esbuild";
import { mkdir, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, `.portal-execution-qualification-${process.pid}`);
await mkdir(output, { mode: 0o700 });
try {
  const check = spawnSync(process.execPath, [path.join(root, "node_modules/typescript/bin/tsc"),
    "--ignoreConfig", "--noEmit", "--target", "ES2023", "--module", "NodeNext", "--moduleResolution", "NodeNext",
    "--strict", "--skipLibCheck", "--noUnusedLocals", "--noUnusedParameters", "--types", "node",
    "src/portal-execution.ts", "src/portal-execution-transport.ts", "src/chat-turn-adapters.ts"],
  { cwd: root, stdio: "inherit" });
  if (check.status !== 0) throw new Error("Portal dependency-closure typecheck failed.");
  const entry = path.join(output, "portal.mjs"), builtin = path.join(output, "builtin.cjs");
  buildSync({
    stdin: { contents: 'export * from "./src/portal-execution.ts"; export * from "./src/portal-execution-transport.ts";'
      + 'export {createChatTurnToolPort} from "./src/chat-turn-adapters.ts";', resolveDir: root },
    bundle: true, packages: "external", platform: "node", format: "esm", outfile: entry,
  });
  buildSync({ absWorkingDir: root, entryPoints: ["legacy/src/chat/api-chat-tools.ts"],
    bundle: true, platform: "node", format: "cjs", external: ["vscode"], outfile: builtin });
  const result = spawnSync(process.execPath, ["--test", "tests/portal-execution.test.mjs"], {
    cwd: root, stdio: "inherit", env: { ...process.env,
      PKM_PORTAL_EXECUTION_MODULE: pathToFileURL(entry).href, PKM_PORTAL_BUILTIN_MODULE: builtin },
  });
  process.exitCode = result.status ?? 1;
} finally {
  await rm(output, { recursive: true, force: true });
}
