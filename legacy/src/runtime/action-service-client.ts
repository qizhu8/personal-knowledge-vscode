import { execFile } from "node:child_process";
import * as path from "node:path";

/** Transport for the one canonical Python Action engine; authorization belongs to its real owner. */
export function invokeCanonicalActionService(options: {
  extensionPath: string; root: string; python: string; method: string; params: Record<string, unknown>;
  environment: NodeJS.ProcessEnv; timeout?: number;
  execute?(program: string, args: string[], input: string, timeout: number): Promise<string>;
}): Promise<any> {
  const args = [path.join(options.extensionPath, "resources/action_modules.py"), "--api", options.root];
  const input = JSON.stringify({ method: options.method, params: options.params });
  const parse = (stdout: string) => {
    let result: any;
    try { result = JSON.parse(stdout); } catch { throw new Error("Action service returned invalid JSON."); }
    if (result?.ok === false) throw new Error(result.error || "Action request failed.");
    return result;
  };
  if (options.execute) return options.execute(options.python, args, input, options.timeout || 30000).then(parse);
  return new Promise((resolve, reject) => {
    const child = execFile(options.python, args,
      { timeout: options.timeout || 30000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
        env: { ...options.environment, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" } }, (error, stdout) => {
        if (error) { reject(new Error(`Action service failed: ${error.message}`)); return; }
        try { resolve(parse(stdout)); } catch (failure) { reject(failure); }
      });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
