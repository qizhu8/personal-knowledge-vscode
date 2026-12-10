import { createHash, randomUUID } from "node:crypto";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

export async function stageRuntimePayload(base, name, version, { fullRuntime = false, extensionVersion = version } = {}) {
  const extensionPath = join(base, name), root = join(extensionPath, "next-runtime");
  await mkdir(join(root, "server/dist"), { recursive: true, mode: 0o700 });
  if (fullRuntime) {
    await cp(new URL("../dist", import.meta.url), join(root, "server/dist"), { recursive: true, dereference: true });
    await mkdir(join(root, "server/node_modules"), { recursive: true, mode: 0o700 });
    await cp(new URL("../node_modules/zod", import.meta.url), join(root, "server/node_modules/zod"), {
      recursive: true, dereference: true,
    });
  }
  const required = ["server/package.json", "server/package-lock.json", "server/dist/managed-client-child.js",
    "server/dist/cli.js", "server/dist/legacy-import-cli.js", "server/dist/legacy-import.js",
    "server/dist/migration-preflight.js", "server/dist/rename-no-replace.js", "server/dist/file-mtime.js",
    "server/dist/storage-worker.js", "server/compat/legacy-compact-mcp.py",
    "server/node_modules/zod/package.json", "resources/note_inventory.py", "check.cjs"];
  const put = async (name, bytes) => {
    await mkdir(join(root, name, ".."), { recursive: true, mode: 0o700 });
    await writeFile(join(root, name), bytes, { mode: 0o600 });
  };
  for (const name of required) {
    try { await readFile(join(root, name)); }
    catch (error) { if (error.code !== "ENOENT") throw error; await put(name, "{}"); }
  }
  await put("server/package.json", JSON.stringify({ type: "module", version }));
  await put("server/package-lock.json", JSON.stringify({ packages: { "": { version } } }));
  if (!fullRuntime) await build({
    entryPoints: [new URL("../src/native-public-mcp.ts", import.meta.url).pathname],
    outfile: join(root, "server/dist/native-public-mcp.js"), bundle: true, packages: "external",
    platform: "node", format: "esm", target: "node22",
    plugins: [{ name: "fixture-release-identity", setup(builder) {
      builder.onLoad({ filter: /public-identity\.ts$/ }, () => ({
        contents: `export const publicName = "pkm"; export const backendVersion = ${JSON.stringify(version)};`, loader: "ts",
      }));
    } }],
  });
  const files = {};
  const scan = async (directory, prefix = "") => {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix + entry.name;
      if (entry.isDirectory()) await scan(join(directory, entry.name), name + "/");
      else files[name] = hash(await readFile(join(directory, entry.name)));
    }
  };
  await scan(root);
  const runtimeBuild = hash(JSON.stringify(files));
  await writeFile(join(extensionPath, "package.json"), JSON.stringify({ version: extensionVersion }), { mode: 0o600 });
  await writeFile(join(root, "manifest.json"), JSON.stringify({ schema: "pkm.next-payload/v1",
    extensionVersion, serverVersion: version, node: ">=22.18.0",
    entry: "server/dist/managed-client-child.js", buildId: runtimeBuild, files }), { mode: 0o600 });
  return { extensionPath, generation: randomUUID(), runtimeBuild, version, catalogVersion: 1, storageVersion: "original/v1" };
}
