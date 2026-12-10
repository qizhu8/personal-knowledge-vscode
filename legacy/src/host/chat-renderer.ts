import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { chatPluginUiFiles } from "../chat/chat-plugin-ui";

export interface ChatPageOptions {
  assets: string;
  pluginUi?: string;
  cspSource: string;
  resource(filename: string): string;
  restoreNavigation?: boolean;
  template?: Buffer;
  presentationOnly?: boolean;
}

export function renderChatPage(options: ChatPageOptions): string {
  const pluginUi = options.pluginUi || options.assets;
  const ownAsset = (name: string) => chatPluginUiFiles.some(file => file === name);
  const resource = (name: string) => options.resource(path.join(ownAsset(name) ? pluginUi : options.assets, name));
  const assets: Record<string, string> = {
    cspSource: options.cspSource, nonce: randomBytes(18).toString("base64"),
    styles: resource("api-chat.css"), script: resource("api-chat.js"), icons: resource("codicon.css"),
    marked: resource("marked.umd.js"), purify: resource("purify.min.js"),
    katex: resource("katex.js"), katexStyles: resource("katex.css"), mermaid: resource("mermaid.js"),
    libraryScript: resource("api-chat-library.js"), retrievalScript: resource("chat-retrieval-flow.js"),
    hostHealthScript: resource("host-health.js"), hostHealthStyles: resource("host-health.css"),
    harnessScript: resource("agent-harness.js"), harnessStyles: resource("agent-harness.css"),
    visualizationScript: resource("chat-visualization.js"),
  };
  const html = options.template?.toString("utf8") ?? fs.readFileSync(path.join(pluginUi, "api-chat.html"), "utf8");
  if (!html.includes('id="pkm-chat-loading"') || !html.includes("{{hostHealthScript}}") || !html.includes("{{script}}"))
    throw new Error("The packaged PKM Chat HTML is damaged. Reinstall the extension.");
  for (const name of ["host-health.js", "api-chat.js", "api-chat-library.js", "api-chat.css", "codicon.css", "codicon.ttf"])
    fs.accessSync(path.join(ownAsset(name) ? pluginUi : options.assets, name), fs.constants.R_OK);
  if (options.presentationOnly && (html.match(/<meta name="pkm-presentation-only-producer"[^>]*>/g) || []).join()
    !== '<meta name="pkm-presentation-only-producer" content="pkm.presentation.render-only/v1:plain-text">')
    throw new Error("The reviewed Chat UI does not declare presentation-only rendering.");
  const enabled = options.presentationOnly
    ? html.replace(/<head>/i, '<head><meta name="pkm-presentation-only" content="pkm.presentation.render-only/v1">') : html;
  const template = options.restoreNavigation ? enabled.replace(/<html\b/i, '<html data-pkm-chat-refresh="true"') : enabled;
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => assets[key] || match);
}
