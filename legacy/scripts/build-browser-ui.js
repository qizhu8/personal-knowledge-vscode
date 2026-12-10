const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const esbuild = require("esbuild");
const { buildChatPlugin } = require("./build-chat-plugin");

function buildBrowserUi(root = path.resolve(__dirname, "..")) {
  const output = path.join(root, "dist/webview");
  if (!fs.existsSync(path.join(output, "marked.umd.js")))
    throw new Error("Run the extension build once before incremental browser UI builds.");
  fs.cpSync(path.join(root, "src/webview"), output, { recursive: true });
  execFileSync(process.execPath, [path.join(root, "scripts/build-panel.js")], { cwd: root, stdio: "inherit" });
  esbuild.buildSync({
    entryPoints: [path.join(root, "src/webview/hljs-entry.js")],
    bundle: true, minify: true, format: "iife", outfile: path.join(output, "hljs.js"),
  });
  esbuild.buildSync({
    entryPoints: [path.join(root, "src/webview/chat-retrieval-flow-entry.js")],
    bundle: true, platform: "browser", format: "iife", minify: true,
    outfile: path.join(output, "chat-retrieval-flow.js"),
  });
  buildChatPlugin();
  require("./verify-ui-artifacts").validateUiArtifacts(root);
  require("./write-build-info").writeBuildInfo(root);
}

module.exports = { buildBrowserUi };
if (require.main === module) buildBrowserUi();
