// ── MCP wizard ────────────────────────────────────────────────────────────
let mcpStatusCache = null;
let mcpStatusUpdatedAt = 0;
let mcpGeneratedCache = null;
let mcpCompletionNotice = '';
let mcpPendingSetupTarget = null;
const mcpExpandedComponents = new Set();
const mcpPathSizeCache = new Map();
let mcpBackendView = {};
let mcpBackendSelection = '';
let mcpBackendRequest = 0;
let mcpBackendPending = '';
let mcpBackendDeadline;
let mcpBackendRefreshTimer;
let mcpBackendBackgroundRead = false;

const mcpBackendCopy = {
  unbound: ['Live switching requires this Linux or Remote-SSH profile’s native pkm provider. Manual/external registrations and unverified routes are unsupported. The current configuration is unchanged.', '实时切换需要当前 Linux 或 Remote-SSH 配置的原生 pkm 提供程序。不支持手动、外部或未经验证的路由。现有配置不变。'],
  notAdmitted: ['The backend has not started in this window. Configured native MCP starts automatically after preparation; status reads do not start a relay or change the backend.', '此窗口的后端尚未启动。已配置的原生 MCP 会在准备完成后自动启动；状态读取不会自行启动中继或更改后端。'],
  preparing: ['Preparing the configured MCP backend automatically. Status updates without manual refresh.', '正在自动准备已配置的 MCP 后端，无需手工开启或刷新。'],
  relayUnverified: ['Both Workbench pkm and PKM Chat must have verified live connections before switching. Status updates automatically as they connect.', '切换前需要验证工作台 pkm 和 PKM Chat 的实时连接；连接后状态会自动更新。'],
  custodyUnavailable: ['This Knowledge Root is reserved by another session or needs recovery. This window cannot start a second route or switch the backend.', '此知识库根目录已由其他会话保留或需要恢复。此窗口无法启动第二条路由或切换后端。'],
  statusUnavailable: ['Manager status could not be verified.', '无法验证管理器状态。'],
  loadingFailed: ['Backend loading failed. Resolve the reported error; status is checked again automatically.', '后端加载失败。请处理报告的错误；状态会自动重新检查。'],
  candidatesUnavailable: ['The manager’s candidate inventory could not be verified. Refresh before switching.', '无法验证管理器的候选列表。请刷新后再切换。'],
  busy: ['Another Settings operation is still in progress. Refresh when it finishes.', '另一项设置操作正在进行。请在操作完成后刷新。'],
  bindingChanged: ['The host binding changed. Refresh before switching.', '主机绑定已变更。请刷新后再切换。'],
  selectionChanged: ['The active backend or candidate changed. Review the refreshed state before switching.', '活动后端或候选项已变更。请检查刷新后的状态。'],
  refreshRequired: ['Refresh the manager state before attempting another switch.', '尝试再次切换前，请刷新管理器状态。'],
  notAccepting: ['The manager is not accepting calls; switching is unavailable.', '管理器未处于接收调用状态，无法切换。'],
  uncertainWork: ['Uncertain work requires explicit review. Do not replay it.', '结果不确定的操作需要明确审核。请勿重放。'],
  backgroundWork: ['Active background Chat work blocks switching.', '正在后台运行的聊天任务阻止切换。'],
  unknownOutcome: ['The switch outcome is unconfirmed. Refresh to check the outcome; do not retry or replay.', '切换结果尚未确认。请刷新以检查结果；请勿重试或重放。'],
  failed: ['The manager recorded a failed switch. Review its current lifecycle state; no request was replayed.', '管理器记录了切换失败。请检查当前生命周期状态；未重放任何请求。'],
  refused: ['The manager refused this switch before applying it. Review current state and request fresh approval if needed.', '管理器在应用前拒绝了此次切换。请检查当前状态，必要时重新请求批准。'],
  completed: ['The manager confirmed completion. The current backend is shown above.', '管理器已确认切换完成。当前后端显示在上方。'],
  cancelled: ['Switch cancelled. No switch was sent.', '已取消切换，未发送切换请求。'],
};

function renderMcpBackendSwitch() {
  const pending = mcpBackendBackgroundRead ? '' : mcpBackendPending;
  const { active, candidates = [], rejected, error, outcome, serviceId, detail } = mcpBackendView;
  const blocked = !active?.backendPid || active.phase !== 'accepting' || active.inFlight || active.uncertain || active.backgroundActive || active.backgroundUncertain;
  const options = candidates.filter(item => item.generation !== active?.generation
    || pending === 'Apply' && item.generation === mcpBackendSelection);
  const target = options.find(item => item.compatible && item.generation === mcpBackendSelection);
  const loading = !active && (!error || error === 'preparing');
  const phase = !active ? loading ? helpText('Loading backend status…', '正在加载后端状态…')
    : error === 'notAdmitted' ? helpText('Backend not started', '后端未启动')
    : helpText('Backend status failed', '后端状态获取失败') : {
    starting: helpText('Starting', '正在启动'), accepting: helpText('Accepting calls', '正在接收调用'),
    draining: helpText('Draining calls', '正在排空调用'), 'action-required': helpText('Action required', '需要处理'),
    closed: helpText('Closed', '已关闭'),
  }[active?.phase] || helpText('Backend status failed', '后端状态获取失败');
  const unavailable = helpText('Version unavailable', '版本不可用');
  const backendName = 'PKM MCP';
  const canSwitch = target && !blocked && !error && outcome !== 'unknownOutcome' && !pending;
  const switchReason = !target
    ? options.some(item => item.compatible) ? helpText('Choose a compatible staged generation first.', '请先选择兼容的暂存版本。')
      : helpText('No compatible alternative is available.', '没有可用的兼容备选版本。')
    : !active?.backendPid ? helpText('The active backend is not running.', '活动后端未运行。')
    : active.phase !== 'accepting' ? helpText('The active backend is not accepting calls.', '活动后端当前不接收调用。')
    : active.inFlight ? helpText('Wait for in-flight calls to finish.', '请等待正在进行的调用完成。')
    : active.uncertain || active.backgroundUncertain ? helpText(...mcpBackendCopy.uncertainWork)
    : active.backgroundActive ? helpText(...mcpBackendCopy.backgroundWork)
    : pending ? helpText('Another backend operation is in progress.', '另一项后端操作正在进行。')
    : outcome === 'unknownOutcome' ? helpText(...mcpBackendCopy.unknownOutcome)
    : error ? mcpBackendCopy[error] ? helpText(...mcpBackendCopy[error]) : helpText('Resolve the reported backend status before switching.', '切换前请先处理报告的后端状态。')
    : '';
  const missing = Array.isArray(mcpBackendView.missingRelays) ? mcpBackendView.missingRelays : undefined;
  const canConnect = ['relayUnverified', 'notAdmitted', 'loadingFailed'].includes(error) && outcome !== 'unknownOutcome';
  const recoveryBlocked = active?.inFlight || active?.uncertain || active?.backgroundActive || active?.backgroundUncertain;
  const messages = [...new Set([error, outcome, active?.uncertain || active?.backgroundUncertain ? 'uncertainWork'
    : active?.backgroundActive ? 'backgroundWork' : ''].filter(key => mcpBackendCopy[key]))];
  const light = (id, kind, label, reason) => {
    const description = esc(`${label}: ${reason}`).replace(/"/g, '&quot;');
    return `<span class="mcp-backend-indicator" data-status="${id}" tabindex="0" role="img" aria-label="${description}" title="${description}"><span aria-hidden="true">${mcpStatusLight(kind, label)}</span></span>`;
  };
  const uncertain = outcome === 'unknownOutcome' || active?.uncertain || active?.backgroundUncertain;
  const workKnown = !!active?.backendPid && active.phase === 'accepting' && active.inFlight === 0 && active.uncertain === 0 && active.backgroundActive === 0 && active.backgroundUncertain === 0;
  const workReason = uncertain ? helpText(...mcpBackendCopy.uncertainWork)
    : active?.inFlight || active?.backgroundActive ? helpText('Work is still running. Wait before switching.', '任务仍在运行，请等待后再切换。')
    : workKnown ? helpText('No active or uncertain work reported.', '未报告正在运行或结果不确定的任务。')
    : helpText('Status not verified.', '状态未验证。');
  const statusReason = [pending === 'Apply' ? helpText('Waiting for approval or switch result.', '正在等待批准或切换结果。')
    : pending === 'Connect' ? helpText('Reconnecting this window.', '正在重新连接当前窗口。') : '',
    ...messages.map(key => helpText(...mcpBackendCopy[key])), detail, switchReason].filter(Boolean).join(' ');
  return `<section class="mcp-backend-switch" aria-labelledby="mcp-backend-title">
    <header class="mcp-backend-heading"><div><h3 id="mcp-backend-title">${helpText('MCP backend', 'MCP 后端')}</h3>
      <div class="mcp-backend-current"><span>${helpText('Current', '当前状态')}</span><strong>${esc([active ? backendName : '', phase].filter(Boolean).join(' · '))}</strong>${active?.version ? `<small>v${esc(active.version)}</small>` : ''}</div>
      ${active && (active.inFlight || active.uncertain || active.backgroundUncertain) ? `<small>${helpText('In flight', '进行中')} ${esc(active.inFlight)} · ${helpText('Uncertain', '结果不确定')} ${esc(active.uncertain + active.backgroundUncertain)}</small>` : ''}
    </div>
      <button type="button" class="tbtn" id="mcp-backend-refresh" onclick="requestMcpBackend('Read')" ${pending ? 'disabled' : ''}>${helpText('Refresh', '刷新')}</button>
    </header>
    <div class="mcp-backend-switch-controls">
      <div class="mcp-backend-lane">
        <label class="mcp-backend-label" for="mcp-backend-target">${helpText('Switch target', '切换目标')}</label>
        <select id="mcp-backend-target" onchange="selectMcpBackend(this.value)" ${error === 'unbound' || !options.length || pending ? 'disabled' : ''}>
          <option value="">${options.some(item => item.compatible) ? helpText('Choose a staged generation…', '选择已暂存的版本…') : helpText('No compatible alternative', '没有兼容的备选版本')}</option>
          ${options.map(item => `<option value="${esc(item.generation).replace(/"/g, '&quot;')}" ${item === target ? 'selected' : ''} ${item.compatible ? '' : 'disabled'}>${backendName} · ${esc(item.version ? `v${item.version}` : unavailable)}${item.compatible ? '' : ` · ${helpText('incompatible', '不兼容')}`}</option>`).join('')}
        </select>
        ${rejected ? `<small>${esc(rejected)} ${helpText('candidate(s) failed verification', '个候选项未通过验证')}</small>` : ''}
        <button type="button" class="tbtn primary" id="mcp-backend-apply" onclick="requestMcpBackend('Apply')" ${canSwitch ? '' : 'disabled'}>${helpText('Review and switch', '审核并切换')}</button>
      </div>
    </div>
    <div class="mcp-backend-indicators" role="status" aria-live="polite">
      ${[['workbench', 'Workbench'], ['chat', 'PKM Chat']].map(([role, label]) => light(role,
        !missing || pending === 'Connect' ? 'info' : missing.includes(role) ? 'warn' : 'good', label,
        !missing || pending === 'Connect' ? helpText('Status not verified.', '状态未验证。')
          : missing.includes(role) ? helpText('Not connected in one or more windows.', '一个或多个窗口尚未连接。')
          : helpText('Live connection verified.', '实时连接已验证。'))).join('')}
      ${light('work', uncertain ? 'bad' : workKnown ? 'good' : active ? 'warn' : 'info', helpText('Tasks', '任务'), workReason)}
      ${light('switch', uncertain ? 'bad' : canSwitch ? 'good' : 'warn', helpText('Switch', '切换'),
        statusReason || helpText('Ready for review. Approval is required before switching.', '可以审核，切换前仍需批准。'))}
      ${canConnect ? `<button type="button" class="tbtn" id="mcp-backend-connect" title="${esc(helpText('Reconnect this window only. Other windows may need reconnection. Does not switch versions, run a model, or grant tool permissions.', '仅重新连接当前窗口，其他窗口可能也需重新连接。不会切换版本、调用模型或授予工具权限。')).replace(/"/g, '&quot;')}" onclick="requestMcpBackend('Connect')" ${pending || recoveryBlocked ? 'disabled' : ''}>${helpText('Reconnect', '重新连接')}</button>` : ''}
    </div>
      ${active?.runtimeBuild || serviceId ? `<details class="mcp-backend-service">
      <summary>${helpText('Diagnostic details', '诊断详情')}</summary>
      ${active?.generation ? `<small>${helpText('Generation', '运行代次')} <code>${esc(active.generation)}</code></small>` : ''}
      ${active?.runtimeBuild ? `<small>${helpText('Build SHA256', '构建 SHA256')} <code>${esc(active.runtimeBuild)}</code></small>` : ''}
      ${target ? `<small>${helpText('Target build SHA256', '目标构建 SHA256')} <code>${esc(target.runtimeBuild)}</code></small>` : ''}
      ${serviceId ? `<small>${helpText('Bound service', '绑定的服务')} <code>${esc(serviceId)}</code></small>` : ''}
    </details>` : ''}
  </section>`;
}

function refreshMcpBackendSection() {
  const slot = document.getElementById('mcp-backend-slot');
  if (!slot) return;
  const markup = renderMcpBackendSwitch();
  if (slot.mcpBackendMarkup === markup) return;
  const focus = slot.contains(document.activeElement) ? document.activeElement?.id : '';
  const diagnosticsOpen = slot.querySelector?.('.mcp-backend-service')?.open;
  slot.innerHTML = markup;
  slot.mcpBackendMarkup = markup;
  if (diagnosticsOpen) slot.querySelector('.mcp-backend-service')?.setAttribute('open', '');
  if (focus) document.getElementById(focus)?.focus({ preventScroll:true });
}

function selectMcpBackend(generation) {
  mcpBackendSelection = generation;
  refreshMcpBackendSection();
}

function scheduleMcpBackendRefresh() {
  clearTimeout(mcpBackendRefreshTimer);
  if (mcpBackendView.outcome === 'unknownOutcome' || mcpBackendView.error === 'unknownOutcome') return;
  mcpBackendRefreshTimer = setTimeout(() => {
    const slot = document.getElementById('mcp-backend-slot');
    if (state.tab !== 'mcp' || !slot) return;
    if (document.hidden || slot.closest?.('[data-settings-panel]')?.hidden) {
      scheduleMcpBackendRefresh();
      return;
    }
    requestMcpBackend('Read', true);
  }, mcpBackendView.active ? 30_000 : 10_000);
}

function requestMcpBackend(action, background = false) {
  if (mcpBackendPending) return;
  clearTimeout(mcpBackendRefreshTimer);
  const { active, candidates = [], serviceId } = mcpBackendView;
  const target = candidates.find(item => item.compatible && item.generation === mcpBackendSelection && item.generation !== active?.generation);
  if (action === 'Apply' && (!target || !active?.backendPid || active.phase !== 'accepting' || mcpBackendView.error
    || mcpBackendView.outcome === 'unknownOutcome' || active.inFlight || active.uncertain || active.backgroundUncertain || active.backgroundActive)) return;
  if (action === 'Connect' && (active?.inFlight || active?.uncertain || active?.backgroundActive || active?.backgroundUncertain
    || mcpBackendView.outcome === 'unknownOutcome' || mcpBackendView.error === 'unknownOutcome')) return;
  if (action === 'Apply') mcpBackendView = { ...mcpBackendView, outcome:undefined };
  mcpBackendPending = action;
  mcpBackendBackgroundRead = action === 'Read' && background;
  const requestId = ++mcpBackendRequest;
  refreshMcpBackendSection();
  vscode.postMessage({ command:'mcpBackendSwitch' + action, requestId, ...(action === 'Apply'
    ? { generation:target.generation, runtimeBuild:target.runtimeBuild, serviceId, activeGeneration:active.generation, activePid:active.backendPid,
      selectionRevision:mcpBackendView.selectionRevision }
    : {}) });
  mcpBackendDeadline = setTimeout(() => {
    if (requestId !== mcpBackendRequest || !mcpBackendPending) return;
    mcpBackendPending = '';
    mcpBackendBackgroundRead = false;
    mcpBackendView = { error:action === 'Apply' ? 'unknownOutcome' : 'statusUnavailable' };
    refreshMcpBackendSection();
    scheduleMcpBackendRefresh();
  }, action === 'Read' ? 30_000 : 360_000);
}

window.addEventListener?.('message', event => {
  const { command, data } = event.data || {};
  if (command !== 'mcpBackendSwitchResult' || data?.requestId !== mcpBackendRequest) return;
  if (data.progress) {
    if (mcpBackendPending === 'Apply') mcpBackendView = { ...mcpBackendView, active:data.active };
  } else {
    clearTimeout(mcpBackendDeadline);
    const background = mcpBackendBackgroundRead;
    mcpBackendPending = '';
    mcpBackendBackgroundRead = false;
    if (!(background && data.error === 'busy')
      && ((mcpBackendView.serviceId && data.serviceId !== mcpBackendView.serviceId) || data.active?.generation === mcpBackendSelection))
      mcpBackendSelection = '';
    mcpBackendView = background && data.error === 'busy' ? mcpBackendView
      : background ? { ...data, outcome: mcpBackendView.outcome } : data;
    if (data.active && !data.active.version) mcpBackendView.error = 'statusUnavailable';
    scheduleMcpBackendRefresh();
  }
  refreshMcpBackendSection();
});

function beginMcpUiAction(command, payload, button) {
  if (['mcpDetectPython','mcpBrowsePython','mcpSetPython'].includes(command)) setMcpComponentExpanded('python', true);
  if (command === 'mcpRepairRuntime') setMcpComponentExpanded('runtime', true);
  mcpCompletionNotice = '';
  const wizardNotice = document.getElementById('mcp-wizard-notice');
  if (wizardNotice) wizardNotice.textContent = '';
  document.getElementById('mcp-completion-notice')?.remove();
  ask(command, payload, button);
}

function completeMcpUiAction(message) {
  mcpCompletionNotice = String(message || '');
  const wizardNotice = document.getElementById('mcp-wizard-notice');
  if (wizardNotice) wizardNotice.textContent = mcpCompletionNotice;
  const slot = document.getElementById('mcp-completion-slot');
  if (slot) slot.innerHTML = mcpCompletionNotice
    ? `<div id="mcp-completion-notice" role="status" style="margin-bottom:14px;padding:9px 11px;border:1px solid #4ade8066;border-radius:6px;background:#4ade8012;color:#4ade80;font-size:11px">${uiIcon('check')} ${esc(mcpCompletionNotice)}</div>`
    : '';
  vscode.postMessage({ command:'toast', text:mcpCompletionNotice });
}

function mcpI18nAttrs(key, params = {}) {
  const attr = value => String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return [`data-i18n="${attr(key)}"`, ...Object.entries(params).map(([name, value]) => `data-i18n-param-${attr(name)}="${attr(value)}"`)].join(' ');
}

function renderMcpLoading() {
  document.getElementById('detail').innerHTML = `<div class="settings-pane" data-settings-owner="mcp"><h2>Personal Knowledge Manager</h2>${settingsTabBar('mcp',[['general','General Setting'],['mcp','MCP'],['access','Agent feature access'],['debug','Debug']])}<section data-settings-panel="general"><p>${esc(document.getElementById('pkm-version')?.textContent || '')}</p><p role="status">Checking component health and paths in the background...</p></section><section data-settings-panel="mcp"><div id="mcp-backend-slot">${renderMcpBackendSwitch()}</div></section><section data-settings-panel="mcp access debug"><p role="status">Status has not been received yet.</p></section></div>`;
  applySettingsSubtab('mcp');
}

function showMcpTab() {
  if (mcpStatusCache) renderMcpPane(mcpStatusCache); else renderMcpLoading();
  if (!tabCacheIsFresh(mcpStatusUpdatedAt)) ask('mcpStatus', {}, null, true);
  requestMcpBackend('Read');
}

function mcpOnStatus(data) {
  const previous = mcpStatusCache;
  if (previous?.store?.path && data?.store?.path && previous.store.path !== data.store.path) mcpRuntimeProgressCache = null;
  mcpStatusCache = data || {};
  if (mcpStatusCache.usage?.deferred && previous?.usage && !previous.usage.deferred
      && previous.store?.path === mcpStatusCache.store?.path) {
    mcpStatusCache.usage = previous.usage;
  }
  const automatic = mcpStatusCache.automaticSetup || {};
  if (automatic.progress && (!mcpRuntimeProgressCache || automatic.progress.updatedAt >= mcpRuntimeProgressCache.updatedAt)) {
    mcpRuntimeProgressCache = { ...automatic.progress, output:String(automatic.progress.output || '').slice(-6000) };
  }
  if (automatic.state === 'ready' && !automatic.progress && mcpDashboardState(mcpStatusCache).ready) mcpRuntimeProgressCache = null;
  if (mcpRuntimeProgressCache) mcpStatusCache.automaticSetup = { ...automatic, progress:mcpRuntimeProgressCache };
  if (automatic.state === 'ready' && mcpStatusCache.mcpPython?.valid === true && mcpDashboardState(mcpStatusCache).ready) completeIntegrationGuide();
  mcpStatusUpdatedAt = Date.now();
  loadProfilingEnabled = !!data?.loadProfiling?.enabled;
  updateGlobalMcpWarning(mcpStatusCache);
  if (state.tab === 'mcp') {
    const focusId = document.activeElement?.id;
    renderMcpPane(mcpStatusCache);
    if (mcpPendingSetupTarget) requestAnimationFrame(focusPendingMcpSetup);
    else if (focusId) document.getElementById(focusId)?.focus({ preventScroll:true });
  }
}

function mcpOnUsage(data) {
  if (!mcpStatusCache) return;
  if (data?.storePath !== undefined && data.storePath !== (mcpStatusCache.store?.path || '')) return;
  mcpStatusCache.usage = data || {};
  if (state.tab === 'mcp') renderMcpPane(mcpStatusCache);
}

function mcpOnGenerated(data) {
  if (data?.preview) mcpGeneratedCache = data;
  else if (data && !data.error) completeMcpUiAction('MCP server configuration generated successfully.');
  if (state.tab === 'mcp') renderMcpGenerated(data || {});
}

function mcpOnPathSize(data) {
  if (data?.key) mcpPathSizeCache.set(String(data.key), data);
  if (state.tab === 'mcp') renderMcpPathSize(data);
}

function mcpSetupPresentation(data) {
  const automatic = data?.automaticSetup || {};
  if (data?.store?.valid === false) return { kind:'store', label:helpText('Choose Knowledge Root', '选择知识目录'), text:helpText('The Knowledge Root is missing or unavailable. Choose a folder on this host first; MCP setup is optional.', '知识目录尚未选择或不可用。先选择当前主机上的文件夹；MCP 配置是可选的。') };
  if (data?.newerThanExpected) return { kind:'preserved', label:t('config.setupReviewRuntime'), text:'A newer PKM MCP runtime is installed and was preserved. Upgrade Personal Knowledge Manager before changing server code.' };
  if (automatic.state === 'running') return { kind:'running', label:t('config.setupViewProgress'), text:automatic.progress?.text || t('config.setupRunning') };
  if (data?.mcpPython?.valid === false) return { kind:'python', label:t('config.setupChoosePython'), text:automatic.error || t('config.setupPythonMissing') };
  if (automatic.state === 'action-required' && /close\/reconnect|drain|uncertain|process inspection/i.test(automatic.error || '')) return { kind:'review', label:t('config.setupReview'), text:automatic.error };
  if (['error','action-required'].includes(automatic.state)) return { kind:'retry', label:helpText('Review setup output', '查看配置错误与输出'), text:automatic.error || t('config.setupError') };
  if (!data?.mcpRuntime && data?.installed && data?.current) return { kind:'unknown', label:t('config.setupCheck'), text:t('config.setupUnknown') };
  if (!data?.installed) return { kind:'setup', label:helpText('Review server setup', '查看服务配置'), text:t('config.setupMissingServer') };
  if (!data?.current) {
    const installed = data?.installedVersion || 'unknown';
    const detail = installed === data?.expectedVersion
      ? `server v${installed} is current, but runtime components need update`
      : 'Optional MCP server code needs update';
    return { kind:'setup', label:helpText('Review component update', '查看组件更新'), text:detail + '. PKM prepares the managed runtime automatically.' };
  }
  if (!mcpDashboardState(data).ready) return { kind:'runtime', label:helpText('Review environment repair', '查看环境修复'), text:data?.mcpRuntime?.error || t('config.setupRuntimeMissing') };
  return { kind:'ready', label:t('config.setupReviewClient'), text:t('config.setupReady') };
}

function mcpSetupAction(button) {
  const presentation = mcpSetupPresentation(mcpStatusCache);
  if (presentation.kind === 'store') beginMcpUiAction('reconfigureKnowledgeRoot', {}, button);
  else if (presentation.kind === 'unknown') beginMcpUiAction('mcpStatus', {}, button);
  else openMcpSetup(presentation.kind === 'python' ? 'python' : ['running','retry','runtime'].includes(presentation.kind) ? 'progress'
    : presentation.kind === 'review' ? 'lifecycle' : ['setup','preserved'].includes(presentation.kind) ? 'server' : 'client');
}

function updateGlobalMcpWarning(data) {
  const banner = document.getElementById('mcp-global-warning');
  const text = document.getElementById('mcp-global-warning-text');
  const action = banner?.querySelector('.mcp-setup-action');
  if (!banner || !text) return;
  const presentation = mcpSetupPresentation(data);
  const uncertain = (data?.lifecycle?.instances || []).some(instance => instance.heartbeatFresh === true && instance.uncertainCalls > 0);
  const visible = !['ready','unknown','running'].includes(presentation.kind) || uncertain;
  banner.hidden = !visible;
  if (visible) banner.classList.remove('hidden'); else banner.classList.add('hidden');
  banner.dataset.setupState = presentation.kind;
  text.textContent = uncertain
    ? helpText('An operation may have changed your data. Check the affected files or records before sending it again.',
      '有操作可能已修改数据。请先核对相关文件或记录，不要重复提交。')
    : visible ? presentation.text : '';
  if (action) {
    action.hidden = uncertain || !visible;
    action.textContent = presentation.kind === 'review' ? helpText('Review setup output', '查看配置错误与输出') : presentation.label;
    action.onclick = presentation.kind === 'review' ? () => openMcpSetup('progress') : () => mcpSetupAction(action);
  }
}

function openMcpSetup(target) {
  const kind = target || (mcpSetupPresentation(mcpStatusCache).kind === 'python' ? 'python' : 'progress');
  if (kind !== 'client') document.getElementById('mcp-setup-wizard')?.close();
  mcpPendingSetupTarget = kind;
  if (kind === 'lifecycle') selectSettingsSubtab('mcp', 'debug');
  else selectSettingsSubtab('mcp', 'mcp');
  document.querySelector('.tab[data-tab="mcp"]')?.click();
  requestAnimationFrame(focusPendingMcpSetup);
}

function focusPendingMcpSetup() {
  if (!mcpPendingSetupTarget || state.tab !== 'mcp') return;
  applySettingsSubtab('mcp');
  const id = mcpPendingSetupTarget === 'server' ? 'mcp-regenerate-server-code' : mcpPendingSetupTarget === 'python' ? 'mcp-python-path' : mcpPendingSetupTarget === 'client' ? 'mcp-configure-native' : mcpPendingSetupTarget === 'lifecycle' ? 'mcp-lifecycle' : 'mcp-runtime-status';
  const element = document.getElementById(id);
  if (!element) return;
  const component = element.closest?.('[data-mcp-component-details]')?.dataset.mcpComponentDetails;
  if (component) setMcpComponentExpanded(component, true);
  if (mcpPendingSetupTarget === 'client') {
    mcpPendingSetupTarget = null;
    openMcpSetupWizard(1);
    return;
  }
  element.scrollIntoView({ behavior:'smooth', block:'center' });
  element.focus();
  mcpPendingSetupTarget = null;
}

function mcpVersionBadge(installed, current, installedVersion, expectedVersion) {
  if (!installed) return `<span ${mcpI18nAttrs('config.missingExpectedVersion', { version: expectedVersion || '?' })} style="font-size:11px;padding:2px 8px;border-radius:8px;background:var(--border);color:var(--muted)">Missing · expected v${esc(expectedVersion || '?')}</span>`;
  if (current) return `<span ${mcpI18nAttrs('config.currentVersion', { version: installedVersion })} style="font-size:11px;padding:2px 8px;border-radius:8px;background:#4ade8022;color:#4ade80">Current · v${esc(installedVersion)}</span>`;
  return `<span ${mcpI18nAttrs('config.outdatedVersion', { installed: installedVersion || 'unknown', expected: expectedVersion || '?' })} style="font-size:11px;padding:2px 8px;border-radius:8px;background:#f4b40022;color:#f4b400">Outdated · ${esc(installedVersion || 'unknown')} → v${esc(expectedVersion || '?')}</span>`;
}

function mcpRegeneratePresentation(data) {
  const installed = data?.installedVersion || 'missing';
  const expected = data?.expectedVersion || '?';
  const knowledgeInstalled = data?.installedKnowledgeVersion || 'missing';
  const knowledgeExpected = data?.knowledgeVersion || '?';
  const chatInstalled = data?.installedChatVersion || 'missing';
  const chatExpected = data?.chatVersion || '?';
  const recipeInstalled = data?.installedRecipeVersion || 'missing';
  const recipeExpected = data?.recipeVersion || '?';
  const agentSessionInstalled = data?.installedAgentSessionVersion || 'missing';
  const agentSessionExpected = data?.agentSessionVersion || '?';
  const label = !data?.installed
    ? `Generate Server Code · target v${expected}`
    : data?.current
      ? `Regenerate Server Code · v${expected}`
      : `Regenerate Server Code · v${installed} → v${expected}`;
  const title = data?.current
    ? `Generated server is current: Unified v${expected}, Knowledge v${knowledgeExpected}, Chat v${chatExpected}, Recipes v${recipeExpected}, Agent Sessions v${agentSessionExpected}.`
    : `Regenerate Unified v${installed} → v${expected}; Knowledge v${knowledgeInstalled} → v${knowledgeExpected}; Chat v${chatInstalled} → v${chatExpected}; Recipes v${recipeInstalled} → v${recipeExpected}; Agent Sessions v${agentSessionInstalled} → v${agentSessionExpected}.`;
  const key = !data?.installed ? 'config.generateServerTarget' : data?.current ? 'config.regenerateServerCurrent' : 'config.regenerateServerTransition';
  const params = !data?.installed ? { version: expected } : data?.current ? { version: expected } : { installed, expected };
  return { label, title, key, params };
}

function mcpRegeneratePresentation(data) {
  const installed = data?.installedVersion || 'missing';
  const expected = data?.expectedVersion || '?';
  const knowledgeInstalled = data?.installedKnowledgeVersion || 'missing';
  const knowledgeExpected = data?.knowledgeVersion || '?';
  const chatInstalled = data?.installedChatVersion || 'missing';
  const chatExpected = data?.chatVersion || '?';
  const recipeInstalled = data?.installedRecipeVersion || 'missing';
  const recipeExpected = data?.recipeVersion || '?';
  const agentSessionInstalled = data?.installedAgentSessionVersion || 'missing';
  const agentSessionExpected = data?.agentSessionVersion || '?';
  const label = !data?.installed
    ? `Generate Server Code · target v${expected}`
    : data?.current
      ? `Regenerate Server Code · v${expected}`
      : `Regenerate Server Code · v${installed} → v${expected}`;
  const title = data?.current
    ? `Generated server is current: Unified v${expected}, Knowledge v${knowledgeExpected}, Chat v${chatExpected}, Recipes v${recipeExpected}, Agent Sessions v${agentSessionExpected}.`
    : `Regenerate Unified v${installed} → v${expected}; Knowledge v${knowledgeInstalled} → v${knowledgeExpected}; Chat v${chatInstalled} → v${chatExpected}; Recipes v${recipeInstalled} → v${recipeExpected}; Agent Sessions v${agentSessionInstalled} → v${agentSessionExpected}.`;
  const key = !data?.installed ? 'config.generateServerTarget' : data?.current ? 'config.regenerateServerCurrent' : 'config.regenerateServerTransition';
  const params = !data?.installed ? { version: expected } : data?.current ? { version: expected } : { installed, expected };
  return { label, title, key, params };
}

function mcpDashboardState(data) {
  const process = data?.mcpProcess || { running:false, available:false, detail:'Not checked' };
  const runtime = data?.mcpRuntime || {};
  const store = data?.store || {};
  return {
    process, runtime, store,
    ready: !!store.valid && !!runtime.healthy && (!!data?.current || !!data?.newerThanExpected),
  };
}

function mcpStatusLight(kind, label, key = '', params = {}) {
  return `<span class="mcp-status mcp-status-${kind}"><span class="mcp-status-dot"></span><span ${key ? mcpI18nAttrs(key, params) : ''}>${esc(label)}</span></span>`;
}
function renderMcpLifecycle(lifecycle) {
  if (!lifecycle) return '';
  const label = (key, text) => `<span ${mcpI18nAttrs('config.lifecycle' + key)}>${text}</span>`;
  const count = value => Number.isInteger(value) && value >= 0 ? String(value) : 'unknown';
  const instances = Array.isArray(lifecycle.instances) ? lifecycle.instances : [];
  const attention = instances.some(instance => instance.heartbeatFresh === true
    && (['draining', 'action-required'].includes(instance.observedState) || instance.uncertainCalls > 0 || instance.controlError));
  return `<details id="mcp-lifecycle" tabindex="-1"${attention ? ' open' : ''} style="border:1px solid ${attention ? '#f4b40066' : 'var(--border)'};border-radius:8px;padding:12px 14px;margin-bottom:16px;overflow-wrap:anywhere">
    <summary>${label('Title', 'Managed MCP lifecycle')} · ${instances.length}</summary>
    <p>${label('Boundary', 'Runtime prepared does not mean the actual client connection has been verified. Instance observations are not a client handshake.')}</p>
    <div>${esc(lifecycle.reason || lifecycle.connectionState || 'unverified')}</div>
    ${lifecycle.action ? `<div>${esc(lifecycle.action)}</div>` : ''}
    <p>${label('Generation', 'Configured generation')}: <code>${esc(lifecycle.configuredGeneration || 'unprepared')}</code></p>
    ${instances.length ? `<div style="overflow-x:auto"><table class="mcp-path-table"><thead><tr>
      <th>${label('Instance', 'Instance / PID')}</th><th>${label('InstanceGeneration', 'Instance generation')}</th>
      <th>Launch attribution (reported)</th><th>${label('Observed', 'Observed state')}</th><th>${label('InFlight', 'In-flight calls')}</th><th>${label('Uncertain', 'Uncertain calls')}</th>
    </tr></thead><tbody>${instances.map(instance => `<tr>
      <td>${esc(instance.instanceId || 'unknown')} / ${esc(count(instance.pid))}</td>
      <td><code>${esc(instance.generation || 'unknown')}</code></td>
      <td>${mcpLaunchAttributionHtml(instance.attribution, instance.heartbeatFresh)}</td>
      <td>${esc(instance.heartbeatFresh === true ? instance.observedState || 'unknown' : 'unknown')}</td>
      <td>${esc(count(instance.inFlight))}</td><td>${esc(count(instance.uncertainCalls))}</td>
    </tr>`).join('')}</tbody></table></div>` : `<p>${label('Empty', 'No instrumented instance observed; legacy process state is unknown. Reconnect through the actual client.')}</p>`}
  </details>`;
}
function mcpLaunchAttributionHtml(attribution, fresh) {
  if (!attribution || attribution.schema !== 'pkm.mcp.attribution/v1') {
    return 'Window / Chat: unverified · legacy or missing launch metadata';
  }
  const lines = [
    `Source: ${attribution.source || 'unknown'} · ${fresh === true ? 'launch context reported' : 'historical launch context; not current ownership'}`,
    attribution.scope === 'shared-host' ? 'Shared host/provider process · not a single Chat'
      : attribution.scope === 'chat' && typeof attribution.chatId === 'string' ? `Chat: ${attribution.chatId} (caller provided)`
      : 'Chat: unknown / not supplied',
    `Editor session: ${attribution.editorSessionId || 'unknown'} (not a unique window ID)`,
    `Extension host: ${attribution.hostId || 'unknown'} · PID ${attribution.extensionHostPid || 'unknown'}`,
  ];
  if (attribution.hostSlotId) lines.push(`Host registry slot: ${attribution.hostSlotId} (workspace/storage correlation; not a unique window ID)`);
  if (attribution.workspace) lines.push(`Workspace: ${attribution.workspace}`);
  if (attribution.machine) lines.push(`Machine: ${attribution.machine}`);
  if (attribution.remoteName) lines.push(`Remote: ${attribution.remoteName}`);
  if (attribution.extensionHostLogUri) lines.push(`${attribution.remoteName ? 'Remote Extension Host log location (not the Windows renderer)' : 'Extension Host log location'}: ${attribution.extensionHostLogUri} (reported location evidence only)`);
  return lines.map(line => esc(line)).join('<br>');
}
function mcpPathSizeText(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unavailable';
  const units = ['B','KB','MB','GB','TB']; let value = bytes; let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value.toFixed(index === 0 || value >= 100 ? 0 : 1)} ${units[index]}`;
}
function renderMcpPathSize(data) {
  const element = document.querySelector(`[data-mcp-path-size="${CSS.escape(String(data?.key || ''))}"]`);
  if (!element) return;
  element.textContent = data?.error ? data.error : mcpPathSizeText(Number(data?.bytes));
  element.title = data?.error ? data.error : `${Number(data?.bytes || 0).toLocaleString()} bytes`;
}
function refreshMcpPathSizes(button) {
  document.querySelectorAll('[data-mcp-path-size]').forEach(element => { element.textContent = 'Calculating…'; element.title = ''; });
  beginMcpUiAction('refreshMcpPathSizes', {}, button);
}

let mcpGuideDeferred = !!vscode.getState()?.mcpGuideDeferred;
let mcpRuntimeProgressCache = null;

function deferIntegrationGuide() {
  mcpGuideDeferred = true;
  vscode.setState({ ...(vscode.getState() || {}), mcpGuideDeferred:true });
  document.getElementById('pkm-first-run-guide')?.remove();
  document.querySelectorAll('.pkm-first-run-target').forEach(element => element.classList.remove('pkm-first-run-target'));
  if (state.tab === 'mcp' && mcpStatusCache) renderMcpPane(mcpStatusCache);
}
function resumeIntegrationGuide() {
  mcpGuideDeferred = false;
  vscode.setState({ ...(vscode.getState() || {}), mcpGuideDeferred:false });
  openMcpSetup('python');
  if (mcpStatusCache) renderMcpPane(mcpStatusCache);
}
function completeIntegrationGuide() {
  const pending = mcpStatusCache?.firstRunGuide?.visible || document.getElementById('pkm-first-run-guide');
  if (!pending) return;
  if (mcpStatusCache?.firstRunGuide) mcpStatusCache.firstRunGuide.visible = false;
  deferIntegrationGuide();
  ask('dismissIntegrationGuide', {});
}

function renderIntegrationGuide(data) {
  const guide = data?.firstRunGuide;
  if (!guide?.visible || guide.step !== 'python' || mcpGuideDeferred) return '';
  return `<aside id="pkm-first-run-guide" class="pkm-first-run-guide" data-step="${esc(guide.step)}" role="dialog" aria-label="First configuration guide">
    <div><strong>${helpText('First-time setup', '首次配置')}</strong><button class="tbtn" data-i18n="config.setupLater" onclick="deferIntegrationGuide()">${esc(t('config.setupLater'))}</button></div>
    <button class="tbtn" onclick="openMcpSetupWizard()">${helpText('Setup wizard', '配置向导')}</button>
  </aside>`;
}

function mcpClientRegistrationStatusHtml(data) {
  return `<strong>Default CLI user configuration: ${esc(data?.clientRegistration?.copilot?.state || 'not inspected')}</strong><br><code>${esc(data?.clientRegistration?.copilot?.path || '')}</code><br>${esc(data?.clientRegistration?.copilot?.detail || '')}`;
}

function renderMcpClientSetup(data) {
  const runtime = data?.mcpRuntime || {};
  return `<section aria-labelledby="mcp-wizard-definition">
    <h3 id="mcp-wizard-definition" data-i18n="config.definitionTitle">${esc(t('config.definitionTitle'))}</h3>
    ${data?.installed ? `<p><strong data-i18n="config.currentMachinePreview">${esc(t('config.currentMachinePreview'))}</strong>
      ${data?.nativeMcpProvider && data?.accountBinding?.registrationOwner !== 'manual-user'
        ? `<span data-i18n="config.definitionAutomatic">${esc(t('config.definitionAutomatic'))}</span>`
        : `<span data-i18n="config.definitionManual">${esc(t('config.definitionManual'))}</span>`}
      <span data-i18n="config.definitionCommand">${esc(t('config.definitionCommand'))}</span></p>
      <pre><code id="mcp-cfg-code"></code></pre>
      ${!data?.nativeMcpProvider || data?.accountBinding?.registrationOwner === 'manual-user' ? `<button class="tbtn" onclick="copyCfg()" data-i18n="config.copySnippet">${esc(t('config.copySnippet'))}</button>` : ''}`
      : `<p data-i18n="config.copilotRegistrationNotReady">${esc(t('config.copilotRegistrationNotReady'))}</p>`}
    <button class="tbtn" id="mcp-wizard-configure-native" onclick="beginMcpUiAction('configureNativeMcpDiscovery',{},this)">Configure PKM MCP...</button>
  </section>
  <section aria-labelledby="mcp-account-registration">
    <h3 id="mcp-account-registration" data-i18n="config.registration">${esc(t('config.registration'))}</h3>
    <p data-i18n="config.restartServer">${esc(t('config.restartServer'))}</p>
    <div id="mcp-copilot-registration">
      <strong>Copilot CLI / SDK: explicit user-level registration</strong>
      <p data-i18n="config.copilotRegistrationDescription">${esc(t('config.copilotRegistrationDescription'))}</p>
      <div id="mcp-copilot-registration-status">${mcpClientRegistrationStatusHtml(data)}</div>
      <button class="tbtn" id="mcp-register-copilot-user" onclick="beginMcpUiAction('registerCopilotMcp',{},this)" ${runtime.healthy && data?.installed ? '' : 'disabled'}>Register Copilot CLI MCP (User)</button>
      <p>Review and confirm the host, account path and launch command before writing. The command backs up an existing file, preserves unrelated entries and rejects conflicts or edits made after review. It never writes project configuration or starts a server. Registration does not prove client discovery, trust or callable tools. Alternatively, use the manual steps below. Custom CLI --config-dir locations are not modified.</p>
      <ol>
        <li data-i18n="config.copilotRegistrationPrepare">${esc(t('config.copilotRegistrationPrepare'))}</li>
        <li><span data-i18n="config.copilotRegistrationMerge">${esc(t('config.copilotRegistrationMerge'))}</span>
          <pre><code id="mcp-copilot-cfg-code" data-i18n="config.copilotRegistrationNotReady">${esc(t('config.copilotRegistrationNotReady'))}</code></pre>
          <button id="mcp-copy-copilot-cfg" class="tbtn" onclick="copyCopilotMcpCfg()" data-i18n="config.copilotRegistrationCopy" disabled>${esc(t('config.copilotRegistrationCopy'))}</button>
          <div data-i18n="config.copilotRegistrationSchema">${esc(t('config.copilotRegistrationSchema'))}</div>
        </li>
        <li><span data-i18n="config.copilotRegistrationVerify">${esc(t('config.copilotRegistrationVerify'))}</span>
          <pre>copilot mcp list
copilot mcp get pkm</pre>
        </li>
      </ol>
      <p data-i18n="config.copilotRegistrationRemote">${esc(t('config.copilotRegistrationRemote'))}</p>
    </div>
  </section>`;
}

function openMcpSetupWizard(initialStep = 0) {
  const existing = document.getElementById('mcp-setup-wizard');
  if (existing) {
    if (initialStep === 1) existing.dispatchEvent(new Event('show-client-setup'));
    existing.focus(); return;
  }
  const previousFocus = document.activeElement;
  const dialog = document.createElement('dialog');
  dialog.id = 'mcp-setup-wizard'; dialog.className = 'mcp-setup-wizard mcp-components';
  dialog.setAttribute('aria-labelledby', 'mcp-setup-wizard-title');
  const heading = document.createElement('h2'); heading.id = 'mcp-setup-wizard-title';
  const progress = document.createElement('p'); progress.className = 'mcp-wizard-progress'; progress.setAttribute('role', 'status');
  const body = document.createElement('div');
  const notice = document.createElement('p'); notice.id = 'mcp-wizard-notice'; notice.setAttribute('role', 'status');
  const actions = document.createElement('div'); actions.className = 'mcp-component-actions';
  const back = document.createElement('button'); back.type = 'button'; back.className = 'tbtn'; back.textContent = t('experience.back');
  const next = document.createElement('button'); next.type = 'button'; next.className = 'tbtn primary';
  const close = document.createElement('button'); close.type = 'button'; close.className = 'tbtn'; close.textContent = t('config.setupLater');
  let step = initialStep === 1 ? 1 : 0;
  const render = () => {
    heading.textContent = step === 0 ? t('config.gettingStartedTitle') : helpText('Connect your assistant', '连接你的助手');
    progress.textContent = t('experience.stepProgress', { current:step + 1, total:2 });
    body.innerHTML = step === 0 ? `${renderGettingStarted(mcpStatusCache)}
      <details><summary>${esc(t('config.whyTitle'))}</summary><p>${esc(t('config.whyIntro'))}</p><ul>${['Search','Write','Chat','Sync'].map(key =>
      `<li><strong>${esc(t(`config.why${key}Title`))}</strong> ${esc(t(`config.why${key}Description`))}</li>`).join('')}</ul></details>`
      : `<p>${esc(t('config.setupPythonExplanation'))}</p><p>${esc(t('config.setupClientExplanation'))}</p>${renderMcpClientSetup(mcpStatusCache)}`;
    if (step === 1 && mcpStatusCache?.installed && mcpStatusCache?.mcpRuntime?.healthy) {
      const snippet = mcpStatusCache?.combinedRegistry || mcpGeneratedCache?.configSnippet || window._mcpCfg;
      if (snippet) renderMcpGenerated({ configSnippet:snippet, preview:true });
    }
    back.hidden = step === 0;
    next.textContent = step === 0 ? t('experience.next') : mcpSetupPresentation(mcpStatusCache).kind === 'ready'
      ? t('experience.finish') : helpText('Continue setup', '继续配置');
  };
  dialog.addEventListener('show-client-setup', () => { step = 1; render(); next.focus(); });
  back.onclick = () => { step = 0; render(); next.focus(); };
  next.onclick = () => {
    if (step === 0) { step = 1; render(); next.focus(); }
    else {
      dialog.close();
      if (mcpSetupPresentation(mcpStatusCache).kind !== 'ready') mcpSetupAction();
    }
  };
  close.onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    dialog.remove();
    const returnFocus = previousFocus?.isConnected ? previousFocus : document.getElementById('mcp-setup-wizard-launcher');
    returnFocus?.focus();
  }, { once:true });
  actions.append(back, next, close); dialog.append(heading, progress, body, notice, actions);
  document.body.append(dialog); render(); dialog.showModal(); next.focus();
}

function createGettingStartedNote(button) {
  document.getElementById('mcp-setup-wizard')?.close();
  document.querySelector('.workspace-button[data-workspace="knowledge"]')?.click();
  document.querySelector('.tab[data-tab="notes"]')?.click();
  ask('createKnowledgeItem', {area:'notes'}, button);
}
function renderGettingStarted(data) {
  const presentation = mcpSetupPresentation(data);
  return `<div class="pkm-getting-started">
    <p data-i18n="config.gettingStartedBasic">${esc(t('config.gettingStartedBasic'))}</p>
    <button class="tbtn primary" data-i18n="config.gettingStartedCreateNote" data-pending-label="Creating…" onclick="createGettingStartedNote(this)">${esc(t('config.gettingStartedCreateNote'))}</button>
    <details><summary data-i18n="config.gettingStartedOptional">${esc(t('config.gettingStartedOptional'))}</summary>
      <p>${esc(presentation.text)}</p>
      <button class="tbtn" onclick="mcpSetupAction(this)">${esc(presentation.label)}</button>
      ${mcpGuideDeferred && data?.firstRunGuide?.visible ? `<button class="tbtn" onclick="resumeIntegrationGuide()">${esc(t('config.setupResume'))}</button>` : ''}
      <p data-i18n="config.setupPythonExplanation">${esc(t('config.setupPythonExplanation'))}</p>
      ${presentation.kind === 'python' ? `<p><span data-i18n="config.setupInstallHint">${esc(t('config.setupInstallHint'))}</span> <a href="https://www.python.org/downloads/">${esc(t('config.setupInstallPython'))}</a></p>` : ''}
      <p data-i18n="config.setupClientExplanation">${esc(t('config.setupClientExplanation'))}</p>
    </details>
  </div>`;
}
function mcpRuntimeProgressHtml(data) {
  const automatic = data?.automaticSetup || {};
  const progress = automatic.progress || mcpRuntimeProgressCache;
  const text = automatic.state === 'error' || automatic.state === 'action-required' ? automatic.error || 'Setup needs attention.'
    : progress?.text || (automatic.state === 'running' ? 'Preparing optional MCP; waiting for the next setup observation…' : mcpSetupPresentation(data).text);
  const elapsed = Number.isFinite(progress?.startedAt) ? Math.max(0, Math.floor(((progress.updatedAt || Date.now()) - progress.startedAt) / 1000)) : null;
  const needsAction = ['error','action-required'].includes(automatic.state) || data?.mcpRuntime?.healthy === false && automatic.state !== 'running';
  const guidance = needsAction ? problemGuidanceHtml(text,
    helpText('Check the phase and output below. Select a valid base Python before creating or repairing the managed runtime. Review active clients first; never repeat uncertain writes.',
      '查看当前阶段和下方输出。创建或修复托管环境前先选择有效的基础 Python，并审查正在使用它的客户端；不要重复结果不确定的写入。'),
    `<button class="tbtn" onclick="openMcpSetup('python')">${esc(t('config.setupChoosePython'))}</button><button class="tbtn" onclick="openMcpSetup('lifecycle')">${esc(helpText('Review active clients','查看活动客户端'))}</button>`, 'setup') : '';
  return `<div role="status" aria-live="polite" aria-atomic="true"><strong>${esc(progress?.phase || automatic.state || 'Not checked')}</strong> · ${esc(text)}${elapsed === null ? '' : ` <small>(${elapsed}s observed)</small>`}</div>${guidance}${progress?.output ? `<details open><summary>Latest setup output</summary><pre class="mcp-progress-output">${esc(String(progress.output).slice(-6000))}</pre></details>` : ''}`;
}

function renderSkillRouterField(data) {
  const routers = data?.skillRouters || [];
  return `<details class="mcp-router-field"><summary><span>Skill Router</span><small>${routers.length} active</small></summary>
    <div class="mcp-router-list">${routers.map(router => `<div class="mcp-router-row">
      <span class="mcp-router-name"><strong>${esc(router.name)}</strong><small>${esc(router.kind)}</small></span>
      <code>${esc(router.version)}</code>
      ${mcpStatusLight(router.status === 'active' ? 'good' : 'warn', router.status === 'active' ? 'Active' : router.status)}
      <span class="mcp-router-description">${esc(router.description || '')}</span>
    </div>`).join('') || '<div class="empty">No retrieval routes configured.</div>'}</div>
  </details>`;
}

function renderMcpDashboard(data) {
  const status = mcpDashboardState(data);
  const paths = data?.paths || {};
  const processKind = status.process.running ? 'good' : status.ready ? 'warn' : 'bad';
  const processLabel = status.process.running ? `Running${status.process.pid ? ` · PID ${status.process.pid}` : ''}` : status.ready ? 'Ready · starts on demand' : 'Setup required';
  const processLabelKey = status.process.running ? status.process.pid ? 'config.runningPid' : 'config.running' : status.ready ? 'config.readyOnDemand' : 'config.setupRequired';
  const automatic = data?.automaticSetup || { state: 'idle', error: '' };
  const automaticReady = automatic.state === 'ready' && status.ready;
  const presentation = mcpSetupPresentation(data);
  const automaticDetail = presentation.text;
  const externalLink = data?.externalLink || { options: [], selected: '', unavailable: false, contentPort: 39502 };
  const externalOptions = (externalLink.options || []).map(item => `<option value="${esc(item.address)}" ${item.address === externalLink.selected ? 'selected' : ''}>${esc(item.label || item.address)}</option>`).join('');
  const unavailableOption = externalLink.unavailable ? `<option value="${esc(externalLink.selected)}" selected disabled>Unavailable · ${esc(externalLink.selected)}</option>` : '';
  const rows = [
    ['Unified MCP Server', data?.installedVersion ? `v${data.installedVersion}` : 'Missing', `v${data?.expectedVersion || '?'}`, data?.current || data?.newerThanExpected, '<span class="mcp-no-action">Automatic</span>', data?.newerThanExpected ? 'Newer installed' : '', data?.newerThanExpected ? 'info' : ''],
    ['Knowledge schema', data?.installedKnowledgeVersion ? `v${data.installedKnowledgeVersion}` : 'Missing', `v${data?.knowledgeVersion || '?'}`, data?.installedKnowledgeVersion === data?.knowledgeVersion, '<span class="mcp-no-action">Automatic</span>'],
    ['Chat schema', data?.installedChatVersion ? `v${data.installedChatVersion}` : 'Missing', `v${data?.chatVersion || '?'}`, data?.installedChatVersion === data?.chatVersion, '<span class="mcp-no-action">Automatic</span>'],
    ['Recipe runtime', data?.installedRecipeVersion ? `v${data.installedRecipeVersion}` : 'Missing', `v${data?.recipeVersion || '?'}`, data?.installedRecipeVersion === data?.recipeVersion, '<span class="mcp-no-action">Automatic</span>'],
    ['Agent Session runtime', data?.installedAgentSessionVersion ? `v${data.installedAgentSessionVersion}` : 'Missing', `v${data?.agentSessionVersion || '?'}`, data?.installedAgentSessionVersion === data?.agentSessionVersion, '<span class="mcp-no-action">Automatic</span>'],
  ];
  for (const row of rows) {
    if (!row[3]) row[4] = `<button class="tbtn" onclick="openMcpSetup('server')">${esc(helpText('Review component setup','查看组件配置'))}</button>`;
  }
  const setup = [
    [status.store.valid, 'Knowledge location', status.store.valid ? status.store.path : 'Choose where this machine stores PKM Markdown files.', status.store.valid ? '<span class="mcp-no-action">Configured</span>' : `<button class="tbtn" onclick="beginMcpUiAction('reconfigureKnowledgeRoot',{},this)">${esc(helpText('Choose Knowledge Root','选择知识目录'))}</button>`],
    [!!data?.mcpPython?.valid, 'Python 3.10+', data?.mcpPython?.valid ? `${data.mcpPython.path} · ${data.mcpPython.version}` : 'Select and validate a Python executable.', '<button class="tbtn" onclick="openMcpSetup(\'python\')">Choose Python</button>'],
    [automaticReady, 'Automatic integration', automaticDetail, `<button class="tbtn" data-pending-label="Checking…" onclick="mcpSetupAction(this)">${esc(presentation.label)}</button>`],
    [!!data?.accountBinding, 'Account binding (not client discovery)', data?.accountBinding ? `VS Code owner: ${data.accountBinding.registrationOwner}. ~/.pkm/mcp-binding.json is not a client registration. Verify each client separately.` : 'Complete account-level PKM setup.', '<button class="tbtn" onclick="beginMcpUiAction(\'configureNativeMcpDiscovery\',{},this)">Configure PKM MCP...</button>'],
  ];
  return `<section class="mcp-dashboard">
    <div class="mcp-dashboard-head"><div><h2>PKM Integration Status</h2><p>Server runtime and generated schemas are versioned independently.</p></div><div class="mcp-running">${mcpStatusLight(processKind, processLabel, processLabelKey, { pid: status.process.pid || '' })}<button class="tbtn" data-pending-label="Refreshing…" onclick="beginMcpUiAction('mcpStatus',{},this)" title="Refresh process and version status" aria-label="Refresh process and version status">${uiIcon('refresh')}</button></div></div>
    <div class="mcp-runtime-note" ${status.process.detail === 'Generated server process detected.' ? 'data-i18n="config.processDetected"' : ''}>${esc(status.process.detail || '')}${!status.process.running && status.ready ? ' <span data-i18n="config.onDemandHelp">Stdio MCP servers start when an MCP client requests pkm; use MCP: List Servers to start it manually.</span>' : ''}</div>
    ${renderSkillRouterField(data)}
    <div class="mcp-paths"><div class="mcp-paths-head"><h3>External links</h3></div>
      <div class="mcp-setup-step done"><span class="mcp-step-number">↗</span><span><strong>Default hostname or interface</strong><small>Used by public content, Chatroom, Subscription, and Server Stable Links.</small></span><span class="mcp-row-action"><select onchange="ask('setExternalLinkHost',{address:this.value})" title="Choose the hostname or network interface used in external links">${unavailableOption}${externalOptions}</select></span></div>
      <div class="mcp-setup-step done"><span class="mcp-step-number">:</span><span><strong>Public Content Gateway port</strong><small>Stable across restarts. Private content is excluded and returns 404.</small></span><span class="mcp-row-action"><input type="number" min="1024" max="65535" value="${Number(externalLink.contentPort || 39502)}" onchange="ask('setContentGatewayPort',{port:Number(this.value)})" title="Fixed port for stable public content links"></span></div>
    </div>
    <div class="mcp-version-table-wrap"><table class="mcp-version-table"><colgroup><col class="mcp-version-component-col"><col class="mcp-version-number-col"><col class="mcp-version-number-col"><col class="mcp-version-status-col"><col class="mcp-version-action-col"></colgroup><thead><tr><th>Component</th><th>Installed</th><th>Target</th><th>Status</th><th>Action</th></tr></thead><tbody>${rows.map(row => `<tr><th scope="row">${row[0]}</th><td><code>${esc(row[1])}</code></td><td><code>${esc(row[2])}</code></td><td>${mcpStatusLight(row[6] || (row[3] ? 'good' : 'warn'), row[5] || (row[3] ? 'Current' : 'Update available'))}</td><td class="mcp-row-action">${row[4]}</td></tr>`).join('')}</tbody></table></div>
    <div class="mcp-paths"><div class="mcp-paths-head"><h3>Paths</h3><div class="pkm-config-actions"><button class="tbtn" data-pending-label="Calculating…" onclick="refreshMcpPathSizes(this)" title="Recalculate disk usage">${uiIcon('refresh', 'Refresh sizes')}</button></div></div>
      <div class="mcp-path-table-wrap"><table class="mcp-path-table"><colgroup><col class="mcp-path-type-col"><col><col class="mcp-path-size-col"><col class="mcp-path-source-col"></colgroup>
        <thead><tr><th>Path Type</th><th>Location</th><th>Disk Usage</th><th>Action</th></tr></thead>
        <tbody>
          <tr><td>Knowledge root</td><td><code title="${esc(paths.store || '')}">${esc(paths.store || 'Not configured')}</code><div class="pkm-skill-detail">${esc(data?.store?.host ? `machine-local · ${data.store.host}` : 'machine-local')}</div>${data?.store?.cloudSynchronized ? `<div class="mcp-cloud-root-warning">${uiIcon('warning')} ${esc(data.store.cloudSynchronized.provider)} can cause file locks and permission races. GitHub Sync already provides cross-machine sync; move this root to a normal local folder.</div>` : ''}</td><td data-mcp-path-size="store">Not calculated</td><td><button class="tbtn" data-pending-label="Reconfiguring…" onclick="beginMcpUiAction('reconfigureKnowledgeRoot',{},this)" title="Choose a different machine-local Knowledge Root">${uiIcon('settings-gear', 'Reconfigure')}</button></td></tr>
          <tr><td>Environments root</td><td><code title="${esc(paths.environments || '')}">${esc(paths.environments || 'Not configured')}</code><div class="pkm-skill-detail">Machine-local storage for migrated/created conda, venv, uv environments and the managed pkm-mcp runtime. This directory can grow very large.</div></td><td data-mcp-path-size="environments">Not calculated</td><td><button class="tbtn" data-pending-label="Reconfiguring…" onclick="beginMcpUiAction('reconfigureEnvironmentsRoot',{},this)" title="Choose where managed environments are stored on this machine">${uiIcon('settings-gear', 'Reconfigure')}</button></td></tr>
          <tr><td>Managed MCP runtime</td><td><code title="${esc(paths.runtime || '')}">${esc(paths.runtime || 'Not created')}</code><div class="pkm-skill-detail">Machine-local virtual environment; reconfiguration rebuilds it at the new path.</div></td><td data-mcp-path-size="runtime">Not calculated</td><td><button class="tbtn" data-pending-label="Rebuilding…" onclick="beginMcpUiAction('reconfigureMcpRuntimePath',{},this)">${uiIcon('settings-gear', 'Reconfigure & Rebuild')}</button></td></tr>
          <tr><td>MCP Base Python</td><td><code title="${esc(paths.python || '')}">${esc(paths.python || 'Not configured')}</code><div class="pkm-skill-detail">Machine-local Python executable used to build the managed runtime.</div></td><td data-mcp-path-size="python">Not calculated</td><td><button class="tbtn" onclick="openMcpSetup('python')">${uiIcon('settings-gear', 'Configure & Rebuild')}</button></td></tr>
          <tr><td>MCP server directory</td><td><code title="${esc(paths.serverDirectory || '')}">${esc(paths.serverDirectory || 'Not generated')}</code><div class="pkm-skill-detail">Machine-local generated server code; reconfiguration regenerates all files.</div></td><td data-mcp-path-size="serverDirectory">Not calculated</td><td><button class="tbtn" data-pending-label="Regenerating…" onclick="beginMcpUiAction('reconfigureMcpServerPath',{},this)">${uiIcon('settings-gear', 'Reconfigure & Regenerate')}</button></td></tr>
        </tbody>
      </table></div>
    </div>
    <div class="mcp-setup-guide"><h3>Setup progress</h3><div class="mcp-setup-list">${setup.map((step, index) => `<div class="mcp-setup-step ${step[0] ? 'done' : 'needed'}"><span class="mcp-step-number">${step[0] ? '✓' : index + 1}</span><span><strong>${esc(step[1])}</strong><small ${step[4] ? mcpI18nAttrs(step[4], step[5] || {}) : ''}>${esc(step[2])}</small></span><span class="mcp-row-action">${step[3]}</span></div>`).join('')}</div></div>
  </section>`;
}

function renderLoadProfiling(data) {
  const loadProfiling = data?.loadProfiling || {};
  const baseline = data?.baseline;
  const metric = value => value?.available ? String(Math.round(value.value * 100)) + '%' : 'Unavailable';
  return `<section class="mcp-paths mcp-load-profiling"><div class="mcp-paths-head"><h3>Load profiling</h3><div class="pkm-config-actions">
    <button class="tbtn" onclick="ask('showLoadProfilingOutput',{})">${uiIcon('output', 'Show output')}</button>
    <button class="tbtn" onclick="ask('openLoadProfilingLog',{})">${uiIcon('file-text', 'Open log')}</button>
    <button class="tbtn" onclick="ask('clearLoadProfilingLog',{})">${uiIcon('clear-all', 'Clear')}</button>
  </div></div>
    <div class="mcp-setup-step ${loadProfiling.enabled ? 'done' : ''}">
      <span class="mcp-step-number">${loadProfiling.enabled ? '●' : '○'}</span>
      <span><strong>Profile first-open and view loading</strong><small>Records privacy-safe phase timings and counts only. Knowledge content, search text, file paths, and credentials are excluded. Disabled by default.</small></span>
      <span class="mcp-row-action"><label class="pkm-inline-toggle"><input type="checkbox" ${loadProfiling.enabled ? 'checked' : ''} onchange="ask('setLoadProfiling',{enabled:this.checked})"> Debug profiling</label></span>
    </div>
    <div class="pkm-skill-detail"><code>${esc(loadProfiling.logFile || 'Profiling log is created after the extension initializes.')}</code></div>
    ${baseline ? `<div class="pkm-skill-detail"><strong>P0 local baseline · ${baseline.enabled ? 'Opt-in enabled' : 'Disabled'}</strong>
      <p>Structured counts and timings only; no prompts, inputs, outputs, bodies, identifiers, or remote telemetry. Synthetic fixtures are not human UX evidence.</p>
      <p>Storage: ${esc(baseline.storage?.status || 'Unavailable')}${baseline.storage?.reasonCode ? ' · ' + esc(baseline.storage.reasonCode) : ''} · Collection: ${esc(baseline.collection?.status || 'Unavailable')}${baseline.collection?.reasonCode ? ' · ' + esc(baseline.collection.reasonCode) : ''}</p>
      <p>Start success: ${esc(metric(baseline.observed.startSuccess))} · Cancellation: ${esc(metric(baseline.observed.cancellation))} · Restart loss: ${esc(metric(baseline.observed.restartLoss))} · Waiting recovery: ${esc(metric(baseline.observed.waitingRecovery))} · Repeated approval: ${esc(metric(baseline.observed.repeatedApproval))} · Unknown effects: ${esc(baseline.observed.unknownEffects ?? 'Unavailable')}</p>
      <p>Find next step: ${esc(baseline.observed.nextStepMs.available ? baseline.observed.nextStepMs.mean + ' ms' : 'Unavailable')} · Human UX: ${baseline.personas.map(row => `${esc(row.persona)}: ${esc(row.humanUxEvidence)}`).join(' · ')}</p>
    </div>` : ''}
  </section>`;
}

function setMcpComponentExpanded(id, expanded) {
  const row = document.getElementById(`mcp-component-${id}-details`);
  const toggle = document.getElementById(`mcp-component-${id}-toggle`);
  if (!row || !toggle) return;
  if (expanded) mcpExpandedComponents.add(id); else mcpExpandedComponents.delete(id);
  row.hidden = !expanded; toggle.setAttribute('aria-expanded', String(expanded));
}

function toggleMcpComponent(id, event) {
  if (event && event.target.closest('button,a,input,select,textarea,label')) return;
  setMcpComponentExpanded(id, !mcpExpandedComponents.has(id));
}

function renderMcpComponents(data) {
  const python = data?.mcpPython || { valid:false };
  const runtime = data?.mcpRuntime || { exists:false, healthy:false };
  const row = (id, name, status, actions, details) => `<tr class="mcp-component-row" onclick="toggleMcpComponent('${id}',event)">
    <th scope="row"><button id="mcp-component-${id}-toggle" type="button" class="mcp-component-toggle" aria-expanded="${mcpExpandedComponents.has(id)}" aria-controls="mcp-component-${id}-details" onclick="toggleMcpComponent('${id}')"><span class="codicon codicon-chevron-right" aria-hidden="true"></span>${name}</button></th>
    <td>${status}</td><td class="mcp-component-actions">${actions}</td></tr>
    <tr id="mcp-component-${id}-details" class="mcp-component-details" data-mcp-component-details="${id}" ${mcpExpandedComponents.has(id) ? '' : 'hidden'}><td colspan="3">${details}</td></tr>`;
  return `<div class="mcp-components"><table class="mcp-component-table" aria-label="${helpText('MCP components', 'MCP 组件')}">
    <thead><tr><th scope="col">${helpText('Item', '项目')}</th><th scope="col">${helpText('Status', '状态')}</th><th scope="col">${helpText('Actions', '操作')}</th></tr></thead><tbody>
    ${row('definition', `<span data-i18n="config.definitionTitle">VS Code MCP definition</span>`,
      mcpStatusLight(data?.clientRegistration?.vscode?.definitionAvailable ? 'info' : 'warn',
        data?.clientRegistration?.vscode?.definitionAvailable ? helpText('Available', '可用') : helpText('Unavailable', '不可用')),
      `<button class="tbtn" id="mcp-configure-native" onclick="beginMcpUiAction('configureNativeMcpDiscovery',{},this)">Configure PKM MCP...</button>`,
      `<dl><dt>${helpText('Source', '来源')}</dt><dd><code>${esc(data?.accountBinding?.registrationOwner || helpText('Missing', '缺失'))}</code></dd></dl>
       <p>${esc(data?.clientRegistration?.vscode?.detail || helpText('Client discovery has not been verified.', '客户端发现状态尚未验证。'))}</p>
       <p data-i18n="config.restartServer">Run MCP: List Servers, select pkm, then Start/Restart. Remote SSH windows use the provider and paths from the remote extension host.</p>`)}
    ${row('python', helpText('Python executable', 'Python 解释器'),
      python.valid ? mcpStatusLight('good', `Python ${python.version || ''}`) : mcpStatusLight('warn', helpText('Required', '需要配置')),
      `<button class="tbtn" onclick="openMcpSetup('python')">${helpText('Configure', '配置')}</button>`,
      `<label class="mcp-component-field" for="mcp-python-path">${helpText('Path', '路径')}
        <input id="mcp-python-path" value="${esc(python.path || '').replace(/"/g, '&quot;')}" placeholder="Absolute path to Python 3.10+">
      </label>
      <div class="mcp-component-actions">
        <button class="tbtn ${data?.firstRunGuide?.step === 'python' ? 'pkm-first-run-target' : ''}" id="mcp-python-scan-btn" data-pending-label="Searching…" onclick="beginMcpUiAction('mcpDetectPython',{},this)">List Pythons</button>
        <button class="tbtn" data-pending-label="Browsing…" onclick="beginMcpUiAction('mcpBrowsePython',{},this)">Browse…</button>
        <button class="tbtn primary" data-pending-label="Configuring…" onclick="saveMcpPython(this)">Validate &amp; Save</button>
      </div>
      <select id="mcp-python-candidates" class="hidden" aria-label="${helpText('Python executable', 'Python 解释器')}" onchange="selectMcpPythonCandidate(this)"></select>
      <div id="mcp-python-scan" class="hidden"><span id="mcp-python-scan-text">Scanning…</span><button class="tbtn" onclick="ask('mcpCancelPythonScan',{})">Cancel</button><div class="mcp-scan-bar"></div></div>
      <div id="mcp-python-status" role="status">${esc(python.valid ? helpText('Validated for this host.', '已在当前主机验证。') : python.error || helpText('Select Python 3.10+.', '请选择 Python 3.10+。'))}</div>
      <dl><dt>${helpText('Source', '来源')}</dt><dd>${esc(python.source || 'none')}</dd></dl>`)}
    ${row('runtime', helpText('Managed PKM MCP runtime', '托管 PKM MCP 运行时'),
      mcpStatusLight(runtime.healthy ? 'good' : 'warn', runtime.healthy ? helpText('Healthy', '正常') : runtime.exists ? helpText('Needs repair', '需要修复') : helpText('Missing', '缺失')),
      `<button class="tbtn" data-pending-label="${runtime.exists ? 'Repairing…' : 'Creating…'}" onclick="beginMcpUiAction('mcpRepairRuntime',{},this)" ${python.valid ? '' : 'disabled'}>${runtime.exists ? 'Repair / Reinstall' : 'Create Runtime'}</button>`,
      `<dl><dt>${helpText('Path', '路径')}</dt><dd><code>${esc(runtime.python || runtime.path || '')}</code></dd>
        <dt>Python</dt><dd>${esc(runtime.version || helpText('Unknown', '未知'))}</dd>
        <dt>${helpText('Registration', '注册')}</dt><dd>${runtime.registered ? helpText('Registered in PKM Envs', '已在 PKM Envs 注册') : helpText('Not registered', '未注册')}</dd></dl>
      <div id="mcp-runtime-status" tabindex="-1">${mcpRuntimeProgressHtml(data)}</div>`)}
    </tbody></table></div>`;
}

function renderMcpPane(data) {
  const el = document.getElementById('detail');
  const previousScrollTop = el?.scrollTop || 0;
  const drafts = captureRefreshInputs(el, 'input[id],textarea[id],select[id]', true);
  const installed = data?.installed;
  const serverPath = data?.serverPath ?? '';
  const python = data?.mcpPython || { path:'', version:'', valid:false, source:'none', error:'Python status unavailable.' };
  const runtime = data?.mcpRuntime || { path:'', python:'', exists:false, healthy:false, registered:false, error:'Managed runtime status unavailable.' };
  const regenerate = mcpRegeneratePresentation(data);
  el.innerHTML = `
    <div class="settings-pane" data-settings-owner="mcp" style="max-width:980px">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:6px">
        <span style="font-size:22px">${uiIcon('library')}</span>
        <span style="font-size:17px;font-weight:700">Personal Knowledge Manager</span>
        <span id="extension-version-badge" style="font-size:11px;padding:2px 8px;border-radius:8px;background:var(--panel);color:var(--muted)">Extension v${esc(data?.extensionVersion || 'unknown')}</span>
        <span style="flex:1"></span>
        <button class="tbtn" id="mcp-setup-wizard-launcher" onclick="openMcpSetupWizard()">${helpText('Setup wizard', '配置向导')}</button>
        <label class="pkm-language-control"><span data-i18n="language.label">Language</span><select id="pkm-language-select" onchange="changeUiLanguage(this.value)" data-i18n-title="language.choose" title="${esc(t('language.choose'))}">${languageOptionsHtml()}</select></label>
      </div>
      ${settingsTabBar('mcp',[['general','General Setting'],['mcp','MCP'],['access','Agent feature access'],['debug','Debug']])}
      <p style="color:var(--muted);font-size:12px;margin-bottom:14px;line-height:1.6">
        Configure the external runtimes and Agent integrations used by Personal Knowledge Manager.
      </p>
      <div id="mcp-completion-slot">${mcpCompletionNotice ? `<div id="mcp-completion-notice" role="status" style="margin-bottom:14px;padding:9px 11px;border:1px solid #4ade8066;border-radius:6px;background:#4ade8012;color:#4ade80;font-size:11px">${uiIcon('check')} ${esc(mcpCompletionNotice)}</div>` : ''}</div>
      <section data-settings-panel="general">${renderMcpDashboard(data)}
        <div class="mcp-paths-head"><h3>Optional Action toolchains</h3><button class="tbtn" onclick="ask('actionToolchainsConfigure',{},this)">${uiIcon('settings-gear', 'Configure toolchains')}</button></div>
      </section>
      <section data-settings-panel="access">${renderMcpFeatureDomains(data)}</section>
      <section data-settings-panel="mcp">
      <div id="mcp-backend-slot">${renderMcpBackendSwitch()}</div>
      ${renderMcpComponents(data)}

      ${installed ? `
        <div style="background:var(--panel);border:1px solid var(--border);border-radius:8px;padding:14px 16px;margin-bottom:16px">
          <div style="font-size:11px;color:var(--muted);margin-bottom:4px" data-i18n="config.serverLocation">Server location</div>
          <code style="font-size:11px;color:var(--accent)">${esc(serverPath)}</code>
          <div id="mcp-schema-versions" style="font-size:10px;color:var(--muted);margin-top:6px"><span ${mcpI18nAttrs('config.unifiedVersionLine', { installed: data?.installedVersion || 'unknown', target: data?.expectedVersion || '?' })}>Unified: installed v${esc(data?.installedVersion || 'unknown')} → target v${esc(data?.expectedVersion || '?')}</span><br><span ${mcpI18nAttrs('config.knowledgeVersionLine', { installed: data?.installedKnowledgeVersion || 'unknown', target: data?.knowledgeVersion || '?' })}>Knowledge: installed v${esc(data?.installedKnowledgeVersion || 'unknown')} → target v${esc(data?.knowledgeVersion || '?')}</span><br><span ${mcpI18nAttrs('config.chatVersionLine', { installed: data?.installedChatVersion || 'unknown', target: data?.chatVersion || '?' })}>Chat: installed v${esc(data?.installedChatVersion || 'unknown')} → target v${esc(data?.chatVersion || '?')}</span></div>
        </div>
        <button class="tbtn ${data?.current ? '' : 'mcp-regenerate-action mcp-regenerate-highlight'}" id="mcp-regenerate-server-code" title="${esc(regenerate.title)}" data-pending-label="Generating…" onclick="doGenerateMcp(this)" ${python.valid ? '' : 'disabled'}>↺ <span ${mcpI18nAttrs(regenerate.key, regenerate.params)}>${esc(regenerate.label)}</span></button>
      ` : `
        <div style="border:1px solid var(--border);border-radius:8px;padding:16px 18px;margin-bottom:16px">
          <div style="font-size:13px;font-weight:600;margin-bottom:8px" data-i18n="config.setupSteps">Setup steps</div>
          <div style="font-size:12px;color:var(--muted);line-height:1.8">
            1. <span data-i18n="config.setupStepGenerate">Click Generate Server to create the unified server files.</span><br>
            2. <span data-i18n="config.setupStepInstall">Install the required fastmcp and websockets dependencies.</span><br>
            3. <span data-i18n="config.setupStepPublish">The extension publishes pkm to every workspace automatically.</span><br>
            4. <span data-i18n="config.setupStepStart">Use MCP: List Servers to start it.</span>
          </div>
        </div>
        <button class="tbtn mcp-regenerate-action mcp-regenerate-highlight" id="mcp-regenerate-server-code" title="${esc(regenerate.title)}" style="padding:6px 18px;font-size:13px" data-pending-label="Generating…" onclick="doGenerateMcp(this)" ${python.valid ? '' : 'disabled'}>
          ✦ <span ${mcpI18nAttrs(regenerate.key, regenerate.params)}>${esc(regenerate.label)}</span>
        </button>
      `}
      <div id="mcp-result" style="margin-top:12px;font-size:12px"></div>

      ${renderIntegrationGuide(data)}</section><section data-settings-panel="debug">${renderLoadProfiling(data)}${renderMcpLifecycle(data?.lifecycle)}</section>
    </div>`;

  applySettingsSubtab('mcp');

  const registrationStatus = document.getElementById('mcp-copilot-registration-status');
  if (registrationStatus) registrationStatus.innerHTML = mcpClientRegistrationStatusHtml(data);
  restoreRefreshInputs(el, drafts);
  requestAnimationFrame(() => {
    const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTop = Math.min(previousScrollTop, maxScrollTop);
  });

  for (const cached of mcpPathSizeCache.values()) renderMcpPathSize(cached);
  window._copilotMcpCfg = '';
  if (installed && runtime.healthy) {
    if (data?.combinedRegistry) renderMcpGenerated({ configSnippet: data.combinedRegistry, preview: true });
    else if (mcpGeneratedCache) renderMcpGenerated(mcpGeneratedCache);
    else ask('generateMcp', { previewOnly: true }, null, true);
  }
}

function renderMcpFeatureDomains(data) {
  const featureDomains = data?.featureDomains;
  if (!featureDomains?.domains?.length) return '';
  const session = data?.usage?.sessions?.[0];
  const formatBytes = value => {
    const bytes = Number(value) || 0;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  };
  const usageAction = `<button class="tbtn" onclick="ask('refreshMcpUsage',{})">${uiIcon('refresh', 'Load usage')}</button>`;
  const usage = session ? `<div class="mcp-usage-evidence">
    <div class="mcp-usage-heading"><strong>Latest MCP process evidence</strong><span>${usageAction}</span><small>${esc(data.usage.measurementNote || '')}</small></div>
    <div class="mcp-usage-summary">
      <span><strong>${session.calls}</strong> calls</span>
      <span><strong>${session.successes}/${session.calls}</strong> successful</span>
      <span><strong>${formatBytes(session.inputBytes + session.outputBytes)}</strong> payload</span>
      <span><strong>${Math.round(session.durationMs)} ms</strong> elapsed</span>
      <span title="Estimated from serialized request and response bytes; not provider billing usage."><strong>~${session.estimatedTokenEquivalent}</strong> estimated token equivalent</span>
      <span><strong>${session.reportedInputTokens + session.reportedOutputTokens || 'Not reported'}</strong> provider-reported tokens</span>
    </div>
    <div class="mcp-usage-domains">${Object.entries(session.domains || {}).map(([domain, value]) => `<span>${esc(featureDomains.domains.find(item => item.id === domain)?.name || domain)} · ${value.calls} calls · ${formatBytes(value.inputBytes + value.outputBytes)} · ${Math.round(value.durationMs)} ms</span>`).join('')}</div>
  </div>` : `<div class="mcp-usage-evidence empty">${data?.usage?.deferred ? 'Usage evidence has not been loaded.' : "No MCP tool calls have been observed yet. PKM does not claim access to Copilot's total conversation tokens."} ${usageAction}</div>`;
  return `<section class="mcp-feature-domains">
    <div class="mcp-feature-domains-title"><span><strong>Agent feature access</strong><small>${esc(featureDomains.note || '')}</small></span><span class="mcp-feature-domain-scope">Global</span></div>
    <div class="mcp-feature-domain-grid">${featureDomains.domains.map(domain => `
      <label class="mcp-feature-domain-card">
        <span><strong>${esc(domain.name)}</strong><small>${esc(domain.description)}</small></span>
        <input type="checkbox" ${domain.enabled ? 'checked' : ''} onchange="ask('mcpSetFeatureDomain',{domain:${JSON.stringify(domain.id).replace(/"/g, '&quot;')},enabled:this.checked})">
      </label>`).join('')}</div>
    ${usage}
  </section>`;
}

function renderMcpGenerated(data) {
  // Store config snippet for copying
  window._mcpCfg = data.configSnippet || '';
  const codeEl = document.getElementById('mcp-cfg-code');
  if (codeEl) codeEl.textContent = data.configSnippet || '';
  const copilotCodeEl = document.getElementById('mcp-copilot-cfg-code');
  const copilotCopyButton = document.getElementById('mcp-copy-copilot-cfg');
  if (copilotCodeEl && data.configSnippet) {
    const definition = JSON.parse(data.configSnippet).servers?.pkm;
    if (!definition?.command || !Array.isArray(definition.args)) throw new Error('Generated PKM MCP definition is missing its command or arguments.');
    window._copilotMcpCfg = JSON.stringify({ mcpServers: { pkm: { ...definition, type: 'local', tools: ['*'] } } }, null, 2);
    copilotCodeEl.removeAttribute('data-i18n');
    copilotCodeEl.textContent = window._copilotMcpCfg;
    if (copilotCopyButton) copilotCopyButton.disabled = false;
  }
  // A preview call only fills the config block — do NOT re-render (would loop)
  if (data.preview) return;
  const el = document.getElementById('mcp-result');
  if (el) {
    const base = String(data.serverPath || '').replace(/[\\/]server\.py$/, '');
    el.innerHTML = `<div style="color:#4ade80">✓ Unified MCP code regenerated:</div>` +
      `<div style="margin-top:4px;color:var(--muted)"><code>${esc(data.serverPath)}</code><br><code>${esc(base + '/chat_server.py')}</code><br><code>${esc(base + '/requirements.txt')}</code></div>` +
      `<div style="margin-top:7px;color:var(--muted)">Registration owner and client configuration were not changed. Use <strong>MCP: List Servers</strong> to verify the selected account registration; do not add a duplicate server.</div>`;
  }
  // Real generation: refresh the pane once to show the installed state
  setTimeout(() => ask('checkMcp', {}), 300);
}

function renderMcpPythonResult(data) {
  if (data?.valid === false) setMcpComponentExpanded('python', true);
  const input = document.getElementById('mcp-python-path');
  const status = document.getElementById('mcp-python-status');
  if (input && data?.path) input.value = data.path;
  if (status) {
    status.style.color = data?.valid ? '#4ade80' : '#f87171';
    status.innerHTML = data?.valid ? `${uiIcon('check')} Python ${esc(data.version)} validated${data.saved ? ' and saved' : '. Click Validate & Save to use it.'}` : `${uiIcon('error')} ${esc(data?.error || 'Invalid Python executable.')}`;
  }
  if (data?.saved && data?.valid) {
    if (data.runtime?.healthy) {
      if (!mcpStatusCache) mcpStatusCache = {};
      mcpStatusCache.mcpPython = data;
      mcpStatusCache.mcpRuntime = data.runtime;
      completeIntegrationGuide();
      completeMcpUiAction('Python configured and managed MCP runtime is ready. Client discovery is verified separately.');
    } else completeMcpUiAction('Python validated and saved. Checking managed runtime setup…');
    setTimeout(() => ask('checkMcp', {}), 200);
  }
}

function renderMcpPythonCandidates(data) {
  setMcpComponentExpanded('python', true);
  const select = document.getElementById('mcp-python-candidates');
  const status = document.getElementById('mcp-python-status');
  const candidates = data?.candidates || [];
  if (!select) return;
  select.replaceChildren();
  select.appendChild(new Option(candidates.length ? 'Select a Python 3.10+ runtime…' : 'No usable Python 3.10+ runtimes found', ''));
  candidates.forEach(candidate => select.appendChild(new Option(`Python ${candidate.version} · ${candidate.label} · ${candidate.path}`, candidate.path)));
  select.classList.remove('hidden');
  if (status) { status.style.color = candidates.length ? 'var(--muted)' : '#f87171'; status.textContent = candidates.length ? `${candidates.length} usable runtime(s) found. Pick one, then Validate & Save.` : 'No usable Python 3.10+ runtime found. Install Python or Browse to an executable.'; }
}

function startMcpPythonScan(data) {
  setMcpComponentExpanded('python', true);
  window._mcpPythonCandidates = new Map();
  const select = document.getElementById('mcp-python-candidates');
  if (select) { select.replaceChildren(new Option('Scanning for Python 3.10+…', '')); select.classList.remove('hidden'); }
  const scan = document.getElementById('mcp-python-scan'); if (scan) scan.classList.remove('hidden');
  const text = document.getElementById('mcp-python-scan-text'); if (text) text.textContent = data?.text || 'Scanning…';
  const button = document.getElementById('mcp-python-scan-btn'); if (button) button.disabled = true;
}

function appendMcpPythonCandidate(data) {
  const candidate = data?.candidate; if (!candidate?.path) return;
  if (!window._mcpPythonCandidates) window._mcpPythonCandidates = new Map();
  if (window._mcpPythonCandidates.has(candidate.path)) return;
  window._mcpPythonCandidates.set(candidate.path, candidate);
  const select = document.getElementById('mcp-python-candidates');
  if (select) {
    if (select.options.length === 1 && !select.options[0].value) select.options[0].textContent = 'Select a Python 3.10+ runtime…';
    select.appendChild(new Option(`Python ${candidate.version} · ${candidate.label} · ${candidate.path}`, candidate.path));
  }
  updateMcpPythonScan({ text: `Scanning… ${data.count || window._mcpPythonCandidates.size} found` });
}

function updateMcpPythonScan(data) { const text = document.getElementById('mcp-python-scan-text'); if (text) text.textContent = data?.text || 'Scanning…'; }
function finishMcpPythonScan(data) {
  const scan = document.getElementById('mcp-python-scan'); if (scan) scan.classList.add('hidden');
  const button = document.getElementById('mcp-python-scan-btn'); if (button) button.disabled = false;
  const status = document.getElementById('mcp-python-status'); if (status) { status.style.color = data?.count ? 'var(--muted)' : data?.cancelled ? 'var(--muted)' : '#f87171'; status.textContent = data?.text || 'Scan complete.'; }
}

function selectMcpPythonCandidate(select) {
  if (!select.value) return;
  const input = document.getElementById('mcp-python-path');
  if (input) input.value = select.value;
  const status = document.getElementById('mcp-python-status');
  if (status) { status.style.color = 'var(--muted)'; status.textContent = 'Candidate selected. Click Validate & Save to recreate the managed runtime with this Python.'; }
}

function renderMcpRuntimeProgress(data) {
  mcpRuntimeProgressCache = { ...data, output:String(data?.output || '').slice(-6000) };
  if (!mcpStatusCache) mcpStatusCache = {};
  const terminalState = ['error','action-required','ready'].includes(data?.phase) ? data.phase : 'running';
  if (['error','action-required'].includes(terminalState)) setMcpComponentExpanded('runtime', true);
  mcpStatusCache.automaticSetup = { ...mcpStatusCache.automaticSetup, state:terminalState, error:['error','action-required'].includes(terminalState) ? data.text : '', progress:mcpRuntimeProgressCache };
  updateGlobalMcpWarning(mcpStatusCache);
  const status = document.getElementById('mcp-runtime-status');
  if (status) status.innerHTML = mcpRuntimeProgressHtml(mcpStatusCache);
}

function renderMcpRuntimeResult(data) {
  setMcpComponentExpanded('runtime', true);
  if (!mcpStatusCache) mcpStatusCache = {};
  mcpRuntimeProgressCache = { ...mcpRuntimeProgressCache, phase:data?.ok ? 'runtime-ready' : 'error', text:data?.ok ? 'Managed runtime is healthy; checking server and client configuration separately.' : data?.error || 'Managed runtime setup failed.' };
  mcpStatusCache.automaticSetup = { ...mcpStatusCache.automaticSetup, state:data?.ok ? 'idle' : 'error', error:data?.ok ? '' : mcpRuntimeProgressCache.text, progress:mcpRuntimeProgressCache };
  updateGlobalMcpWarning(mcpStatusCache);
  const status = document.getElementById('mcp-runtime-status');
  if (data?.ok) { if (data.runtime?.healthy) { mcpStatusCache.mcpRuntime = data.runtime; completeIntegrationGuide(); } if (status) status.innerHTML = mcpRuntimeProgressHtml(mcpStatusCache); completeMcpUiAction('Managed MCP runtime is healthy. Client discovery is not yet verified.'); setTimeout(() => ask('checkMcp', {}), 200); return; }
  if (!status) return;
  const commands = data?.commands || [];
  window._mcpManualCommands = commands.join('\n');
  status.style.color = '#f87171';
  status.innerHTML = `${uiIcon('error')} ${esc(data?.error || 'Managed runtime setup failed.')}` + (commands.length
    ? `<pre style="white-space:pre-wrap;background:var(--vscode-textCodeBlock-background);padding:8px;border-radius:5px;margin-top:7px;color:var(--text)">${esc(commands.join('\n'))}</pre><button class="tbtn" style="margin-top:5px" onclick="navigator.clipboard.writeText(window._mcpManualCommands || '')">Copy manual commands</button>`
    : '');
}

function saveMcpPython(button) {
  const path = document.getElementById('mcp-python-path')?.value.trim() || '';
  beginMcpUiAction('mcpSetPython', { path }, button);
}

function doGenerateMcp(button) {
  const el = document.getElementById('mcp-result');
  if (el) el.innerHTML = '<span style="color:var(--muted)">Generating…</span>';
  beginMcpUiAction('generateMcp', {}, button);
}

function copyCfg() {
  navigator.clipboard.writeText(window._mcpCfg || '').then(() =>
    vscode.window.setStatusBarMessage?.('Copied!'));
}

function copyCopilotMcpCfg() {
  if (!window._copilotMcpCfg) {
    failAction(t('config.copilotRegistrationNotReady'));
    return;
  }
  navigator.clipboard.writeText(window._copilotMcpCfg)
    .then(() => vscode.postMessage({ command: 'toast', text: t('config.copilotRegistrationCopied') }))
    .catch(error => failAction(error.message || String(error)));
}
