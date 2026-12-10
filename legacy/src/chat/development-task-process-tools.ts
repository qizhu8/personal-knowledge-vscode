import { createHash, randomUUID } from "node:crypto";
import type * as vscode from "vscode";
import type { ApiChatTool } from "./api-chat-client";
import { createBuiltinTools } from "./api-chat-tools";
import type { DevelopmentTaskExecutionGate } from "./development-task-contract";
import { startDevelopmentTaskChild } from "./development-task-harness";
import { withChatProcessCustody } from "./chat-process-tools";
import type { ChatExecutionContext } from "./execution-context";
import type { HostWriterAdmission } from "../runtime/host-writer-admission";

export const developmentTaskProcessToolNames = ["run_process", "process_get", "process_output", "process_cancel"] as const;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Private native producer adapter; no execution or completion capability is accepted from tool JSON. */
export function createDevelopmentTaskProcessTools(options: {
  gate: DevelopmentTaskExecutionGate;
  chatId: string;
  context: ChatExecutionContext;
  enabled: readonly string[];
  host: typeof vscode;
  processEvidenceDirectory: string;
  hostAdmission: HostWriterAdmission;
  assertCurrent(): void;
  authorize(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<boolean>;
}): ApiChatTool[] {
  const contextDigest = digest(options.context);
  const enabled = options.enabled.filter(name => (developmentTaskProcessToolNames as readonly string[]).includes(name));
  const current = () => {
    options.assertCurrent();
    if (digest(options.context) !== contextDigest) throw new Error("Development process execution context changed.");
    options.hostAdmission.assertCurrentRoot(options.context.knowledgeRoot);
  };
  return createBuiltinTools(enabled, options.host, undefined, undefined, undefined,
    options.context.workspacePaths.map(fsPath => ({ scheme: "file", fsPath })), options.processEvidenceDirectory).map(definition => ({
    ...definition,
    execute(args, signal) {
      current();
      const input = structuredClone(args), inputDigest = digest(input);
      const fence = () => {
        current();
        if (digest(input) !== inputDigest) throw new Error("Process inputs changed after immutable admission.");
      };
      return startDevelopmentTaskChild(options.gate, options.chatId, {
        kind: "tool", operationId: `native-process:${definition.name}:${randomUUID()}`,
        inputDigest: digest({ name: definition.name, input }), executionContextDigest: options.context.digest,
      }, scope => {
        let execution: ReturnType<typeof withChatProcessCustody<string>> | undefined;
        const admitted = options.hostAdmission.run("chat", () => {
          fence();
          execution = withChatProcessCustody({ ...scope, assertCurrent() { scope.assertCurrent(); fence(); } }, async () => {
            const tool = createBuiltinTools([definition.name], options.host, undefined, undefined,
              async name => {
                fence();
                const approved = await options.authorize(name, input, signal);
                scope.assertCurrent(); fence();
                return approved;
              }, options.context.workspacePaths.map(fsPath => ({ scheme: "file", fsPath })), options.processEvidenceDirectory)[0];
            return tool.execute(input, signal);
          });
          return execution.settled.then(value => {
            if (value.outcome === "unknown") options.hostAdmission.markUncertain(value.reason || "Native process drain is unknown.");
            return value;
          });
        });
        // Admission executes its callback synchronously or returns a rejection
        // without invoking it. Never start the producer on the rejected branch.
        return { result: execution ? execution.result : admitted.then(() => { throw new Error("Host process admission was denied."); }),
          settled: admitted };
      }).result;
    },
  }));
}
