import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";

export function renderActionWorkbenchPage(extensionPath: string, runId?: string, actionId?: string, library = false): string {
  const nonce = randomBytes(24).toString("hex");
  const font = fs.readFileSync(path.join(extensionPath, "dist/webview/codicon.ttf")).toString("base64");
  const icons = fs.readFileSync(path.join(extensionPath, "dist/webview/codicon.css"), "utf8")
    .replace(/url\(["']?\.\/codicon\.ttf[^)]*\)/, `url("data:font/ttf;base64,${font}")`);
  let document = fs.readFileSync(path.join(extensionPath, "resources/action-workbench.html"), "utf8");
  if (library) document = document.replace("initialView=vscode?.getState()||null", "initialView={...(vscode?.getState()||{}),libraryOpen:true}");
  if (runId) document = document.replace("initialView=vscode?.getState()||null", `initialView={...(vscode?.getState()||{}),currentRun:${JSON.stringify(runId)}}`);
  else if (actionId) document = document.replace("initialView=vscode?.getState()||null", `initialView={targetAction:${JSON.stringify(actionId)}}`);
  return document.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';"><style>${icons}</style>`)
    .replace(/<script>/g, `<script nonce="${nonce}">`);
}

export function renderEmbeddedActionPage(extensionPath: string, root: string, surface: "actions" | "actionLibrary", snapshot: unknown): string {
  const restored = snapshot && typeof snapshot === "object"
    && (surface !== "actionLibrary" || "knowledgeRoot" in snapshot && snapshot.knowledgeRoot === root) ? snapshot : {};
  const state = JSON.stringify(restored).replace(/</g, "\\u003c"), knowledgeRoot = JSON.stringify(root).replace(/</g, "\\u003c");
  const bridge = `let embeddedState=${state};const acquireVsCodeApi=()=>({getState:()=>embeddedState,setState:value=>{embeddedState={...value,...(${surface === "actions"}?{libraryOpen:!!document.getElementById('action-library')?.open}:{}),knowledgeRoot:${knowledgeRoot}};parent.postMessage({channel:'pkm-actions',type:'state',state:embeddedState},'*');return embeddedState},postMessage:message=>parent.postMessage({channel:'pkm-actions',type:'request',message:{...message,knowledgeRoot:${knowledgeRoot}}},'*')});
window.addEventListener('message',event=>{if(event.source!==parent)return;if(${surface === "actionLibrary"}&&event.data?.channel==='pkm-actions-control'&&event.data.command==='snapshot')parent.postMessage({channel:'pkm-actions',type:'snapshot',state:embeddedState},'*');if(event.data?.channel==='pkm-actions-theme'){for(const [name,value]of Object.entries(event.data.variables||{}))if(name.startsWith('--vscode-')&&typeof value==='string')document.documentElement.style.setProperty(name,value);document.documentElement.style.colorScheme=event.data.colorScheme==='light'?'light':'dark'}});
`;
  if (surface === "actionLibrary") {
    const nonce = randomBytes(24).toString("hex");
    return fs.readFileSync(path.join(extensionPath, "resources/action-library.html"), "utf8")
      .replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">`)
      .replace(/<script>/g, `<script nonce="${nonce}">${bridge}`);
  }
  const capture = `
window.addEventListener('message',event=>{if(event.source===parent&&event.data?.channel==='pkm-actions-control'&&event.data.command==='snapshot'){graph.name=document.getElementById('name').value;saveView();parent.postMessage({channel:'pkm-actions',type:'snapshot',state:embeddedState},'*')}});
window.addEventListener('load',()=>{document.addEventListener('input',()=>{graph.name=document.getElementById('name').value;queueMicrotask(saveView)});const library=document.getElementById('action-library');if(library)new MutationObserver(()=>saveView()).observe(library,{attributes:true,attributeFilter:['open']})});`;
  return renderActionWorkbenchPage(extensionPath).replace(/(<script nonce="[a-f0-9]+">)/, (_, script) => script + bridge + capture);
}
