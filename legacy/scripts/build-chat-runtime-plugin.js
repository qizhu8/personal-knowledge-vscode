#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const esbuild = require("esbuild");
const { isBuiltin } = require("node:module");

// Exact shared custody/transaction seams; never externalize Host Chat business modules.
const ownerModules = {
  "knowledge/filestore": "knowledge-store",
  "knowledge/storage": "knowledge-storage",
  "runtime/cross-process-lock": "transactions",
  "runtime/extension-host-runtime": "build-identity",
  "runtime/application-policy": "application-policy",
  "runtime/native-harness-actions": "harness-authority",
  "runtime/pkm-baseline": "baseline-events",
  "chatroom/portal-runtime": "portal-authority",
};
const unsupported = new Set([
  "ui/browser-vscode", "chat/persona-profile-ui", "mcp/mcp", "chat/api-chat-acceptance",
  "chat/visualization-window", "chat/detached-browser-chat-transcript",
]);
async function buildChatRuntimePlugin(output, version = "1.0.0") {
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(version)) throw new Error("Choose a valid Chat runtime plugin version.");
  const source = path.resolve(__dirname, "../src");
  fs.mkdirSync(path.join(output, "ui"), { recursive: true, mode: 0o700 });
  fs.chmodSync(output, 0o700);
  fs.chmodSync(path.join(output, "ui"), 0o700);
  const result = await esbuild.build({
    entryPoints: [path.join(source, "chat/chat-runtime-plugin-entry.ts")],
    bundle: true, platform: "node", format: "cjs", define: { navigator: "undefined" },
    outfile: path.join(output, "controller.cjs"), metafile: true,
    plugins: [{ name: "owner-capability-boundary", setup(build) {
      build.onResolve({ filter: /^\./ }, args => {
        const filename = path.resolve(args.resolveDir, args.path).replace(/\.(?:ts|js)$/, "");
        const logical = path.relative(source, filename).split(path.sep).join("/");
        if (ownerModules[logical]) return { path: `pkm-owner:${ownerModules[logical]}`, external: true };
        if (unsupported.has(logical)) return { path: `pkm-unsupported:${logical}`, external: true };
      });
      build.onResolve({ filter: /^vscode$/ }, () => ({ path: "pkm-unsupported:vscode", external: true }));
    } }],
  });
  const worker = await esbuild.build({
    entryPoints: [path.join(source, "chat/chat-process-runtime.ts")],
    bundle: true, platform: "node", format: "cjs",
    outfile: path.join(output, "chat-process-runtime.js"), metafile: true,
  });
  if (Object.values(worker.metafile.outputs).some(value =>
    value.imports.some(item => item.external && !isBuiltin(item.path))))
    throw new Error("Chat process worker must be self-contained with only built-in dependencies.");
  for (const [kind, inputs] of [["controller", result.metafile.inputs], ["process-worker", worker.metafile.inputs]])
  for (const input of Object.keys(inputs)) {
    const logical = path.relative(source, path.resolve(input)).replace(/\.ts$/, "").split(path.sep).join("/");
    // The isolated worker has no owner loader; only the stateless file-lock protocol is shared inline.
    const workerLock = kind === "process-worker" && logical === "runtime/cross-process-lock";
    if (ownerModules[logical] && !workerLock || unsupported.has(logical) || logical === "extension"
      || logical.startsWith("runtime/account-") || logical === "runtime/action-trust-authority")
      throw new Error(`Chat runtime artifact crossed its owner boundary: ${logical}`);
  }
  const files = {};
  for (const name of ["api-chat.html", "api-chat.js", "api-chat.css", "api-chat-library.js"])
    fs.copyFileSync(path.join(source, "webview", name), path.join(output, "ui", name));
  for (const name of ["controller.cjs", "chat-process-runtime.js", "ui/api-chat.html", "ui/api-chat.js", "ui/api-chat.css", "ui/api-chat-library.js"]) {
    fs.chmodSync(path.join(output, name), 0o600);
    files[name] = crypto.createHash("sha256").update(fs.readFileSync(path.join(output, name))).digest("hex");
  }
  const capabilities = [...new Set(Object.values(result.metafile.outputs).flatMap(value =>
    value.imports.filter(item => item.path.startsWith("pkm-owner:")).map(item => item.path.slice("pkm-owner:".length))))].sort();
  fs.writeFileSync(path.join(output, "manifest.json"), JSON.stringify({
    schema: "pkm.chat.runtime-plugin/v1", id: "pkm.first-party.chat-runtime",
    abi: "pkm.chat.controller/v1", uiAbi: "pkm.chat.ui/v1", version, capabilities, files,
  }, null, 2) + "\n", { mode: 0o600 });
  fs.chmodSync(path.join(output, "manifest.json"), 0o600);
  return output;
}
module.exports = { buildChatRuntimePlugin };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args[0] !== "--out" || !args[1] || args.length > 4
    || args.length > 2 && (args[2] !== "--version" || !args[3]))
    throw new Error("Usage: build-chat-runtime-plugin.js --out DIRECTORY [--version VERSION]");
  buildChatRuntimePlugin(path.resolve(args[1]), args[3]).then(output => console.log(output),
    error => { console.error(error); process.exitCode = 1; });
}
