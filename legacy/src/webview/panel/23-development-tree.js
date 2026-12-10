const developmentTreeViews = ['all', 'active-todo', 'failed', 'planning'];
const developmentTreeLabels = { all:'All', 'active-todo':'Active + Todo', failed:'Failed', planning:'Planning' };
const developmentTreeColors = {
  planning:'#b69857', todo:'#aab8a5', working:'#668fc1', blocked:'#ca8f3a',
  'need-input':'#9776af', failed:'#c77a72', ignored:'#a4aaa0', done:'#78a36b'
};
const developmentTreeState = new Map();
let developmentTreeRequest = 0;
let developmentTreeGraph;
let developmentTreeMountId = 0;

function developmentTreeSection(projectId) {
  return `<section class="development-tree-workspace" data-development-project="${esc(projectId)}">
    <header><div><small>WORK ITEMS / MANAGER / EVIDENCE</small><h3>Development map</h3>
      <p>One authoritative Work Item tree. Parent decomposition is not an execution dependency.</p></div>
      <button type="button" class="tbtn" data-development-refresh>Refresh</button></header>
    <div class="development-tree-toolbar" role="group" aria-label="Development task views">
      ${developmentTreeViews.map(view=>`<button type="button" class="tbtn" data-development-view="${view}">${developmentTreeLabels[view]}</button>`).join('')}
      <input type="search" data-development-search aria-label="Search Work Items" placeholder="Search Work Items…">
      <button type="button" class="tbtn" data-development-fit>Fit</button>
    </div><p data-development-status role="status">Reading authoritative Work Items…</p>
    <div class="development-tree-layout"><div class="development-tree-canvas" role="img" aria-label="Development task mind map"></div>
      <aside class="development-tree-detail" aria-label="Selected Work Item"></aside></div>
    <div class="development-tree-legend">${Object.entries(developmentTreeColors).map(([status,color])=>`<span><i style="background:${color}"></i>${status}</span>`).join('')}</div>
    <p class="development-tree-note">Snapshots are not heartbeats or measured compute time. Working reserves an open attempt, not proof of a running process.
      Unregistered and changed definitions are not execution grants.
      A completed reply awaits explicit evidence review; parents never complete automatically.</p>
  </section>`;
}

function developmentTreeDispose() {
  ++developmentTreeMountId;
  const container = document.querySelector('[data-development-project]');
  const state = container && developmentTreeState.get(container.dataset.developmentProject);
  if (state && developmentTreeGraph) state.viewport = { zoom:developmentTreeGraph.zoom(), pan:developmentTreeGraph.pan() };
  developmentTreeGraph?.destroy();
  developmentTreeGraph = undefined;
}

function developmentTreeContainer(projectId) {
  const container = document.querySelector('[data-development-project]');
  return container?.dataset.developmentProject === projectId ? container : null;
}

function developmentTreeLoad(projectId) {
  const container = developmentTreeContainer(projectId);
  const current = developmentTreeState.get(projectId);
  if (!container || !current || current.pending) return;
  current.pending = ++developmentTreeRequest;
  container.querySelector('[data-development-status]').textContent = 'Refreshing authoritative definitions and execution records…';
  vscode.postMessage({ command:'developmentTaskProject', projectId, view:current.view, requestId:current.pending });
}

function developmentTreeMount(projectId) {
  const container = developmentTreeContainer(projectId);
  if (!container) return;
  let current = developmentTreeState.get(projectId);
  if (!current) {
    current = { view:'all', search:'', selected:'', pending:0 };
    developmentTreeState.set(projectId,current);
  }
  // A replaced DOM must not inherit an in-flight response from an older mount.
  current.pending = 0;
  container.querySelectorAll('[data-development-view]').forEach(button=>{
    button.setAttribute('aria-pressed',String(button.dataset.developmentView === current.view));
    button.onclick=()=>{
      if (current.view === button.dataset.developmentView) return;
      current.view=button.dataset.developmentView;
      current.pending=0;
      current.viewport=undefined;
      container.querySelectorAll('[data-development-view]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
      developmentTreeLoad(projectId);
    };
  });
  const search = container.querySelector('[data-development-search]');
  search.value=current.search;
  search.oninput=()=>{ current.search=search.value; void developmentTreeDraw(projectId); };
  container.querySelector('[data-development-refresh]').onclick=()=>developmentTreeLoad(projectId);
  container.querySelector('[data-development-fit]').onclick=()=>{ developmentTreeGraph?.fit(undefined,35); current.viewport=undefined; };
  if (current.snapshot) void developmentTreeDraw(projectId);
  developmentTreeLoad(projectId);
}

function developmentTreeVisible(nodes, search) {
  const byId = new Map(nodes.map(node=>[node.definition.workItemId,node]));
  const query = search.trim().toLocaleLowerCase();
  const matched = new Set(nodes.filter(node=>!node.contextOnly && (!query
    || `${node.definition.title} ${node.definition.goal}`.toLocaleLowerCase().includes(query))).map(node=>node.definition.workItemId));
  const visible = new Set(matched);
  for (const id of matched) {
    const seen = new Set([id]);
    let parentId = byId.get(id).definition.parentId;
    while (parentId) {
      if (seen.has(parentId) || !byId.has(parentId)) throw new Error('Task hierarchy is incomplete or cyclic; refresh the authoritative source.');
      seen.add(parentId); visible.add(parentId);
      parentId=byId.get(parentId).definition.parentId;
    }
  }
  return nodes.filter(node=>visible.has(node.definition.workItemId)).map(node=>({ ...node, contextOnly:!matched.has(node.definition.workItemId) }));
}

function developmentTreeDetails(container, current, node) {
  const panel = container.querySelector('.development-tree-detail');
  if (!node) { panel.innerHTML='<p>Select a Work Item to inspect its objective, attempts and evidence.</p>'; return; }
  current.selected=node.definition.workItemId;
  const { definition, execution }=node;
  panel.innerHTML=`<small>${esc(definition.kind)} / ${esc(node.source)}</small><h3>${esc(definition.title)}</h3>
    <p>${execution?`Recorded status: ${esc(execution.status)}`:'Unregistered definition · no execution state'}</p>
    ${node.source==='changed'?'<p role="alert">Specification changed. Prior execution cannot authorize new work or acceptance.</p>':''}
    <h4>Objective</h4><p>${esc(definition.goal)}</p><h4>Acceptance</h4>
    <ul>${definition.acceptance.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>
    ${execution?.reason?`<p>${esc(execution.reason)}</p>`:''}
    <h4>Execution attempts · ${execution?.attempts.length || 0}</h4>
    ${(execution?.attempts || []).map(attempt=>`<details><summary>${esc(attempt.outcome || 'unresolved')} · ${esc(attempt.binding.agentId)}</summary>
      <p>Chat: ${esc(attempt.binding.chatId)}<br>Attempt: ${esc(attempt.binding.attemptId)}</p>
      <p>Started: ${esc(attempt.startedAt)}<br>Settled: ${esc(attempt.settledAt || 'unknown / no confirmed receipt')}</p>
      ${attempt.reason?`<p>${esc(attempt.reason)}</p>`:''}
      <ul>${attempt.evidence.map(item=>`<li>${esc(item)}</li>`).join('')}</ul></details>`).join('') || '<p>No recorded attempt. Activity is not inferred.</p>'}
    <h4>Evidence review</h4>${execution?.review?`<p>${esc(execution.review.decision)} · ${esc(execution.review.at)}</p>
      <ul>${execution.review.evidence.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`:'<p>No acceptance decision recorded.</p>'}
    <h4>Execution dependencies</h4><p>${definition.dependencies.length?definition.dependencies.map(id=>esc(current.snapshot.nodes.find(item=>item.definition.workItemId===id)?.definition.title || id)).join('<br>'):'None recorded'}</p>`;
}

async function developmentTreeDraw(projectId) {
  const container=developmentTreeContainer(projectId),current=developmentTreeState.get(projectId),mountId=developmentTreeMountId;
  if (!container || !current?.snapshot) return;
  const snapshot=current.snapshot;
  const drawId=current.drawId=(current.drawId || 0)+1;
  if (snapshot.view!==current.view) return;
  try {
    const nodes=developmentTreeVisible(snapshot.nodes,current.search);
    const cytoscape=await ensurePanelLibrary('cytoscape','pkm-cytoscape-src');
    if (mountId!==developmentTreeMountId || !container.isConnected || current.snapshot!==snapshot || current.drawId!==drawId) return;
    const viewport=developmentTreeGraph?{zoom:developmentTreeGraph.zoom(),pan:developmentTreeGraph.pan()}:current.viewport;
    developmentTreeGraph?.destroy();
    const byId=new Map(nodes.map(node=>[node.definition.workItemId,node]));
    const depths=new Map();
    const depth=node=>{
      if (depths.has(node.definition.workItemId)) return depths.get(node.definition.workItemId);
      const value=node.definition.parentId?depth(byId.get(node.definition.parentId))+1:0;
      depths.set(node.definition.workItemId,value);return value;
    };
    const rows=new Map();
    const elements=[];
    const theme=getComputedStyle(container);
    for (const node of nodes) {
      const id=node.definition.workItemId,column=depth(node),row=rows.get(column)||0;
      rows.set(column,row+1);
      const status=node.execution?.status || 'not registered';
      const attempt=node.execution?.attempts?.at(-1);
      const stateLabel=node.execution ? status+(status==='working' && attempt && !attempt.outcome?' \u00b7 receipt pending':'')
        +(node.source==='changed'?' \u00b7 specification changed':'') : 'unregistered';
      elements.push({data:{id,label:`${node.definition.title}\n${stateLabel}`,
        color:node.execution?developmentTreeColors[status]:'#849186',ignored:status==='ignored',context:node.contextOnly},
        position:{x:130+column*290,y:70+row*100}});
      if (node.definition.parentId) elements.push({data:{id:`edge:${id}`,source:node.definition.parentId,target:id}});
    }
    developmentTreeGraph=cytoscape({container:container.querySelector('.development-tree-canvas'),elements,
      layout:{name:'preset'},wheelSensitivity:.2,minZoom:.2,maxZoom:2,
      style:[
        {selector:'node',style:{shape:'round-rectangle',width:225,height:58,label:'data(label)','text-wrap':'wrap','text-max-width':205,
          'font-size':12,'text-valign':'center','background-color':theme.getPropertyValue('--vscode-editor-background').trim() || '#f7f9f4',
          'border-width':2,'border-color':'data(color)',color:theme.getPropertyValue('--vscode-foreground').trim() || '#2d4032'}},
        {selector:'node[?context]',style:{opacity:.3}},
        {selector:'node[?ignored]',style:{'border-style':'dashed'}},
        {selector:'node:selected',style:{'border-width':4}},
        {selector:'edge',style:{width:1.5,'line-color':'#b9cbb4','curve-style':'taxi','taxi-direction':'rightward','taxi-turn':'50%'}},
      ]});
    if (viewport) { developmentTreeGraph.zoom(viewport.zoom); developmentTreeGraph.pan(viewport.pan); }
    else developmentTreeGraph.fit(undefined,35);
    developmentTreeGraph.on('tap','node',event=>developmentTreeDetails(container,current,byId.get(event.target.id())));
    const selected=byId.get(current.selected);
    developmentTreeDetails(container,current,selected);
    const accessible=document.createElement('select');
    accessible.setAttribute('aria-label','Select Work Item');
    accessible.className='development-tree-accessible';
    const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Select Work Item…';accessible.append(placeholder);
    for (const node of nodes) {
      const option=document.createElement('option');option.value=node.definition.workItemId;
      option.textContent=`${node.definition.title} · ${node.execution?.status || node.source}`;accessible.append(option);
    }
    accessible.value=selected?.definition.workItemId || '';
    accessible.onchange=()=>developmentTreeDetails(container,current,byId.get(accessible.value));
    container.querySelector('.development-tree-accessible')?.remove();
    container.querySelector('.development-tree-toolbar').append(accessible);
    container.querySelector('[data-development-status]').textContent=
      `${snapshot.enabled?'Enforced owner mode':'Read-only definitions · execution mode disabled'} · revision ${snapshot.revision} · ${nodes.length} visible · snapshot received ${current.receivedAt}. ${snapshot.counts.changed} changed, ${snapshot.counts.unregistered} unregistered.`;
    if (!nodes.length) container.querySelector('[data-development-status]').textContent+=' No Work Items match this view.';
  } catch (error) {
    if (mountId!==developmentTreeMountId || !container.isConnected || current.drawId!==drawId) return;
    developmentTreeGraph?.destroy();developmentTreeGraph=undefined;
    container.querySelector('[data-development-status]').textContent=`Development map unavailable: ${error.message}`;
    container.querySelector('[data-development-status]').setAttribute('role','alert');
  }
}

window.addEventListener('message',event=>{
  const { command,data }=event.data || {};
  if (command!=='developmentTaskProjectResult') return;
  const current=developmentTreeState.get(data?.projectId),container=developmentTreeContainer(data?.projectId);
  if (!current || !container || data.requestId!==current.pending) return;
  current.pending=0;
  if (data.error) {
    current.snapshot=undefined;
    developmentTreeGraph?.destroy();developmentTreeGraph=undefined;
    container.querySelector('[data-development-status]').textContent=data.error;
    container.querySelector('[data-development-status]').setAttribute('role','alert');
    container.querySelector('.development-tree-detail').textContent='Source unavailable. Previous execution state is not presented as current.';
    return;
  }
  current.snapshot=data.projection;current.receivedAt=new Date().toISOString();
  container.querySelector('[data-development-status]').setAttribute('role','status');
  void developmentTreeDraw(data.projectId);
});

setInterval(()=>{
  if (document.visibilityState!=='visible') return;
  const container=document.querySelector('[data-development-project]');
  if (container?.isConnected) developmentTreeLoad(container.dataset.developmentProject);
  else if (developmentTreeGraph) developmentTreeDispose();
},10000);
