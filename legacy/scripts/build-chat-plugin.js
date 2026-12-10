#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const esbuild = require("esbuild");
const { spawnSync } = require("node:child_process");

function buildChatPlugin(output = path.join(__dirname, "../dist/chat-plugin"), version = "1.0.0") {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(version)) throw new Error("Choose a valid Chat plugin version.");
  fs.mkdirSync(path.join(output, "ui"), { recursive: true, mode: 0o700 });
  fs.chmodSync(output, 0o700);
  fs.chmodSync(path.join(output, "ui"), 0o700);
  esbuild.buildSync({
    entryPoints: [path.join(__dirname, "../src/chat/chat-plugin-engine.ts")],
    bundle: true, platform: "node", format: "cjs", define: { navigator: "undefined" },
    outfile: path.join(output, "engine.cjs"),
  });
  const files = {};
  for (const name of ["api-chat.html", "api-chat.js", "api-chat.css", "api-chat-library.js"]) {
    fs.copyFileSync(path.join(__dirname, "../src/webview", name), path.join(output, "ui", name));
  }
  for (const name of ["engine.cjs", "ui/api-chat.html", "ui/api-chat.js", "ui/api-chat.css", "ui/api-chat-library.js"]) {
    fs.chmodSync(path.join(output, name), 0o600);
    files[name] = crypto.createHash("sha256").update(fs.readFileSync(path.join(output, name))).digest("hex");
  }
  fs.writeFileSync(path.join(output, "manifest.json"), JSON.stringify({
    schema: "pkm.chat.plugin/v1", abi: "pkm.chat.engine/v2", uiAbi: "pkm.chat.ui/v1", version, files,
  }, null, 2) + "\n");
  fs.chmodSync(path.join(output, "manifest.json"), 0o600);
  const runtime = spawnSync(process.execPath, [path.join(__dirname, "build-chat-runtime-plugin.js"),
    "--out", path.join(path.dirname(output), "chat-runtime-plugin")], { encoding: "utf8" });
  if (runtime.status !== 0) throw new Error(`Full Chat runtime plugin build failed: ${runtime.stderr || runtime.error}`);
  return output;
}
module.exports = { buildChatPlugin };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length && (args[0] !== "--out" || !args[1]) || args.length > 4
    || args.length > 2 && (args[2] !== "--version" || !args[3])) throw new Error("Usage: build-chat-plugin.js [--out DIRECTORY [--version VERSION]]");
  console.log(buildChatPlugin(args[1] ? path.resolve(args[1]) : undefined, args[3]));
}
