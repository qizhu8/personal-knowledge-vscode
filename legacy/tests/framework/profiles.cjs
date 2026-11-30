"use strict";

const { commandFor } = require("./catalog.cjs");

const PROFILE_NAMES = ["audit", "quick", "ci", "regression", "browser", "native", "qualification", "runtime", "sync", "release"];
const QUICK = [
  "tests/test-version-order.js", "tests/test-text-format.js",
  "tests/runtime/test-diagnostic-log.js", "tests/runtime/test-retained-jsonl-log.js",
  "tests/runtime/test-json-file-cache.js", "tests/runtime/test-diagnostic-log.py",
  "tests/markdown.test.mjs",
];

function selectTests(catalog, options) {
  if (options.profile && (options.files?.length || options.suites?.length || options.domain || options.layer))
    throw new Error("Choose a profile or explicit file/suite/domain/layer selectors, not both.");
  const tests = catalog.entries.filter(entry => entry.role === "test");
  let entries;
  const profile = options.profile || ((!options.files?.length && !options.suites?.length && !options.domain && !options.layer) ? "ci" : null);
  if (profile && !PROFILE_NAMES.includes(profile)) throw new Error(`Unknown profile: ${profile}. Known: ${PROFILE_NAMES.join(", ")}`);
  if (profile === "audit") entries = [];
  else if (profile === "quick") entries = tests.filter(entry => entry.layer === "framework" || QUICK.includes(entry.id));
  else if (profile === "ci" || profile === "regression")
    entries = tests.filter(entry => ["framework", "component", "integration"].includes(entry.layer));
  else if (profile === "browser") entries = tests.filter(entry => entry.layer === "browser");
  else if (profile === "qualification") entries = tests.filter(entry => entry.layer === "qualification");
  else if (profile === "native") entries = [...tests.filter(entry => entry.layer === "native"),
    ...catalog.aliases.filter(entry => entry.layer === "native" && entry.role === "suite" && entry.id !== "test:release")];
  else if (profile === "runtime") entries = tests.filter(entry =>
    entry.domain === "runtime" && ["component", "integration"].includes(entry.layer));
  else if (profile === "sync") {
    const suite = catalog.aliases.find(entry => entry.id === "test:github-sync-coordinator");
    if (!suite) throw new Error("Sync profile requires the existing coordinator suite.");
    entries = [suite, ...tests.filter(entry => ["tests/test-pkm-service.js", "tests/test-pkm-service-integration.js"].includes(entry.id))];
  } else if (profile === "release") {
    const suite = catalog.aliases.find(entry => entry.id === "test:release");
    if (!suite) throw new Error("Release profile requires the existing release gate; it is not a replacement for it.");
    entries = [suite];
  } else {
    entries = [];
    for (const file of options.files || []) {
      const entry = catalog.entries.find(candidate => candidate.id === file);
      if (!entry || entry.role !== "test") throw new Error(`Select a catalogued test, not a fixture or controller: ${file}`);
      entries.push(entry);
    }
    for (const name of options.suites || []) {
      if (name === "framework") entries.push(...tests.filter(entry => entry.layer === "framework"));
      else if (name === "core-unit") entries.push(...tests.filter(entry => QUICK.includes(entry.id) && !entry.file.startsWith("tests/runtime/")));
      else if (name === "runtime-node" || name === "runtime-python") entries.push(...tests.filter(entry =>
        entry.file.startsWith("tests/runtime/") && entry.language === (name === "runtime-node" ? "node" : "python")));
      else {
        const entry = catalog.aliases.find(candidate => candidate.id === name);
        if (!entry || entry.role !== "suite") throw new Error(`Unknown test suite or preparation-only command: ${name}`);
        entries.push(entry);
      }
    }
    if (options.domain || options.layer) {
      if (options.files?.length || options.suites?.length) throw new Error("Do not combine domain/layer selection with explicit files/suites.");
      entries = tests.filter(entry => (!options.domain || entry.domain === options.domain) && (!options.layer || entry.layer === options.layer));
    }
  }
  entries = [...new Map(entries.map(entry => [entry.id, entry])).values()].sort((a, b) => a.id.localeCompare(b.id));
  if (profile !== "audit" && !entries.length) throw new Error("Selection matched no tests.");
  if (options.testName && (entries.length !== 1 || entries[0].role !== "test"))
    throw new Error("--test-name requires exactly one test file.");
  return {
    profile: profile || "selected", fingerprint: catalog.fingerprint, audit: profile === "audit",
    entries: entries.map(entry => ({
      ...entry, name: entry.id, group: entry.layer, command: entry.command || commandFor(entry, options.testName),
      testName: options.testName,
      resources: entry.capabilities.includes("browser") ? ["browser-runtime"]
        : entry.domain === "retrieval" ? ["retrieval-runtime"] : entry.layer === "native" ? ["native-runtime"] : [],
    })),
  };
}

module.exports = { PROFILE_NAMES, selectTests };
