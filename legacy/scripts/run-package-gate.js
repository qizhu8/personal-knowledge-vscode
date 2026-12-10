#!/usr/bin/env node
/**
 * Release gate: build once, run independent test groups in parallel, then package and verify the VSIX.
 * Each group runs serial steps in one isolated workspace; only the requested VSIX is exported.
 */
const path = require("path");
const { createCatalog, pythonExecutable } = require("../tests/framework/catalog.cjs");
const { runSupervised } = require("../tests/framework/supervised.cjs");
const { fixtureRequirements } = require("../tests/framework/fixtures.cjs");

const root = path.join(__dirname, "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const node = process.execPath;
const python = pythonExecutable();

const groups = {
  "shared-browser": [[node, "--test", "--test-concurrency=1", "tests/test-host-presentation.js", "tests/test-browser-development.js", "tests/test-shared-browser.js",
    "tests/test-shared-browser-ui.js", "tests/test-chat-view-lifecycle.js", "tests/test-browser-development-host.js", "tests/test-portable-chat-browser.js", "tests/test-account-application-host.js", "tests/test-account-application-panel-browser.js",
    "tests/test-account-native-client.js", "tests/test-account-secret-store.js", "tests/test-account-system-applications.js", "tests/test-account-runtime-adapters.js",
    "tests/test-application-center.js", "tests/test-application-distribution.js", "tests/test-application-runtime.js", "tests/test-application-runtime-composition.js", "tests/test-feature-plugins.js"]],
  "note-todo": [[node, "--test", "tests/test-note-work-items.js", "tests/test-note-work-item-lifecycle.js",
    "tests/test-note-user-stories.js", "tests/test-note-todo-tools.js", "tests/test-note-todo-host.js", "tests/test-note-todo-browser.js",
    "tests/test-note-todo-browser-preview.js", "tests/test-todo-board.js", "tests/test-todo-board-browser.js", "tests/test-todo-management.js", "tests/test-note-tracking-e2e.js", "tests/test-work-item-progress.js", "tests/test-todo-api.js", "tests/test-browser-markdown-preview.js", "tests/test-browser-library.js"],
    [python, "-B", "tests/test-todo-api-mcp.py"], [python, "-B", "tests/test-capability-mcp.py"], [node, "--test", "tests/test-capability-registry.js", "tests/test-capability-native.js", "tests/test-capability-memory.js"]],
  "action-builtins": [[python, "-B", "tests/test-action-builtins.py"]],
  "action-component-languages": [[python, "-B", "tests/test-action-component-languages.py"]],
  "action-authoring": [[python, "-B", "tests/test-action-authoring.py"]],
  "action-monitoring": [[python, "-B", "tests/test-action-monitoring.py"]],
  "action-library": [[python, "-B", "tests/test-action-library.py",
    "LibraryTests.test_embedded_subfolders_and_nested_move_persist_and_show_errors",
    "LibraryTests.test_host_trust_buttons_request_native_review_without_automatic_execution",
    "LibraryTests.test_unverified_drag_highlights_flask_and_validation_reports_outcomes_without_browser_confirm",
    "LibraryTests.test_pending_actions_are_visible_in_tree_with_validation_guidance_and_exact_proposal"]],
  "action-browser": [[python, "-B", "tests/test-action-automatic-preparation.py"],
    [node, "tests/test-action-browser.js"], [node, "tests/test-action-library-entry.js"],
    [node, "tests/test-action-library-review-browser.js"], [node, "tests/test-action-library-run-browser.js"]],
  "portal-lifecycle": [[node, "--test", "--test-concurrency=2", "tests/test-peer-collaboration.js", "tests/test-portal-direct-command.js", "tests/test-portal-command-activity.js", "tests/test-portal-files.js", "tests/test-chat-portal.js", "tests/test-portal-attempts.js", "tests/test-portal-duplex.js", "tests/test-portal-endpoint-store.js"], [python, "-B", "tests/test-api-chat-control.py"]],
  "chat-accounting": [[node, "scripts/run-memory-engine-tests.js"]],
  "chat-retrieval": [[node, "--test", "tests/test-inference-effectiveness.js", "tests/test-chat-retrieval-integration.js", "tests/test-panel-search-local.js", "tests/test-chat-online-learning.js", "tests/test-knowledge-source-ranges.js", "tests/test-chat-work-goal.js",
    "tests/test-api-chat.js", "tests/test-copilot-sdk-responsiveness.js", "tests/test-chat-activity-browser.js"]],
  "stability": [[node, "--test", "tests/test-account-backend.js", "tests/test-account-backend-management.js", "tests/test-portable-api-chat.js", "tests/test-native-mcp-supervisor.js", "tests/test-mcp-lifecycle.js",
    "tests/test-portable-mcp-preparation.js", "tests/test-stable-mcp-launcher.js", "tests/test-account-public-mcp.js",
    "tests/test-chat-managed-mcp.js", "tests/test-integration-upgrade.js", "tests/test-pkm-service.js", "tests/test-sync-drain-barrier.js",
    "tests/test-mcp-warning-boundary.js", "tests/test-pkm-service-compatibility.js",
    "tests/test-background-processes.js", "tests/test-background-processes-windows.js"],
    [node, "tests/test-mcp-version-ui.js"], [python, "-B", "tests/test-mcp-lifecycle.py"],
    [python, "-B", "tests/test-mcp-attribution.py"]],
  "retrieval-setup": [[node, "--test", "tests/test-retrieval-model-setup.js", "tests/test-retrieval-materialization.js"], [python, "-B", "tests/test-retrieval-default-model.py"], [python, "-B", "tests/test-retrieval-learning.py"],
    [node, "tests/test-skill-router-ui.js"], [node, "tests/test-retrieval-solutions-browser.js"]],
  "core-and-sync": [[node, "tests/test-pkm-p0.js"], [node, "tests/test-github-sync-remote-authority.js"], [node, "tests/test-github-sync-ui.js"],
    [node, "--test", "tests/test-navigation-drag-refresh.js", "tests/test-knowledge-inventory.js"],
    [node, "--test", "tests/test-github-sync-scheduler.js", "tests/test-github-sync-coordinator.js",
      "tests/test-github-sync-feedback.js", "tests/test-github-sync-recovery.js", "tests/test-pkm-service-integration.js",
      "tests/test-github-sync-credential-routing.js"]],
  "portal-and-chat-units": [[node, "--test", "--test-concurrency=2", "tests/test-github-sync-intent-admission.js", "tests/test-portal-transport.js",
    "tests/test-chat-portal.js", "tests/test-portal-native-interaction.js", "tests/test-portal-profile-wiring.js", "tests/test-portal-permissions.js",
    "tests/test-portal-files.js", "tests/test-portal-resume.js", "tests/test-chat-stored-rooms-ui.js", "tests/test-portal-connections.js", "tests/test-portal-connections-browser.js",
    "tests/test-github-sync-credentials.js", "tests/runtime/test-retained-jsonl-log.js", "tests/test-chat-context-contracts.js", "tests/test-chat-workers.js",
    "tests/test-chat-history-storage.js", "tests/test-chat-process-runtime.js", "tests/test-chat-process-tools.js", "tests/test-chat-budget-ledger.js",
    "tests/test-chat-transport-receipts.js", "tests/test-chat-harness-records.js", "tests/test-validation-artifacts.js", "tests/test-worker-result-versions.js", "tests/test-chat-plan.js",
    "tests/test-chat-library-actions.js", "tests/test-chat-memory-delete-recovery.js"]],
  "mcp-and-webview": [[node, "--test", "tests/test-bundled-compatibility-route-discovery.js"],
    [node, "tests/test-mcp-stdio-smoke.js"], [node, "tests/test-native-mcp-remote-location.js"],
    [node, "tests/test-webview-restoration.js"], [node, "tests/test-ui-build-artifacts.js"], [node, "tests/test-native-spellcheck.js"], [node, "tests/test-browser-markdown-preview.js"],
    [node, "--test", "tests/test-user-profile-fragments.js", "tests/test-persona-profile-ui.js", "tests/test-persona-profile-browser.js"]],
};

function packagePlan(catalog, selected = [], skipPackage = false) {
  const unknown = selected.filter(name => !groups[name]);
  if (unknown.length) throw new Error(`Unknown gate group(s): ${unknown.join(", ")}. Known: ${Object.keys(groups).join(", ")}`);
  const entries = Object.entries(groups).filter(([name]) => !selected.length || selected.includes(name)).map(([name, commands]) => {
    const members = commands.flat().filter(argument => /^tests\/.*\.(?:js|mjs|cjs|py)$/.test(argument));
    const environments = [];
    const caps = [...new Set(members.flatMap(file => {
      const entry = catalog.entries.find(candidate => candidate.id === file);
      if (!entry) throw new Error(`Package gate references missing test source: ${file}`);
      environments.push(...entry.evidence.environments);
      return entry.capabilities;
    }))];
    return {
      id: `package:${name}`, name: `package:${name}`, role: "suite", layer: "pipeline", domain: "pipeline",
      capabilities: caps, fixtures: fixtureRequirements({ environments: [...new Set(environments)] }),
      resources: caps.includes("browser") ? ["browser-runtime"] : [],
      timeoutMs: 30 * 60 * 1000,
      steps: commands.map(command => command.includes("--test")
        ? [...command.filter(argument => !argument.startsWith("--test-concurrency=")).slice(0, 2),
          "--test-concurrency=1", ...command.filter(argument => !argument.startsWith("--test-concurrency=")).slice(2)] : command),
    };
  });
  if (!skipPackage && !selected.length) {
    const version = require("../package.json").version;
    entries.push({
      id: "package:vsix", name: "package:vsix", role: "artifact", layer: "pipeline", capabilities: [],
      command: [node, "scripts/package-extension.js", "--prebuilt"], timeoutMs: 10 * 60 * 1000, finalizer: true,
      exportVsix: `${process.env.PKM_PACKAGE_NEXT_REHEARSAL === "1" ? "pkm-next-rehearsal" : "personal-knowledge"}-${version}.vsix`,
    });
  }
  return { profile: "package", fingerprint: catalog.fingerprint, entries };
}

async function main(arguments_ = process.argv.slice(2)) {
  const allowed = new Set(["--no-package", "--list", "--admit-native", "--admit-external", "--admit-qualification"]);
  for (const argument of arguments_) if (argument.startsWith("--") && !allowed.has(argument))
    throw new Error(`Unknown package gate argument: ${argument}`);
  const selected = arguments_.filter(argument => !argument.startsWith("--"));
  const rawJobs = process.env.PKM_GATE_CONCURRENCY || "2";
  if (!/^[1-4]$/.test(rawJobs)) throw new Error("PKM_GATE_CONCURRENCY must be 1-4.");
  const plan = packagePlan(createCatalog(root), selected, arguments_.includes("--no-package"));
  if (arguments_.includes("--list")) { for (const entry of plan.entries) console.log(entry.name); return; }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop); process.once("SIGTERM", stop);
  try {
    const result = await runSupervised(plan, {
      repositoryRoot: root, jobs: Number(rawJobs), signal: controller.signal,
      admitNative: arguments_.includes("--admit-native"), admitExternal: arguments_.includes("--admit-external"),
      admitQualification: arguments_.includes("--admit-qualification"),
      onEvent: event => { if (event.type === "complete") console.log(`${event.outcome.toUpperCase()} ${event.name} ${event.durationMs}ms`); },
    });
    console.log(JSON.stringify(result.summary, null, 2));
    if (result.report) console.error(`Bounded failure summary: ${result.report}`);
    if (!result.summary.successful) process.exitCode = 1;
  } finally {
    process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop);
  }
}

module.exports = { groups, packagePlan, main };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
