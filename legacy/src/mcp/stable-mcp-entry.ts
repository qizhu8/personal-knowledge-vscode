import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { verifyNextPayload } from "../runtime/next-payload-verifier";

export interface StableMcpRuntimeBinding {
  schema: "pkm.mcp-runtime-entry/v1";
  root: string;
  rootIdentity: string;
  extensionPath: string;
  packageSha256: string;
  payloadBuild: string;
}

export function assertPrivateMcpEntry(filename: string, directory = false): void {
  const stat = fs.lstatSync(filename);
  if (fs.realpathSync(filename) !== filename || stat.isSymbolicLink()
    || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024)
    || process.getuid && stat.uid !== process.getuid() || process.platform !== "win32" && (stat.mode & 0o077))
    throw new Error("Stable MCP entry state must be canonical, private and owner-controlled.");
}

export function verifyStableMcpRuntime(value: unknown): StableMcpRuntimeBinding {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid stable MCP runtime binding.");
  const binding = value as StableMcpRuntimeBinding;
  if (Object.keys(binding).sort().join() !== "extensionPath,packageSha256,payloadBuild,root,rootIdentity,schema"
    || binding.schema !== "pkm.mcp-runtime-entry/v1"
    || ![binding.root, binding.extensionPath].every(value => typeof value === "string"
      && path.isAbsolute(value) && fs.realpathSync(value) === value)
    || !/^[a-f0-9]{64}$/.test(binding.packageSha256) || !/^[a-f0-9]{64}$/.test(binding.payloadBuild))
    throw new Error("Invalid stable MCP runtime binding.");
  const root = fs.lstatSync(binding.root);
  if (!root.isDirectory() || root.isSymbolicLink() || root.uid !== process.getuid?.()
    || root.mode & 0o022 || binding.rootIdentity !== `${root.dev}:${root.ino}`)
    throw new Error("Stable MCP Knowledge Root identity changed; no runtime was started.");
  assertPrivateMcpEntry(binding.extensionPath, true);
  if (createHash("sha256").update(fs.readFileSync(path.join(binding.extensionPath, "package.json"))).digest("hex")
    !== binding.packageSha256)
    throw new Error("Stable MCP extension identity changed; review its runtime publication.");
  const payload = verifyNextPayload(binding.extensionPath);
  if (payload.buildId !== binding.payloadBuild)
    throw new Error("Stable MCP payload changed; no fallback or runtime was started.");
  const entry = path.join(payload.root, "server/dist/runtime-mcp-cli.js");
  if (!fs.lstatSync(entry).isFile())
    throw new Error("The verified payload has no stable MCP runtime entry.");
  return binding;
}

/** Frozen transport bootstrap. Upgrading a backend changes its private binding, not client arguments. */
export async function runStableMcpEntry(argv: string[], directory = __dirname): Promise<void> {
  if (argv.length !== 3 || argv[0] !== "--root" || !["--read-only", "--writable"].includes(argv[2]))
    throw new Error("Usage: pkm-mcp --root CANONICAL_ROOT --read-only|--writable");
  assertPrivateMcpEntry(directory, true);
  const filename = path.join(directory, "current.json");
  assertPrivateMcpEntry(filename);
  const bytes = fs.readFileSync(filename);
  const binding = verifyStableMcpRuntime(JSON.parse(bytes.toString()) as unknown);
  if (argv[1] !== binding.root || !fs.readFileSync(filename).equals(bytes))
    throw new Error("Stable MCP publication or Root changed; no runtime was started.");
  const entry = path.join(binding.extensionPath, "next-runtime/server/dist/runtime-mcp-cli.js");
  const importRuntime = new Function("url", "return import(url)") as (url: string) => Promise<unknown>;
  const runtime = await importRuntime(pathToFileURL(entry).href);
  if (!runtime || typeof runtime !== "object" || !("runRuntimeMcpCli" in runtime)
    || typeof runtime.runRuntimeMcpCli !== "function")
    throw new Error("The verified runtime does not implement the stable MCP entry ABI.");
  await runtime.runRuntimeMcpCli(argv);
}

if (require.main === module) {
  void runStableMcpEntry(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : "Stable MCP bootstrap failed.");
    process.exitCode = 1;
  });
}
