import * as path from "node:path";
import { DiagnosticLog } from "./diagnostic-log";
import { recordPerformanceMetrics } from "./performance-telemetry";
import type { AiBackend } from "../ai/ai";
import type { AccountGitHubSyncSnapshot } from "./account-github-sync-status";

export function createAccountPanelServices(options: {
  directory: string;
  configuration: { get<T>(key: string, fallback: T): T };
  hasApiKey(): boolean;
  githubSyncStatus?(): AccountGitHubSyncSnapshot;
}) {
  const diagnostics = new DiagnosticLog(path.join(options.directory, "diagnostics", "panel"), 2000, 200);
  const number = (value: unknown, maximum: number, integer = false): number => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > maximum
      || integer && !Number.isSafeInteger(value)) throw new Error("Invalid bounded panel telemetry value.");
    return value;
  };
  const summaryUnavailable = "Script summary generation and cache inspection are not migrated to this account owner. Configured HTTP models remain available in account-owned Chat.";
  return {
    githubSyncStatus() {
      if (!options.githubSyncStatus) throw new Error("Original GitHub Sync status inspection is unavailable.");
      return options.githubSyncStatus();
    },
    record(message: Record<string, any>): void {
      const fields: Record<string, string | number> = {};
      const metrics: Record<string, { value: number }> = {};
      let event: string;
      if (message.command === "webviewStartupTiming") {
        event = "webview.startup";
        for (const [field, metric] of [["scriptStartMs", "script"], ["firstPaintMs", "first_paint"],
          ["firstContentfulPaintMs", "first_contentful_paint"]]) {
          fields[field] = number(message[field], 3_600_000);
          metrics[`startup.webview_${metric}_ms`] = { value: Number(fields[field]) };
        }
      } else if (message.command === "webviewLibraryTiming") {
        event = "webview.libraries";
        fields.durationMs = number(message.durationMs, 3_600_000);
        fields.loaded = number(message.loaded, 32, true);
        fields.failed = number(message.failed, 32, true);
        metrics["startup.webview_libraries_ms"] = { value: fields.durationMs };
      } else if (message.command === "webviewDiagnostic") {
        if (!["error", "unhandledrejection", "heartbeat"].includes(message.kind)
          || message.message !== undefined && typeof message.message !== "string")
          throw new Error("Invalid bounded panel diagnostic.");
        event = "webview.diagnostic";
        fields.kind = message.kind;
        if (message.message) fields.message = message.message.slice(0, 1024);
      } else {
        throw new Error("Unsupported panel telemetry event.");
      }
      diagnostics.record(event, fields);
      if (Object.keys(metrics).length) {
        try { recordPerformanceMetrics(path.join(options.directory, "performance"), metrics); }
        catch (error) {
          diagnostics.record("webview.telemetry.persistenceFailed", {
            error: error instanceof Error ? error.message : "Performance metric persistence failed.",
          });
        }
      }
    },
    backends() {
      const providerValue = options.configuration.get<unknown>("apiChatProvider", "openai-compatible");
      const endpointValue = options.configuration.get<unknown>("aiEndpoint", "");
      const modelValue = options.configuration.get<unknown>("aiModel", "");
      const provider = typeof providerValue === "string" ? providerValue : "";
      const endpoint = typeof endpointValue === "string" ? endpointValue.trim() : "";
      const model = typeof modelValue === "string" ? modelValue.trim() : "";
      let invalid = typeof providerValue !== "string" || typeof endpointValue !== "string"
        || typeof modelValue !== "string" || model.length > 512 || endpoint.length > 8192
        || !["openai-compatible", "azure-openai", "vscode"].includes(provider);
      if (endpoint) {
        try {
          const parsed = new URL(endpoint);
          invalid ||= !["http:", "https:"].includes(parsed.protocol) || !!parsed.username || !!parsed.password;
        } catch { invalid = true; }
      }
      const nativeUnavailable = !["openai-compatible", "azure-openai"].includes(provider);
      const hasKey = !invalid && !nativeUnavailable && !!endpoint && options.hasApiKey();
      const backends: AiBackend[] = [];
      if (!invalid && !nativeUnavailable && endpoint && model) {
        const label = provider === "azure-openai" ? "Azure OpenAI" : "OpenAI-compatible";
        backends.push({ id: hasKey ? `${provider === "azure-openai" ? "azure" : "openai"}:${model}`
          : `${provider}:${model}:needkey`, label: `${label} · ${model}${hasKey ? "" : " (set API key)"}`,
          kind: provider as "openai-compatible" | "azure-openai", model });
      }
      return { backends, availability: {
        status: invalid ? "invalid" : nativeUnavailable ? "unavailable" : !endpoint || !model ? "unconfigured" : hasKey ? "configured" : "requires-credential",
        reason: invalid ? "Review invalid public provider settings in account-owned Chat."
          : nativeUnavailable ? "Native VS Code model providers are unavailable in the account Node Host."
          : !endpoint || !model ? "Configure an HTTP endpoint and model in account-owned Chat."
          : !hasKey ? "Attach or configure an explicitly reviewed account credential adapter." : "Configured account-owned HTTP provider.",
        summaryExecution: false, summaryReason: summaryUnavailable,
      } };
    },
    summaryUnavailable,
  };
}
