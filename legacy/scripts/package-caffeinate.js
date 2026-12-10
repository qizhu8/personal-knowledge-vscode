const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const vsce = require.resolve("@vscode/vsce/vsce");
const result = spawnSync(process.execPath, [vsce, "package", "--no-dependencies",
  "--out", path.join(root, "dist", "pkm-caffeinate.vsix")], {
  cwd: path.resolve(root, "../clients/caffeinate-host"), stdio: "inherit", windowsHide: true,
});
if (result.error) throw result.error;
if (result.status !== 0) throw new Error(`Local Caffeinate packaging failed (${result.status}).`);
