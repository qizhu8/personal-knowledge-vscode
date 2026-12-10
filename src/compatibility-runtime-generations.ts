import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { assertOriginalMcpBrokerDirectory, pinOriginalMcpBrokerFile } from "./original-mcp-relay.js";
import type { createNativePublicFacade } from "./native-public-mcp.js";

export type RuntimeGenerationIdentity = { generation: string; runtimeBuild: string };
export type RuntimePayloadDescriptor = RuntimeGenerationIdentity & {
  extensionPath: string; version: string; catalogVersion: 1; storageVersion: "original/v1";
  packageSha256?: string; payloadBuild?: string; payloadVersion?: string;
};
type Pin = { path: string; sha256: string };
const approved = new WeakSet<object>();
const hosts = new WeakSet<object>();
const same = (left: RuntimeGenerationIdentity, right: RuntimeGenerationIdentity) =>
  left.generation === right.generation && left.runtimeBuild === right.runtimeBuild;

/** Created only by the admitted host, from its pinned verifier and explicit payload inventory. */
export function createCompatibilityRuntimePayloadHost(verifier: Pin, inventory: readonly RuntimePayloadDescriptor[],
  options: { artifactDirectory?: string; authorizeVerifiedPayload?(extensionPath: string): void } = {}) {
  if (inventory.length > 32) throw new Error("Runtime payload inventory is full.");
  const descriptors = structuredClone([...inventory]);
  const verified = new Map<string, RuntimePayloadDescriptor>();
  const key = (identity: RuntimeGenerationIdentity) => `${identity.generation}:${identity.runtimeBuild}`;
  const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
  const assertVerifier = () => {
    if (pinOriginalMcpBrokerFile(verifier.path).sha256 !== verifier.sha256)
      throw new Error("Host runtime payload verifier changed.");
  };
  assertVerifier();
  const { verifyNextPayload } = createRequire(import.meta.url)(verifier.path);
  function verify(descriptor: RuntimePayloadDescriptor, retained = false) {
    assertVerifier();
    if (!/^[a-f0-9-]{36}$/.test(descriptor.generation) || !/^[a-f0-9]{64}$/.test(descriptor.runtimeBuild)
      || descriptor.catalogVersion !== 1 || descriptor.storageVersion !== "original/v1")
      throw new Error("Runtime payload catalog or storage version is incompatible.");
    if (retained) {
      const directory = options.artifactDirectory;
      if (!directory || realpathSync(directory) !== directory || dirname(descriptor.extensionPath) !== directory
        || !descriptor.packageSha256 || !descriptor.payloadBuild
        || join(directory, hash(JSON.stringify([descriptor.packageSha256, descriptor.payloadBuild]))) !== descriptor.extensionPath)
        throw new Error("Runtime registration requires the host's retained content-addressed artifact.");
      assertOriginalMcpBrokerDirectory(directory);
      const stat = lstatSync(descriptor.extensionPath);
      if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(descriptor.extensionPath) !== descriptor.extensionPath
        || stat.uid !== process.getuid?.() || stat.mode & 0o077)
        throw new Error("Runtime artifact is not private and owner-controlled.");
    }
    const packageSha256 = pinOriginalMcpBrokerFile(join(descriptor.extensionPath, "package.json")).sha256;
    const payload = verifyNextPayload(descriptor.extensionPath);
    if (payload.buildId !== (descriptor.payloadBuild ?? descriptor.runtimeBuild)
      || payload.version !== (descriptor.payloadVersion ?? descriptor.version)
      || descriptor.packageSha256 && descriptor.packageSha256 !== packageSha256)
      throw new Error("Host runtime payload identity changed.");
    return { payload, descriptor: { ...descriptor, packageSha256,
      payloadBuild: payload.buildId as string, payloadVersion: payload.version as string } };
  }
  const host = {
    get candidates() {
      return descriptors.filter(candidate => candidate.catalogVersion === 1 && candidate.storageVersion === "original/v1")
        .map(({ extensionPath: _, packageSha256: _package, payloadBuild: _build, payloadVersion: _version, ...identity }) => Object.freeze(identity));
    },
    describe(identity: RuntimeGenerationIdentity) {
      const descriptor = verified.get(key(identity));
      return descriptor ? structuredClone(descriptor) : undefined;
    },
    register(descriptor: RuntimePayloadDescriptor) {
      if (descriptors.length >= 32 && !descriptors.some(candidate => same(candidate, descriptor)))
        throw new Error("Runtime payload inventory is full.");
      const checked = verify(structuredClone(descriptor), true).descriptor;
      const previous = descriptors.find(candidate => candidate.generation === checked.generation);
      if (previous && !same(previous, checked)) throw new Error("Runtime generation is already bound to another build.");
      if (previous && !isDeepStrictEqual(verify(previous).descriptor, checked))
        throw new Error("Runtime generation artifact pins changed.");
      if (!previous) descriptors.push(checked);
      verified.set(key(checked), checked);
      return structuredClone(checked);
    },
    async prepare(identity: RuntimeGenerationIdentity) {
      const descriptor = descriptors.find(candidate => same(candidate, identity));
      if (!descriptor || descriptor.catalogVersion !== 1 || descriptor.storageVersion !== "original/v1")
        throw new Error("Runtime generation is not in the host payload inventory or is incompatible.");
      const assertVerified = () => {
        const checked = verify(descriptor);
        verified.set(key(descriptor), checked.descriptor);
        return checked.payload;
      };
      const payload = assertVerified();
      options.authorizeVerifiedPayload?.(descriptor.extensionPath);
      const filename = join(payload.root, "server/dist/native-public-mcp.js");
      const pin = pinOriginalMcpBrokerFile(filename);
      const { createNativePublicFacade: createFacade } = await import(pathToFileURL(filename).href);
      assertVerified();
      if (pinOriginalMcpBrokerFile(filename).sha256 !== pin.sha256 || typeof createFacade !== "function")
        throw new Error("Host runtime executable changed.");
      const candidate = Object.freeze({ ...descriptor, createFacade: createFacade as typeof createNativePublicFacade,
        assertVerified() {
          assertVerified();
          if (pinOriginalMcpBrokerFile(filename).sha256 !== pin.sha256)
            throw new Error("Host runtime executable changed.");
        } });
      approved.add(candidate);
      return candidate;
    },
  };
  hosts.add(host);
  return host;
}
export type CompatibilityRuntimePayloadHost = ReturnType<typeof createCompatibilityRuntimePayloadHost>;
export function assertCompatibilityRuntimePayloadHost(host: CompatibilityRuntimePayloadHost) {
  if (!hosts.has(host)) throw new Error("A real host-owned verified payload factory is required.");
}
export function assertCompatibilityRuntimePayload(candidate: object) {
  if (!approved.has(candidate)) throw new Error("Runtime candidate was not prepared by the host payload verifier.");
}
