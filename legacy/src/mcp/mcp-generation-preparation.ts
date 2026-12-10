import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import { generateManagedMcpFiles, type ManagedMcpGenerationFeatures } from "./mcp-generation-files";
import { managedMcpGenerationVersions } from "./mcp-generation-versions";
import { managedMcpLauncher, publishManagedMcpGeneration, readManagedMcpManifest,
  stageManagedMcpGeneration, withManagedMcpGenerationLock, type ManagedMcpManifest } from "./mcp-lifecycle";
import { mcpStdioCommand } from "./mcp-stdio-command";
import { withExclusiveLinuxRootWriterAsync, assertLinuxRootStillLegacyWritable } from "../runtime/linux-root-writer-fence";
import { compareVersionOrder } from "../runtime/version-order";

export interface PrepareManagedMcpGenerationOptions {
  extensionPath: string;
  knowledgeRoot: string;
  directory: string;
  python: string;
  storageDirectory: string;
  features: ManagedMcpGenerationFeatures;
  runtimeMaintenance?: string;
  assertCurrent(): void;
}

function canonicalDirectory(directory: string): fs.Stats {
  if (!path.isAbsolute(directory) || path.normalize(directory) !== directory
    || fs.realpathSync(directory) !== directory) throw new Error("MCP preparation requires canonical absolute directories.");
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("MCP preparation requires real directories.");
  return stat;
}

async function validateReviewedPython(python: string): Promise<string> {
  if (!path.isAbsolute(python) || !fs.statSync(python).isFile())
    throw new Error("MCP preparation requires an explicit reviewed Python executable.");
  const version = await new Promise<number[]>((resolve, reject) => {
    execFile(python, ["-I", "-S", "-B", "-c", "import json,sys; print(json.dumps(list(sys.version_info[:3])))"],
      { timeout: 10_000, maxBuffer: 4096, windowsHide: true }, (error, stdout) => {
        if (error) return reject(Object.assign(new Error("Reviewed MCP Python version validation failed."), { cause: error }));
        try {
          const parsed = JSON.parse(stdout);
          if (!Array.isArray(parsed) || parsed.length !== 3 || parsed.some(part => !Number.isSafeInteger(part)))
            throw new Error("Invalid Python version response.");
          resolve(parsed);
        } catch (error) { reject(error); }
      });
  });
  if (version[0] !== 3 || version[1] < 10) throw new Error("Reviewed MCP Python must be Python 3.10 or newer.");
  return version.join(".");
}

/** Native operator preparation only: no installation, server startup, or business dispatch. */
export async function prepareManagedMcpGeneration(options: PrepareManagedMcpGenerationOptions): Promise<{
  directory: string; serverPath: string; configSnippet: string; manifest: ManagedMcpManifest; pythonVersion: string;
}> {
  options.assertCurrent();
  const { extensionPath, knowledgeRoot, directory, python, storageDirectory, runtimeMaintenance } = options;
  const features: ManagedMcpGenerationFeatures = {
    enabledFeatureDomains: [...options.features.enabledFeatureDomains],
    enabledApplications: [...options.features.enabledApplications],
    installedApplications: [...options.features.installedApplications],
  };
  if (features.enabledFeatureDomains.some(domain => !["knowledge", "automation", "skillRouter"].includes(domain))
    || new Set(features.enabledFeatureDomains).size !== features.enabledFeatureDomains.length
    || [...features.enabledApplications, ...features.installedApplications].some(id =>
      !["research", "retrieval", "skill-router"].includes(id))
    || features.enabledApplications.some(id => !features.installedApplications.includes(id)))
    throw new Error("MCP preparation requires explicit compatible feature and installed-application selections.");
  const rootStat = canonicalDirectory(knowledgeRoot);
  canonicalDirectory(extensionPath);
  canonicalDirectory(storageDirectory);
  if (runtimeMaintenance && !path.isAbsolute(runtimeMaintenance))
    throw new Error("Reviewed MCP runtime maintenance marker must be an absolute path.");
  if (!path.isAbsolute(directory) || path.normalize(directory) !== directory || directory === knowledgeRoot
    || extensionPath === directory || extensionPath.startsWith(directory + path.sep)
    || directory.startsWith(extensionPath + path.sep))
    throw new Error("MCP preparation requires a separate absolute managed directory.");
  let parent = directory;
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  canonicalDirectory(parent);
  const pending = path.join(knowledgeRoot, ".pkm/state/compatibility-gateway/owner-pending.json");
  const assertCurrent = () => {
    options.assertCurrent();
    const current = canonicalDirectory(knowledgeRoot);
    if (current.dev !== rootStat.dev || current.ino !== rootStat.ino)
      throw new Error("Knowledge Root changed during MCP preparation.");
    assertLinuxRootStillLegacyWritable(knowledgeRoot);
    try { fs.lstatSync(pending); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    throw new Error("MCP owner custody remains admitted or inhibited; stopped/drained operator preparation is required.");
  };
  assertCurrent();
  const pythonVersion = await validateReviewedPython(python);
  assertCurrent();
  return withExclusiveLinuxRootWriterAsync(knowledgeRoot, async fence => {
    fence.assertHeld(); assertCurrent();
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    return await withManagedMcpGenerationLock(directory, async () => {
      const managedStat = canonicalDirectory(directory);
      if (process.getuid && managedStat.uid !== process.getuid() || (managedStat.mode & 0o022) !== 0)
        throw new Error("Managed MCP preparation directory must be account-owned and not group/other writable.");
      const assertBound = () => {
        fence.assertHeld(); assertCurrent();
        const current = canonicalDirectory(directory);
        if (current.dev !== managedStat.dev || current.ino !== managedStat.ino)
          throw new Error("Managed MCP directory changed during preparation.");
      };
      assertBound();
      const previous = readManagedMcpManifest(directory);
      if (fs.existsSync(path.join(directory, "active-generation.json")) && !previous)
        throw new Error("Managed MCP generation ownership is unreadable; explicit recovery is required.");
      if (!previous && fs.readdirSync(directory).some(name => name !== ".generation-lock"))
        throw new Error("MCP preparation requires an empty directory or an existing qualified managed generation.");
      const extensionVersion = JSON.parse(fs.readFileSync(path.join(extensionPath, "package.json"), "utf8")).version;
      if (compareVersionOrder(extensionVersion, extensionVersion) === undefined)
        throw new Error("Reviewed extension version is invalid.");
      if (previous) {
        const versions = [[previous.extensionVersion, extensionVersion],
          [previous.version, managedMcpGenerationVersions.version],
          ...Object.entries(managedMcpGenerationVersions.components).map(([name, version]) =>
            [previous.components[name], version])];
        if (versions.some(([before, after]) => {
          const comparison = compareVersionOrder(before, after);
          return comparison === undefined || comparison > 0;
        })) throw new Error("Refusing to downgrade the reviewed managed MCP generation.");
      }
      const manifest = await stageManagedMcpGeneration(directory, extensionPath, {
        ...managedMcpGenerationVersions, ...(runtimeMaintenance ? { runtimeMaintenance } : {}),
      }, target => {
        assertBound();
        generateManagedMcpFiles({
          extensionPath: path.join(target, "runtime"), knowledgeRoot, storageDirectory, python, features,
        }, target);
        assertBound();
      });
      assertBound();
      const serverPath = path.join(directory, "server.py");
      const staging = `${serverPath}.${manifest.generation}.tmp`;
      try {
        fs.writeFileSync(staging, managedMcpLauncher(manifest, knowledgeRoot), { flag: "wx", mode: 0o600 });
        assertBound();
        fs.renameSync(staging, serverPath);
        fs.copyFileSync(path.join(directory, "generations", manifest.generation, "requirements.txt"),
          path.join(directory, "requirements.txt"));
        publishManagedMcpGeneration(directory, manifest);
      } finally { if (fs.existsSync(staging)) fs.unlinkSync(staging); }
      const launch = mcpStdioCommand(python, [serverPath], process.platform,
        path.join(directory, "generations", manifest.generation, "runtime"));
      launch.env = { ...launch.env, PKM_NODE_EXECUTABLE: process.execPath };
      return { directory, serverPath, manifest, pythonVersion,
        configSnippet: JSON.stringify({ servers: { pkm: { type: "stdio", ...launch } } }, null, 2) };
    });
  }, 2_000);
}
