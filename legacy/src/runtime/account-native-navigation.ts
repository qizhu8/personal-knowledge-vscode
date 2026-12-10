import { navigationItemPath } from "../ui/navigation-path";

export interface AccountNavigationItem {
  id: string;
  label: string;
  kind: "module" | "area" | "folder" | "item" | "page";
  tab?: string;
  category?: string;
  key?: string;
  description?: string;
  icon?: string;
}

export function accountNavigationItemPath(item: AccountNavigationItem): string {
  if (!item || typeof item.id !== "string" || !["module", "area", "folder", "item", "page"].includes(item.kind))
    throw new Error("Select an existing account-owned navigation item.");
  if (item.kind === "module")
    return navigationItemPath({ nodeType: `module-${item.id.slice("module:".length)}`, label: item.label });
  const tab = item.tab;
  if (!tab) throw new Error("Navigation item has no content area.");
  const types: Record<string, [string, string, string]> = {
    notes: ["root-notes", "note-folder", "note"], skills: ["root-skills", "skill-folder", "skill"],
    papers: ["root-papers", "paper-folder", "paper"], scripts: ["root-scripts", "script-folder", "script-file"],
    envs: ["root-environments", "environment-group", "environment-item"],
    recipes: ["page-recipes", "recipe-folder", "recipe"],
  };
  const nodeType = types[tab]?.[item.kind === "folder" ? 1 : item.kind === "item" ? 2 : 0];
  if (!nodeType && item.kind !== "page") throw new Error("Unknown account navigation content area.");
  return navigationItemPath({ nodeType: nodeType || `page-${tab}`, label: item.label,
    nodeData: { relPath: item.kind === "folder" ? item.category : item.key, key: item.key, id: item.key,
      path: item.category?.split("/") } });
}

type Request = (command: "knowledge" | "system", operation: string,
  arguments_: Record<string, unknown>) => Promise<unknown>;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const modules: Record<string, Array<[string, string, string]>> = {
  knowledge: [["skills", "tabs.skills", "area"], ["notes", "tabs.notes", "area"], ["papers", "tabs.papers", "area"]],
  tools: [["scripts", "tabs.scripts", "area"], ["envs", "tabs.environments", "area"]],
  automation: [["recipes", "Recipe Library", "area"], ["actionLibrary", "Action Library", "page"], ["actions", "Action Workbench", "page"]],
  projects: [["projects", "Overview", "page"]],
  settings: [["help", "Help", "page"]],
};

/** Navigation is a read projection of the account owner, never a second filesystem owner. */
export function createAccountNativeNavigation(request: Request, text: (key: string) => string) {
  const inventory = async (tab: string) => {
    let rows: unknown[], folders: unknown = [];
    if (["notes", "skills", "papers"].includes(tab)) {
      rows = [];
      let offset: number | null = 0;
      while (offset !== null) {
        const page = await request("knowledge", `${tab === "notes" ? "note" : tab === "skills" ? "skill" : "paper"}-list`,
          { offset, limit: 1000 });
        if (!object(page) || !Array.isArray(page.items) || page.nextOffset !== null
          && (!Number.isSafeInteger(page.nextOffset) || Number(page.nextOffset) <= offset))
          throw new Error("Account navigation received an invalid content inventory.");
        rows.push(...page.items);
        offset = page.nextOffset === null ? null : Number(page.nextOffset);
      }
      const categories = await request("knowledge", "folder-list", { area: tab });
      if (!object(categories)) throw new Error("Account navigation received an invalid folder inventory.");
      folders = categories.folders;
    } else {
      const result = await request("system",
        tab === "scripts" ? "script-list" : tab === "envs" ? "environment-list" : "recipe-list", {});
      if (tab === "recipes") {
        if (!object(result) || !Array.isArray(result.recipes))
          throw new Error("Account navigation received an invalid Recipe inventory.");
        rows = result.recipes;
        folders = result.recipeFolders ?? [];
      } else {
        if (!Array.isArray(result)) throw new Error("Account navigation received an invalid system inventory.");
        rows = result;
      }
    }
    if (!Array.isArray(rows) || !rows.every(object) || !Array.isArray(folders)
      || !folders.every(folder => typeof folder === "string"))
      throw new Error("Account navigation received invalid inventory entries.");
    return { rows: rows.filter(object), folders: folders.filter((folder): folder is string => typeof folder === "string") };
  };
  return {
    async children(parent?: AccountNavigationItem): Promise<AccountNavigationItem[]> {
      if (!parent) return [
        ["knowledge", "Knowledge"], ["tools", "Tools"], ["automation", "Automation"],
        ["projects", "Projects"], ["settings", "Settings"],
      ].map(([id, label]) => ({ id: `module:${id}`, label, kind: "module" }));
      if (parent.kind === "module") {
        const entries = modules[parent.id.slice("module:".length)];
        if (!entries) throw new Error("Unknown account navigation module.");
        return entries.map(([tab, label, kind]) => ({
          id: `area:${tab}`, tab, label: label.startsWith("tabs.") ? text(label) : label,
          kind: kind === "area" ? "area" : "page",
        }));
      }
      if (parent.kind !== "area" && parent.kind !== "folder") return [];
      const tab = parent.tab;
      if (!tab || !["notes", "skills", "papers", "scripts", "envs", "recipes"].includes(tab))
        throw new Error("Unknown account navigation content area.");
      const { rows, folders } = await inventory(tab), category = parent.category || "";
      const prefix = category ? `${category}/` : "";
      const grouped = new Map<string, number>();
      const addFolder = (value: string, count: boolean) => {
        if (!value.startsWith(prefix) || value === category) return;
        const name = value.slice(prefix.length).split("/")[0];
        if (name) grouped.set(name, (grouped.get(name) || 0) + Number(count));
      };
      for (const folder of folders) addFolder(folder, false);
      const leaves: AccountNavigationItem[] = [];
      for (const row of rows) {
        if (tab === "recipes" && row.scope !== undefined && row.scope !== "global") continue;
        const key = tab === "skills" ? row.name : tab === "notes" || tab === "papers" ? row.slug
          : tab === "scripts" ? row.path : tab === "recipes" ? row.recipeId : row.id;
        const label = row.title ?? row.name ?? row.file ?? key;
        if (typeof key !== "string" || !key || typeof label !== "string")
          throw new Error("Account navigation content has no canonical identity.");
        const rowCategory = typeof row.category === "string" ? row.category
          : tab === "scripts" && key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : "";
        const groupedCategory = rowCategory || (["notes", "skills", "papers"].includes(tab) ? "(uncategorized)" : "");
        if (groupedCategory !== category) { addFolder(groupedCategory, true); continue; }
        leaves.push({ id: `item:${tab}:${key}`, kind: "item", tab, key, label,
          description: typeof row.description === "string" ? row.description : undefined,
          icon: row.documentKind === "todo-board" ? "project" : "file" });
      }
      const directoryItems: AccountNavigationItem[] = [...grouped].sort(([a], [b]) =>
        a === "(uncategorized)" ? 1 : b === "(uncategorized)" ? -1 : a.localeCompare(b))
        .map(([label, count]) => ({ id: `folder:${tab}:${prefix}${label}`, kind: "folder", tab,
          category: `${prefix}${label}`, label, description: String(count), icon: "folder" }));
      return [...directoryItems, ...leaves.sort((a, b) => a.label.localeCompare(b.label))];
    },
  };
}
