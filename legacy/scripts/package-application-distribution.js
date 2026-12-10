#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { split, audit } = require("./application-distribution");

function packageDistribution(vsix, output) {
  vsix = path.resolve(vsix); output = path.resolve(output);
  if (fs.existsSync(output)) throw new Error("Distribution output must not already exist.");
  fs.mkdirSync(output, { recursive: true });
  const source = path.join(output, "source");
  function run(command, args, cwd = output) {
    const result = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    if (result.error || result.status !== 0) throw new Error(result.stderr || result.error?.message);
    return result.stdout;
  }
  // Inspect archive names and link attributes before extraction; do not trust ZIP paths.
  const inspect = `
import pathlib, stat, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    for item in archive.infolist():
        name = pathlib.PurePosixPath(item.filename)
        if name.is_absolute() or ".." in name.parts or "\\\\" in item.filename or stat.S_ISLNK(item.external_attr >> 16):
            raise ValueError("Unsafe source VSIX entry")
    archive.extractall(sys.argv[2])
`;
  try {
    run(process.env.PYTHON || "python3", ["-B", "-c", inspect, vsix, source]);
    const metadata = fs.readFileSync(path.join(source, "extension.vsixmanifest"), "utf8");
    const packageJson = JSON.parse(fs.readFileSync(path.join(source, "extension/package.json"), "utf8"));
    if (!fs.existsSync(path.join(source, "[Content_Types].xml"))
      || !metadata.match(/<Identity\b[^>]*\/>/)?.[0].includes(`Version="${packageJson.version}"`)
      || packageJson.main !== "./dist/extension.js"
      || !fs.existsSync(path.join(source, "extension", packageJson.main)))
      throw new Error("Source VSIX identity or extension entry does not match its payload.");
    const result = split(path.join(source, "extension"), path.join(output, "distribution"));
    // Keep VSIX identity/metadata from the fully verified source; only its explicit
    // base extension payload changes. Never rewrite the enabled legacy artifact.
    fs.renameSync(path.join(source, "extension"), path.join(output, "legacy-source"));
    fs.renameSync(result.base, path.join(source, "extension"));
    const baseVsix = path.join(output, "personal-knowledge-base.vsix");
    run("zip", ["-qr", baseVsix, "."], source);
    const entries = run("unzip", ["-Z1", baseVsix]).trim().split(/\r?\n/);
    if (!entries.includes("extension/application-distribution.json")) throw new Error("Base VSIX marker missing.");
    const report = audit(path.join(source, "extension"));
    fs.rmSync(path.join(output, "legacy-source"), { recursive: true });
    fs.renameSync(path.join(source, "extension"), path.join(output, "base"));
    fs.rmSync(source, { recursive: true });
    for (const id of ["research", "retrieval"])
      fs.renameSync(path.join(output, "distribution", id), path.join(output, id));
    fs.rmdirSync(path.join(output, "distribution"));
    return { baseVsix, base: path.join(output, "base"), applications: ["research", "retrieval"], audit: report };
  } catch (error) {
    fs.rmSync(output, { recursive: true, force: true });
    throw error;
  }
}
if (require.main === module) {
  const [vsix, output, extra] = process.argv.slice(2);
  if (!vsix || !output || extra) throw new Error("Usage: package-application-distribution.js <verified-full.vsix> <new-output-directory>");
  console.log(JSON.stringify(packageDistribution(vsix, output)));
}
module.exports = { packageDistribution };
