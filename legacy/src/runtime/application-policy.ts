export const OPTIONAL_APPLICATIONS = [
  { id: "research", title: "Research", description: "Research papers, ideas and citation graphs. Disabling preserves stored papers.", tabs: ["papers"] },
  { id: "retrieval", title: "Retrieval", description: "Full-library indexing and model retrieval. Skill Router can use Skills-only retrieval independently.", tabs: [] },
  { id: "projects", title: "Projects", description: "Project workspaces, advanced task management and agent archives.", tabs: ["projects", "agentSessions", "agentSnapshots"] },
  { id: "subscriptions", title: "Sharing & subscriptions", description: "Publish collections and update subscribed content.", tabs: ["subscriptions"] },
  { id: "github-sync", title: "GitHub Sync", description: "Repository synchronization and remote skills mounts.", tabs: ["githubSync"] },
  { id: "skill-router", title: "Skill Router", description: "Optional PKM retrieval routing; ordinary Copilot remains available.", tabs: ["skillRouter"] },
  { id: "knowledge-tools", title: "Prompt tools", description: "Specialized Prompt interfaces. Stored content is not deleted when disabled.", tabs: ["prompts"] },
  { id: "visualization", title: "Visualization", description: "Knowledge graphs and separate visualization windows.", tabs: [] },
] as const;

export const SYSTEM_APPLICATIONS = ["skills", "notes", "scripts", "environments", "automation", "chat"] as const;
export type OptionalApplicationId = typeof OPTIONAL_APPLICATIONS[number]["id"];
// Old settings grouped platform services and system apps behind these switches.
const BUILTIN_APPLICATION_GROUPS = ["automation", "collaboration", "developer-tools"] as const;
export type ApplicationId = OptionalApplicationId | typeof BUILTIN_APPLICATION_GROUPS[number];
export const APPLICATION_IDS: readonly OptionalApplicationId[] = OPTIONAL_APPLICATIONS.map(app => app.id);
export const CORE_APPLICATIONS = [
  "Connections, Portal & SSH", "Credentials, rotation & sharing",
  "Servers, ports & process lifecycle", "Shared UI, privacy & Settings",
] as const;

let active: ReadonlySet<OptionalApplicationId> | undefined;
let distribution: import("./application-distribution").ApplicationDistribution | undefined;

export function loadApplicationDistribution(extensionPath: string): import("./application-distribution").ApplicationDistribution {
  return require("./application-distribution").loadApplicationDistribution(extensionPath);
}

export function configureApplicationDistribution(value: import("./application-distribution").ApplicationDistribution): void {
  if (value.schema !== "pkm.application-distribution/v1" || !["base", "legacy"].includes(value.kind)
    || typeof value.applications?.research !== "boolean" || typeof value.applications?.retrieval !== "boolean")
    throw new Error("Invalid PKM application distribution.");
  distribution = { ...value, applications: { ...value.applications } };
}

export function applicationInstalled(id: ApplicationId): boolean {
  if (id === "research" || id === "retrieval") return distribution?.applications[id] ?? true;
  // The legacy model-backed Skill Router shares the optional Retrieval worker.
  return id !== "skill-router" || (distribution?.applications.retrieval ?? true);
}

export function parseApplicationSelection(value: unknown): OptionalApplicationId[] {
  const supported: readonly string[] = [...APPLICATION_IDS, ...BUILTIN_APPLICATION_GROUPS];
  if (!Array.isArray(value) || value.length > supported.length
    || value.some(id => !supported.includes(id)) || new Set(value).size !== value.length)
    throw new Error("Choose a unique list of supported optional PKM applications.");
  return APPLICATION_IDS.filter(id => value.includes(id));
}

export function initialApplicationSelection(explicit: unknown, existingProfile: boolean): OptionalApplicationId[] {
  return explicit === undefined ? existingProfile ? [...APPLICATION_IDS] : [] : parseApplicationSelection(explicit);
}

export function migrateApplicationRuntimeSelection(selection: readonly OptionalApplicationId[]): OptionalApplicationId[] {
  // These runtimes ran unconditionally before their switches existed.
  return APPLICATION_IDS.filter(id => id === "research" || id === "retrieval" || selection.includes(id));
}

export function configureApplicationPolicy(enabled: readonly ApplicationId[]): void {
  active = new Set(parseApplicationSelection(enabled));
}

export function applicationEnabled(id: ApplicationId): boolean {
  return applicationInstalled(id) && (BUILTIN_APPLICATION_GROUPS.some(group => group === id)
    || APPLICATION_IDS.some(optional => optional === id && (active?.has(optional) ?? true)));
}

export function assertApplicationEnabled(id: ApplicationId): void {
  if (!applicationInstalled(id))
    throw new Error(`PKM application "${id}" is not installed in this distribution. Install the matching ${id === "skill-router" ? "retrieval" : id} application package and reload the window. Your profile selection and data are preserved. No application was started.`);
  if (!applicationEnabled(id))
    throw new Error(`PKM application "${id}" is disabled in this window. Enable it in Applications and use the guarded window reload. No application was started.`);
}

export function automationApplication(): typeof import("../ui/action-browser") {
  assertApplicationEnabled("automation");
  return require("../ui/action-browser");
}

export function applicationForTab(tab: unknown): OptionalApplicationId | undefined {
  return OPTIONAL_APPLICATIONS.find(app => (app.tabs as readonly unknown[]).includes(tab))?.id;
}

export function applicationForMessage(command: unknown, tab?: unknown): OptionalApplicationId | undefined {
  if ([
    "openApiChat", "openApplications", "ready", "hostHealth", "panelViewState", "setPanelTitle",
    "markdownDraftState", "webviewDiagnostic", "helpGuide", "openHelp", "showLogs",
    "accountBackend", "personalKnowledge.accountBackend",
    "accountApplicationHost", "personalKnowledge.accountApplicationHost",
  ].includes(String(command))) return undefined;
  if (command === "projectState" && tab === "recipes") return undefined;
  if (typeof command !== "string") return undefined;
  if (/^(?:env|server|script|chat|portal|room|peer|recipe|action)/.test(command)) return undefined;
  if (/^(?:subscription|share|broker)/.test(command)) return "subscriptions";
  if (/^(?:githubSync|mountGitHub)/.test(command)) return "github-sync";
  if (/^(?:project|agentSnapshot|agentSession)/.test(command)) return "projects";
  if (/^(?:skillRouter|(?:set|run)SkillRouter)/.test(command)) return "skill-router";
  if (command === "openVisualizationWindow" || command === "paperGraph") return "visualization";
  if (/^retrieval/.test(command)) return "retrieval";
  if (/^(?:paper|savePaper|deletePaper|deleteAllPapers|addPaper|openPaper|editPaper)/.test(command)) return "research";
  return applicationForTab(tab);
}
