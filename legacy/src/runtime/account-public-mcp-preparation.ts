import * as path from "node:path";
import { prepareManagedMcpGeneration } from "../mcp/mcp-generation-preparation";
import { loadApplicationDistribution } from "./application-distribution";
import { initialApplicationSelection } from "./application-policy";
import { readAccountApplicationJson } from "./account-application-state";
import { assertReviewedAccountPython, type ReviewedAccountPython } from "./account-system-applications";
import { withDrainedAccountPublicMcp } from "./account-public-mcp-review";

export async function prepareAccountPublicMcpRuntime(directory: string, extensionPath: string, managedRoot: string) {
  return withDrainedAccountPublicMcp(directory, extensionPath, async (binding, payload, assertOwnerCurrent) => {
    if (payload.schema !== "pkm.account-application-payload/v2")
      throw new Error("Review a retained account kernel before preparing its full public MCP runtime.");
    const configurationPath = path.join(directory, "configuration.json");
    const runtimePath = path.join(directory, "system-runtime.json");
    const settings = readAccountApplicationJson<Record<string, unknown>>(configurationPath);
    const runtime = readAccountApplicationJson<{ python: ReviewedAccountPython }>(runtimePath);
    const configuration = JSON.stringify(settings), reviewedRuntime = JSON.stringify(runtime);
    const python = assertReviewedAccountPython(runtime.python);
    const distribution = loadApplicationDistribution(extensionPath);
    const installedApplications = [
      ...(distribution.applications.research ? ["research"] : []),
      ...(distribution.applications.retrieval ? ["retrieval", "skill-router"] : []),
    ];
    const enabled = initialApplicationSelection(settings.enabledApplications, true);
    const assertCurrent = () => {
      assertOwnerCurrent();
      if (JSON.stringify(readAccountApplicationJson(configurationPath)) !== configuration
        || JSON.stringify(readAccountApplicationJson(runtimePath)) !== reviewedRuntime
        || JSON.stringify(loadApplicationDistribution(extensionPath)) !== JSON.stringify(distribution))
        throw new Error("Account application or reviewed Python policy changed during MCP preparation.");
      assertReviewedAccountPython(runtime.python);
    };
    assertCurrent();
    const prepared = await prepareManagedMcpGeneration({
      extensionPath, knowledgeRoot: binding.root, directory: managedRoot, python, storageDirectory: directory,
      features: {
        enabledFeatureDomains: ["knowledge", "automation", "skillRouter"],
        enabledApplications: installedApplications.filter(id => enabled.some(selected => selected === id)),
        installedApplications,
      },
      assertCurrent,
    });
    assertCurrent();
    return { root: binding.root, directory: prepared.directory, serverPath: prepared.serverPath,
      pythonVersion: prepared.pythonVersion, started: false, publicAccessGranted: false,
      rootSettingsChanged: false, dependenciesInstalled: false };
  });
}
