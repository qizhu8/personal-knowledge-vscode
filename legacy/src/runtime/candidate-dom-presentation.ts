import * as path from "node:path";
import type { PresentationFrameIdentity } from "./presentation-frame";
import { renderChatPage } from "../host/chat-renderer";

export const candidateDomProtocol = "pkm.presentation.candidate-dom/v1";
export const candidateDomHostFiles = [
  "host-health.js", "host-health.css", "agent-harness.js", "agent-harness.css", "chat-visualization.js",
  "marked.umd.js", "purify.min.js", "chat-retrieval-flow.js", "codicon.css", "codicon.ttf",
  "katex.js", "katex.css", "mermaid.js",
] as const;
export interface CandidateDomResources {
  assets: string;
  uiRoot: string;
  files: ReadonlyMap<string, Buffer>;
}
const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

/** Reviewed first-party Window code, not an arbitrary-code or navigation sandbox. */
export function candidateDomDocument(resources: CandidateDomResources, bytes: ReadonlyMap<string, Buffer>,
  identity: Readonly<PresentationFrameIdentity>, origin: string, documentId: string,
  source: { sequence: number; hash: string; chat: string }, csrf: string, sourceIdentity?: unknown): string {
  let html = renderChatPage({ assets: resources.assets, pluginUi: resources.uiRoot, template: bytes.get("ui/api-chat.html"),
    presentationOnly: true, restoreNavigation: true, cspSource: origin,
    resource: filename => `${origin}/asset/${filename.startsWith(resources.uiRoot + path.sep) ? "ui/" : "host/"}${path.basename(filename)}` });
  const nonce = /<script nonce="([^"]+)"/.exec(html)?.[1];
  if (!nonce) throw new Error("Candidate reviewed HTML lacks the real renderer nonce.");
  html = html.replace("<head>", `<head><meta name="pkm-presentation-applications" content="${Buffer.from('["state"]').toString("base64")}">`);
  const bootstrap = `
(() => {
  const identity=${json(identity)},source=${json(source)},origin=${json(origin)},documentId=${json(documentId)};
  const captureSource=${json(sourceIdentity ? { identity: sourceIdentity, ...source } : null)};
  let negotiated=false,initialized=false,received=false,issued,closing=false,failed=false,uiReceiver,uiReceived=false;
  const same=value=>JSON.stringify(value)===JSON.stringify(identity);
  const send=value=>parent.postMessage({candidate:identity,document:documentId,source,...value},origin);
  const failure=code=>{
    if(failed)return;
    failed=true;
    send({operation:"error",code});
  };
  const refuse=operation=>{
    failure("PKM_CANDIDATE_DOM_PROTOCOL");
    const error=Error("Candidate presentation custody refused: "+operation);
    error.code="PKM_CANDIDATE_READ_ONLY";throw error;
  };
  const api={
    presentationOnly:{
      protocol:"pkm.presentation.render-only/v1",
      initialState:{screen:"chat",selectedChatId:source.chat},
      initialize(){
        if(!negotiated||initialized||failed)return refuse("initialization");
        initialized=true;
        send({operation:"hello",producer:${json(candidateDomProtocol)}});
      },
      reportError(){failure("PKM_CANDIDATE_DOM_UI_ERROR");}
      ${sourceIdentity ? `,bindUiCustody(receiver){
        if(uiReceiver||typeof receiver!=="function")return refuse("UI custody binding");
        uiReceiver=receiver;
      }` : ""}
    },
    negotiatePresentation(){if(negotiated)return refuse("renegotiation");negotiated=true;},
    presentationApplication(publication,supported){
      if(failed||!issued||publication!==issued||publication.finished)return refuse("application");
      publication.finished=true;
      send({operation:supported?"applied":"unsupported",sequence:publication.sequence,hash:publication.hash});
    }
  };
  Object.freeze(api.presentationOnly);Object.freeze(api);
  window.PkmWebviewApi=api;
  window.addEventListener("error",()=>failure("PKM_CANDIDATE_DOM_UI_ERROR"),true);
  window.addEventListener("unhandledrejection",()=>failure("PKM_CANDIDATE_DOM_UI_ERROR"));
  for(const name of ["pagehide","beforeunload","hashchange","popstate"])
    window.addEventListener(name,()=>{if(!closing)failure("PKM_CANDIDATE_DOM_NAVIGATION");});
  window.addEventListener("message",async event=>{
    if(event.source!==parent||event.origin!==origin||!same(event.data?.candidate))return;
    event.stopImmediatePropagation();
    if(event.data.operation==="discard"){
      if(closing||!/^[a-f0-9]{64}$/.test(event.data.challenge))return refuse("discard");
      closing=true;send({operation:"discard-ready",challenge:event.data.challenge});return;
    }
    if(event.data.operation==="ui-custody"){
      const control=event.data.control;
      if(uiReceived||!uiReceiver||!issued?.finished||failed||closing)return refuse("UI custody");
      uiReceived=true;
      if(control?.protocol!=="pkm.presentation.candidate-ui-custody/v1"||!same(control.candidate)
        ||control.document!==documentId||JSON.stringify(control.source)!==JSON.stringify(captureSource)
        ||!/^[a-f0-9]{64}$/.test(control.challenge))return refuse("UI custody binding");
      try {
        await uiReceiver(control.snapshot);
        if(failed||closing)return refuse("UI custody completion");
        send({operation:"ui-custody-applied",challenge:control.challenge});
      }catch(error){failure("PKM_CANDIDATE_DOM_UI_ERROR");}
      return;
    }
    if(event.data.operation!=="source"||!initialized||received||failed)return refuse("source");
    received=true;
    try {
      const publication=event.data.publication;
      if(!publication||!same(Object.fromEntries(Object.keys(identity).map(key=>[key,publication[key]])))
        ||publication.kind!=="publication"||publication.message?.type!=="state"||publication.hash!==source.hash
        ||publication.message.chat?.id!==source.chat||publication.sequence!==1)return refuse("source binding");
      const digest=[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(publication.message))))]
        .map(value=>value.toString(16).padStart(2,"0")).join("");
      if(digest!==source.hash)return refuse("source bytes");
      issued={sequence:publication.sequence,hash:publication.hash,kind:"state",identity};
      const delivery=new MessageEvent("message",{data:publication.message});
      Object.defineProperty(delivery,"pkmPublication",{value:issued});window.dispatchEvent(delivery);
    }catch(error){failure("PKM_CANDIDATE_DOM_UI_ERROR");throw error;}
  });
})();`;
  html = html.replace("</head>", `<script nonce="${nonce}">${bootstrap}</script></head>`);
  return `<!doctype html><html><body>
<p>Reviewed first-party candidate presentation; business unavailable. Not an arbitrary-code sandbox.</p>
<iframe title="Reviewed candidate Chat" sandbox="allow-scripts" style="width:100%;height:90vh;border:0"></iframe><script>
(() => {
  const frame=document.querySelector("iframe"),identity=${json(identity)},source=${json(source)},documentId=${json(documentId)},csrf=${json(csrf)};
  let loads=0,failed=false,discarding=false,challenge,stream;
  const post=async value=>{
    const response=await fetch("/receipt",{method:"POST",headers:{"Content-Type":"application/json","X-Candidate-CSRF":csrf},
      body:JSON.stringify({candidate:identity,document:documentId,source,...value})});
    if(!response.ok)throw Error("Candidate authenticated presentation receipt refused");
    return response.json();
  };
  const fail=()=>{
    if(failed)return;
    failed=true;frame.remove();stream?.close();
    document.body.dataset.candidateCustody="unknown";
  };
  frame.addEventListener("load",()=>{
    if(++loads>1&&!discarding){
      post({operation:"error",code:"PKM_CANDIDATE_DOM_NAVIGATION"}).then(fail,fail);
    }
  });
  window.addEventListener("message",event=>{
    const value=event.data;
    if(event.source!==frame.contentWindow||JSON.stringify(value?.candidate)!==JSON.stringify(identity)
      ||value.document!==documentId||JSON.stringify(value.source)!==JSON.stringify(source)||failed)return;
    if(value.operation==="discard-ready"){
      if(!discarding||value.challenge!==challenge){fail();return;}
      const context=frame.contentWindow;
      const observer=new MutationObserver(()=>{
        observer.disconnect();
        if(frame.isConnected||!context.closed){fail();return;}
        post({operation:"discarded",challenge,kind:"original-dom-context-removed"}).then(()=>stream.close(),fail);
      });
      observer.observe(frame.parentNode,{childList:true});frame.remove();return;
    }
    if(!["hello","applied","unsupported","error","ui-custody-applied"].includes(value.operation)){fail();return;}
    post({operation:value.operation,producer:value.producer,sequence:value.sequence,hash:value.hash,code:value.code,challenge:value.challenge})
      .then(result=>{
        if(result.publication)frame.contentWindow.postMessage({candidate:identity,operation:"source",publication:result.publication},"*");
        if(value.operation==="error"||value.operation==="unsupported")fail();
      },fail);
  });
  stream=new EventSource("/events");
  stream.onmessage=event=>{
    const value=JSON.parse(event.data);
    if(value.operation==="ui-custody"&&!discarding&&!failed){
      frame.contentWindow.postMessage({candidate:identity,operation:"ui-custody",control:value},"*");return;
    }
    if(value.operation!=="discard"||discarding||failed){fail();return;}
    discarding=true;challenge=value.challenge;
    frame.contentWindow.postMessage({candidate:identity,operation:"discard",challenge},"*");
  };
  stream.onerror=fail;
  frame.srcdoc=${json(html)};
})();
</script></body></html>`;
}
