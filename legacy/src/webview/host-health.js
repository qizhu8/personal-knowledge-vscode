(() => {
  const api = globalThis.PkmWebviewApi || acquireVsCodeApi();
  const presentationMode = document.querySelector?.('meta[name="pkm-presentation-only"]')?.content;
  if (presentationMode || api.presentationOnly) {
    const protocol = "pkm.presentation.render-only/v1", port = api.presentationOnly;
    if (presentationMode !== protocol || port?.protocol !== protocol
      || document.querySelectorAll('meta[name="pkm-presentation-only-producer"]').length !== 1
      || document.querySelector('meta[name="pkm-presentation-only-producer"]')?.content !== protocol + ":plain-text"
      || typeof port.initialize !== "function" || typeof port.reportError !== "function"
      || typeof api.negotiatePresentation !== "function" || typeof api.presentationApplication !== "function")
      throw new Error("Presentation-only rendering requires reviewed owner metadata and explicit presentation ports.");
    const refuse = (capability, operation) => {
      const error = new Error(`Presentation-only capability unavailable: ${capability}${operation ? ` (${operation})` : ""}`);
      error.name = "PresentationOnlyCapabilityError";
      error.code = "PKM_PRESENTATION_ONLY";
      error.capability = capability;
      throw error;
    };
    const initialState = port.initialState === undefined ? { screen: "chat" } : port.initialState;
    if (!initialState || typeof initialState !== "object" || Array.isArray(initialState)
      || initialState.screen !== "chat" || Object.keys(initialState).some(key => !["screen", "selectedChatId"].includes(key))
      || initialState.selectedChatId !== undefined && (typeof initialState.selectedChatId !== "string" || initialState.selectedChatId.length > 200))
      throw new Error("Presentation-only initial navigation is invalid.");
    const saved = JSON.stringify(initialState);
    const guarded = {
      presentationOnly: Object.freeze({ protocol, mode: "presentation-only", refuse, initialize: () => port.initialize(),
        ...(typeof port.bindUiCustody === "function" ? { bindUiCustody: receiver => {
          if (document.querySelectorAll('meta[name="pkm-candidate-ui-custody-producer"]').length !== 1
            || document.querySelector('meta[name="pkm-candidate-ui-custody-producer"]')?.content !== "pkm.presentation.candidate-ui-custody/v1:plain-text")
            throw new Error("Candidate receive-only UI custody requires its reviewed producer.");
          port.bindUiCustody(receiver);
        } } : {}) }),
      getState: () => JSON.parse(saved),
      setState: () => refuse("persistence"),
      postMessage: message => refuse("business", message?.type || message?.command),
      request: () => refuse("business"),
      reload: () => refuse("navigation"),
      navigate: () => refuse("navigation"),
    };
    for (const key of ["negotiatePresentation", "presentationApplication", "presentationReplacement", "presentationProjectionSettled"])
      if (typeof api[key] === "function") guarded[key] = api[key].bind(api);
    Object.defineProperty(globalThis, "PkmWebviewApi", { value: Object.freeze(guarded), writable: false, configurable: false });
    const banner = document.createElement("aside");
    banner.id = "pkm-host-warning"; banner.className = "pkm-host-warning";
    banner.setAttribute("role", "status");
    banner.textContent = "Read-only presentation. Input, business actions and persistence are disabled.";
    document.body.append(banner);
    let failed = false, applied = false;
    const restrictControls = () => {
      for (const control of document.querySelectorAll("button,input,select")) control.disabled = true;
      for (const control of document.querySelectorAll("textarea")) control.readOnly = true;
    };
    const report = message => {
      failed = true; banner.setAttribute("role", "alert");
      banner.textContent = "Read-only presentation failed. No business actions were enabled.";
      port.reportError(String(message).slice(0, 600));
    };
    window.addEventListener("error", event => report(event.message || "Presentation script failed"), true);
    window.addEventListener("unhandledrejection", event => report(event.reason?.message || "Presentation promise failed"));
    globalThis.PkmHostHealth = Object.freeze({
      restrictControls,
      presentationRendered() {
        applied = false;
        const loading = document.getElementById("pkm-chat-loading");
        if (loading) loading.hidden = true;
        document.documentElement.removeAttribute("data-pkm-loading");
      },
      presentationApplied() {
        if (failed) throw new Error("Failed presentation cannot become ready.");
        if (globalThis.PkmChatStyleFailure) throw new Error("Presentation stylesheet failed.");
        applied = true;
      },
      get unavailable() { return failed || !applied; },
    });
    restrictControls();
    return;
  }
  if (api.productionBoot) {
    const port = api.productionBoot;
    if (port.protocol !== "pkm.presentation.production-adoption/v1" || port.mode !== "held-production"
      || document.querySelector('meta[name="pkm-production-adoption-producer"]')?.content !== port.protocol + ":plain-text")
      throw new Error("Production boot requires the exact reviewed adoption capability.");
    let failed = false, applied = false, releasing = false;
    const controls = new Map();
    globalThis.PkmHostHealth = Object.freeze({
      restrictControls() {
        if (releasing) return;
        for (const control of document.querySelectorAll("button,input,select,textarea")) {
          const key = control.tagName === "TEXTAREA" ? "readOnly" : "disabled";
          if (!controls.has(control)) controls.set(control, { key, value: control[key] });
          control[key] = true;
        }
      },
      releaseControls() {
        releasing = true;
        for (const [control, saved] of controls) if (control.isConnected) control[saved.key] = saved.value;
      },
      presentationRendered() {
        const loading = document.getElementById("pkm-chat-loading");
        if (loading) loading.hidden = true;
        document.documentElement.removeAttribute("data-pkm-loading");
      },
      presentationApplied() { applied = true; },
      get unavailable() { return failed || !applied; },
    });
    const failure = () => { if (!port.held) return; failed = true; port.reportError(); };
    window.addEventListener("error", failure, true);
    window.addEventListener("unhandledrejection", failure);
    port.bindLiveHealth(() => { startLiveHealth(); globalThis.PkmHostHealth.ready(); });
    globalThis.PkmHostHealth.restrictControls();
    return;
  }
  startLiveHealth();
  function startLiveHealth() {
  const STARTUP_LIMIT_MS = 180_000;
  let startedAt = Date.now();
  let hiddenAt;
  let lastReply = startedAt;
  let loaded = false;
  let failed = false;
  let failureKind;
  let waitingForStyles = false;
  let sequence = 0;
  const pending = new Set();
  const loading = document.getElementById('pkm-chat-loading');
  const banner = document.createElement('aside');
  banner.className = 'pkm-host-warning';
  banner.id = 'pkm-host-warning';
  banner.setAttribute('role', 'alert');
  banner.hidden = true;
  const icon = document.createElement('span');
  icon.className = 'codicon codicon-warning';
  icon.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.title = 'Retry connection';
  retry.setAttribute('aria-label', retry.title);
  retry.textContent = retry.title;
  const logs = document.createElement('button');
  logs.type = 'button'; logs.textContent = 'Open diagnostic log';
  logs.onclick = () => api.postMessage({ command:'showLogs', type:'showLogs' });
  banner.append(icon, text, retry, logs);
  document.body.append(banner);
  function warn(message, kind = 'interface') {
    if (kind === 'interface') api.postMessage({ type: 'interfaceError', message: String(message).slice(0, 600) });
    if (loading) loading.hidden = true;
    failed = true;
    failureKind = kind;
    banner.dataset.kind = kind;
    banner.setAttribute('role', 'alert');
    text.textContent = message + ' Check Output > Personal Knowledge Manager when available. Retrying does not reconnect SSH, resend requests or undo tool actions.';
    retry.hidden = false; logs.hidden = false;
    retry.textContent = kind === 'interface' ? 'Reload interface' : 'Retry connection';
    retry.title = retry.textContent; retry.setAttribute('aria-label', retry.title);
    banner.hidden = false;
    document.body.classList.add('pkm-host-unavailable');
  }
  // The Host answers health pings before the Chat backend has loaded. While it does, slow first activation (cold
  // Windows disk caches, Defender scanning a freshly installed VSIX, Python discovery) is "starting", not a failure.
  function starting(seconds) {
    if (failed) return;
    text.textContent = `PKM is still starting (${seconds}s). First start after install or update can take a minute or two; nothing is wrong yet.`;
    banner.dataset.kind = 'starting';
    banner.setAttribute('role', 'status');
    banner.hidden = false;
    retry.hidden = true; logs.hidden = false;
  }
  function ready() {
    if (globalThis.PkmChatStyleFailure) {
      warn('PKM interface failed to load a required stylesheet. Reload the interface.');
      return;
    }
    const pendingStyles = ['pkm-chat-styles', 'pkm-chat-icons']
      .map(id => document.getElementById(id))
      .filter(link => link && !link.sheet);
    if (pendingStyles.length) {
      if (!waitingForStyles) {
        waitingForStyles = true;
        const resume = () => {
          for (const link of pendingStyles) {
            link.removeEventListener('load', resume);
            link.removeEventListener('error', resume);
          }
          waitingForStyles = false;
          ready();
        };
        for (const link of pendingStyles) {
          link.addEventListener('load', resume);
          link.addEventListener('error', resume);
        }
      }
      return;
    }
    if (loading) loading.hidden = true;
    document.documentElement?.removeAttribute('data-pkm-loading');
    loaded = true;
    lastReply = Date.now();
    pending.clear();
    failed = false;
    failureKind = undefined;
    banner.hidden = true;
    document.body.classList.remove('pkm-host-unavailable');
  }
  function ping() {
    const control = api.presentationLocalWork?.().uiControl;
    if (control && (!control.ready || control.pending)) return;
    const id = 'host-health-' + ++sequence;
    pending.add(id);
    if (pending.size > 8) pending.delete(pending.values().next().value);
    (globalThis.PkmPresentationApi || api).postMessage({ command: 'hostHealth', type: 'hostHealth', id });
  }
  globalThis.PkmHostHealth = { ready, get unavailable() { return failed || !loaded; } };
  const receiptOnly = message => {
    if (!message || Object.keys(message).sort().join() !== "receipt,type" || message.type !== "__pkmPresentationReceipt") return false;
    const receipt = message.receipt;
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)
      || receipt.protocol !== "pkm.presentation.receipts/v1"
      || !["hello", "barrier", "applied", "unsupported", "delivery-uncertain", "replaced", "projection-settled", "ui-state-result", "ui-input-recovered", "ui-recovery-retired"].includes(receipt.operation)) return false;
    const keys = ["protocol", "owner", "generation", "revision", "frame", "nonce", "operation"];
    if (["ui-input-recovered", "ui-recovery-retired"].includes(receipt.operation)) {
      if (!Number.isSafeInteger(receipt.sequence) || receipt.sequence < 1 || typeof receipt.hash !== "string"
        || !/^[a-f0-9]{64}$/.test(receipt.hash) || typeof receipt.challenge !== "string"
        || !/^[a-f0-9]{64}$/.test(receipt.challenge) || typeof receipt.outcome !== "string") return false;
      keys.push("sequence", "hash", "challenge", "outcome");
      if (receipt.operation === "ui-input-recovered") {
        if (receipt.outcome !== "input-gate-released-with-current-policy" || typeof receipt.trigger !== "string"
          || !["owner-rejected", "transport-uncertain", "cleanup-deadline", "document-identity-lost"].includes(receipt.trigger)) return false;
        keys.push("trigger");
      } else {
        if (receipt.outcome !== "resume-acknowledged" || !Number.isSafeInteger(receipt.resumeSequence)
          || typeof receipt.resumeHash !== "string" || !/^[a-f0-9]{64}$/.test(receipt.resumeHash)) return false;
        keys.push("resumeSequence", "resumeHash");
      }
    }
    if (receipt.operation === "ui-state-result") {
      if (!Number.isSafeInteger(receipt.sequence) || receipt.sequence < 1 || !/^[a-f0-9]{64}$/.test(receipt.hash)
        || !/^[a-f0-9]{64}$/.test(receipt.challenge) || typeof receipt.outcome !== "string" || !["completed", "refused"].includes(receipt.outcome)) return false;
      keys.push("sequence", "hash", "challenge", "outcome");
      if (receipt.snapshot !== undefined) keys.push("snapshot");
    }
    if (receipt.operation === "hello" && receipt.uiStateProtocol !== undefined) {
      if (receipt.uiStateProtocol !== "pkm.presentation.ui-state/v1") return false;
      keys.push("uiStateProtocol");
    }
    if (receipt.operation === "hello" && receipt.uiRecoveryProtocol !== undefined) {
      if (receipt.uiRecoveryProtocol !== "pkm.presentation.ui-input-recovery/v1") return false;
      keys.push("uiRecoveryProtocol");
    }
    if (receipt.operation === "hello" && receipt.uiTransferProtocol !== undefined) {
      if (receipt.uiTransferProtocol !== "pkm.presentation.ui-transfer/v1") return false;
      keys.push("uiTransferProtocol");
    }
    if (receipt.operation === "hello" && receipt.hostDialogProtocol !== undefined) {
      if (receipt.hostDialogProtocol !== "pkm.presentation.host-dialog/v1") return false;
      keys.push("hostDialogProtocol");
    }
    if (receipt.operation === "hello" && receipt.replacementProtocol !== undefined) {
      if (receipt.replacementProtocol !== "pkm.presentation.state-replacement/v1") return false;
      keys.push("replacementProtocol");
      if (receipt.textProtocol !== undefined) {
        if (receipt.textProtocol !== "pkm.presentation.text-coverage/v1") return false;
        keys.push("textProtocol");
      }
      if (receipt.terminalProtocol !== undefined) {
        if (receipt.terminalProtocol !== "pkm.presentation.terminal-text/v1") return false;
        keys.push("terminalProtocol");
      }
    } else if (receipt.operation === "replaced") {
      if (typeof receipt.relation !== "string" || !/^[a-f0-9]{64}$/.test(receipt.relation)) return false;
      keys.push("relation");
    } else if (!["hello", "barrier", "ui-state-result", "ui-input-recovered", "ui-recovery-retired"].includes(receipt.operation)) keys.push("sequence", "hash");
    return Object.keys(receipt).sort().join() === keys.sort().join();
  };
  globalThis.PkmWebviewApi = {
    ...api,
    getState: () => api.getState(),
    setState: value => api.setState(value),
    postMessage: message => {
      if (failed && !receiptOnly(message)
        && !['ready', 'hostHealth', 'openHelp', 'showLogs'].includes(message.command || message.type)) return;
      return api.postMessage(message);
    },
  };
  retry.onclick = () => {
    if (failureKind === 'interface') { window.location.reload(); return; }
    if (!loaded) {
      startedAt = Date.now();
      failureKind = undefined;
      if (loading) loading.hidden = false;
    }
    text.textContent = 'Retrying connection to PKM backend...';
    ping();
    (globalThis.PkmPresentationApi || api).postMessage({ command: 'ready', type: 'ready' });
  };
  window.addEventListener('message', event => {
    const message = event.data;
    if (message?.type === 'initializationError') warn('PKM Chat failed to initialize: ' + String(message.message || 'Unknown error'), 'initial');
    if ((message?.type || message?.command) === 'hostHealth' && pending.has(message.id)) {
      pending.delete(message.id);
      lastReply = Date.now();
      if (loaded && failed && failureKind === 'host') ready();
      else if (!loaded && failed && failureKind === 'initial-unresponsive') {
        failed = false; failureKind = undefined; document.body.classList.remove('pkm-host-unavailable');
        if (loading) loading.hidden = false;
        starting(Math.round((Date.now() - startedAt) / 1000));
      }
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else {
      if (hiddenAt !== undefined) startedAt += Date.now() - hiddenAt;
      hiddenAt = undefined;
      lastReply = Date.now();
      ping();
    }
  });
  window.addEventListener('error', event => warn('PKM interface failed to load: ' + (event.message || 'A script or asset failed to load.')), true);
  window.addEventListener('unhandledrejection', event => warn('PKM interface error: ' + String(event.reason?.message || event.reason || 'Unknown error')));
  if (globalThis.PkmChatStyleFailure) warn('PKM interface failed to load a required stylesheet. Reload the interface.');
  setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (!loaded && failureKind !== 'interface' && failureKind !== 'initial') {
      if (now - startedAt >= 15_000 && now - lastReply >= 30_000) warn('Cannot reach the PKM backend while starting. The remote/network connection may be interrupted, or the Extension Host may be busy or stopped. Remote SSH users: check the VS Code connection status first. Your draft is preserved; diagnostic commands may be unavailable until the connection recovers.', 'initial-unresponsive');
      else if (now - startedAt >= STARTUP_LIMIT_MS) warn('PKM failed to load: the Extension Host is responding but did not provide the initial state within 3 minutes. Retry the connection, or check Output > Personal Knowledge Manager.', 'initial');
      else if (now - startedAt >= 8_000) starting(Math.round((now - startedAt) / 1000));
    }
    else if (loaded && now - lastReply >= 20_000 && failureKind !== 'interface') warn('Cannot reach the PKM backend. The remote/network connection may be interrupted, or the Extension Host may be busy or stopped. Remote SSH users: check the VS Code connection status first. Your draft is preserved; diagnostic commands may be unavailable until the connection recovers.', 'host');
    ping();
  }, 5000);
  ping();
  }
})();