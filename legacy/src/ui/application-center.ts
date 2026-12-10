import * as vscode from "./browser-vscode";
import { createHash, randomBytes } from "crypto";
import { APPLICATION_IDS, CORE_APPLICATIONS, SYSTEM_APPLICATIONS, OPTIONAL_APPLICATIONS, configureApplicationPolicy,
  initialApplicationSelection, migrateApplicationRuntimeSelection, parseApplicationSelection, applicationEnabled } from "../runtime/application-policy";
import { localizedText } from "./localization";
import type { PluginCenterController } from "../plugins/vscode";

const setting = "enabledApplications";
const migrationKey = "pkm.applications.initialized.v1";
const runtimeMigrationKey = "pkm.applications.runtime-boundary.v1";

export async function initializeApplicationCenter(context: vscode.ExtensionContext, plugins?: PluginCenterController,
  openBundled?: (id: string) => Promise<void>): Promise<{ attachPanel(panel: vscode.WebviewPanel): void }> {
  const configuration = vscode.workspace.getConfiguration("personalKnowledge");
  const explicit = configuration.inspect<string[]>(setting)?.globalValue;
  const existing = context.globalState.get<boolean>("setupComplete", false)
    || !!context.globalState.get<string>("lastStorePath", "")
    || context.globalState.get<boolean>("migratedToFiles", false);
  const initialized = context.globalState.get<boolean>(migrationKey, false);
  const runtimeInitialized = context.globalState.get<boolean>(runtimeMigrationKey, false);
  const initial = initialApplicationSelection(explicit, !initialized && existing);
  const selected = !runtimeInitialized && (initialized || existing)
    ? migrateApplicationRuntimeSelection(initial) : initial;
  if (explicit !== undefined && JSON.stringify(explicit) !== JSON.stringify(selected)
    || explicit === undefined && (!initialized && existing || selected.length > 0))
    await configuration.update(setting, selected, vscode.ConfigurationTarget.Global);
  if (!runtimeInitialized) await context.globalState.update(runtimeMigrationKey, true);
  if (!initialized) {
    await context.globalState.update(migrationKey, true);
  }
  configureApplicationPolicy(selected);
  let panel: vscode.WebviewPanel | undefined;
  const views = new Set<vscode.WebviewPanel>();
  let changing = false;
  const text = (key: string) => localizedText(context.extensionPath, `applications.${key}`);
  const snapshot = () => {
    const desired = parseApplicationSelection(vscode.workspace.getConfiguration("personalKnowledge").get(setting, []));
    const external = plugins?.snapshot();
    return { revision: createHash("sha256").update(JSON.stringify({ desired, plugins: external?.revision })).digest("hex"),
      pluginRevision: external?.revision,
      pluginError: external?.error,
      busy: changing,
      external: external?.items || [],
      bundled: openBundled ? SYSTEM_APPLICATIONS.map(id => ({
        id, title: text(`${id === "automation" ? id : `plugins.${id}`}.title`),
        description: text(`${id === "automation" ? id : `plugins.${id}`}.description`),
        runtime: text(`plugins.${id === "chat" ? "chatRuntime" : "legacyRuntime"}`),
      })) : [],
      pluginLabels: Object.fromEntries(["title", "install", "create", "local", "official", "manage", "run", "update", "remove", "rollback",
        "all", "enabledFilter", "disabledFilter", "filter", "error", "digest", "version", "trustNotice"]
        .map(key => [key, text(`plugins.${key}`)])),
      core: CORE_APPLICATIONS.map((title, index) => ({ title: text(`core${index}`), fallback: title })),
      applications: OPTIONAL_APPLICATIONS.map(app => ({
        id: app.id,
        title: app.id === "research" || app.id === "retrieval" ? app.title : text(`${app.id}.title`),
        description: app.id === "research" || app.id === "retrieval" ? app.description : text(`${app.id}.description`),
        enabled: desired.includes(app.id), active: applicationEnabled(app.id),
      })), labels: Object.fromEntries(["title", "intro", "core", "optional", "enabled", "disabled", "pending", "enable", "disable", "reload", "reloadDetail", "search", "empty", "notice"]
        .map(key => [key, text(key)])) };
  };
  const publish = async () => { const state = { type: "state", ...snapshot() }; await Promise.all([...views].map(view => view.webview.postMessage(state))); };
  const attachPanel = (target: vscode.WebviewPanel) => {
      views.add(target);
      const nonce = randomBytes(24).toString("base64");
      target.webview.html = applicationCenterHtml(nonce);
      target.onDidDispose(() => { views.delete(target); if (panel === target) panel = undefined; });
      target.webview.onDidReceiveMessage(async (message: unknown) => {
        try {
          if (!message || typeof message !== "object" || Array.isArray(message)) throw new Error("Invalid Applications request.");
          const request = message as Record<string, unknown>;
          if (request.type === "ready") { await publish(); return; }
          if (request.type === "bundled.open" && openBundled && typeof request.id === "string"
            && SYSTEM_APPLICATIONS.some(id => id === request.id)) {
            await openBundled(request.id); return;
          }
          if (request.type === "reload") {
            await vscode.commands.executeCommand("personalKnowledge.drainAndReloadCurrentHost");
            return;
          }
          if (typeof request.type === "string" && request.type.startsWith("plugin.") && plugins) {
            if (request.revision !== snapshot().revision || typeof request.pluginRevision !== "string")
              throw new Error(text("plugins.stale"));
            if (changing) throw new Error(text("plugins.busy"));
            changing = true;
            try {
              await plugins.action(request.type, typeof request.id === "string" ? request.id : undefined,
                request.pluginRevision, typeof request.command === "string" ? request.command : undefined,
                typeof request.enabled === "boolean" ? request.enabled : undefined);
            } finally { changing = false; }
            await publish(); return;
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
          await target.webview.postMessage({ type: "error", detail });
          await publish();
        }
      }, undefined, context.subscriptions);
  };
  context.subscriptions.push(
    vscode.commands.registerCommand("personalKnowledge.openApplications", () => {
      if (panel) { panel.reveal(); return; }
      panel = vscode.window.createWebviewPanel("personalKnowledge.applications", text("title"), vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] });
      attachPanel(panel);
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration(`personalKnowledge.${setting}`) || event.affectsConfiguration("personalKnowledge.uiLanguage")) void publish().catch(error => {
        void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
      });
    }),
    { dispose() { for (const view of views) view.dispose(); views.clear(); panel = undefined; } },
    ...(plugins ? [plugins.subscribe(() => {
      void publish().catch(error => { void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error)); });
    })] : []),
  );
  return { attachPanel };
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
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr));gap:14px}
article{padding:20px;border:1px solid var(--vscode-panel-border);border-radius:5px;display:flex;flex-direction:column}
article h3{margin:0;font-size:17px}article p{flex:1}.status{font-size:12px;margin:14px 0;color:var(--vscode-descriptionForeground)}
article[data-enabled="true"]{border-top:3px solid var(--vscode-focusBorder)}
button{padding:8px 12px;border:0;border-radius:3px;cursor:pointer;color:var(--vscode-button-foreground);background:var(--vscode-button-background)}
button:hover{background:var(--vscode-button-hoverBackground)}button:disabled{opacity:.5;cursor:wait}button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
#error,.fault{color:var(--vscode-errorForeground)}#notice{border-left:3px solid var(--vscode-focusBorder);padding-left:14px;margin-top:24px}
.actions{display:flex;flex-wrap:wrap;gap:8px}.secondary{color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}
article,article p,details{min-width:0;overflow-wrap:anywhere}summary{cursor:pointer}.badge{font-size:11px;letter-spacing:.04em;color:var(--vscode-descriptionForeground);margin-bottom:10px}
select{max-width:100%;padding:8px;color:var(--vscode-dropdown-foreground);background:var(--vscode-dropdown-background);border:1px solid var(--vscode-dropdown-border)}
@media(max-width:480px){body{padding:18px}h1{font-size:25px}input{min-width:0;width:100%;box-sizing:border-box}.toolbar{align-items:stretch}.toolbar input{flex-basis:100%}article{padding:16px}}
</style></head><body><main><header><h1 id="title"></h1><p id="intro"></p></header><h2 id="coreTitle"></h2><div class="core" id="core"></div>
<div class="toolbar"><input id="search" type="search"><select id="filter"></select><button id="install"></button><button id="create"></button><button id="reload"></button></div><p id="reloadDetail"></p>
<div id="error" role="alert"></div><h2 id="bundledTitle"></h2><div id="bundled-apps" class="grid"></div>
<h2 id="optionalTitle"></h2><div id="apps" class="grid"></div><h2 id="externalTitle"></h2><div id="external-apps" class="grid"></div>
<p id="empty" hidden></p><p id="trustNotice"></p><p id="notice"></p></main>
<script nonce="${nonce}">
const api=globalThis.PkmWebviewApi||acquireVsCodeApi();let state,busy=false;
const el=id=>document.getElementById(id);
const node=(tag,text,className)=>{const element=document.createElement(tag);if(text!==undefined)element.textContent=text;if(className)element.className=className;return element;};
function submit(type,fields={}){busy=true;el('error').textContent='';api.postMessage({type,...fields,revision:state.revision,pluginRevision:state.pluginRevision});render();}
function action(label,work,secondary=false){const button=node('button',label,secondary?'secondary':undefined);button.disabled=busy;button.onclick=work;return button;}
function render(){if(!state)return;const l=state.labels;
for(const [id,key] of [['title','title'],['intro','intro'],['coreTitle','core'],['optionalTitle','optional'],['reload','reload'],['reloadDetail','reloadDetail'],['notice','notice'],['empty','empty']])el(id).textContent=l[key];
el('search').placeholder=l.search;el('search').setAttribute('aria-label',l.search);
el('core').replaceChildren(...state.core.map(item=>{const span=document.createElement('span');span.className='pill';span.textContent=item.title;return span;}));
const p=state.pluginLabels,filter=el('filter').value||'all';
el('filter').setAttribute('aria-label',p.filter);el('filter').replaceChildren(...[['all',p.all],['enabled',p.enabledFilter],['disabled',p.disabledFilter],['local',p.local]].map(([value,label])=>{const option=node('option',label);option.value=value;return option;}));el('filter').value=filter;
el('install').textContent=p.install;el('install').disabled=busy||!!state.pluginError;el('install').hidden=!state.pluginRevision;
el('create').textContent=p.create;el('create').disabled=busy||!!state.pluginError;el('create').hidden=!state.pluginRevision;
el('bundledTitle').textContent=p.official;el('externalTitle').textContent=p.local;el('trustNotice').textContent=p.trustNotice;
const q=el('search').value.toLowerCase(),matches=app=>(app.title+' '+app.description+' '+(app.id||'')).toLowerCase().includes(q);
const apps=state.applications.filter(app=>matches(app)&&filter!=='local'&&(filter==='all'||(filter==='enabled')===app.enabled));
const bundled=(state.bundled||[]).filter(app=>matches(app)&&(filter==='all'||filter==='enabled'));
el('bundledTitle').hidden=!bundled.length;el('bundled-apps').replaceChildren(...bundled.map(app=>{const card=node('article');card.append(node('span',p.official,'badge'),node('h3',app.title),node('p',app.description),node('div',app.runtime,'status'),action(p.manage,()=>api.postMessage({type:'bundled.open',id:app.id})));return card;}));
const external=(state.external||[]).filter(app=>matches(app)&&(filter==='all'||filter==='local'||(filter==='enabled')===app.enabled));
el('externalTitle').hidden=!external.length;el('optionalTitle').hidden=!apps.length;
el('empty').hidden=apps.length+bundled.length+external.length>0;el('apps').replaceChildren(...apps.map(app=>{const card=document.createElement('article');card.dataset.enabled=String(app.enabled);
const title=document.createElement('h3');title.textContent=app.title;const description=document.createElement('p');description.textContent=app.description;
const status=document.createElement('div');status.className='status';status.textContent=app.enabled!==app.active?l.pending:app.active?l.enabled:l.disabled;
const button=document.createElement('button');button.textContent=app.enabled?l.disable:l.enable;button.disabled=busy;button.setAttribute('aria-label',button.textContent+' '+app.title);
button.onclick=()=>submit('toggle',{id:app.id,enabled:!app.enabled});
card.append(title,description,status,button);return card;}));
el('external-apps').replaceChildren(...external.map(app=>{const card=node('article');card.dataset.enabled=String(app.enabled);card.dataset.pluginId=app.id;
card.append(node('span',p.local+' · '+app.version,'badge'),node('h3',app.title),node('p',app.description),node('div',app.pending?l.pending:app.active?l.enabled:l.disabled,'status'));
if(app.error)card.append(node('p',p.error+': '+app.error,'fault'));
const actions=node('div',undefined,'actions');if(app.installed)actions.append(action(app.enabled?l.disable:l.enable,()=>submit('plugin.toggle',{id:app.id,enabled:!app.enabled})),
action(p.update,()=>submit('plugin.update',{id:app.id}),true),action(p.remove,()=>submit('plugin.remove',{id:app.id}),true));
if(app.previous)actions.append(action(p.rollback,()=>submit('plugin.rollback',{id:app.id}),true));
if(app.active&&!app.error&&!app.pending)for(const command of app.commands)actions.append(action(p.run+': '+command.title,()=>submit('plugin.run',{id:app.id,command:command.id}),true));
const details=node('details');details.append(node('summary',app.id),node('p',p.digest+': '+app.digest));card.append(actions,details);return card;}));
el('reload').disabled=busy||(state.applications.every(app=>app.enabled===app.active)&&!(state.external||[]).some(app=>app.pending||app.error));}
el('search').oninput=render;el('filter').onchange=render;el('install').onclick=()=>submit('plugin.install');el('create').onclick=()=>submit('plugin.create');el('reload').onclick=()=>api.postMessage({type:'reload'});
window.addEventListener('message',event=>{if(event.data.type==='state'){state=event.data;busy=state.busy===true;if(state.pluginError)el('error').textContent=state.pluginError;render();}else if(event.data.type==='error'){busy=false;el('error').textContent=event.data.detail;render();}});
api.postMessage({type:'ready'});
</script></body></html>`;
}
