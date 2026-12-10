const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const esbuild = require("esbuild");
const { buildChatRuntimePlugin } = require("../scripts/build-chat-runtime-plugin");

const filename = path.resolve(__dirname, "../src/chat/.process-artifact-tests.cjs");
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(esbuild.buildSync({
  stdin: { contents: 'export {verifyChatRuntimePlugin} from "./chat-runtime-plugin-loader";',
    resolveDir: path.dirname(filename), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external", logLevel: "silent",
}).outputFiles[0].text, filename);
const { verifyChatRuntimePlugin } = loaded.exports;

async function fixture(t) {
  const directory = fs.mkdtempSync(path.resolve(__dirname, ".process-artifact-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  await buildChatRuntimePlugin(directory);
  return directory;
}

test("standalone Chat process worker is reviewed and remains pinned after generation verification", async t => {
  const directory = await fixture(t), worker = path.join(directory, "chat-process-runtime.js");
  const verified = verifyChatRuntimePlugin(directory);
  assert(verified.bytes.has("chat-process-runtime.js"));
  fs.appendFileSync(worker, "\nthrow new Error('unreviewed worker replacement');\n");
  assert.throws(() => verified.assertCurrent(), /generation changed/);
  assert.throws(() => verifyChatRuntimePlugin(directory), /digest mismatch/);
});

test("worker inventory cannot be smuggled into legacy generations, while genuine legacy inventory stays compatible", async t => {
  const directory = await fixture(t), manifestFile = path.join(directory, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile));
  delete manifest.files["chat-process-runtime.js"];
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  assert.throws(() => verifyChatRuntimePlugin(directory), /inventory/);
  fs.unlinkSync(path.join(directory, "chat-process-runtime.js"));
  assert.equal(verifyChatRuntimePlugin(directory).bytes.has("chat-process-runtime.js"), false);
});
