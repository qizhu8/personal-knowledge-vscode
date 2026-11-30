export const OPTIONAL_APPLICATIONS = [
  { id: "automation", title: "Automation", description: "Recipe and Action workbenches, execution and schedules.", tabs: ["recipes", "actions", "actionLibrary"] },
  { id: "projects", title: "Projects", description: "Project workspaces, advanced task management and agent archives.", tabs: ["projects", "agentSessions", "agentSnapshots"] },
  { id: "collaboration", title: "Collaboration", description: "Chatrooms, peer connections and remote Portal collaboration.", tabs: ["chatroom", "portalConnections"] },
  { id: "subscriptions", title: "Sharing & subscriptions", description: "Publish collections and update subscribed content.", tabs: ["subscriptions"] },
  { id: "github-sync", title: "GitHub Sync", description: "Repository synchronization and remote skills mounts.", tabs: ["githubSync"] },
  { id: "skill-router", title: "Skill Router", description: "Optional PKM retrieval routing; ordinary Copilot remains available.", tabs: ["skillRouter"] },
  { id: "developer-tools", title: "Developer tools", description: "Local environments, packages and managed development servers.", tabs: ["environments", "packages", "servers"] },
  { id: "knowledge-tools", title: "Prompt & Script tools", description: "Specialized Prompt and Script interfaces. Stored content is not deleted when disabled.", tabs: ["prompts", "scripts"] },
  { id: "visualization", title: "Visualization", description: "Knowledge graphs and separate visualization windows.", tabs: [] },
] as const;

export type ApplicationId = typeof OPTIONAL_APPLICATIONS[number]["id"];
export const APPLICATION_IDS: readonly ApplicationId[] = OPTIONAL_APPLICATIONS.map(app => app.id);
export const CORE_APPLICATIONS = ["Knowledge library", "Basic knowledge MCP", "PKM Chat", "Privacy, data safety & Settings"] as const;

let active: ReadonlySet<ApplicationId> | undefined;

export function parseApplicationSelection(value: unknown): ApplicationId[] {
  if (!Array.isArray(value) || value.length > APPLICATION_IDS.length
    || value.some(id => !APPLICATION_IDS.includes(id)) || new Set(value).size !== value.length)
    throw new Error("Choose a unique list of supported optional PKM applications.");
  return APPLICATION_IDS.filter(id => value.includes(id));
}

export function initialApplicationSelection(explicit: unknown, existingProfile: boolean): ApplicationId[] {
  return explicit === undefined ? existingProfile ? [...APPLICATION_IDS] : [] : parseApplicationSelection(explicit);
}

export function configureApplicationPolicy(enabled: readonly ApplicationId[]): void {
  active = new Set(parseApplicationSelection(enabled));
}

export function applicationEnabled(id: ApplicationId): boolean {
  return active?.has(id) ?? true;
}

export function assertApplicationEnabled(id: ApplicationId): void {
  if (!applicationEnabled(id))
    throw new Error(`PKM application "${id}" is disabled in this window. Enable it in Applications and use the guarded window reload. No application was started.`);
}

export function automationApplication(): typeof import("../ui/action-browser") {
  assertApplicationEnabled("automation");
  return require("../ui/action-browser");
}

export function applicationForTab(tab: unknown): ApplicationId | undefined {
  return OPTIONAL_APPLICATIONS.find(app => (app.tabs as readonly unknown[]).includes(tab))?.id;
}

export function applicationForMessage(command: unknown, tab?: unknown): ApplicationId | undefined {
  if ([
    "openApiChat", "openApplications", "ready", "hostHealth", "panelViewState", "setPanelTitle",
    "markdownDraftState", "webviewDiagnostic", "helpGuide", "openHelp", "showLogs",
  ].includes(String(command))) return undefined;
  if (command === "projectState" && tab === "recipes") return "automation";
  if (typeof command !== "string") return undefined;
  if (/^(?:env|server)/.test(command)) return "developer-tools";
  if (/^(?:subscription|share|broker)/.test(command)) return "subscriptions";
  if (/^(?:githubSync|mountGitHub)/.test(command)) return "github-sync";
  if (/^(?:chat|portal|room|peer)/.test(command)) return "collaboration";
  if (/^(?:project|agentSnapshot|agentSession)/.test(command)) return "projects";
  if (/^(?:recipe|action)/.test(command)) return "automation";
  if (/^skillRouter/.test(command) || command === "setSkillRouterSolutionEnabled") return "skill-router";
  if (command === "openVisualizationWindow" || command === "paperGraph") return "visualization";
  return applicationForTab(tab);
}
