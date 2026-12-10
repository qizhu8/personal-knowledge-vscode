#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const ts = require("typescript");

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const ids = ["research", "retrieval"];
const workerFiles = new Set(["retrieval-worker", "retrieval-runtime", "retrieval-model-download", "retrieval-model-environment"]);
function safe(relative) {
  if (typeof relative !== "string" || !relative || path.isAbsolute(relative) || relative.includes("\\")
    || relative.split("/").some(part => !part || part === "." || part === "..")) throw new Error("Unsafe application path.");
  return relative;
}
function inventory(root, prefix = "") {
  const files = {};
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) Object.assign(files, inventory(root, relative + "/"));
    else if (entry.isFile()) files[relative] = hash(fs.readFileSync(path.join(root, relative)));
    else throw new Error(`Application payload must contain regular files: ${relative}`);
  }
  return files;
}
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}
function json(file, value) { write(file, JSON.stringify(value, null, 2) + "\n"); }
function parse(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function partitionPython(source) {
  const result = spawnSync(process.env.PYTHON || "python3", ["-B", path.join(__dirname, "partition-optional-tools.py")], {
    input: JSON.stringify({ source }), encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(result.stderr || result.error?.message);
  return JSON.parse(result.stdout);
}
function splitFilestore(source, native = false) {
  const file = ts.createSourceFile("filestore.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const functions = file.statements.filter(ts.isFunctionDeclaration);
  const start = functions.findIndex(node => node.name.text === "papersRoot");
  if (start < 0 || !functions.some(node => node.name.text === "paperGraph")) throw new Error("Unrecognized Research filestore layout.");
  const optional = functions.slice(start + 1);
  const names = optional.map(node => node.name.text);
  // The factory shares the core's live bindings, never a cloned store or writer fence.
  const bindings = [];
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && !optional.includes(statement)) bindings.push(statement.name.text);
    if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) throw new Error("Unsupported filestore top-level binding.");
      bindings.push(declaration.name.text);
    }
  }
  let base = source;
  for (const node of [...optional].reverse()) {
    const name = node.name.text;
    const wrapper = `function ${name}(...args) { return __researchRuntime().${name}(...args); }`;
    base = base.slice(0, node.getStart(file)) + wrapper + base.slice(node.end);
  }
  base += `\nlet __research;\nfunction __researchRuntime() {
  ${native
    ? 'if (!require("fs").existsSync(require("path").join(__dirname, "../../applications/research/runtime.cjs"))) throw new Error("Research is not installed. Install its matching application package. No application was started.");'
    : 'require("../runtime/application-policy").assertApplicationEnabled("research");'}
  if (!__research) __research = require("../../applications/research/runtime.cjs")({
${bindings.map(name => `get ${name}() { return ${name}; }`).join(",\n")}
  });
  return __research;
}\n`;
  // Resolve only actual references to outer bindings. The TS checker distinguishes
  // shadowed parameters/locals and object property names from shared module state.
  const program = ts.createProgram(["filestore.js"], { allowJs: true, noResolve: true, noLib: true }, {
    ...ts.createCompilerHost({ allowJs: true }),
    getSourceFile: name => name === "filestore.js" ? file : undefined,
    fileExists: name => name === "filestore.js", readFile: name => name === "filestore.js" ? source : undefined,
  });
  const checker = program.getTypeChecker();
  const externalSymbols = new Set();
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && !optional.includes(statement)) externalSymbols.add(checker.getSymbolAtLocation(statement.name));
    if (ts.isVariableStatement(statement)) for (const declaration of statement.declarationList.declarations)
      externalSymbols.add(checker.getSymbolAtLocation(declaration.name));
  }
  externalSymbols.delete(undefined);
  const transformer = context => root => {
    function visit(node) {
      if (ts.isIdentifier(node) && externalSymbols.has(checker.getSymbolAtLocation(node)))
        return ts.factory.createPropertyAccessExpression(ts.factory.createIdentifier("host"), node.text);
      return ts.visitEachChild(node, visit, context);
    }
    return ts.visitNode(root, visit);
  };
  const printer = ts.createPrinter(), transformed = optional.map(node => {
    const result = ts.transform(node, [transformer]);
    try { return printer.printNode(ts.EmitHint.Unspecified, result.transformed[0], file); }
    finally { result.dispose(); }
  }).join("\n");
  return { base, optional: `"use strict";\nmodule.exports = host => {\n${transformed}\nreturn { ${names.join(",")} };\n};\n` };
}
function splitMcp(source) {
  const file = ts.createSourceFile("mcp.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let template;
  function visit(node) {
    if (ts.isTemplateExpression(node) && node.head.text.startsWith("#!/usr/bin/env python3")
      && node.head.text.includes("PKM MCP Server")) template = node;
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!template) throw new Error("Compiled unified MCP template not found.");
  const cooked = template.head.text + template.templateSpans.map(span => "pkm" + span.literal.text).join("");
  const partition = partitionPython(cooked);
  const raw = template.getText(file).slice(1, -1), lines = raw.split("\n");
  if (lines.length !== cooked.split("\n").length) throw new Error("MCP template line mapping changed.");
  const optional = { research: [], retrieval: [] };
  for (const [start, end, app] of [...partition.ranges].reverse()) {
    if (!ids.includes(app)) throw new Error("Unexpected generated MCP tools assignment.");
    optional[app].unshift(lines.slice(start, end).join("\n"));
    lines.splice(start, end - start, ...Array(end - start).fill(""));
  }
  const replacement = "`" + lines.join("\n") + "`";
  return { base: source.slice(0, template.getStart(file)) + replacement + source.slice(template.end),
    research: optional.research.join("\n\n") + "\n", retrieval: optional.retrieval.join("\n\n") + "\n" };
}
function optionalFile(name) {
  return /^(?:next-runtime\/server\/legacy\/)?resources\/(?:retrieval[^/]*\.(?:py|json|txt)|vendor\/adaptive_skill_retrieval-[^/]+\.whl)$/.test(name)
    || /^(?:next-runtime\/server\/legacy\/)?dist\/(?:retrieval\/)?([^/]+)\.js$/.test(name)
      && workerFiles.has(path.basename(name, ".js"))
    || /^next-runtime\/server\/compat\/legacy-retrieval-[^/]+\.py$/.test(name);
}
function splitNativeResearch(source) {
  const file = ts.createSourceFile("research.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const names = file.statements.filter(node => ts.isFunctionDeclaration(node)
    && node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)).map(node => node.name.text);
  if (!names.includes("projectPaper") || !names.includes("createPaperQueries"))
    throw new Error("Unrecognized native Research implementation.");
  const optional = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText.replaceAll('require("./knowledge-contracts.js")', 'require("../../dist/domain/knowledge-contracts.js")');
  const base = `import { createRequire } from "node:module";
import { existsSync } from "node:fs";
const require = createRequire(import.meta.url);
function implementation() {
  if (!existsSync(new URL("../../applications/research/native-domain.cjs", import.meta.url)))
    throw new Error("Research is not installed. Install its matching application package. No application was started.");
  return require("../../applications/research/native-domain.cjs");
}
${names.map(name => `export function ${name}(...args) { return implementation().${name}(...args); }`).join("\n")}
`;
  return { base, optional };
}
function fingerprints(root) {
  const payload = path.join(root, "next-runtime");
  if (fs.existsSync(path.join(payload, "manifest.json"))) {
    const runtime = path.join(payload, "server"), coreFile = path.join(runtime, "deployment-core.json");
    if (fs.existsSync(coreFile)) {
      const core = parse(coreFile);
      core.codeBytes = 0;
      for (const name of Object.keys(core.core)) {
        const bytes = fs.readFileSync(path.join(runtime, name));
        core.core[name] = hash(bytes); core.codeBytes += bytes.length;
      }
      json(coreFile, core);
    }
    const manifest = parse(path.join(payload, "manifest.json"));
    manifest.files = inventory(payload); delete manifest.files["manifest.json"];
    manifest.buildId = hash(JSON.stringify(manifest.files));
    json(path.join(payload, "manifest.json"), manifest);
  }
  if (fs.existsSync(path.join(root, "modules/pkm-memory-engine/src")))
    require("./write-build-info").writeBuildInfo(root);
}
function verifyBuild(root) {
  const host = parse(path.join(root, "package.json")), build = parse(path.join(root, "dist/build-info.json"));
  if (build.schema !== "pkm.extension-build/v1" || build.version !== host.version || !build.files
    || !/^[a-f0-9]{64}$/.test(build.buildId) || hash(JSON.stringify(build.files)) !== build.buildId)
    throw new Error("Verified source build information is required.");
  for (const [name, digest] of Object.entries(build.files)) {
    safe(name);
    if (hash(fs.readFileSync(path.join(root, name))) !== digest)
      throw new Error(`Package build fingerprint does not match: ${name}`);
  }
  const payload = path.join(root, "next-runtime"), receipt = path.join(payload, "manifest.json");
  if (fs.existsSync(receipt)) {
    const manifest = parse(receipt), files = inventory(payload); delete files["manifest.json"];
    if (manifest.buildId !== hash(JSON.stringify(manifest.files))
      || JSON.stringify(Object.entries(files).sort()) !== JSON.stringify(Object.entries(manifest.files).sort()))
      throw new Error("Embedded backend payload fingerprint does not match.");
  }
  return build;
}
function split(source, output) {
  source = path.resolve(source); output = path.resolve(output);
  if (fs.existsSync(output) || output === source || output.startsWith(source + path.sep))
    throw new Error("A new distribution output outside the source package is required.");
  const host = parse(path.join(source, "package.json"));
  const baseBuildId = verifyBuild(source).buildId;
  for (const name of ["api-chat-tools.js", "pkm-service-entry.js"])
    if (!fs.existsSync(path.join(source, "dist/distribution-inputs", name)))
      throw new Error("Source package predates physical application distribution inputs. Build and verify a new complete legacy package first.");
  fs.mkdirSync(output, { recursive: true });
  const base = path.join(output, "base");
  fs.cpSync(source, base, { recursive: true, dereference: false, filter: file => {
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error("Distribution source cannot contain symbolic links.");
    return true;
  } });
  for (const [input, target] of [
    ["api-chat-tools.js", "chat/api-chat-tools.js"], ["pkm-service-entry.js", "runtime/pkm-service-entry.js"],
  ]) {
    const file = path.join(base, "dist/distribution-inputs", input);
    if (!fs.existsSync(file)) throw new Error("Source package predates physical application distribution inputs. Build and verify a new complete legacy package first.");
    fs.copyFileSync(file, path.join(base, "dist", target));
  }
  fs.rmSync(path.join(base, "dist/distribution-inputs"), { recursive: true });
  const apps = Object.fromEntries(ids.map(id => [id, path.join(output, id, "payload")]));
  const put = (id, name, bytes) => write(path.join(apps[id], safe(name)), bytes);
  const all = inventory(base);
  for (const name of Object.keys(all)) {
    const file = path.join(base, name);
    if (optionalFile(name)) { put("retrieval", name, fs.readFileSync(file)); fs.unlinkSync(file); }
    else if (name === "next-runtime/server/dist/domain/research.js") {
      const result = splitNativeResearch(fs.readFileSync(file, "utf8"));
      write(file, result.base);
      put("research", "next-runtime/server/applications/research/native-domain.cjs", result.optional);
    }
    else if (/(?:^|\/)dist\/knowledge\/filestore\.js$/.test(name)) {
      const result = splitFilestore(fs.readFileSync(file, "utf8"), name.startsWith("next-runtime/"));
      write(file, result.base);
      put("research", name.replace(/dist\/knowledge\/filestore\.js$/, "applications/research/runtime.cjs"), result.optional);
    } else if (/(?:^|\/)dist\/mcp\/mcp\.js$/.test(name)) {
      const result = splitMcp(fs.readFileSync(file, "utf8")); write(file, result.base);
      for (const id of ids) put(id, name.replace(/dist\/mcp\/mcp\.js$/, `applications/${id}/tools.py`), result[id]);
    } else if (/(?:^|\/)compat\/legacy-knowledge-captured\.py$/.test(name)) {
      const result = partitionPython(fs.readFileSync(file, "utf8"));
      const load = `\nfor _app in ("research", "retrieval"):\n    _tools = Path(__file__).with_name("optional-" + _app + "-tools.py")\n    if _tools.is_file():\n        exec(compile(_tools.read_text(encoding="utf-8"), str(_tools), "exec"), globals())\n`;
      write(file, result.base + load);
      for (const id of ids) put(id, name.replace(/legacy-knowledge-captured\.py$/, `optional-${id}-tools.py`), result[id]);
    }
  }
  const packageRoots = ["next-runtime/server/", ""].filter(prefix => fs.existsSync(path.join(base, prefix, "package.json")));
  for (const prefix of packageRoots) {
    const version = parse(path.join(base, prefix, "package.json")).version;
    json(path.join(base, prefix, "application-distribution.json"), {
      schema: "pkm.application-distribution/v1", kind: "base", hostVersion: version, baseBuildId,
      systemApplications: ["skills", "notes", "scripts", "environments", "automation", "chat"],
      optionalApplications: ids, modelBackedSkillRouterRequires: "retrieval",
    });
    for (const id of ids) {
      const files = Object.fromEntries(Object.entries(inventory(apps[id])).filter(([name]) => name.startsWith(prefix))
        .map(([name, digest]) => [name.slice(prefix.length), digest]));
      if (!Object.keys(files).length) continue;
      put(id, prefix + `applications/${id}/manifest.json`, JSON.stringify({
        schema: "pkm.optional-application/v1", id, hostVersion: version, baseBuildId, files,
        requiredHostCapabilities: id === "research" ? ["knowledge.research"] : ["process.retrieval-worker", "model.download", "python.environment"],
        permissionsGranted: [], activation: "Existing per-profile application selection plus guarded reload; installation grants no authority.",
      }, null, 2) + "\n");
    }
  }
  for (const id of ids) {
    const files = inventory(apps[id]);
    json(path.join(output, id, "package.json"), {
      schema: "pkm.optional-application-package/v1", id, hostVersion: host.version, baseBuildId, files,
      replacesPlatformServices: false,
    });
  }
  fingerprints(base);
  audit(base);
  return { base, applications: ids.map(id => path.join(output, id)) };
}
function audit(root) {
  const files = inventory(root), forbidden = Object.keys(files).filter(optionalFile);
  if (forbidden.length) throw new Error("Base distribution contains optional model runtime: " + forbidden.join(", "));
  for (const name of Object.keys(files).filter(name => /\.(?:js|cjs|mjs)$/.test(name) && !/(?:^|\/)node_modules\//.test(name))) {
    const content = fs.readFileSync(path.join(root, name), "utf8");
    if (content.includes("function paperFromFile(f)") || content.includes("const all = allPaperFiles().map")
      || /\bdef (?:paper_graph|search_knowledge|retrieval_status)\(/.test(content)
      || /(?:class|var) RetrievalWorkerManager\b/.test(content))
      throw new Error(`Research implementation leaked into base: ${name}`);
  }
  return { files: Object.keys(files).length, optionalModelFiles: forbidden.length };
}
function install(base, appDirectory) {
  base = path.resolve(base); appDirectory = path.resolve(appDirectory);
  const marker = parse(path.join(base, "application-distribution.json"));
  const app = parse(path.join(appDirectory, "package.json"));
  if (marker.kind !== "base" || marker.schema !== "pkm.application-distribution/v1"
    || app.schema !== "pkm.optional-application-package/v1" || !ids.includes(app.id)
    || app.hostVersion !== marker.hostVersion || app.baseBuildId !== marker.baseBuildId
    || !app.files || !Object.keys(app.files).length) throw new Error("Optional application does not match this base build.");
  verifyBuild(base);
  const payload = path.join(appDirectory, "payload");
  const actual = inventory(payload);
  if (JSON.stringify(Object.entries(actual).sort()) !== JSON.stringify(Object.entries(app.files).sort()))
    throw new Error("Optional application payload integrity failed.");
  const created = [];
  for (const name of Object.keys(actual)) {
    safe(name);
    const allowed = optionalFile(name) && app.id === "retrieval"
      || new RegExp(`^(?:next-runtime/server/(?:legacy/)?)?applications/${app.id}/(?:runtime\\.cjs|native-domain\\.cjs|tools\\.py|manifest\\.json)$`).test(name)
      || new RegExp(`^next-runtime/server/compat/optional-${app.id}-tools\\.py$`).test(name);
    if (!allowed) throw new Error(`Optional application cannot replace platform files: ${name}`);
    const target = path.join(base, name);
    if (fs.existsSync(target)) throw new Error(`Application target already exists: ${name}. No files were replaced.`);
    let parent = path.dirname(target);
    while (!fs.existsSync(parent)) parent = path.dirname(parent);
    if (fs.realpathSync(parent) !== parent) throw new Error(`Linked application target: ${name}`);
  }
  const metadata = ["dist/build-info.json", "next-runtime/manifest.json", "next-runtime/server/deployment-core.json"]
    .filter(name => fs.existsSync(path.join(base, name))).map(name => [name, fs.readFileSync(path.join(base, name))]);
  try {
    // Admission markers are published last. A partial copy cannot enable an application.
    const names = Object.keys(actual).sort((a, b) => Number(a.endsWith("/manifest.json")) - Number(b.endsWith("/manifest.json")));
    for (const name of names) {
      const target = path.join(base, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(payload, name), target, fs.constants.COPYFILE_EXCL); created.push(target);
    }
    fingerprints(base);
  } catch (error) {
    for (const target of created.reverse()) fs.unlinkSync(target);
    for (const [name, bytes] of metadata) fs.writeFileSync(path.join(base, name), bytes);
    throw error;
  }
  return { installed: app.id, reloadRequired: true, permissionsGranted: false };
}

if (require.main === module) {
  const [command, first, second] = process.argv.slice(2);
  if (command === "split" && first && second) console.log(JSON.stringify(split(first, second)));
  else if (command === "audit" && first && !second) console.log(JSON.stringify(audit(path.resolve(first))));
  else if (command === "install" && first && second && process.argv[5] === "--offline")
    console.log(JSON.stringify(install(first, second)));
  else throw new Error("Usage: application-distribution.js split <extracted-extension> <new-output> | audit <base> | install <base> <application-package> --offline. Close all hosts using the base before installation.");
}
module.exports = { split, install, audit, splitFilestore, splitMcp, partitionPython, fingerprints };
