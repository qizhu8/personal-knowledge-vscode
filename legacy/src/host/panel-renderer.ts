import * as fs from "node:fs";
import * as path from "node:path";
import { loadLocaleCatalogs, loadLocaleManifest, resolveUiLanguage } from "../ui/localization";

export interface PanelRendererOptions {
  extensionPath: string;
  assets: string;
  knowledgeRoot: string;
  privateStorage: string;
  cspSource: string;
  version: string;
  language: string;
  languageSetting: string;
  applications: { disabledTabs: string[]; visualization: boolean; disabledMessage: string; knowledgeContentEditor?: "inline" };
  resource(filename: string): string;
}

/** One canonical panel presentation, with resources/localization supplied by its real owner. */
export function renderPanelPage(options: PanelRendererOptions): string {
  const asset = (filename: string) => options.resource(path.join(options.assets, filename));
  const resources: Record<string, string> = {
    PANEL_JS: "panel.js", PANEL_CSS: "panel.css", HOST_HEALTH_JS: "host-health.js", HOST_HEALTH_CSS: "host-health.css",
    AGENT_HARNESS_CSS: "agent-harness.css", CODICON_CSS: "codicon.css", MARKED_SRC: "marked.umd.js",
    HLJS_SRC: "hljs.js", HLJS_CSS: "hljs.css", KATEX_SRC: "katex.js", KATEX_CSS: "katex.css",
    CYTOSCAPE_SRC: "cytoscape.js", MERMAID_SRC: "mermaid.js", FORCEGRAPH3D_SRC: "forcegraph3d.js",
  };
  const replacements: Record<string, string> = {
    CSP_SOURCE: options.cspSource, PKM_VERSION: options.version,
    SKILLS_BASE: options.resource(path.join(options.knowledgeRoot, "skills")),
    NOTES_BASE: options.resource(path.join(options.knowledgeRoot, "notes")),
    PAPERS_BASE: options.resource(path.join(options.knowledgeRoot, "papers")),
    SUBSCRIPTIONS_BASE: options.resource(path.join(options.privateStorage, "subscriptions/cache")),
    I18N_PAYLOAD_B64: Buffer.from(JSON.stringify({
      setting: options.languageSetting,
      resolved: resolveUiLanguage(options.languageSetting, options.language, options.extensionPath),
      locales: loadLocaleManifest(options.extensionPath).locales,
      catalogs: loadLocaleCatalogs(options.extensionPath),
    }), "utf8").toString("base64"),
    ...Object.fromEntries(Object.entries(resources).map(([name, filename]) => [name,
      name === "MARKED_SRC" && !fs.existsSync(path.join(options.assets, filename))
        ? options.resource(path.join(options.extensionPath, "node_modules/marked/lib/marked.umd.js")) : asset(filename)])),
  };
  const applications = Buffer.from(JSON.stringify(options.applications)).toString("base64");
  return fs.readFileSync(path.join(options.assets, "panel.html"), "utf8")
    .replace("<head>", `<head><meta name="pkm-applications" content="${applications}">`)
    .replace(/%%([A-Z0-9_]+)%%/g, (original, name: string) => replacements[name] ?? original);
}
