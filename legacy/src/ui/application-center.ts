import * as vscode from "vscode";
import { createHash, randomBytes } from "crypto";
import { APPLICATION_IDS, CORE_APPLICATIONS, OPTIONAL_APPLICATIONS, configureApplicationPolicy,
  initialApplicationSelection, parseApplicationSelection, applicationEnabled } from "../runtime/application-policy";
import { localizedText } from "./localization";

const setting = "enabledApplications";
const migrationKey = "pkm.applications.initialized.v1";

export async function initializeApplicationCenter(context: vscode.ExtensionContext): Promise<void> {
  const configuration = vscode.workspace.getConfiguration("personalKnowledge");
  const explicit = configuration.inspect<string[]>(setting)?.globalValue;
  const existing = context.globalState.get<boolean>("setupComplete", false)
    || !!context.globalState.get<string>("lastStorePath", "")
    || context.globalState.get<boolean>("migratedToFiles", false);
  const initialized = context.globalState.get<boolean>(migrationKey, false);
  const selected = initialApplicationSelection(explicit, !initialized && existing);
  if (!initialized) {
    if (explicit === undefined && existing)
      await configuration.update(setting, selected, vscode.ConfigurationTarget.Global);
    await context.globalState.update(migrationKey, true);
  }
  configureApplicationPolicy(selected);
  let panel: vscode.WebviewPanel | undefined;
  let changing = false;
  const text = (key: string) => localizedText(context.extensionPath, `applications.${key}`);
  const snapshot = () => {
    const desired = parseApplicationSelection(vscode.workspace.getConfiguration("personalKnowledge").get(setting, []));
    return { revision: createHash("sha256").update(JSON.stringify(desired)).digest("hex"),
      core: CORE_APPLICATIONS.map((title, index) => ({ title: text(`core${index}`), fallback: title })),
      applications: OPTIONAL_APPLICATIONS.map(app => ({
        id: app.id, title: text(`${app.id}.title`), description: text(`${app.id}.description`),
        enabled: desired.includes(app.id), active: applicationEnabled(app.id),
      })), labels: Object.fromEntries(["title", "intro", "core", "optional", "enabled", "disabled", "pending", "enable", "disable", "reload", "reloadDetail", "search", "empty", "notice"]
        .map(key => [key, text(key)])) };
  };
  const publish = async () => { if (panel) await panel.webview.postMessage({ type: "state", ...snapshot() }); };
  context.subscriptions.push(
    vscode.commands.registerCommand("personalKnowledge.openApplications", () => {
      if (panel) { panel.reveal(); return; }
      panel = vscode.window.createWebviewPanel("personalKnowledge.applications", text("title"), vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
      const nonce = randomBytes(24).toString("base64");
      panel.webview.html = applicationCenterHtml(nonce);
      panel.onDidDispose(() => { panel = undefined; });
      panel.webview.onDidReceiveMessage(async (message: unknown) => {
        try {
          if (!message || typeof message !== "object" || Array.isArray(message)) throw new Error("Invalid Applications request.");
          const request = message as Record<string, unknown>;
          if (request.type === "ready") { await publish(); return; }
          if (request.type === "reload") {
            await vscode.commands.executeCommand("personalKnowledge.drainAndReloadCurrentHost");
            return;
          }
          if (request.type !== "toggle" || typeof request.id !== "string" || !APPLICATION_IDS.includes(request.id as typeof APPLICATION_IDS[number])
            || typeof request.enabled !== "boolean") throw new Error("Choose a supported optional application.");
          if (changing) throw new Error("An application selection is already being saved.");
          changing = true;
          try {
            const before = snapshot();
            if (request.revision !== before.revision) throw new Error("Application selection changed in another window. Review the refreshed list before changing it.");
            const ids = before.applications.filter(app => app.id === request.id ? request.enabled : app.enabled).map(app => app.id);
            await vscode.workspace.getConfiguration("personalKnowledge").update(setting, ids, vscode.ConfigurationTarget.Global);
          } finally { changing = false; }
          await publish();
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          void vscode.window.showErrorMessage(detail);
          if (panel) await panel.webview.postMessage({ type: "error", detail });
          await publish();
        }
      }, undefined, context.subscriptions);
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration(`personalKnowledge.${setting}`) || event.affectsConfiguration("personalKnowledge.uiLanguage")) void publish().catch(error => {
        void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
      });
    }),
    { dispose() { panel?.dispose(); panel = undefined; } },
  );
}

export function applicationCenterHtml(nonce: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
body{margin:0;padding:32px;color:var(--vscode-foreground);background:var(--vscode-editor-background);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size)}
main{max-width:1060px;margin:auto}header{border-bottom:1px solid var(--vscode-panel-border);padding-bottom:24px}
h1{font-size:30px;font-weight:600;margin:0 0 10px}h2{font-size:16px;margin:28px 0 14px}.muted,p{color:var(--vscode-descriptionForeground);line-height:1.6}
.core{display:flex;flex-wrap:wrap;gap:8px}.pill{padding:8px 12px;border:1px solid var(--vscode-panel-border);border-radius:4px}
.toolbar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin:24px 0}input{flex:1;min-width:200px;padding:9px;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}
article{padding:20px;border:1px solid var(--vscode-panel-border);border-radius:5px;display:flex;flex-direction:column}
article h3{margin:0;font-size:17px}article p{flex:1}.status{font-size:12px;margin:14px 0;color:var(--vscode-descriptionForeground)}
article[data-enabled="true"]{border-top:3px solid var(--vscode-focusBorder)}
button{padding:8px 12px;border:0;border-radius:3px;cursor:pointer;color:var(--vscode-button-foreground);background:var(--vscode-button-background)}
button:hover{background:var(--vscode-button-hoverBackground)}button:disabled{opacity:.5;cursor:wait}button:focus-visible,input:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
#error{color:var(--vscode-errorForeground)}#notice{border-left:3px solid var(--vscode-focusBorder);padding-left:14px;margin-top:24px}
</style></head><body><main><header><h1 id="title"></h1><p id="intro"></p></header><h2 id="coreTitle"></h2><div class="core" id="core"></div>
<div class="toolbar"><input id="search" type="search"><button id="reload"></button></div><p id="reloadDetail"></p>
<h2 id="optionalTitle"></h2><div id="error" role="alert"></div><div id="apps" class="grid"></div><p id="empty" hidden></p><p id="notice"></p></main>
<script nonce="${nonce}">
const api=acquireVsCodeApi();let state,busy=false;
const el=id=>document.getElementById(id);
function render(){if(!state)return;const l=state.labels;
for(const [id,key] of [['title','title'],['intro','intro'],['coreTitle','core'],['optionalTitle','optional'],['reload','reload'],['reloadDetail','reloadDetail'],['notice','notice'],['empty','empty']])el(id).textContent=l[key];
el('search').placeholder=l.search;el('search').setAttribute('aria-label',l.search);
el('core').replaceChildren(...state.core.map(item=>{const span=document.createElement('span');span.className='pill';span.textContent=item.title;return span;}));
const q=el('search').value.toLowerCase(),apps=state.applications.filter(app=>(app.title+' '+app.description).toLowerCase().includes(q));
el('empty').hidden=apps.length>0;el('apps').replaceChildren(...apps.map(app=>{const card=document.createElement('article');card.dataset.enabled=String(app.enabled);
const title=document.createElement('h3');title.textContent=app.title;const description=document.createElement('p');description.textContent=app.description;
const status=document.createElement('div');status.className='status';status.textContent=app.enabled!==app.active?l.pending:app.active?l.enabled:l.disabled;
const button=document.createElement('button');button.textContent=app.enabled?l.disable:l.enable;button.disabled=busy;button.setAttribute('aria-label',button.textContent+' '+app.title);
button.onclick=()=>{busy=true;el('error').textContent='';api.postMessage({type:'toggle',id:app.id,enabled:!app.enabled,revision:state.revision});render();};
card.append(title,description,status,button);return card;}));
el('reload').disabled=busy||state.applications.every(app=>app.enabled===app.active);}
el('search').oninput=render;el('reload').onclick=()=>api.postMessage({type:'reload'});
window.addEventListener('message',event=>{if(event.data.type==='state'){state=event.data;busy=false;render();}else if(event.data.type==='error'){busy=false;el('error').textContent=event.data.detail;render();}});
api.postMessage({type:'ready'});
</script></body></html>`;
}
