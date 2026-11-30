#!/usr/bin/env node
/* Post-build validation for the extension and browser Chatroom webviews. */
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const esbuild = require("esbuild");
const { runtimeRelative, writeCompatibilityBridges, verifyLayout } = require("./organize-source");

const distPath = path.join(__dirname, "..", "dist");
require("./build-chat-plugin").buildChatPlugin();
esbuild.buildSync({
  entryPoints: [path.join(__dirname, "..", "src", "runtime", "pkm-service-entry.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: path.join(distPath, "runtime", "pkm-service-entry.js"),
});
esbuild.buildSync({
  entryPoints: [path.join(__dirname, "..", "src", "webview", "chat-retrieval-flow-entry.js")],
  bundle: true, platform: "browser", format: "iife", minify: true,
  outfile: path.join(distPath, "webview", "chat-retrieval-flow.js"),
});
for (const name of ["api-chat-client", "api-chat-mcp", "api-chat-tools", "sync/github-sync-workbench"]) {
  const entry = path.join(distPath, runtimeRelative(`${name}.js`));
  esbuild.buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    format: "cjs",
    define: { navigator: "undefined" },
    external: ["vscode", `${distPath}/*`],
    allowOverwrite: true,
    outfile: entry,
  });
}
writeCompatibilityBridges(path.join(__dirname, ".."));
verifyLayout(path.join(__dirname, ".."), true);

fs.copyFileSync(
  path.join(path.dirname(require.resolve("dompurify")), "purify.min.js"),
  path.join(__dirname, "..", "dist", "webview", "purify.min.js"),
);

const { builtInRecipeInventory } = require(path.join(__dirname, "..", "dist", "workflows", "project-model.js"));
const systemRecipeInventory = {
  schema: "pkm.system-recipes.inventory/v1",
  recipes: builtInRecipeInventory(),
};
fs.writeFileSync(
  path.join(__dirname, "..", "dist", "system-recipes.inventory.json"),
  `${JSON.stringify(systemRecipeInventory, null, 2)}\n`,
);

esbuild.buildSync({
  entryPoints: [path.join(__dirname, "..", "src", "subscriptions/subscription-mqtt-client.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  define: { navigator: "undefined" },
  outfile: path.join(__dirname, "..", "dist", "subscriptions/subscription-mqtt-client.js"),
});
if (/\bnavigator\b/.test(fs.readFileSync(path.join(__dirname, "..", "dist", "subscriptions/subscription-mqtt-client.js"), "utf8"))) {
  throw new Error("subscription MQTT bundle must not access VS Code's migrated Node navigator global");
}

esbuild.buildSync({
  entryPoints: [path.join(__dirname, "..", "src", "subscriptions/subscription-ip-policy.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: path.join(__dirname, "..", "dist", "subscriptions/subscription-ip-policy.js"),
});

const htmlPath = path.join(__dirname, "..", "dist", "webview", "panel.html");
let html = fs.readFileSync(htmlPath, "utf-8");

// 1. Strip blocking hljs CDN script tag
html = html.replace(
  /<script src="https:\/\/cdnjs\.cloudflare\.com\/[^"]*highlight[^"]*"><\/script>/,
  ""
);
fs.writeFileSync(htmlPath, html);

// 2. Syntax-check the extracted panel application script.
try {
  const panelJsPath = path.join(__dirname, "..", "dist", "webview", "panel.js");
  new vm.Script(fs.readFileSync(panelJsPath, "utf-8"), { filename: "panel.js" });
  if (!html.includes('href="%%PANEL_CSS%%"') || !html.includes('src="%%PANEL_JS%%"')) {
    throw new Error("panel.html is missing panel CSS/JS placeholders");
  }
  if (/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>/.test(html) || /<style(?:\s[^>]*)?>/.test(html)) {
    throw new Error("panel.html must not contain inline JavaScript or CSS");
  }
  const panelCss = fs.readFileSync(path.join(__dirname, "..", "dist", "webview", "panel.css"), "utf-8");
  if (!/#chat-active\.hidden\s*\{\s*display\s*:\s*none\s*\}/.test(panelCss)) {
    throw new Error("panel.css must hide #chat-active when no Chatroom is active");
  }
  const panelJs = fs.readFileSync(panelJsPath, "utf-8");
  if (!html.includes('data-workspace="help"') || !html.includes('codicon-question') ||
      !panelJs.includes("function showHelpTab") || !panelJs.includes("function copyHelpRequest")) {
    throw new Error("PKM Help must expose its question-mark workspace and bundled guide renderer");
  }
  for (const language of ["en", "zh-hans"]) {
    const guide = fs.readFileSync(path.join(__dirname, "..", "resources", "help", `${language}.md`), "utf8");
    if (!guide.trim() || !guide.includes("```agent")) throw new Error(`PKM Help guide ${language} is incomplete`);
  }
  if (/chat-hosted-actions|chatCopyActiveInvite|chatOpenActiveBrowser|chatRotateActiveKey/.test(panelJs)) {
    throw new Error("active Chatroom header must not duplicate Hub Invite/Browser/Key actions");
  }
  if (!html.includes("mcp-setup-action") || !panelJs.includes("function mcpSetupAction") ||
      !panelJs.includes("selectSettingsSubtab('mcp', 'mcp')") || !panelJs.includes("mcpRuntimeProgressHtml") ||
      !panelJs.includes("resumeIntegrationGuide")) {
    throw new Error("MCP guidance must expose state-driven setup, visible targets, retained progress and recovery");
  }
  if (!html.includes('data-tab="servers">Servers</button>') || html.includes('data-tab="servers">🖥')) {
    throw new Error("Servers menu tab must use text only, without a leading icon");
  }
  if (!html.includes('data-tab="mcp">General &amp; MCP</button>') || !panelJs.includes("mcp-account-registration") ||
      /pkmSkillInject|copyAgencyInstall|copyMcpInstructions|mcp-install-code/.test(panelJs)) {
    throw new Error("MCP settings must use account registration without legacy injection or installation prompts");
  }
  if (!panelJs.includes('id="chat-composer"') || !panelJs.includes('id="chat-recipient-chips"') ||
      !panelJs.includes("function chatComposerRecipientNames") || !panelJs.includes("chatDefaultRecipientNames") ||
      !panelJs.includes("chatStructuredRecipientNames")) {
    throw new Error("Chat composer must expose unified To chips with inherited, manual, and mentioned recipients");
  }
  if (!panelJs.includes("chat.active?.selfHost ? [{ name: 'all'")) {
    throw new Error("Extension Chatroom must show @all in the mention picker only to the Host");
  }
  if (panelJs.includes('id="chat-response-required"') || !panelJs.includes("a.selfHost ? 'Close Room' : 'Leave Room'")) {
    throw new Error("Chatroom UI must infer reply intent automatically and distinguish Host Close from guest Leave");
  }
  if (!panelJs.includes("function chatActiveRoomMenu") || !panelJs.includes("function chatStoredRoomMenu") ||
      !panelJs.includes("chatRehostStoredRoom") || !panelJs.includes("chatDeleteStoredRoom")) {
    throw new Error("Chatroom right-click menus must expose active and Stored Room actions");
  }
  const extensionJs = fs.readFileSync(path.join(__dirname, "..", "dist", "extension.js"), "utf-8");
  if (!extensionJs.includes("Regenerate Server Code") || !extensionJs.includes("offerMcpServerRegeneration")) {
    throw new Error("extension must offer direct MCP server-code regeneration");
  }
  const browserSource = fs.readFileSync(path.join(__dirname, "..", "src", "chatroom/chatroom-browser.ts"), "utf-8");
  if (!browserSource.includes("selfMember&&selfMember.host") || !browserSource.includes('host?host.user:"all"') ||
      !browserSource.includes("selfMember&&selfMember.host?[{name:\"all\"")) {
    throw new Error("Browser Chatroom must reserve @all for Hosts and default guest replies to the Host");
  }
  const extensionTs = fs.readFileSync(path.join(__dirname, "..", "src", "extension.ts"), "utf-8");
  const packageJson = fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf-8");
  for (const command of ["openHostedRoomItem", "renameHostedRoom", "closeHostedRoom", "deleteHostedRoom"]) {
    if (!packageJson.includes(`personalKnowledge.${command}`) || !extensionTs.includes(`personalKnowledge.${command}`)) {
      throw new Error(`Hosted Room navigation command is missing: ${command}`);
    }
  }
  if (!extensionTs.includes("this.hub?.adminRooms().find") ||
      !extensionTs.includes("!!rc.roomId && room.roomId === rc.roomId") ||
      !extensionTs.includes("!rc.roomId && rc.selfHost && ChatHub.canonRoom(room.room) === ChatHub.canonRoom(rc.room)") ||
      !extensionTs.includes("await this.hub.adminCloseRoom(locallyHosted.roomId)") ||
      !extensionTs.includes("await this.refreshStoredRooms()")) {
    throw new Error("Host Close must use durable Hub ownership and refresh Stored Rooms immediately");
  }
  const roomIdentityTs = fs.readFileSync(path.join(__dirname, "..", "src", "chatroom/chat-room-identity.ts"), "utf-8");
  if (!roomIdentityTs.includes('if (roomId) return `room:${roomId}`') ||
      !roomIdentityTs.includes("new URL(url).hostname") ||
      !extensionTs.includes("return chatRoomIdentity(url, room, roomId)") ||
      !extensionTs.includes("item.roomId === opts.roomId")) {
    throw new Error("Chatroom navigation must deduplicate by Room UUID or host+name without port");
  }
  if (extensionTs.includes("Type ${roomName} to delete") ||
      !extensionTs.includes('"Delete Data Permanently"') ||
      !extensionTs.includes("Final confirmation: permanently delete")) {
    throw new Error("Stored Room deletion must use two click confirmations without typed-name matching");
  }
  const previewOnlyBranches = extensionTs.match(/\? \{ serverPath: mcpStatus\(\)\.serverPath, configSnippet: combinedMcpRegistry\(\) \}/g) || [];
  const tsCompiler = require("typescript");
  const extensionSyntax = tsCompiler.createSourceFile("extension.ts", extensionTs, tsCompiler.ScriptTarget.Latest, true);
  const providerResolvers = [];
  const findProviderResolver = node => {
    if (tsCompiler.isPropertyAssignment(node) && node.name.getText(extensionSyntax) === "resolveMcpServerDefinition") providerResolvers.push(node.initializer);
    tsCompiler.forEachChild(node, findProviderResolver);
  };
  findProviderResolver(extensionSyntax);
  const resolutionCalls = [];
  const collectResolutionCalls = node => {
    if (tsCompiler.isCallExpression(node)) resolutionCalls.push(node.expression.getText(extensionSyntax));
    tsCompiler.forEachChild(node, collectResolutionCalls);
  };
  if (providerResolvers.length === 1) collectResolutionCalls(providerResolvers[0]);
  const allowedResolutionCalls = new Set(["createDefinition", "readAccountMcpBinding", "fs.realpathSync", "getStorePath"]);
  if (previewOnlyBranches.length !== 1 ||
      !extensionTs.includes('case "generateMcp":\n    case "generateChatMcp":') ||
      providerResolvers.length !== 1 || !resolutionCalls.includes("createDefinition") ||
      resolutionCalls.some(name => !allowedResolutionCalls.has(name))) {
    throw new Error("MCP preview/provider resolution must not regenerate server code implicitly");
  }
  if (!extensionTs.includes('new PkTreeItem("General & MCP", "root-mcp"')
      || !extensionTs.includes('this._panelPage("Router", "page-skill-router"')
      || !extensionTs.includes('new PkTreeItem("Network & Sharing", "root-subscriptions"')) {
    throw new Error("Settings navigation must expose General & MCP, Router, and Network & Sharing");
  }
  console.log("post-build: hljs CDN removed, panel.js syntax OK");
} catch (e) {
  console.error("post-build: PANEL SCRIPT ERROR —", e.message);
  process.exit(1);
}

// 3. Syntax-check the chat browser-view HTML (generated at runtime in chatroom.ts,
//    so it never reaches panel.html's check — a stray edit there kills the page).
try {
  const { browserViewHtml } = require(path.join(__dirname, "..", "dist", "chatroom/chatroom.js"));
  const bv = browserViewHtml();
  const bvScripts = [...bv.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  for (const s of bvScripts) new vm.Script(s[1], { filename: "browser-view:inline" });
  console.log("post-build: browser-view script syntax OK");
} catch (e) {
  console.error("post-build: BROWSER-VIEW SCRIPT SYNTAX ERROR —", e.message);
  process.exit(1);
}

const { validateUiArtifacts } = require("./verify-ui-artifacts");
const uiArtifactCount = validateUiArtifacts(path.join(__dirname, ".."));
console.log(`post-build: ${uiArtifactCount} required UI artifacts OK`);

const { createHash } = require("crypto");
const rootPath = path.join(__dirname, "..");
const buildFiles = {};
function fingerprintDirectory(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
    if (["__pycache__", ".pytest_cache", "screenshots", ".chat_cids.json", "build-info.json"].includes(entry.name) || entry.name.startsWith("_demo") || /\.(map|exe)$/.test(entry.name)) continue;
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) fingerprintDirectory(filename);
    else if (entry.isFile()) buildFiles[path.relative(rootPath, filename).split(path.sep).join("/")] = createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
  }
}
fingerprintDirectory(distPath);
fingerprintDirectory(path.join(rootPath, "resources"));
fingerprintDirectory(path.join(rootPath, "modules", "pkm-memory-engine", "src"));
buildFiles["package.json"] = createHash("sha256").update(fs.readFileSync(path.join(rootPath, "package.json"))).digest("hex");
const buildId = createHash("sha256").update(JSON.stringify(buildFiles)).digest("hex");
fs.writeFileSync(path.join(distPath, "build-info.json"), JSON.stringify({
  schema: "pkm.extension-build/v1", version: require("../package.json").version,
  buildId, builtAt: new Date().toISOString(), files: buildFiles,
}, null, 2));
console.log(`post-build: runtime build ${buildId.slice(0, 12)}`);
