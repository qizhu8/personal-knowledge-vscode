import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import * as scripts from "../knowledge/storage";
import { parsePkmLocator } from "../knowledge/knowledge-locator";
import * as environments from "../servers/pyenvs";
import { RecipeFilesystemStore } from "../workflows/recipe-filesystem-store";
import { invokeCanonicalActionService } from "./action-service-client";
import { readAccountApplicationJson, writeAccountApplicationJson } from "./account-application-state";
import type { HostWriterAdmission } from "./host-writer-admission";
import { privateServiceDirectory } from "./service-private-state";
import { createAccountSystemSupervisor } from "./account-system-supervisor";
import { createAccountProjectApplications } from "./account-project-applications";
import { withAccountActionInvocation } from "./account-action-invocation";
import { createAccountRecipeExecution } from "./account-recipe-execution";

type Json = Record<string, any>;
export type ReviewedAccountPython = {
  program: string; realpath?: string; sha256: string; environmentDigest?: string; reviewedAt: string;
};
type Runtime = { python: ReviewedAccountPython };
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
let verifiedPython: { realpath: string; signature: string; sha256: string } | undefined;
const pythonEnvironmentDigest = (program: string) => {
  const config = path.join(path.dirname(path.dirname(program)), "pyvenv.cfg");
  return fs.existsSync(config) ? hash(`${fs.realpathSync(config)}\0${fs.readFileSync(config, "utf8")}`) : "absent";
};

export function assertReviewedAccountPython(runtime: ReviewedAccountPython | undefined): string {
  if (!runtime || typeof runtime.program !== "string" || !path.isAbsolute(runtime.program)
    || fs.realpathSync(runtime.program) !== (runtime.realpath || runtime.program))
    throw new Error("Review an exact Python runtime for the account application; no native Python fallback was used.");
  const signature = () => {
    const stat = fs.statSync(runtime.program, { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  };
  const realpath = runtime.realpath || runtime.program, before = signature();
  if (verifiedPython?.realpath !== realpath || verifiedPython.signature !== before) {
    const sha256 = hash(fs.readFileSync(runtime.program));
    if (signature() !== before || fs.realpathSync(runtime.program) !== realpath)
      throw new Error("Reviewed Python changed during verification; no runtime was admitted.");
    verifiedPython = { realpath, signature: before, sha256 };
  }
  if (verifiedPython.sha256 !== runtime.sha256
    || runtime.environmentDigest !== undefined && pythonEnvironmentDigest(runtime.program) !== runtime.environmentDigest)
    throw new Error("Review an exact Python runtime for the account application; no native Python fallback was used.");
  return runtime.program;
}

const actionMethods = new Set(["catalog", "module_sets", "load", "export", "runs", "run", "check_graph", "save_graph",
  "choices", "definition_read", "definition_save", "source_read", "source_save", "migration_preview", "locator_read",
  "checkpoints", "safety_scan", "definition_get", "library_get", "templates", "proposal_list",
  "host_trust_review", "proposal_review", "qualification_review", "invocation_review"]);

/** Canonical business APIs in the real Node owner, never a native-extension RPC relay. */
export function createAccountSystemApplications(options: {
  directory: string; extensionPath: string; root: string; sessionId: string;
  assertCurrent(): void; admission: HostWriterAdmission;
}) {
  scripts.setStorePath(options.root);
  const environmentDirectory = path.join(options.directory, "environments");
  privateServiceDirectory(environmentDirectory);
  environments.initPyenvs(environmentDirectory);
  const recipes = new RecipeFilesystemStore(path.join(options.root, ".pkm/state"));
  const runtimePath = path.join(options.directory, "system-runtime.json");
  const readRuntime = (): Runtime | undefined => {
    try { return readAccountApplicationJson(runtimePath); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return undefined; }
  };
  const python = () => {
    check();
    return assertReviewedAccountPython(readRuntime()?.python);
  };
  const environment = () => ({
    ...Object.fromEntries(["PATH", "HOME", "USERPROFILE", "SystemRoot", "LANG", "LC_ALL"]
      .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]])),
    PKM_MANAGED_WRITER_SESSION: options.sessionId, PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1",
    TMPDIR: environmentDirectory, TMP: environmentDirectory, TEMP: environmentDirectory,
  });
  let closed = false, reviewing = false;
  const check = () => {
    if (closed) throw new Error("Account system applications are closed.");
    options.assertCurrent();
    options.admission.assertCurrentRoot(options.root);
  };
  const supervisor = createAccountSystemSupervisor({ ...options, python, environment, assertCurrent: check });
  const admit = async <T>(work: () => Promise<T> | T): Promise<T> => {
    // A confirmed engine/business rejection is not an unobserved writer failure.
    // The supervisor independently marks missing physical drain proof uncertain.
    const outcome = await options.admission.run("ui", async () => {
      try { return { value: await work() }; } catch (error) { return { error }; }
    });
    if ("error" in outcome) throw outcome.error;
    return outcome.value as T;
  };
  const canonical = (method: string, params: Json, timeout = 30000) => {
    check();
    return invokeCanonicalActionService({ extensionPath: options.extensionPath, root: options.root,
      python: python(), method, params, timeout, environment: environment(), execute: supervisor.execute });
  };
  const action = async (method: string, params: Json): Promise<any> => {
    check();
    if (!actionMethods.has(method))
      throw new Error("This Action operation requires a separately migrated execution/trust authority. No hidden native Host, inferred consent or automatic replay is available.");
    return admit(() => canonical(method, params));
  };
  const projects = createAccountProjectApplications({ root: options.root, assertCurrent: check,
    action: (method, params) => action(method, params) });
  const recipeExecution = createAccountRecipeExecution({ ...options, python, assertCurrent: check,
    execute: supervisor.execute, markUncertain: detail => options.admission.markUncertain(detail) });
  const executable = (value: unknown, preservePath = false) => {
    if (typeof value !== "string" || !path.isAbsolute(value))
      throw new Error("Review an existing absolute executable path.");
    const realpath = fs.realpathSync(value), program = preservePath ? path.resolve(value) : realpath;
    if (!fs.statSync(program).isFile()) throw new Error("Reviewed executable is not a regular file.");
    fs.accessSync(program, fs.constants.X_OK);
    return { program, realpath, sha256: hash(fs.readFileSync(program)) };
  };
  const directoryPin = (directory: string) => {
    const stat = fs.lstatSync(directory, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(directory) !== directory)
      throw new Error("Review an existing canonical directory.");
    return `${stat.dev}:${stat.ino}`;
  };
  /** Only the trusted presentation calls this closure with its own human-review callback.
   * JSON RPC cannot supply a callback or mint execution authority with reviewed:true. */
  const review = async (operation: string, arguments_: Json,
    confirm: (inspection: Json) => Promise<boolean>): Promise<any> => {
    check();
    if (typeof confirm !== "function") throw new Error("An independent exact-request human review surface is required.");
    if (reviewing) throw new Error("Another account system review/effect is in progress; no request was queued or replayed.");
    reviewing = true;
    try { return await admit(async () => {
      const args: Json = JSON.parse(JSON.stringify(arguments_));
      const runtimeSnapshot = JSON.stringify(readRuntime());
      let inspection: Json, perform: () => Promise<any>, verify = () => {};
      if (operation === "configure-python") {
        const selected = { ...executable(args.program, true), environmentDigest: pythonEnvironmentDigest(args.program) };
        inspection = { operation, root: options.root, sessionId: options.sessionId, executable: selected,
          notice: "This executable runs with your OS permissions. Exact runtime selection; not a sandbox." };
        verify = () => {
          if (fs.realpathSync(selected.program) !== selected.realpath || hash(fs.readFileSync(selected.program)) !== selected.sha256
            || pythonEnvironmentDigest(selected.program) !== selected.environmentDigest)
            throw new Error("Reviewed Python executable changed.");
        };
        perform = async () => {
          const probe = createAccountSystemSupervisor({ ...options, python: () => selected.program, environment, assertCurrent: check });
          try {
            const version = (await probe.execute(selected.program, ["--version"], "", 5000)).trim();
            if (!/^Python 3\.(?:[1-9]\d+)(?:\.\d+)?(?:\s|$)/.test(version))
              throw new Error("The reviewed runtime must be Python 3.10 or newer.");
            check(); verify();
            writeAccountApplicationJson(runtimePath, { python: { ...selected, reviewedAt: new Date().toISOString() } });
            return { ...selected, version };
          } finally { probe.dispose(); }
        };
      } else if (operation === "action") {
        const method = String(args.method || ""), params: Json = args.params || {};
        if (method === "workspace") {
          const target = String(params.root || ""), pin = directoryPin(target);
          inspection = { operation, method, root: options.root, workspace: target, pin, runtime: readRuntime()?.python,
            notice: "Configure the canonical Action working directory. This does not grant execution or effects consent." };
          verify = () => { if (directoryPin(target) !== pin) throw new Error("Action workspace directory changed."); python(); };
          perform = async () => {
            const output = await supervisor.execute(python(), [
              path.join(options.extensionPath, "resources/action_modules.py"), "--configure-workspace", options.root, target]);
            const result = JSON.parse(output);
            if (result.ok !== true) throw new Error(result.error || "Action workspace configuration failed.");
            return { ...result, workspace_root: target };
          };
        } else if (["validate", "review_host_trust", "review_proposal"].includes(method)) {
          const proposal = typeof params.proposal_id === "string";
          const sourceMethod = method === "validate" ? "qualification_review" : proposal ? "proposal_review" : "host_trust_review";
          const sourceParams = method === "validate"
            ? { action_id: params.action_id, content_hash: params.content_hash, ...(proposal ? { proposal_id: params.proposal_id } : {}) }
            : proposal ? { proposal_id: params.proposal_id, reject: params.grant === false }
              : { action_id: params.action_id, content_hash: params.content_hash };
          const snapshot = await canonical(sourceMethod, sourceParams);
          if (params.review_hash !== undefined && params.review_hash !== snapshot.review_hash)
            throw new Error("Action changed since the displayed review.");
          inspection = { operation, method, request: params, snapshot, runtime: readRuntime()?.python,
            notice: "Exact revision only. Code/tests run with your OS permissions, not in a sandbox. Trust is not effect consent." };
          verify = () => { python(); };
          perform = async () => {
            if (method === "validate") {
              const attempt = await canonical("qualification_execute", { ...sourceParams, snapshot_hash: snapshot.snapshot_hash,
                report: { model: "local:owner", user_confirmed: true, issues: [],
                  summary: "The operator reviewed the exact canonical snapshot and host execution notice." } }, 600000);
              check();
              return canonical("qualification_admit", { attempt_id: attempt.attempt_id });
            }
            if (typeof params.grant !== "boolean") throw new Error("Choose an explicit grant or revoke.");
            return canonical(proposal ? "proposal_decide" : "host_trust_update", proposal
              ? { proposal_id: params.proposal_id, review_hash: snapshot.review_hash, approve: params.grant }
              : { action_id: params.action_id, content_hash: params.content_hash, review_hash: snapshot.review_hash, grant: params.grant });
          };
        } else if (["call", "run", "cancel_run", "answer_choice", "respond_checkpoint", "associate_project"].includes(method)) {
          if (method === "call" && Object.keys(params).some(key =>
            !["action_id", "content_hash", "inputs", "key", "project_id"].includes(key)))
            throw new Error("This reviewed call cannot override validation, parent authority or schedule a future replay.");
          const invocationReview = method === "call" ? await canonical("invocation_review", params) : undefined;
          const definition = invocationReview?.definition;
          if (definition && definition.implementations?.some((item: Json) => item.kind === "mcp"))
            throw new Error("MCP-backed Action lifetime is not independently supervised by this account adapter.");
          inspection = { operation, method, request: params, definition, invocationReview, runtime: readRuntime()?.python,
            notice: "One exact canonical request. No retry, replay, inferred effects consent or restoration grant." };
          perform = async () => {
            if (!invocationReview) return canonical(method, params);
            const current = await canonical("invocation_review", params);
            if (current.snapshot_hash !== invocationReview.snapshot_hash)
              throw new Error("Canonical invocation source, policy or normalized inputs changed during review.");
            const execute = async () => {
              const launched = await canonical(method, params, 600000);
              if (!launched.run_id) throw new Error("Canonical Action did not return a durable Run identity.");
              const result = await canonical("run", { run_id: launched.run_id });
              if (["outcome_unknown", "reconciling"].includes(result.state))
                options.admission.markUncertain(`Canonical Action ${launched.run_id} has an uncertain effect outcome; no replay or ownership handoff is safe.`);
              return { ...result, launch_reused: launched.launch_reused };
            };
            return (definition.effects || []).some((effect: string) => !["pure", "human-input"].includes(effect))
              ? withAccountActionInvocation({ root: options.root, actionId: params.action_id,
                contentHash: params.content_hash, invocation: invocationReview.invocation, assertCurrent: check, execute })
              : execute();
          };
        } else throw new Error("This Action execution/trust operation has no reviewed canonical adapter.");
      } else if (["environment-create", "environment-refresh", "environment-delete"].includes(operation)) {
        const entry = operation === "environment-create" ? undefined : environments.pyenvGet(String(args.id || ""));
        if (operation !== "environment-create" && !entry) throw new Error("Environment is not registered.");
        const input = args.environment || args.input || {};
        const selected = operation === "environment-create"
          ? executable(input.manager === "venv" ? input.baseInterpreter || python() : args.managerProgram, true)
          : executable(entry!.manager === "conda" ? args.managerProgram : entry!.python, true);
        if (operation === "environment-create" && !["venv", "uv"].includes(input.manager))
          throw new Error("Account creation supports canonical venv/uv with an exact destination; conda named-prefix creation is not admitted.");
        const target = operation === "environment-create" ? String(input.parentDir || "") : entry!.path;
        const targetPin = directoryPin(target);
        let registry = JSON.stringify(environments.pyenvList());
        const selectedPin = hash(fs.readFileSync(selected.program));
        const sizeProgram = operation === "environment-refresh" && args.kind === "metadata"
          ? executable(args.sizeProgram || "/usr/bin/du") : undefined;
        let deleting = false;
        if (operation === "environment-create" && (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(input.name || "")
          || fs.existsSync(path.join(target, input.name)))) throw new Error("Review a new bounded environment name in an existing parent directory.");
        if (operation === "environment-delete" && args.removeFiles === true
          && (entry!.path === options.root || entry!.path === options.directory || options.root.startsWith(entry!.path + path.sep)
            || options.directory.startsWith(entry!.path + path.sep)
            || environments.pyenvList().some(other => other.id !== entry!.id && other.path === entry!.path)))
          throw new Error("Refusing deletion of an owner Root/profile ancestor or shared environment path.");
        inspection = { operation, request: args, entry, executable: selected, sizeProgram, target, targetPin, runtime: readRuntime()?.python,
          notice: "Exact environment and destination. Commands run with your OS permissions; package refresh executes the interpreter/manager. No replay." };
        verify = () => {
          if (JSON.stringify(environments.pyenvList()) !== registry) throw new Error("Reviewed environment registry changed.");
          if (deleting && !fs.existsSync(target)) return;
          if (directoryPin(target) !== targetPin
            || fs.realpathSync(selected.program) !== selected.realpath
            || hash(fs.readFileSync(selected.program)) !== selectedPin
            || sizeProgram && hash(fs.readFileSync(sizeProgram.program)) !== sizeProgram.sha256)
            throw new Error("Reviewed environment, registry or executable changed.");
        };
        const execute = (program: string, argv: string[], timeout: number,
          done: (error: Error | null, output: string) => void) => {
          check(); verify();
          if (program === "du" && sizeProgram) {
            void supervisor.execute(sizeProgram.program, argv, "", timeout).then(
              output => done(null, output), error => done(error, ""));
            return;
          }
          if (program !== selected.program && !["conda", "uv", entry?.python].includes(program))
            throw new Error("Canonical environment requested an unreviewed executable.");
          void supervisor.execute(selected.program, argv, "", timeout).then(
            output => done(null, output), error => done(error, ""));
        };
        perform = async () => {
          const workflow = { assertCurrent: () => { check(); verify(); }, execute };
          if (operation === "environment-create") {
            const result = await environments.pyenvCreate({ ...input,
              ...(input.manager === "venv" ? { baseInterpreter: selected.program } : {}) }, workflow);
            if (!result.ok || !result.env || !environments.pyenvGet(result.env.id)) throw new Error(result.error || "Environment creation registry write was not confirmed.");
            return { ...result, environments: environments.pyenvList() };
          }
          if (operation === "environment-delete") {
            deleting = args.removeFiles === true;
            const result = await environments.pyenvDelete(entry!.id, args.removeFiles === true, workflow);
            if (!result.ok || environments.pyenvGet(entry!.id)) throw new Error(result.error || "Environment removal was not confirmed.");
            return { ...result, environments: environments.pyenvList() };
          }
          const commit = (file: string, value: unknown) => {
            check(); verify(); writeAccountApplicationJson(path.join(environmentDirectory, file), value);
          };
          const refresh: environments.PyenvRefreshWorkflow = {
            get: id => id === entry!.id ? entry : undefined, environment: environment(),
            beforeProbe: () => { check(); verify(); },
            execute: (_id, _kind, program, argv, settings, done) => execute(program, argv, settings.timeout, done),
            commitPackages: async (id, value) => commit(`${id}.packages.json`, value),
            commitMetadata: async (id, patch) => {
              if (args.kind !== "metadata") throw new Error("Metadata changes require a separate exact review.");
              check(); verify();
              if (!environments.pyenvUpdate(id, patch)) throw new Error("Environment metadata update failed.");
              const current = environments.pyenvGet(id);
              if (!current || Object.entries(patch).some(([key, value]) => JSON.stringify((current as any)[key]) !== JSON.stringify(value)))
                throw new Error("Environment metadata write was not confirmed.");
              registry = JSON.stringify(environments.pyenvList());
            },
          };
          if (args.kind === "metadata") {
            const version = await environments.pyenvPyVersion(entry!.id, true, refresh);
            if (version.error) throw new Error(version.error);
            const size = await environments.pyenvSize(entry!.id, true, refresh);
            if (size.error) throw new Error(size.error);
            return { id: entry!.id, version, size, environments: environments.pyenvList() };
          }
          const result = await environments.pyenvPackages(entry!.id, true, refresh);
          if (result.error) throw new Error(result.error);
          return { id: entry!.id, ...result };
        };
      } else if (operation === "recipe") {
        const request = await recipeExecution.prepare(String(args.method || ""), args.params || {});
        inspection = request.inspection;
        perform = () => request.execute();
      } else throw new Error("Unsupported independently reviewed system operation.");
      const digest = hash(JSON.stringify(inspection));
      const approved = await confirm(JSON.parse(JSON.stringify({ ...inspection, digest })));
      check(); verify();
      if (JSON.stringify(readRuntime()) !== runtimeSnapshot)
        throw new Error("The account runtime selection changed during review; review again.");
      if (approved !== true) return { ok: true, cancelled: true };
      return perform();
    }); } finally { reviewing = false; }
  };
  const api = async (operation: string, args: Json = {}): Promise<any> => {
    check();
    if (operation === "runtime-status") return { python: readRuntime()?.python || null,
      actionExecution: "reviewed-canonical-exact-input-and-key", environmentExecution: "reviewed-supervised-venv-uv-refresh-delete",
      effectfulActions: "one-shot-input-bound-canonical-authority",
      recipeExecution: "reviewed-canonical-account-session-command-script-human-gate",
      recipeChatAssociation: "requires-explicit-chat-session-adapter", physicalSupervision: process.platform === "linux" };
    if (operation === "runtime-python") return { program: python() };
    if (operation === "configure-python") {
      throw new Error("Python execution requires independent exact-request review; a reviewed:true argument is not authority.");
    }
    if (operation === "script-list") return scripts.scriptList();
    if (operation === "script-resolve") {
      if (typeof args.locator !== "string" || args.locator.length > 8192) throw new Error("Provide a bounded PKM Script path.");
      const parsed = parsePkmLocator(args.locator);
      if (parsed.kind !== "script" && parsed.kind !== "script-path") throw new Error("Choose a PKM Script reference.");
      return options.admission.run("ui", () => {
        const canonical = scripts.resolveScriptReference(parsed.locator);
        const relative = canonical ?? (parsed.kind === "script-path"
          ? scripts.scriptList().find(row => row.path === parsed.path)?.path : undefined);
        if (!relative) throw new Error(`Script was not found: ${parsed.locator}`);
        scripts.assertScriptEditorPath(relative);
        return { path: relative };
      });
    }
    if (operation === "script-get") {
      scripts.assertScriptEditorPath(String(args.path || ""));
      const value = await options.admission.run("ui", () => scripts.scriptRead(String(args.path || "")));
      return { value, digest: value ? hash(value.content) : "absent" };
    }
    if (operation === "script-save") {
      if (typeof args.expectedDigest !== "string") throw new Error("A reviewed Script content digest is required.");
      scripts.assertScriptEditorPath(String(args.path || ""));
      if (typeof args.content !== "string" || Buffer.byteLength(args.content) > 1024 * 1024)
        throw new Error("Provide bounded Script text content.");
      const previous = await options.admission.run("ui", () => scripts.scriptRead(String(args.path || "")));
      if ((previous ? hash(previous.content) : "absent") !== args.expectedDigest)
        throw new Error("Script changed; reread and review before writing.");
      return options.admission.run("ui", () => {
        scripts.scriptSave(String(args.path || ""), args.content, { expectedDigest: args.expectedDigest, create: args.create === true });
        return { ok: true, digest: hash(args.content) };
      });
    }
    if (operation === "environment-list") return environments.pyenvList();
    if (operation === "environment-packages") return environments.pyenvCachedPackages(String(args.id || ""));
    if (["environment-add", "environment-update", "environment-remove"].includes(operation)) {
      if (args.reviewed !== true) throw new Error("Review this exact account-owned environment registry change.");
      if (args.removeFiles) throw new Error("Physical environment deletion requires the supervised effects adapter; no files were removed.");
      return options.admission.run("ui", async () => {
        const result = operation === "environment-add" ? environments.pyenvAdd(args.environment || {})
          : operation === "environment-update" ? environments.pyenvUpdate(String(args.id || ""), args.patch || {})
          : await environments.pyenvDelete(String(args.id || ""), false);
        const registry = environments.pyenvList();
        if (operation === "environment-add" && !registry.some(item => item.id === (result as environments.PyEnv).id)
          || operation === "environment-update" && result !== true)
          throw new Error("Canonical environment registry write was not confirmed.");
        if (operation === "environment-update") {
          const current = environments.pyenvGet(String(args.id || ""));
          if (!current || Object.entries(args.patch || {}).some(([key, value]) => key !== "id"
            && JSON.stringify((current as any)[key]) !== JSON.stringify(value)))
            throw new Error("Canonical environment registry update was not confirmed.");
        }
        if (operation === "environment-remove" && (!(result as environments.PyEnvDeleteResult).ok
          || registry.some(item => item.id === args.id)))
          throw new Error((result as environments.PyEnvDeleteResult).error || "Canonical environment registry removal was not confirmed.");
        return { result, environments: registry };
      });
    }
    if (operation === "recipe-list") return recipes.list();
    if (operation === "recipe-runs") return recipeExecution.list();
    if (operation === "recipe-run-snapshot") return recipeExecution.snapshot(String(args.runId || ""));
    if (operation === "recipe") throw new Error("Recipe execution requires independent exact-request human review; JSON booleans are not authority.");
    if (operation === "project-state") return admit(() => projects.snapshot());
    if (operation === "project-request") return admit(() => projects.request(args));
    if (operation === "recipe-save") {
      if (args.reviewed !== true || !args.recipe || typeof args.expectedDigest !== "string")
        throw new Error("Review an exact canonical Recipe and its previous digest.");
      const previous = recipes.list().recipes.find(item => item.recipeId === args.recipe.recipeId);
      if ((previous ? hash(JSON.stringify(previous)) : "absent") !== args.expectedDigest)
        throw new Error("Recipe changed; reread and review before writing.");
      return options.admission.run("ui", () => recipes.put(args.recipe));
    }
    if (operation === "action") return action(String(args.method || ""), args.params || {});
    throw new Error("Unsupported account system-application operation.");
  };
  return { api, action, python, review, projectSnapshot: projects.snapshot,
    get isBusy() { return reviewing || supervisor.isBusy || !!options.admission.status().detail; },
    status() { return { reviewing, supervisor: supervisor.status(), blocked: !!options.admission.status().detail }; },
    async drain() {
      if (reviewing) throw new Error("An account system human review or execution is active; nothing was implicitly cancelled.");
      await supervisor.drain();
      if (options.admission.status().detail) throw new Error("Account writer outcome is unknown; system drain is blocked.");
    },
    dispose() { closed = true; supervisor.dispose(); } };
}
