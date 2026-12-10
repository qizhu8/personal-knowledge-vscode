"""Account transport for the shipped Recipe runtime, not a second executor."""

import copy
import hashlib
import json
import os
import sys
from pathlib import Path

from fastmcp import FastMCP
import recipe_runtime as runtime


METHODS = {
    "recipe_run_start", "recipe_run_get", "recipe_run_next",
    "recipe_run_progress", "recipe_run_report", "recipe_run_submit_input",
}


def _file_pin(value, executable=False):
    source = Path(value)
    if not source.is_absolute() or not source.is_file():
        raise ValueError("An existing absolute Recipe file/executable is required: " + str(value))
    actual = source.resolve(strict=True)
    stat = actual.stat()
    if executable and (not os.access(source, os.X_OK) or stat.st_mode & 0o022):
        raise ValueError("Recipe executable must be executable and protected from group/other writes.")
    return {"path": str(source), "realpath": str(actual),
            "sha256": hashlib.sha256(actual.read_bytes()).hexdigest(),
            "identity": [stat.st_dev, stat.st_ino]}


def inspect_request(store, registry, method, params):
    if method not in METHODS:
        raise ValueError("Unsupported account Recipe operation.")
    if params.get("autonomous"):
        raise ValueError("Autonomous Recipe execution requires separately bound per-process authority.")
    if method == "recipe_run_start":
        recipe = runtime._recipe_by_id(store, params["recipe_id"], params.get("project_id", ""))
        definition, bindings = runtime._validate_definition(recipe)
        if params.get("expected_revision") != recipe.get("revision") or params.get("expected_digest") != recipe.get("executableDigest"):
            raise ValueError("Review the exact current Recipe revision and executable digest.")
        command = str(params.get("command_id", ""))
        run_id = "recipe_run_" + hashlib.sha256(command.encode("utf-8")).hexdigest()[:24]
        run_path, _ = runtime._run_paths(store, run_id)
        if run_path.exists():
            raise ValueError("Recipe start identity already exists; no command was replayed.")
        run = runtime._new_run(recipe, definition, bindings,
                               json.loads(params.get("inputs_json", "{}")), run_id,
                               params.get("project_id", ""))
        # Timestamps are execution results, not stable review inputs.
        run.pop("createdAt", None)
        run.pop("updatedAt", None)
        source = recipe
    else:
        run_path, _ = runtime._run_paths(store, params["run_id"])
        run = runtime._load_run(run_path)
        source = copy.deepcopy(run)
    if run.get("automation"):
        raise ValueError("An autonomously owned Recipe cannot be adopted into this account invocation.")
    if method != "recipe_run_get":
        command = str(params.get("command_id", ""))
        if not command.strip():
            raise ValueError("A fresh explicit command_id is required.")
        if command in run.get("receipts", {}):
            raise ValueError("Recipe command identity was already consumed; no replay was attempted.")
    plans = []
    for node in run["definition"]["spec"]["nodes"]:
        kind = runtime._execution_kind(node)
        if kind not in {runtime.COMMAND_NODE_KIND, runtime.SCRIPT_NODE_KIND, runtime.HUMAN_GATE_NODE_KIND, "pkm.step.noop/v1"}:
            raise ValueError("Recipe node requires an unavailable account session adapter: " + kind)
        if kind in {runtime.HUMAN_GATE_NODE_KIND, "pkm.step.noop/v1"}:
            continue
        prepared = copy.deepcopy(run)
        record = prepared["nodes"][node["nodeId"]]
        if record.get("state") == "pending":
            record["attempt"] = int(prepared.get("nodeAttemptCounts", {}).get(node["nodeId"], 0)) + 1
        spec_path, result_path, spec, script_path, script = runtime._prepare_command(store, prepared, node, registry)
        if spec.get("preflightError"):
            raise ValueError(spec["preflightError"])
        program = _file_pin(spec["program"], executable=True)
        cwd = Path(spec.get("cwd") or os.getcwd())
        if not cwd.is_absolute() or not cwd.is_dir():
            raise ValueError("An existing absolute Recipe working directory is required.")
        cwd_stat = cwd.stat()
        files = []
        for argument in spec["args"]:
            candidate = Path(argument)
            if not candidate.is_absolute():
                candidate = cwd / candidate
            if candidate != script_path and candidate.is_file():
                files.append(_file_pin(candidate))
        plans.append({"nodeId": node["nodeId"], "spec": spec, "program": program,
                      "cwd": {"path": str(cwd), "realpath": str(cwd.resolve()),
                              "identity": [cwd_stat.st_dev, cwd_stat.st_ino]},
                      "files": files, "script": script, "specPath": str(spec_path), "resultPath": str(result_path)})
    inspection = {"method": method, "params": params, "source": source, "runId": run["runId"],
                  "inputs": run["inputs"], "plans": plans,
                  "registry": registry.read_text(encoding="utf-8") if registry.exists() else None,
                  "notice": "One explicit canonical operation, no automatic replay or autonomous chain. "
                            "Commands run with your OS permissions; this is not a sandbox."}
    return inspection, runtime._fingerprint(inspection)


def main():
    store, registry = Path(sys.argv[1]), Path(sys.argv[2])
    os.chdir(store)
    request = json.load(sys.stdin)
    method, params = request["method"], request.get("params", {})
    inspection, digest = inspect_request(store, registry, method, params)
    if request.get("inspect") is True:
        print(runtime._json({"ok": True, "inspection": inspection, "snapshotHash": digest}))
        return
    if digest != request.get("snapshotHash"):
        raise ValueError("Recipe source, Run, environment, program or file changed after review.")
    tools = runtime.register_recipe_tools(FastMCP("account-canonical-recipe"), store,
                                          environments_registry=registry)
    result = json.loads(tools[method](**params))
    print(runtime._json(result))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(runtime._json({"ok": False, "error": {"code": "account-recipe-rejected", "message": str(error)}}))
