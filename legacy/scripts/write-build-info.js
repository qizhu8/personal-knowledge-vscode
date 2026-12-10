const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

function writeBuildInfo(root = path.resolve(__dirname, "..")) {
  const files = {};
  function fingerprint(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      if (["__pycache__", ".pytest_cache", "screenshots", ".chat_cids.json", "build-info.json"].includes(entry.name) || entry.name.startsWith("_demo") || /\.(map|exe)$/.test(entry.name)) continue;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) fingerprint(filename);
      else if (entry.isFile()) files[path.relative(root, filename).split(path.sep).join("/")] = createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
    }
  }
  fingerprint(path.join(root, "dist"));
  fingerprint(path.join(root, "resources"));
  fingerprint(path.join(root, "modules", "pkm-memory-engine", "src"));
  files["package.json"] = createHash("sha256").update(fs.readFileSync(path.join(root, "package.json"))).digest("hex");
  const buildId = createHash("sha256").update(JSON.stringify(files)).digest("hex");
  const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
  fs.writeFileSync(path.join(root, "dist", "build-info.json"), JSON.stringify({
    schema: "pkm.extension-build/v1", version, buildId, builtAt: new Date().toISOString(), files,
  }, null, 2));
  return buildId;
}

module.exports = { writeBuildInfo };
