"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

const dist = process.env.PKM_TEST_DIST || path.resolve(__dirname, "../dist");
const session = require(path.join(dist, "runtime/managed-writer-session"));
const { activateManagedProfileWriter } = require(path.join(dist, "runtime/managed-profile-activation"));
const { HostWriterAdmission } = require(path.join(dist, "runtime/host-writer-admission"));
const { prepareManagedMcpGeneration } = require(path.join(dist, "mcp/mcp-generation-preparation"));
const { readManagedMcpManifest } = require(path.join(dist, "mcp/mcp-lifecycle"));
const { withLegacyLinuxRootWriterAsync, withExclusiveLinuxRootWriterAsync } =
  require(path.join(dist, "runtime/linux-root-writer-fence"));

test("portable preparation rechecks genuine drained managed profiles inside its exclusive Root writer scope", {
  skip: process.platform !== "linux", timeout: 20_000,
}, async t => {
  const base = fs.mkdtempSync(path.join(__dirname, ".portable-managed-preparation-"));
  const root = path.join(base, "knowledge"), extension = path.join(base, "extension");
  const storage = path.join(base, "storage"), directory = path.join(base, "managed");
  fs.mkdirSync(root, { mode: 0o700 });
  fs.mkdirSync(storage, { mode: 0o700 });
  const repository = path.resolve(__dirname, "..");
  for (const relative of ["dist", "resources", "modules/pkm-memory-engine/src"])
    fs.cpSync(path.join(repository, relative), path.join(extension, relative), { recursive: true });
  fs.copyFileSync(path.join(repository, "package.json"), path.join(extension, "package.json"));
  const previous = process.env.PKM_MANAGED_WRITER_SESSION, id = randomUUID(), profiles = [];
  t.after(() => {
    for (const profile of profiles) profile.dispose();
    if (previous === undefined) delete process.env.PKM_MANAGED_WRITER_SESSION;
    else process.env.PKM_MANAGED_WRITER_SESSION = previous;
    fs.rmSync(base, { recursive: true, force: true });
  });
  session.provisionManagedWriterSession(root, id);
  process.env.PKM_MANAGED_WRITER_SESSION = id;
  for (const name of ["first-profile", "second-profile"]) {
    const admission = new HostWriterAdmission(root, () => root);
    const profileId = createHash("sha256").update(name).digest("hex");
    const profileStorage = path.join(base, name);
    fs.mkdirSync(profileStorage, { mode: 0o700 });
    const profile = activateManagedProfileWriter(root, id, () => admission.drain(), 30_000,
      () => true, profileId, undefined, undefined, admission);
    profiles.push(profile);
    assert.equal(await profile.confirmLocalDrain(profileStorage, async () => true), "drained");
  }
  const expected = session.discoverManagedProfiles(root, id);
  assert.equal(expected.length, 2);
  assert(expected.every(profile => profile.state === "drained"));
  let checks = 0;
  const result = await prepareManagedMcpGeneration({
    extensionPath: extension, knowledgeRoot: root, directory, storageDirectory: storage,
    python: require("./dev-paths").testPython,
    features: { enabledFeatureDomains: ["knowledge", "automation", "skillRouter"],
      enabledApplications: [], installedApplications: [] },
    assertCurrent() {
      checks++;
      assert.equal(session.enrollExistingManagedWriterSession(root), id);
      assert.deepEqual(session.discoverManagedProfiles(root, id), expected);
    },
  });
  assert(checks > 5, "The original session/drain guard must run throughout exclusive staging and publication.");
  assert.equal(readManagedMcpManifest(directory).generation, result.manifest.generation);
  assert.deepEqual(session.discoverManagedProfiles(root, id), expected);
  assert.equal(fs.existsSync(path.join(directory, "instances")), false);
  await withLegacyLinuxRootWriterAsync(root, () => assert.rejects(
    withExclusiveLinuxRootWriterAsync(root, async () => {}), /cannot be upgraded/));
  await withExclusiveLinuxRootWriterAsync(root, async outer => {
    await withExclusiveLinuxRootWriterAsync(root, async inner => {
      assert.equal(inner, outer, "Exclusive nesting must reuse the genuine held fence.");
      assert.equal(session.enrollExistingManagedWriterSession(root), id);
    });
    outer.assertHeld();
  });
});
