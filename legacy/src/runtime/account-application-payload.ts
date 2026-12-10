import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import Module = require("node:module");
import { createHash, randomUUID } from "node:crypto";
import { privateServiceDirectory, privateServiceFile } from "./service-private-state";
import { verifyNextPayload } from "./next-payload-verifier";

type Root = { logical: string; source: string };
export interface AccountApplicationPayload {
  schema: "pkm.account-application-payload/v1" | "pkm.account-application-payload/v2";
  kernelAbi?: "pkm.account-application-kernel/v1";
  reviewedSourceRoot?: string;
  sourceRoot: string;
  build: string;
  roots: Root[];
  files: Record<string, string>;
  directories: Record<string, string[]>;
}
const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const within = (base: string, file: string) => file === base || file.startsWith(base + path.sep);
const digest = (pin: Omit<AccountApplicationPayload, "build">) => hash(JSON.stringify(pin));
const payloadContent = (pin: AccountApplicationPayload) => JSON.stringify({
  roots: pin.roots.map(root => root.logical), files: pin.files, directories: pin.directories,
});

function roots(extensionPath: string, dependencies: boolean): Root[] {
  return ["dist", "dist/webview", "resources", "modules", "applications", "next-runtime", ...(dependencies ? ["node_modules"] : [])]
    .filter(logical => fs.existsSync(path.join(extensionPath, logical)))
    .map(logical => ({ logical, source: fs.realpathSync(path.join(extensionPath, logical)) }));
}

function capture(extensionPath: string, dependencies: boolean): AccountApplicationPayload {
  const sourceRoot = fs.realpathSync(extensionPath), selected = roots(sourceRoot, dependencies);
  const files: Record<string, string> = {};
  const directories: Record<string, string[]> = {};
  const walk = (root: Root, directory: string, relative: string) => {
    const entries = fs.readdirSync(directory, { withFileTypes: true })
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    if (!/(^|\/)node_modules(\/|$)/.test(`${root.logical}/${relative}`)) directories[`${root.logical}/${relative}`.replace(/\/$/, "")] =
      entries.map(entry => entry.name).filter(name => name !== ".bin" && name !== ".cache").sort();
    for (const entry of entries) {
      if (entry.name === ".bin" || entry.name === ".cache") continue;
      const logical = `${root.logical}/${relative}${entry.name}`;
      if (root.logical === "dist" && logical === "dist/webview") continue;
      const filename = path.join(directory, entry.name), real = fs.realpathSync(filename);
      if (!within(root.source, real)) throw new Error("Application payload contains an external nested symbolic link; use a verified installed distribution.");
      const stat = fs.statSync(filename);
      if (stat.isDirectory()) {
        if (entry.isSymbolicLink()) throw new Error("Application payload contains an ambiguous directory link.");
        walk(root, filename, `${relative}${entry.name}/`);
      } else if (stat.isFile()) files[logical] = hash(fs.readFileSync(filename));
      else throw new Error("Application payload contains a non-regular file.");
    }
  };
  for (const root of selected) walk(root, root.source, "");
  for (const name of ["package.json", "application-distribution.json"]) {
    const filename = path.join(sourceRoot, name);
    if (fs.existsSync(filename)) files[name] = hash(fs.readFileSync(filename));
  }
  const pin = { schema: "pkm.account-application-payload/v1" as const, sourceRoot, roots: selected, files, directories };
  return { ...pin, build: digest(pin) };
}

/** The loaded launcher cannot bless replacement application code after an in-place upgrade. */
const loadedRoot = path.resolve(__dirname, "../..");
const loadedCode = capture(loadedRoot, false);
export function assertLoadedAccountApplicationCode(extensionPath: string): void {
  const current = capture(extensionPath, false);
  if (current.sourceRoot !== loadedCode.sourceRoot || current.build !== loadedCode.build)
    throw new Error("ACCOUNT_APPLICATION_RELOAD_REQUIRED: Application bytes changed after this launcher loaded. Reload before reviewing a payload switch; nothing was started.");
}

function retainApplicationPayload(source: AccountApplicationPayload): AccountApplicationPayload {
  const expected = payloadContent(source);
  const base = applicationArtifactBase();
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  privateServiceDirectory(base);
  const target = path.join(base, hash(expected));
  const inspect = (directory: string) => {
    privateServiceDirectory(directory);
    const result = capture(directory, true);
    if (payloadContent(result) !== expected)
      throw new Error("Retained account application bytes changed; no artifact was replaced or selected.");
    return result;
  };
  if (!fs.existsSync(target)) {
    const staging = path.join(base, `staging-${randomUUID()}`);
    fs.mkdirSync(staging, { mode: 0o700 });
    try {
      for (const root of source.roots) fs.cpSync(root.source, path.join(staging, root.logical), {
        recursive: true, dereference: true, filter: filename =>
          ![".bin", ".cache"].includes(path.basename(filename))
          && !(root.logical === "dist" && filename === path.join(root.source, "webview")),
      });
      for (const name of ["package.json", "application-distribution.json"])
        if (source.files[name]) fs.copyFileSync(path.join(source.sourceRoot, name), path.join(staging, name));
      const secureAndSync = (filename: string) => {
        const stat = fs.lstatSync(filename);
        if (stat.isDirectory()) {
          fs.chmodSync(filename, 0o700);
          for (const name of fs.readdirSync(filename)) secureAndSync(path.join(filename, name));
        } else if (stat.isFile() && !stat.isSymbolicLink()) fs.chmodSync(filename, stat.mode & 0o100 ? 0o700 : 0o600);
        else throw new Error("Retained account application contains a non-regular artifact.");
        const fd = fs.openSync(filename, "r");
        try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      };
      secureAndSync(staging);
      inspect(staging);
      if (capture(source.sourceRoot, true).build !== source.build)
        throw new Error("Installed application changed during retention; no runtime was selected.");
      try { fs.renameSync(staging, target); }
      catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code || "")) throw error;
        inspect(target);
      }
      const fd = fs.openSync(base, "r");
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  const { build: _build, ...retained } = inspect(target);
  const pin = { ...retained, schema: "pkm.account-application-payload/v2" as const,
    kernelAbi: "pkm.account-application-kernel/v1" as const, reviewedSourceRoot: source.sourceRoot };
  return { ...pin, build: digest(pin) };
}

function applicationArtifactBase(): string {
  const isolated = process.env.PKM_SERVICE_TEST_BACKEND_DIRECTORY;
  if (isolated && !process.env.PKM_SERVICE_TEST_EXTENSION_ROOT && !process.env.PKM_BROWSER_DEVELOPMENT_NONCE)
    throw new Error("An isolated application artifact cache requires an explicit test/development host.");
  const platform = isolated ? path.dirname(path.resolve(isolated)) : path.join(os.homedir(), ".pkm-platform");
  return path.join(platform, "application-runtime-artifacts");
}

export function reviewAccountApplicationPayload(directory: string, extensionPath: string): AccountApplicationPayload {
  assertLoadedAccountApplicationCode(extensionPath);
  const pin = retainApplicationPayload(capture(extensionPath, true));
  const filename = path.join(directory, `payload-${pin.build}.json`);
  const bytes = JSON.stringify(pin), staging = `${filename}.${randomUUID()}.entry`;
  if (Buffer.byteLength(bytes) > 16 * 1024 * 1024) throw new Error("Application payload manifest exceeds its bounded budget.");
  const fd = fs.openSync(staging, "wx", 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    fs.renameSync(staging, filename);
    const parent = fs.openSync(directory, "r");
    try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
  } finally { fs.rmSync(staging, { force: true }); }
  return pin;
}

export function readAccountApplicationPayload(directory: string, build: string, extensionPath: string): AccountApplicationPayload {
  if (!/^[a-f0-9]{64}$/.test(build)) throw new Error("Review the application payload before launching this account Host.");
  const filename = path.join(directory, `payload-${build}.json`);
  privateServiceFile(filename);
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let pin: AccountApplicationPayload;
  try {
    if (fs.fstatSync(fd).size > 16 * 1024 * 1024) throw new Error("Application payload manifest exceeds its bounded budget.");
    pin = JSON.parse(fs.readFileSync(fd, "utf8"));
  } finally { fs.closeSync(fd); }
  const { build: recorded, ...content } = pin;
  if (!["pkm.account-application-payload/v1", "pkm.account-application-payload/v2"].includes(pin.schema)
    || recorded !== build || digest(content) !== build
    || !Array.isArray(pin.roots) || !pin.files || typeof pin.files !== "object" || Array.isArray(pin.files)
    || !pin.directories || typeof pin.directories !== "object" || Array.isArray(pin.directories)
    || pin.roots.some(root => !root || typeof root.logical !== "string" || typeof root.source !== "string"
      || path.isAbsolute(root.logical) || root.logical.includes("\\")
      || root.logical.split("/").some(part => !part || part === "." || part === "..") || !path.isAbsolute(root.source))
    || pin.schema === "pkm.account-application-payload/v1" && pin.sourceRoot !== fs.realpathSync(extensionPath)
    || pin.schema === "pkm.account-application-payload/v2" && (pin.kernelAbi !== "pkm.account-application-kernel/v1"
      || typeof pin.reviewedSourceRoot !== "string" || !path.isAbsolute(pin.reviewedSourceRoot)
      || pin.sourceRoot !== path.join(applicationArtifactBase(), hash(payloadContent(pin)))
      || pin.roots.some(root => root.source !== path.join(pin.sourceRoot, root.logical)))
    || Object.entries(pin.files).some(([name, value]) => path.isAbsolute(name) || name.includes("\\")
      || name.split("/").some(part => !part || part === "." || part === "..") || !/^[a-f0-9]{64}$/.test(value))
    || Object.entries(pin.directories).some(([name, entries]) => path.isAbsolute(name) || name.includes("\\")
      || name.split("/").some(part => !part || part === "." || part === "..") || !Array.isArray(entries)
      || entries.some(entry => typeof entry !== "string" || !entry || /[/\\]/.test(entry) || entry === "." || entry === "..")))
    throw new Error("Application payload review changed; nothing was started or adopted.");
  if (pin.schema === "pkm.account-application-payload/v2") {
    privateServiceDirectory(pin.sourceRoot);
    if (payloadContent(capture(pin.sourceRoot, true)) !== payloadContent(pin))
      throw new Error("Retained account application bytes changed; no artifact was replaced or selected.");
  }
  return pin;
}

/** Pins executable loads as well as assets; already loaded old code may drain, never load new bytes. */
export function installAccountApplicationPayloadGuard(pin: AccountApplicationPayload): {
  assertCurrent(): void; assertResource(filename: string): void; authorizeVerifiedRuntime(extensionPath: string): void;
} {
  const signatures = new Map<string, string>();
  const directorySignatures = new Map<string, string>();
  const applicationFiles = Object.keys(pin.files).filter(relative => !/(^|\/)node_modules\//.test(relative));
  const logicalRoots = [...pin.roots].sort((a, b) => b.logical.length - a.logical.length);
  const sourceRoots = [...pin.roots].sort((a, b) => b.source.length - a.source.length);
  const resolvedPaths = new Map<string, string>();
  const runtimeModules = new Map<string, { root: string; identity: string; sha256: string }>();
  const resolve = (relative: string) => {
    const cached = resolvedPaths.get(relative);
    if (cached !== undefined) return cached;
    const root = logicalRoots
      .find(root => relative === root.logical || relative.startsWith(root.logical + "/"));
    const filename = root ? relative === root.logical ? root.source : path.join(root.source, relative.slice(root.logical.length + 1))
      : path.join(pin.sourceRoot, relative);
    resolvedPaths.set(relative, filename);
    return filename;
  };
  const directories = Object.entries(pin.directories);
  const verify = (relative: string, force = false) => {
    const filename = resolve(relative), stat = fs.statSync(filename, { bigint: true });
    const signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    if (!force && signatures.get(relative) === signature) return;
    if (!stat.isFile() || hash(fs.readFileSync(filename)) !== pin.files[relative])
      throw new Error("ACCOUNT_APPLICATION_UPGRADE_REQUIRED: Reviewed application payload changed. Drain and review a switch; no work was replayed.");
    signatures.set(relative, signature);
  };
  const logical = (filename: string) => {
    const real = fs.realpathSync(filename);
    const root = sourceRoots
      .find(root => within(root.source, real));
    return root ? `${root.logical}/${path.relative(root.source, real).split(path.sep).join("/")}`
      : within(pin.sourceRoot, real) ? path.relative(pin.sourceRoot, real).split(path.sep).join("/") : undefined;
  };
  const extensions = (Module as unknown as { _extensions: Record<string, (module: NodeModule, filename: string) => void> })._extensions;
  for (const extension of [".js", ".json", ".node"]) {
    const previous = extensions[extension];
    if (!previous) continue;
    extensions[extension] = (module, filename) => {
      const relative = logical(filename);
      if (relative && Object.prototype.hasOwnProperty.call(pin.files, relative)) verify(relative, true);
      else {
        const real = fs.realpathSync(filename), runtime = runtimeModules.get(real);
        const root = runtime && fs.lstatSync(runtime.root, { bigint: true });
        if (!runtime || !root || !root.isDirectory() || root.isSymbolicLink()
          || fs.realpathSync(runtime.root) !== runtime.root || `${root.dev}:${root.ino}` !== runtime.identity
          || hash(fs.readFileSync(real)) !== runtime.sha256)
          throw new Error("Application module is outside the reviewed immutable payload.");
      }
      previous(module, filename);
    };
  }
  const assertCurrent = () => {
    for (const root of pin.roots) if (fs.realpathSync(path.join(pin.sourceRoot, root.logical)) !== root.source)
      throw new Error("Application payload source binding changed; no new bytes were loaded.");
    for (const relative of applicationFiles) verify(relative);
    for (const [relative, expected] of directories) {
      const directory = resolve(relative), stat = fs.statSync(directory, { bigint: true });
      const signature = `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`;
      if (directorySignatures.get(relative) === signature) continue;
      const entries = fs.readdirSync(directory).filter(name => name !== ".bin" && name !== ".cache").sort();
      if (JSON.stringify(entries) !== JSON.stringify(expected))
        throw new Error("ACCOUNT_APPLICATION_UPGRADE_REQUIRED: Application directory contents changed; review a drained payload switch.");
      directorySignatures.set(relative, signature);
    }
  };
  assertCurrent();
  for (const filename of Object.keys(require.cache)) {
    if (!within(pin.sourceRoot, filename) && !sourceRoots.some(root => within(root.source, filename))) continue;
    const relative = logical(filename);
    if (relative && pin.files[relative]) verify(relative, true);
  }
  return { assertCurrent, authorizeVerifiedRuntime(extensionPath) {
    assertCurrent();
    const root = fs.lstatSync(extensionPath, { bigint: true });
    if (!root.isDirectory() || root.isSymbolicLink() || fs.realpathSync(extensionPath) !== extensionPath
      || root.uid !== BigInt(process.getuid!()) || root.mode & 0o077n)
      throw new Error("Runtime module admission requires a canonical private owner-controlled artifact.");
    const payload = verifyNextPayload(extensionPath);
    const manifest: { files: Record<string, string> } = JSON.parse(fs.readFileSync(path.join(payload.root, "manifest.json"), "utf8"));
    const files = { ...manifest.files, "../package.json": hash(fs.readFileSync(path.join(extensionPath, "package.json"))) };
    for (const [relative, sha256] of Object.entries(files)) {
      const filename = path.resolve(payload.root, relative);
      const entry = { root: extensionPath, identity: `${root.dev}:${root.ino}`, sha256 };
      const previous = runtimeModules.get(filename);
      if (previous && JSON.stringify(previous) !== JSON.stringify(entry))
        throw new Error("An admitted runtime artifact changed; no module permission was replaced.");
    }
    for (const [relative, sha256] of Object.entries(files))
      runtimeModules.set(path.resolve(payload.root, relative), { root: extensionPath, identity: `${root.dev}:${root.ino}`, sha256 });
  }, assertResource(filename) {
    const relative = logical(filename);
    if (!relative) return;
    if (!Object.prototype.hasOwnProperty.call(pin.files, relative))
      throw new Error("Browser resource is outside the reviewed application payload.");
    verify(relative);
  } };
}
