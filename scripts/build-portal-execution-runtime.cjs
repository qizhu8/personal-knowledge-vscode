"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { isBuiltin } = require("node:module");

function build(root, outfile) {
  const result = require("esbuild").buildSync({
    entryPoints: [path.join(root, "src", "portal-execution-runtime.ts")],
    bundle: true, platform: "node", format: "cjs", target: "node22",
    absWorkingDir: root, outfile, write: false, metafile: true, logLevel: "silent",
  });
  const external = Object.values(result.metafile.outputs).flatMap(output => output.imports)
    .filter(item => item.external && !isBuiltin(item.path));
  if (external.length || result.outputFiles.length !== 1)
    throw new Error("Portal execution runtime must be one self-contained Node bundle with only built-in externals.");
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  fs.writeFileSync(outfile, result.outputFiles[0].contents);
}

exports.build = build;
if (require.main === module) {
  const root = path.resolve(__dirname, "..");
  build(root, path.join(root, "dist", "portal-execution-runtime.cjs"));
}
