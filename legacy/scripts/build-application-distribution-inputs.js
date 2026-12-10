const path = require("node:path");
const esbuild = require("esbuild");

function buildApplicationDistributionInputs(output = path.join(__dirname, "../dist/distribution-inputs")) {
  for (const [source, name] of [
    ["chat/api-chat-tools.ts", "api-chat-tools.js"],
    ["runtime/pkm-service-entry.ts", "pkm-service-entry.js"],
  ]) esbuild.buildSync({
    entryPoints: [path.join(__dirname, "../src", source)], bundle: true,
    platform: "node", format: "cjs", define: { navigator: "undefined" },
    external: ["vscode", "./*", "../*"], outfile: path.join(output, name),
  });
}
module.exports = { buildApplicationDistributionInputs };
