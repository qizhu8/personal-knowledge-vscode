const path = require("node:path");
const { buildSync } = require("esbuild");

function buildStableMcpEntry(extensionRoot = path.resolve(__dirname, "..")) {
  buildSync({
    entryPoints: [path.join(extensionRoot, "src/mcp/stable-mcp-entry.ts")],
    outfile: path.join(extensionRoot, "dist/stable-mcp-entry.cjs"),
    bundle: true, platform: "node", format: "cjs", target: "node22",
  });
}

module.exports = { buildStableMcpEntry };
if (require.main === module) buildStableMcpEntry();
