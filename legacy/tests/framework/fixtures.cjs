"use strict";

const path = require("node:path");
const { spawnSync } = require("node:child_process");

const QUALIFICATION_INPUTS = new Set([
  "PKM_TEST_LEGACY_422_FIXTURE", "PKM_TEST_LEGACY_VSIX", "PKM_REAL_LEGACY_ROOT_SOURCE",
  "PKM_REAL_SDK_MODULES", "PKM_ENV_FROZEN_RUNTIME", "PKM_TEST_CONDA_CACHE",
  "PKM_TEST_CONDA_EXECUTABLE", "PKM_TEST_EXISTING_CONDA_PREFIX",
  "PKM_LEGACY_422_PATH", "PKM_LEGACY_GENERATED_FIXTURE", "PKM_TEST_LEGACY_CHAT_EXTENSION",
  "PKM_LEGACY_DIST",
]);
const NEXT_BUILDS = new Set([
  "PKM_ENV_NEXT_BUILD", "PKM_TEST_NEXT_DIST", "PKM_TEST_NEXT_SERVER_DIST", "PKM_TRIAL_SERVER_DIST",
]);

function fixtureRequirements(evidence) {
  const environments = evidence.environments || [];
  return {
    qualificationInputs: environments.filter(name => QUALIFICATION_INPUTS.has(name)),
    nextBuild: environments.some(name => NEXT_BUILDS.has(name)),
    runtimePackage: environments.includes("PKM_TRIAL_PACKAGE_ROOT"),
  };
}

function sourceEnvironment(root) {
  const dist = path.join(root, "dist"), next = path.resolve(root, "..", "dist");
  return Object.fromEntries([
    ...["PKM_ENV_AUTHORITY_BUILD", "PKM_TEST_DIST", "PKM_TEST_EXTENSION_DIST", "PKM_TRIAL_EXTENSION_DIST",
      "PKM_TEST_COMPILED_DIR"].map(name => [name, dist]),
    ...[...NEXT_BUILDS].map(name => [name, next]),
    ["PKM_TEST_CODE_ROOT", root], ["PKM_TRIAL_PACKAGE_ROOT", root],
    ["PKM_NODE_EXECUTABLE", process.execPath],
    ["PKM_TEST_RESOURCES", path.join(root, "resources")],
    ["PKM_TEST_COMPILED", path.join(dist, "retrieval", "retrieval-worker.js")],
  ]);
}

function preparationCommand(entries) {
  const runtime = entries.some(entry => entry.fixtures?.runtimePackage);
  const next = runtime || entries.some(entry => entry.fixtures?.nextBuild);
  return next ? [process.execPath, __filename, "--prepare", ...(runtime ? ["--runtime"] : [])] : ["npm", "run", "build"];
}

if (require.main === module) {
  const root = path.resolve(__dirname, "../..");
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Source fixture preparation failed: ${command} (${result.signal || result.status})`);
  };
  if (!process.argv.includes("--prepare")) throw new Error("Use --prepare to build source fixtures.");
  run("npm", ["run", "build"]);
  run(process.execPath, [require.resolve("typescript/bin/tsc"), "-p", "../tsconfig.json"]);
  if (process.argv.includes("--runtime")) {
    require("../../../scripts/stage-runtime.cjs").stage(path.join(root, "next-runtime"), { production: true });
  }
}

module.exports = { fixtureRequirements, sourceEnvironment, preparationCommand };
