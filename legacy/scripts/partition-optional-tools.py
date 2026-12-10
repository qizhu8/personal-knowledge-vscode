import ast
import json
import sys

request = json.load(sys.stdin)
source = request["source"]
tree = ast.parse(source)
lines = source.splitlines(keepends=True)
research = {
    "list_papers", "list_research", "search_papers", "search_research",
    "get_paper", "get_research", "add_paper", "update_paper", "delete_paper", "paper_graph",
    "_paper", "_all_papers", "_paper_get", "_paper_resolver", "_paper_write",
    "_citation_counts", "_norm_cites", "_search_papers_legacy",
}
retrieval = {
    "get_knowledge", "get_script", "search_knowledge", "search_scripts",
    "retrieval_status", "retrieval_feedback",
}
parts = {"research": [], "retrieval": []}
ranges = []
for node in tree.body:
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        app = "research" if node.name in research else "retrieval" if node.name in retrieval else None
        if app:
            start = min([node.lineno] + [item.lineno for item in node.decorator_list]) - 1
            parts[app].append("".join(lines[start:node.end_lineno]))
            ranges.append([start, node.end_lineno, app])
    elif isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == "TOOLS" for target in node.targets):
        tools = ast.literal_eval(node.value)
        for app, names in (("research", research), ("retrieval", retrieval)):
            selected = {name: value for name, value in tools.items() if name in names}
            parts[app].append("TOOLS.update(" + repr(selected) + ")")
        core = {name: value for name, value in tools.items() if name not in research | retrieval}
        ranges.append([node.lineno - 1, node.end_lineno, "TOOLS = " + repr(core)])

for start, end, app in reversed(ranges):
    if app not in parts:
        lines[start:end] = [app + "\n"] + ["\n"] * (end - start - 1)
    else:
        lines[start:end] = ["\n"] * (end - start)
result = {"base": "".join(lines), "ranges": ranges, **{app: "\n\n".join(values) + "\n" for app, values in parts.items()}}
ast.parse(result["base"])
for app in parts:
    ast.parse(result[app])
json.dump(result, sys.stdout)
