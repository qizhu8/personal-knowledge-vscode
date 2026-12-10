#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

function pack(directory) {
  const root = fs.realpathSync(directory);
  const manifestPath = path.join(root, "pkm-plugin.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const files = {};
  let total = 0;
  function walk(relative) {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || !relative && entry.name === "pkm-plugin.json") continue;
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (name.length > 240 || !name.split("/").every(part => /^[a-zA-Z0-9_@.-]+$/.test(part)
        && !part.endsWith(".") && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part)))
        throw new Error(`Unsupported package path: ${name}`);
      if (entry.isSymbolicLink()) throw new Error(`Symbolic links are not allowed: ${name}`);
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) {
        const stat = fs.lstatSync(path.join(root, name));
        if (stat.size > 8 * 1024 * 1024 || stat.nlink !== 1) throw new Error(`Unsupported package file: ${name}`);
        const bytes = fs.readFileSync(path.join(root, name));
        total += bytes.length;
        if (total > 32 * 1024 * 1024 || Object.keys(files).length >= 256) throw new Error("Plugin package exceeds its file/size limits.");
        if (Object.keys(files).some(key => key.toLowerCase() === name.toLowerCase())) throw new Error(`Case-colliding package file: ${name}`);
        files[name] = crypto.createHash("sha256").update(bytes).digest("hex");
      } else throw new Error(`Unsupported package entry: ${name}`);
    }
  }
  walk("");
  if (!Object.hasOwn(files, manifest.entry)) throw new Error("The declared entry must be inside the package, not in node_modules.");
  manifest.files = files;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}
function main(args) {
  if (args.length === 2 && args[0] === "init") {
    const root = init(args[1]);
    console.log(`Created ${root}. Edit the plugin, then run: pkm-plugin pack "${root}"`);
  } else if (args.length === 2 && args[0] === "pack") {
    const manifest = pack(path.resolve(args[1]));
    console.log(`Packed ${manifest.id}@${manifest.version}. Install this directory from PKM Applications.`);
  } else throw new Error("Usage: pkm-plugin init NEW_DIRECTORY | pkm-plugin pack DIRECTORY");
}
function init(directory) {
  const root = path.resolve(directory);
  fs.mkdirSync(root, { recursive: false });
  for (const file of ["pkm-plugin.json", "plugin.cjs"]) fs.copyFileSync(path.join(__dirname, "../template", file), path.join(root, file));
  pack(root);
  return root;
}
module.exports = { pack, init };
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}
