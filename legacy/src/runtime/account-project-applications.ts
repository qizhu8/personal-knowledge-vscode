import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { ProjectStore } from "../workflows/project-store";
import { canonicalJson, compileWorkflowDefinitionV1 } from "../workflows/workflow-contracts";
import { projectCockpits } from "../workflows/project-cockpit";
import { handleProjectCockpitRequest } from "../workflows/project-cockpit-host";
import { recipeEditorUpdateInput } from "../workflows/recipe-editor-update";
import * as knowledge from "../knowledge/filestore";
import type { RecipeRecord } from "../workflows/project-model";

type Json = Record<string, any>;

/** Existing ProjectStore, Recipe filesystem and cockpit contracts; no synthetic workflow executor. */
export function createAccountProjectApplications(options: {
  root: string; assertCurrent(): void; action(method: string, params: Json): Promise<any>;
}) {
  const store = new ProjectStore(path.join(options.root, ".pkm/state"));
  knowledge.setStorePath(options.root);
  const hash = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
  const tags = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : JSON.parse(String(value || "[]"));
  const hydrate = (value: unknown): RecipeRecord["nodeBindings"] => {
    if (!Array.isArray(value)) return [];
    return value.map(node => ({ nodeId: String(node.nodeId || ""),
      bindings: (Array.isArray(node.bindings) ? node.bindings : []).map((binding: Json) => {
        const kind = binding.kind, id = String(binding.knowledgeId || "");
        if (!["skill", "note"].includes(kind) || !id || id.split("/").some(part => !part || part === "." || part === ".."))
          throw new Error("Recipe reference must name an exact Skill or Note identity.");
        const item = kind === "skill" ? knowledge.skillGet(id.split("/").pop()!) : knowledge.noteGet(id);
        if (!item || kind === "skill" && [item.category, item.name].filter(Boolean).join("/") !== id)
          throw new Error(`Bound ${kind} was not found: ${id}`);
        const document = kind === "skill"
          ? { name: item.name, description: item.description || "", category: item.category || "", tags: tags(item.tags), content: item.content || "" }
          : { title: item.title, type: item.type || "general", category: item.category || "", tags: tags(item.tags), content: item.content || "" };
        return { bindingId: String(binding.bindingId || `binding_${createHash("sha256").update(`${node.nodeId}\0${kind}\0${id}`).digest("hex").slice(0, 20)}`),
          kind, knowledgeId: id, contentHash: hash(document),
          usage: ["required", "recommended", "reference"].includes(binding.usage) ? binding.usage : "reference" };
      }) }));
  };
  const snapshot = () => {
    options.assertCurrent();
    const value = store.list();
    return { ...value, cockpits: projectCockpits(options.root, value.projects, value.collaborationTasks),
      recipes: value.recipes.map(recipe => ({ ...recipe, objectKind: "Recipe" })),
      projects: value.projects.map(project => ({ ...project, objectKind: "Project" })),
      referenceCatalog: {
        skills: knowledge.skillList().map(item => ({ id: [item.category, item.name].filter(Boolean).join("/"),
          label: item.name, cat: item.category || "", treePath: item.category || "(uncategorized)", meta: tags(item.tags).join(", ") })),
        notes: knowledge.noteList(undefined, Number.MAX_SAFE_INTEGER).map(item => ({ id: item.slug, label: item.title,
          cat: item.category || "", treePath: item.category || "(uncategorized)", meta: item.type || "note" })),
      },
      availability: { recipeAuthoring: true, projectCockpit: true,
        recipeExecution: "reviewed-canonical-account-session-command-script-human-gate",
        recipeChatAssociation: "requires-current-account-chat-session-controller",
        agentSessions: "not-migrated-no-native-relay" } };
  };
  const request = async (message: Json) => {
    options.assertCurrent();
    const replies: Json[] = [], operation = String(message.command || "");
    const current = store.list();
    if (operation === "projectState") return [{ command: "projectState", data: snapshot() }];
    if (operation === "recipeValidateDefinition") {
      const compiled = compileWorkflowDefinitionV1(message.definition);
      if (!compiled.ok) throw new Error(`Recipe definition is invalid: ${JSON.stringify(compiled.diagnostics)}`);
      return [{ command: "recipeValidationResult", data: { definition: compiled.model,
        executableDigest: compiled.executableDigest, nodeCount: compiled.model.spec.nodes.length } }];
    }
    if (!Number.isSafeInteger(message.expectedStoreVersion) || message.expectedStoreVersion !== current.storeVersion)
      throw new Error("Project/Recipe store changed; refresh and review before applying this command.");
    const command = (name: string, input: object) => ({ commandId: randomUUID(),
      fingerprint: createHash("sha256").update(canonicalJson({ operation: name, input })).digest("hex"),
      expectedStoreVersion: current.storeVersion });
    if (await handleProjectCockpitRequest({
      store, root: options.root, command, snapshot: async () => snapshot(),
      respond: reply => replies.push(reply), action: options.action,
      openSource: id => {
        if (/^recipe_run_[A-Za-z0-9_-]+$/.test(id)) {
          replies.push({ command: "openAccountRecipeRun", runId: id }); return;
        }
        if (!/^action_run_[0-9a-f]{32}$/.test(id))
          throw new Error("This linked source has no migrated account presentation; no native source relay is available.");
        replies.push({ command: "openAccountActionRun", runId: id });
      },
    }, message)) return replies;
    const id = String(message.recipeId || "");
    let result;
    if (operation === "recipeCreate") {
      const input = { scope: message.scope === "global" ? "global" : "project",
        projectId: String(message.projectId || ""), name: String(message.name || ""), category: String(message.category || "") };
      result = store.createRecipe(command("recipe-create", input), input.scope === "global"
        ? { kind: "global" } : { kind: "project", projectId: input.projectId }, input.name, input.category);
    } else if (operation === "recipeUpdate") {
      const previous = current.recipes.find(recipe => recipe.recipeId === id);
      if (!previous || message.expectedRecipeRevision !== previous.revision)
        throw new Error("Recipe revision changed; reopen before saving.");
      const input = recipeEditorUpdateInput(message, hydrate(message.nodeBindings));
      result = store.updateRecipe(command("recipe-update", { recipeId: id, ...input }), id, input);
    } else if (operation === "threadCreate") {
      const input = { projectId: String(message.projectId || ""), name: String(message.name || "") };
      result = store.createThread(command("thread-create", input), input.projectId, input.name);
    } else if (operation === "threadRename") {
      const input = { threadId: String(message.threadId || ""), name: String(message.name || "") };
      result = store.renameThread(command("thread-rename", input), input.threadId, input.name);
    } else if (operation === "recipeDelete") {
      result = store.deleteRecipe(command("recipe-delete", { recipeId: id }), id);
    } else if (operation === "recipeFolderCreate") {
      const input = { parent: String(message.parent || ""), name: String(message.name || "") };
      result = store.createRecipeFolder(command("recipe-folder-create", input), input.parent, input.name);
    } else if (operation === "recipeFolderDelete") {
      const folder = String(message.folder || "");
      result = store.deleteRecipeFolder(command("recipe-folder-delete", { folder }), folder);
    } else if (operation === "recipeTrash") {
      const action = String(message.action || "");
      if (action === "move") result = store.moveRecipeToTrash(command("recipe-trash-move", { recipeId: id }), id);
      else if (action === "restore") result = store.restoreRecipeFromTrash(command("recipe-trash-restore", { recipeId: id }), id);
      else if (action === "delete") result = store.deleteRecipeFromTrash(command("recipe-trash-delete", { recipeId: id }), id);
      else throw new Error("Choose one exact Recipe Trash operation.");
    } else throw new Error("This Project/Recipe command requires an unavailable canonical account adapter; nothing was executed.");
    return [{ command: "projectResult", data: { action: operation, ...result } },
      { command: "projectState", data: snapshot() }];
  };
  return { snapshot, request };
}
