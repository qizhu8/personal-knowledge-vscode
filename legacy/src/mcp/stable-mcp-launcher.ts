import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { writeAccountApplicationJson, readAccountApplicationJson } from "../runtime/account-application-state";
import { privateServiceDirectory, withServiceLifecycleLock } from "../runtime/service-private-state";
import { verifyNextPayload } from "../runtime/next-payload-verifier";
import { assertPrivateMcpEntry, verifyStableMcpRuntime, type StableMcpRuntimeBinding } from "./stable-mcp-entry";

const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

export function stableMcpLauncherDirectory(root: string): string {
  return path.join(os.homedir(), ".pkm-platform", "mcp-entrypoints", hash(root));
}

async function retainRuntimeArtifact(binding: StableMcpRuntimeBinding): Promise<StableMcpRuntimeBinding> {
  const base = path.join(os.homedir(), ".pkm-platform", "mcp-runtime-artifacts");
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  privateServiceDirectory(base);
  return withServiceLifecycleLock(base, async () => {
    const target = path.join(base, hash(JSON.stringify([binding.packageSha256, binding.payloadBuild])));
    const retained = { ...binding, extensionPath: target };
    if (fs.existsSync(target)) return verifyStableMcpRuntime(retained);
    const staging = path.join(base, `staging-${randomUUID()}`);
    fs.mkdirSync(staging, { mode: 0o700 });
    try {
      fs.copyFileSync(path.join(binding.extensionPath, "package.json"),
        path.join(staging, "package.json"), fs.constants.COPYFILE_EXCL);
      fs.cpSync(path.join(binding.extensionPath, "next-runtime"), path.join(staging, "next-runtime"),
        { recursive: true, force: false, errorOnExist: true });
      verifyStableMcpRuntime({ ...binding, extensionPath: staging });
      const syncTree = (filename: string) => {
        const stat = fs.lstatSync(filename);
        if (stat.isDirectory()) for (const name of fs.readdirSync(filename)) syncTree(path.join(filename, name));
        const fd = fs.openSync(filename, "r");
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      };
      syncTree(staging);
      if (fs.existsSync(target)) throw new Error("Runtime artifact appeared during publication; no cache was replaced.");
      fs.renameSync(staging, target);
      const fd = fs.openSync(base, "r");
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return verifyStableMcpRuntime(retained);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }, "runtime-publication.lock");
}

export async function retainVerifiedMcpRuntime(options: {
  root: string; extensionPath: string;
}): Promise<StableMcpRuntimeBinding> {
  if (process.platform !== "linux") throw new Error("Stable runtime MCP retention is currently qualified on Linux only.");
  const { root, extensionPath } = options;
  const payload = verifyNextPayload(extensionPath), rootStat = fs.lstatSync(root);
  const binding: StableMcpRuntimeBinding = {
    schema: "pkm.mcp-runtime-entry/v1", root, rootIdentity: `${rootStat.dev}:${rootStat.ino}`, extensionPath,
    packageSha256: hash(fs.readFileSync(path.join(extensionPath, "package.json"))), payloadBuild: payload.buildId,
  };
  verifyStableMcpRuntime(binding);
  return retainRuntimeArtifact(binding);
}

/** Called only by reviewed native registration, never by an MCP request or a cold business launch. */
export async function prepareStableMcpLauncher(options: {
  root: string; extensionPath: string; executable: string; writable: boolean;
}) {
  const { root, extensionPath, writable } = options;
  const executable = fs.realpathSync(options.executable);
  const retained = await retainVerifiedMcpRuntime({ root, extensionPath });
  const base = path.dirname(stableMcpLauncherDirectory(root));
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  privateServiceDirectory(base);
  const directory = stableMcpLauncherDirectory(root);
  privateServiceDirectory(directory);
  return withServiceLifecycleLock(directory, async () => {
    const launcher = path.join(directory, "pkm-mcp.cjs");
    const receipt = path.join(directory, "launcher-review.json");
    let reviewed: { schema: string; abi: string; sha256: string } | undefined;
    try { reviewed = readAccountApplicationJson(receipt); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const packaged = fs.readFileSync(path.join(extensionPath, "dist/stable-mcp-entry.cjs"));
    if (reviewed) {
      assertPrivateMcpEntry(launcher);
      if (reviewed.schema !== "pkm.mcp-entry-launcher-review/v1" || reviewed.abi !== "pkm.mcp-runtime-entry/v1"
        || Object.keys(reviewed).sort().join() !== "abi,schema,sha256"
        || hash(fs.readFileSync(launcher)) !== reviewed.sha256)
        throw new Error("The stable MCP launcher changed; explicit launcher review is required.");
    } else {
      const fd = fs.openSync(launcher, "wx", 0o600);
      try { fs.writeFileSync(fd, packaged); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      writeAccountApplicationJson(receipt, {
        schema: "pkm.mcp-entry-launcher-review/v1", abi: "pkm.mcp-runtime-entry/v1", sha256: hash(packaged),
      });
    }
    verifyStableMcpRuntime(retained);
    writeAccountApplicationJson(path.join(directory, "current.json"), retained);
    return {
      command: executable, args: [launcher, "--root", root, writable ? "--writable" : "--read-only"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
      launcherReused: reviewed !== undefined,
      launcherUpgradeAvailable: reviewed !== undefined && reviewed.sha256 !== hash(packaged),
    };
  });
}
