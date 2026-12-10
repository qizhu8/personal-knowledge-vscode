import * as path from "node:path";
import * as fs from "node:fs";
import { renderPanelPage } from "../host/panel-renderer";
import { renderEmbeddedActionPage } from "../host/action-renderer";
import { readHelpGuide } from "../ui/help-guide";
import type { SharedBrowserBinding, SharedBrowserClient } from "./shared-browser-server";
import type { createAccountPanelServices } from "./account-panel-services";

type Api = (operation: string, arguments_: Record<string, any>) => Promise<any>;

/** The existing panel presentation, backed by the account owner's canonical services. */
export function createAccountApplicationPanel(options: {
  extensionPath: string; directory: string; root: string; binding: SharedBrowserBinding;
  assertCurrent(): void; knowledge: Api; system: Api;
  reviewSystem?(operation: string, args: Record<string, any>,
    confirm: (inspection: Record<string, any>) => Promise<boolean>): Promise<any>;
  services: ReturnType<typeof createAccountPanelServices>;
  state: { get<T>(key: string, fallback: T): T; update(key: string, value: unknown): Promise<void> };
}): SharedBrowserClient {
  const { binding, root } = options;
  const baselines = new Map<string, { digest: string; revision: string; identity: string }>();
  const snapshots = new Map<string, unknown>();
  let closed = false;
  let activeTab = "skills";
  let telemetryRecords = 0;
  let telemetryWindow = Date.now();
  let projectVersion: number | undefined;
  const send = (message: unknown) => { if (!closed) binding.postMessage(message); };
  const review = (operation: string, args: Record<string, any>) => {
    if (!options.reviewSystem) throw new Error("Independent account review authority is unavailable.");
    return options.reviewSystem(operation, args, async inspection => {
      const answer = await binding.request("message", { title: "Review this exact account-owned operation",
        detail: JSON.stringify(inspection, null, 2), items: ["Approve this exact request", "Cancel"] });
      if (closed) return false;
      options.assertCurrent();
      return answer === "Approve this exact request";
    });
  };
  const baseline = (type: string, key: string, digest: string) => {
    const value = { digest, revision: digest, identity: `${type}:${key}` };
    baselines.set(`${type}:${key}`, value);
    return { editIdentity: value.identity, editRevision: value.revision };
  };
  const detail = async (type: string, key: string, request: Record<string, unknown>) => {
    const result = type === "script" ? await options.system("script-get", { path: key })
      : await options.knowledge(`${type}-get`, { key });
    const data = result.value ? { ...result.value, ...(type === "note" ? { note_type: result.value.type } : {}), type } : null;
    send({ command: "detail", data, ...baseline(type, key, result.digest),
      detailRequestId: request.detailRequestId, detailTab: request.detailTab });
  };
  const reviewed = (type: string, key: string, message: Record<string, unknown>) => {
    const value = baselines.get(`${type}:${key}`);
    if (!value || message.editIdentity !== undefined && value.identity !== message.editIdentity
      || message.editRevision !== undefined && value.revision !== message.editRevision)
      throw new Error("Open this item's detail and review the current editor revision before saving.");
    return value.digest;
  };
  const assets = fs.realpathSync(path.join(options.extensionPath, "dist/webview"));
  const marked = fs.realpathSync(path.join(options.extensionPath, "node_modules/marked"));
  return {
    html: renderPanelPage({ extensionPath: options.extensionPath, assets, knowledgeRoot: root,
      privateStorage: options.directory, cspSource: binding.cspSource || "'self'", version: "account-owned",
      language: "en", languageSetting: "en",
      applications: { disabledTabs: ["prompts", "packages", "agentSessions",
        "servers", "chatroom", "portalConnections", "subscriptions", "backgroundTasks", "mcp", "userProfile", "skillRouter"],
        visualization: false, knowledgeContentEditor: "inline",
        disabledMessage: "This application has not migrated to the account owner. No native Host relay is used." },
      resource: filename => {
        const installed = filename.startsWith(options.extensionPath + path.sep);
        const resolved = installed && fs.existsSync(filename) ? fs.realpathSync(filename) : filename;
        return binding.resource(resolved, [assets, marked, ...["skills", "notes", "papers"].map(name => path.join(root, name)),
          path.join(options.directory, "subscriptions/cache")]);
      },
    }).replace("<head>", `<head><meta name="pkm-panel-snapshot" content="${Buffer.from(JSON.stringify(
      options.state.get("panelUiState", {}))).toString("base64")}">`),
    async dispatch(message) {
      if (closed) throw new Error("Account panel was detached.");
      const command = String(message.command || "");
      try {
        if (["webviewStartupTiming", "webviewLibraryTiming", "webviewDiagnostic"].includes(command)) {
          if (Date.now() - telemetryWindow > 60_000) { telemetryWindow = Date.now(); telemetryRecords = 0; }
          if (++telemetryRecords > 120) throw new Error("This panel's diagnostic event rate budget is exhausted.");
          options.services.record(message); return;
        }
        options.assertCurrent();
        if (command === "helpGuide") {
          send({ command, data: { ...await readHelpGuide(options.extensionPath,
            message.language === "zh-hans" ? "zh-hans" : "en"),
            requestId: Number.isSafeInteger(message.requestId) ? message.requestId : 0 } });
          return;
        }
        if (command === "ready") {
          send({ command: "state", data: options.state.get("panelUiState", {}) });
          send({ command: "accountApplicationStatus", data: { root, owner: "account-node",
            available: ["skills", "notes", "papers", "scripts", "environments", "actions", "actionLibrary", "projects", "recipes"],
            ...await options.system("runtime-status", {}) } });
          return;
        }
        if (command === "configureSystemPython") {
          const result = await review("configure-python", { program: message.program });
          send({ command: "systemPythonConfigured", data: result }); return;
        }
        if (command === "accountRecipeExecute") {
          const result = await review("recipe", { method: message.method, params: message.params });
          send({ command: "accountRecipeResult", requestId: message.requestId, data: result }); return;
        }
        if (command === "accountRecipeRuns" || command === "accountRecipeRunSnapshot") {
          const result = await options.system(command === "accountRecipeRuns" ? "recipe-runs" : "recipe-run-snapshot",
            { runId: message.runId });
          send({ command, requestId: message.requestId, data: result }); return;
        }
        if (["projectState", "projectCreate", "projectOverview", "projectLink", "projectLifecycle", "projectCheckpoint",
          "projectOpenSource", "recipeCreate", "recipeUpdate", "recipeDelete", "recipeFolderCreate", "recipeFolderDelete",
          "recipeTrash", "recipeValidateDefinition", "threadCreate", "threadRename"].includes(command)) {
          const replies = await options.system("project-request", { ...message,
            expectedStoreVersion: message.expectedStoreVersion ?? projectVersion });
          for (const reply of replies) {
            if (reply.command === "openAccountRecipeRun") {
              const run = await options.system("recipe-run-snapshot", { runId: reply.runId });
              send({ command: "openTab", tab: "recipes" });
              send({ command: "accountRecipeRunSnapshot", data: run }); continue;
            }
            if (reply.command === "openAccountActionRun") {
              const snapshot = { currentRun: reply.runId, lastRun: reply.runId, knowledgeRoot: root };
              snapshots.set("actions", snapshot);
              send({ command: "openTab", tab: "actions" });
              send({ command: "actionWorkbenchDocument", surface: "actions",
                html: renderEmbeddedActionPage(options.extensionPath, root, "actions", snapshot) });
              continue;
            }
            if (reply.command === "projectState") projectVersion = reply.data.storeVersion;
            if (reply.command === "projectResult") projectVersion = reply.data.snapshot?.storeVersion ?? projectVersion;
            send(reply);
          }
          return;
        }
        if (command === "saveState" || command === "panelViewState") { await options.state.update("panelUiState", message.state); return; }
        if (["setPanelTitle", "markdownDraftState"].includes(command)) return;
        if (command === "listAiBackends") { send({ command: "aiBackends", data: options.services.backends() }); return; }
        if (command === "aiSummary") {
          if (message.cacheOnly !== true) throw new Error(options.services.summaryUnavailable);
          const script = await options.system("script-get", { path: message.path });
          if (!script.value) throw new Error("Script is no longer available.");
          send({ command, data: { unavailable: true, reason: options.services.summaryUnavailable } }); return;
        }
        if (command === "hostHealth") { send({ command, id: message.id }); return; }
        if (command === "toast") {
          await binding.request("message", { title: String(message.text || "").slice(0, 2000), items: [] }); return;
        }
        if (command === "noteFolderPins") {
          send({ command, data: (await options.knowledge("note-folder-pins", {})).folders }); return;
        }
        if (command === "paperFacets" || command === "paperGroups") {
          send({ command, data: await options.knowledge(command === "paperFacets" ? "paper-facets" : "paper-groups", {}) });
          return;
        }
        if (command === "noteTodoRead") {
          send({ command: "noteTodoResult", data: { slug: message.slug, requestId: message.requestId,
            ...await options.knowledge("note-todo-read", { key: message.slug }), readOnly: true } }); return;
        }
        if (command === "developmentTaskProject") {
          const projectId = typeof message.projectId === "string" ? message.projectId : "";
          const projection = await options.knowledge("development-task-project", { projectId, view: message.view });
          send({ command: "developmentTaskProjectResult", data: { projectId, requestId: message.requestId, projection } }); return;
        }
        if (command === "githubSyncState") {
          send({ command, data: options.services.githubSyncStatus() }); return;
        }
        if (command === "githubSyncRuntimeSnapshot") {
          const snapshot = options.services.githubSyncStatus();
          if ("runtime" in snapshot) send({ command, data: snapshot.runtime });
          else send({ command: "githubSyncState", data: snapshot });
          return;
        }
        if (command === "refreshKnowledgeFolder" || command === "reload") {
          const area = command === "reload" ? activeTab : String(message.area || "");
          let category = command === "reload" ? "" : String(message.category || "");
          if (area === "scripts" && category === "(root)"
            || ["notes", "skills"].includes(area) && category === "(uncategorized)") category = "";
          const result = await options.knowledge("folder-refresh", { area, category });
          send(result.ok ? { command: "reloaded", data: { folderScan: true, changedPath: result.changedPath,
            ...(command === "reload" ? { manual: true } : {}) } }
            : { command: "knowledgeFolderScanFailed", data: { category, error: result.error } });
          return;
        }
        if (command === "list") {
          const tab = String(message.tab || "");
          let data: any[];
          if (tab === "notes" || tab === "skills" || tab === "papers") {
            const items: any[] = [];
            let offset: number | null = 0;
            while (offset !== null) {
              const page = await options.knowledge(`${tab === "notes" ? "note" : tab === "papers" ? "paper" : "skill"}-list`, { offset, limit: 1000 });
              items.push(...page.items); offset = page.nextOffset;
            }
            data = items;
          } else if (tab === "scripts") data = await options.system("script-list", {});
          else if (tab === "envs") data = await options.system("environment-list", {});
          else if (tab === "recipes") data = (await options.system("recipe-list", {})).recipes;
          else throw new Error(`The ${tab} application is not migrated to this account owner.`);
          activeTab = tab;
          const query = String(message.q || "").trim().toLowerCase();
          if (query) data = data.filter(item => JSON.stringify(item).toLowerCase().includes(query));
          const folders = ["notes", "skills", "papers", "scripts"].includes(tab)
            ? (await options.knowledge("folder-list", { area: tab })).folders : undefined;
          send({ command: "list", tab, q: message.q || "", filter: message.filter, data,
            folders });
          return;
        }
        if (command === "detail") {
          const type = String(message.type || ""), key = String(message.key || "");
          if (!["note", "skill", "paper", "script"].includes(type)) throw new Error("This detail application is not migrated.");
          await detail(type, key, message); return;
        }
        if (command === "saveNote" || command === "saveSkill" || command === "saveScript") {
          const type = command === "saveNote" ? "note" : command === "saveSkill" ? "skill" : "script";
          const key = String(type === "note" ? message.slug || "" : type === "skill" ? message.name || "" : message.path || "");
          const expectedDigest = reviewed(type, key, message);
          if (type === "script") await options.system("script-save", { path: key, content: message.content, expectedDigest });
          else {
            const current = await options.knowledge(`${type}-get`, { key });
            if (message.category !== undefined && message.category !== (current.value?.category || ""))
              throw new Error("Renaming or moving metadata requires a dedicated reviewed adapter; no metadata was silently discarded.");
            await options.knowledge(`${type}-upsert`, { key, content: message.content, expectedDigest,
              tags: message.tags, ...(type === "skill" ? { description: message.description, priority: message.priority }
                : { title: message.title, type: message.type }) });
          }
          await detail(type, key, message);
          send(type === "script" ? { command: "scriptSaved", data: { ok: true, path: key } } : { command: "saved" });
          return;
        }
        if (command === "envList") {
          const errors: string[] = [];
          if (message.refresh === true) {
            for (const entry of await options.system("environment-list", {})) {
              try { await review("environment-refresh", { id: entry.id, kind: "metadata", managerProgram: message.managerProgram }); }
              catch (error) { errors.push(`${entry.name}: ${(error as Error).message}`); }
            }
          }
          send({ command: "envList", data: await options.system("environment-list", {}), ...(errors.length ? { refreshErrors: errors } : {}) });
          return;
        }
        if (command === "envCreate") {
          const result = await review("environment-create", { input: message.input, managerProgram: message.managerProgram });
          send({ command: "envCreated", data: result });
          if (result.environments) send({ command: "envList", data: result.environments });
          return;
        }
        if (command === "envPackages" && message.refresh === true) {
          const result = await review("environment-refresh", { id: message.id, managerProgram: message.managerProgram });
          send({ command: "envPackages", data: result }); return;
        }
        if (command === "envPackages") {
          send({ command: "envPackages", data: { id: message.id,
            ...await options.system("environment-packages", { id: message.id }), cachedOnly: true } }); return;
        }
        if (command === "envAdd" || command === "envUpdate" || command === "envDelete") {
          if (command === "envDelete" && message.removeFiles === true) {
            const result = await review("environment-delete", { id: message.id, removeFiles: true,
              managerProgram: message.managerProgram });
            send({ command: "envDeleted", data: result });
            if (result.environments) send({ command: "envList", data: result.environments });
            return;
          }
          const answer = await binding.request("message", { title: "Review account environment registry change",
            detail: JSON.stringify({ operation: command, id: message.id, environment: message.env, patch: message.patch }),
            items: ["Apply registry-only change", "Cancel"] });
          options.assertCurrent();
          if (answer !== "Apply registry-only change") return;
          const result = await options.system(command === "envAdd" ? "environment-add"
            : command === "envUpdate" ? "environment-update" : "environment-remove",
          { id: message.id, environment: message.env, patch: message.patch, reviewed: true, removeFiles: message.removeFiles });
          send({ command: "envList", data: result.environments }); return;
        }
        if (command === "actionsEmbeddedState") { snapshots.set(String(message.surface), message.state); return; }
        if (command === "actionWorkbenchDocument") {
          const surface = message.surface === "actionLibrary" ? "actionLibrary" : "actions";
          send({ command, surface,
            html: renderEmbeddedActionPage(options.extensionPath, root, surface, snapshots.get(surface) || message.state) }); return;
        }
        if (command === "actionWorkbenchRequest") {
          const request = message.message && typeof message.message === "object" ? message.message as Record<string, any> : {};
          try {
            if (request.knowledgeRoot !== root) throw new Error("Action request Root does not match the reviewed owner.");
            const method = String(request.method || ""), params = request.params || {};
            const result = ["validate", "review_host_trust", "review_proposal", "workspace", "call",
              "cancel_run", "answer_choice", "respond_checkpoint", "associate_project"].includes(method)
              ? await review("action", { method, params })
              : method === "access" ? { ok: !!(await options.system("runtime-python", {})).program }
              : method === "inspect_admission" ? await options.system("action", {
                method: typeof params.proposal_id === "string" ? "proposal_review" : "host_trust_review", params })
              : await options.system("action", { method, params });
            send({ command: "actionWorkbenchReply", surface: message.surface, message: { requestId: request.requestId, result } });
          } catch (error) {
            send({ command: "actionWorkbenchReply", surface: message.surface,
              message: { requestId: request.requestId, result: { ok: false, error: (error as Error).message } } });
          }
          return;
        }
        if (command === "openChat" || command === "apiChat") { binding.navigate("chat"); return; }
        throw new Error(`Panel operation ${command} is not migrated to the account owner; no native extension was called.`);
      } catch (error) {
        const text = error instanceof Error ? error.message : "Account panel request failed.";
        send({ command: "accountApplicationError", operation: command, error: text });
        if (command === "helpGuide") send({ command, data: {
          language: message.language === "zh-hans" ? "zh-hans" : "en",
          requestId: Number.isSafeInteger(message.requestId) ? message.requestId : 0, error: text } });
        else if (command === "developmentTaskProject") send({ command: "developmentTaskProjectResult",
          data: { projectId: message.projectId, requestId: message.requestId, error: text } });
        else if (command === "saveScript") send({ command: "scriptSaved", data: { error: text } });
        else if (command === "envCreate") send({ command: "envCreated", data: { ok: false, error: text } });
        else if (command === "envDelete") send({ command: "envDeleted", data: { ok: false, id: message.id, error: text } });
        else if (command === "envPackages") send({ command: "envPackages", data: { id: message.id, packages: [], error: text } });
        else if (command.startsWith("githubSync")) send({ command: "githubSyncError",
          data: { action: command, error: text } });
        else if (command.startsWith("project") || command.startsWith("recipe") || command.startsWith("thread"))
          send({ command: "projectError", data: { action: command, error: text } });
        else if (command === "actionWorkbenchDocument") send({ command, error: text, surface: message.surface });
      }
    },
    dispose() { closed = true; baselines.clear(); snapshots.clear(); },
  };
}
