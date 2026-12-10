(() => {
  if (globalThis.PkmCandidateReadonly) {
    const port = globalThis.PkmCandidateReadonly;
    port.bind(message => port.renderPlainText(message));
    return;
  }
  let uiFreeze, uiInvalid = false, uiUnknown = false, uiBusinessFenced = false, uiComposing = false, lastUiApplication, uiRecoveryActive;
  const uiRecoveries = new Map();
  const uiControlWork = new Set();
  let uiControlTail = Promise.resolve();
  function uiControlEvidence() {
    const phase = uiUnknown ? "unknown" : [...uiControlWork].some(ticket => ticket.operation === "resume") ? "retiring"
      : uiControlWork.size ? "settling" : uiFreeze ? "frozen" : uiBusinessFenced ? "fenced" : "ready";
    return { pending: uiControlWork.size, phase, ready: phase === "ready",
      renderPending: uiApplications.size + uiCallbacks.size + uiPastes.size + pendingRichRoots.size
        + messageApplications.size + followApplications.size + (followFrame ? 1 : 0),
      renderReady: !uiUnknown && !!lastUiApplication?.finished && lastUiApplication.current() && !lastUiApplication.reasons.size };
  }
  const pendingShowChat = [];
  let uiDestinationEdited = false, uiTransferred = false;
  let candidateUiBaseline, candidateUiWriting = false, candidateUiUsed = false;
  const uiPointers = new Set();
  const uiCallbacks = new Set(), uiTimers = new Map(), uiPastes = new Set(), uiApplications = new Set(), uiDeferredMessages = [];
  const uiTimeout = (callback, delay) => {
    const ticket = {}; uiCallbacks.add(ticket);
    const id = setTimeout(() => {
      try { callback(); } catch (error) { uiUnknown = true; throw error; }
      finally { uiCallbacks.delete(ticket); uiTimers.delete(id); }
    }, delay);
    uiTimers.set(id, ticket); return id;
  };
  const clearUiTimeout = id => { clearTimeout(id); uiCallbacks.delete(uiTimers.get(id)); uiTimers.delete(id); };
  const uiFrame = callback => {
    const ticket = {}; uiCallbacks.add(ticket);
    return requestAnimationFrame(time => {
      try { callback(time); } catch (error) { uiUnknown = true; throw error; }
      finally { uiCallbacks.delete(ticket); }
    });
  };
  window.addEventListener("error", () => { uiUnknown = true; }, true);
  window.addEventListener("unhandledrejection", () => { uiUnknown = true; });
  let vscode = globalThis.PkmWebviewApi || acquireVsCodeApi();
  const productionBoot = vscode.productionBoot;
  let presentationOnly = vscode.presentationOnly || productionBoot;
  const presentationMode = document.querySelector('meta[name="pkm-presentation-only"]')?.content;
  if (productionBoot && (productionBoot.protocol !== "pkm.presentation.production-adoption/v1"
    || productionBoot.mode !== "held-production" || presentationMode || vscode.presentationOnly))
    throw new Error("Production boot requires its distinct owner-issued adoption mode.");
  if (!productionBoot && (presentationMode || presentationOnly) && (presentationMode !== "pkm.presentation.render-only/v1"
    || presentationOnly?.protocol !== presentationMode || presentationOnly.mode !== "presentation-only"
    || typeof presentationOnly.refuse !== "function" || !Object.isFrozen(vscode)))
    throw new Error("Presentation-only Chat boot requires the installed owner presentation guard.");
  const showDialog = dialog => {
    if (presentationOnly) presentationOnly.refuse("dialog");
    dialog.showModal();
  };
  const descriptor = document.querySelector('meta[name="pkm-presentation-frame"]')?.content;
  // Render-only owners supply finite presentation ports, never a native business adapter.
  if (descriptor && !presentationOnly && !document.querySelector('meta[name="pkm-browser-client"]')) {
    const identity = JSON.parse(atob(descriptor)), base = vscode, rawPost = base.postMessage.bind(base);
    let requested = false, negotiated = false, sequence = 0, uncertain = false;
    const queued = [], results = new Map(), uiResults = new Map();
    const matches = value => value && ["protocol", "owner", "generation", "revision", "frame", "nonce"]
      .every(key => value[key] === identity[key]);
    const replacementProtocol = document.querySelector('meta[name="pkm-state-replacement"]')?.content;
    const textProtocol = document.querySelector('meta[name="pkm-text-coverage"]')?.content;
    const terminalProtocol = document.querySelector('meta[name="pkm-terminal-text"]')?.content;
    const hostDialogProtocol = document.querySelector('meta[name="pkm-host-dialog"]')?.content;
    const uiStateProtocol = document.querySelector('meta[name="pkm-ui-state"]')?.content;
    const uiRecoveryProtocol = document.querySelector('meta[name="pkm-ui-input-recovery"]')?.content;
    const uiTransferProtocol = document.querySelector('meta[name="pkm-ui-transfer"]')?.content;
    const receipt = (operation, publication) => rawPost({ type: "__pkmPresentationReceipt",
      receipt: { ...identity, operation,
        ...(operation === "hello" && replacementProtocol ? { replacementProtocol } : {}),
        ...(operation === "hello" && textProtocol ? { textProtocol } : {}),
        ...(operation === "hello" && terminalProtocol ? { terminalProtocol } : {}),
        ...(operation === "hello" && hostDialogProtocol ? { hostDialogProtocol } : {}),
        ...(operation === "hello" && uiStateProtocol ? { uiStateProtocol } : {}),
        ...(operation === "hello" && uiRecoveryProtocol ? { uiRecoveryProtocol } : {}),
        ...(operation === "hello" && uiTransferProtocol ? { uiTransferProtocol } : {}),
        ...(operation === "replaced" ? { relation: publication.id }
          : publication ? { sequence: publication.sequence, hash: publication.hash } : {}) } });
    const send = message => {
      if ((uiFreeze || uiBusinessFenced) && !(message?.type === "hostHealth" && message.command === "hostHealth"
        && Object.keys(message).sort().join() === "command,id,type" && /^host-health-[0-9]{1,12}$/.test(message.id)))
        throw Object.assign(new Error("UI-only input admission is frozen; command was not queued."), { code: "PKM_UI_INPUT_FROZEN" });
      if (!requested) return rawPost(message);
      if (!negotiated) {
        if (queued.length >= 64) throw new Error("Native presentation negotiation queue exhausted.");
        queued.push(message); return;
      }
      if (sequence >= 4096 || results.size >= 128)
        throw new Error("Native presentation command budget exhausted; nothing was sent.");
      const id = ++sequence;
      const completion = new Promise((resolve, reject) => results.set(id, { resolve, reject }));
      completion.catch(() => {});
      rawPost({ ...identity, sequence: id, message });
      return completion;
    };
    const uiReceipt = (publication, operation, result) => {
      if (uiResults.size >= 128) return Promise.reject(new Error("Native UI reply budget exhausted."));
      const ticket = {};
      return new Promise((resolve, reject) => {
        uiResults.set(ticket, { publication, operation, result, resolve, reject });
        rawPost({ type: "__pkmPresentationReceipt", receipt: { ...identity, operation,
          sequence: publication.sequence, hash: publication.hash, challenge: publication.challenge, ...result } });
      }).catch(error => { uncertain = true; throw error; }).finally(() => uiResults.delete(ticket));
    };
    Object.assign(base, { postMessage: send,
      presentationLocalWork: () => {
        const control = uiControlEvidence();
        return { supported: negotiated && !uncertain, pending: queued.length + results.size + uiResults.size + control.pending,
          ...(negotiated ? { uiControl: { phase: control.phase, pending: control.pending + uiResults.size, ready: control.ready && !uiResults.size } } : {}) };
      },
      presentationUiState: (publication, result) => uiReceipt(publication, "ui-state-result", result),
      presentationUiRecovery: (publication, operation, result) => uiReceipt(publication, operation, result),
      negotiatePresentation() { if (!requested) { requested = true; receipt("hello"); } },
      presentationApplication(publication, supported) {
        if (!publication || publication.finished) return;
        publication.finished = true; receipt(supported ? "applied" : "unsupported", publication);
      },
      presentationReplacement(relation) { return receipt("replaced", relation); },
      presentationProjectionSettled(publication) { return receipt("projection-settled", publication); },
    });
    vscode = base;
    window.addEventListener("message", event => {
      const value = event.data;
      if (value?.type === "__pkmPresentationUiStateResult" && matches(value.receipt)) {
        const receipt = value.receipt;
        const pending = [...uiResults.values()].filter(ticket => ticket.publication.sequence === receipt.sequence
          && ticket.publication.hash === receipt.hash && ticket.publication.challenge === receipt.challenge);
        const accepted = pending.filter(ticket => ticket.operation === "ui-state-result"
          ? receipt.kind === "ui-only-control-settled-not-task-completed" && receipt.operation === ticket.publication.operation
            && receipt.outcome === ticket.result.outcome
          : receipt.outcome === ticket.result.outcome && (receipt.kind === "ui-input-recovery-settled-not-task-completed"
            || ticket.operation === "ui-input-recovered" && receipt.kind === "ui-input-recovery-observed-not-reconciled"));
        if (accepted.length === 1) accepted[0].resolve(receipt);
        else for (const ticket of pending) ticket.reject(new Error("Owner UI control result was rejected or unavailable."));
        return;
      }
      if (value?.type === "__pkmPresentationNegotiated" && !matches(value.identity)) {
        recoverUiInput(uiRecoveryActive, "document-identity-lost"); return;
      }
      if (value?.type === "__pkmPresentationNegotiated" && matches(value.identity)) {
        negotiated = true; const initial = queued.splice(0); initial.forEach(send); return;
      }
      if (value?.type === "__pkmPresentationCommandResult" && matches(value.receipt)) {
        const pending = results.get(value.receipt.sequence);
        if (!pending) return;
        results.delete(value.receipt.sequence);
        if (value.receipt.kind === "handler-settled-not-task-completed") pending.resolve(value.receipt);
        else { uncertain = true; pending.reject(new Error("Handler outcome uncertain; command was not replayed.")); }
        return;
      }
      if (value?.kind !== "publication" || !matches(value)) return;
      const normalized = new MessageEvent("message", { data: value.message });
      Object.defineProperty(normalized, "pkmPublication", { value: {
        sequence: value.sequence, hash: value.hash, identity, kind: value.message.type,
        projection: value.projection, replacement: value.replacement,
        textCursor: value.textCursor, textCoverage: value.textCoverage } });
      window.dispatchEvent(normalized);
    });
    globalThis.PkmPresentationApi = vscode;
    globalThis.PkmWebviewApi = vscode;
  }
  vscode.negotiatePresentation?.();
  let applicationVersion = 0, activeApplication, deltaApplication;
  const richVersions = new WeakMap();
  const pendingRichRoots = new Set();
  const messageApplications = new Map(), followApplications = new Map();
  const layoutOwners = new WeakMap(), scrollWork = new WeakMap();
  const applicationDeclaration = document.querySelector('meta[name="pkm-presentation-applications"]')?.content;
  const applicationKinds = new Set(applicationDeclaration ? JSON.parse(atob(applicationDeclaration)) : []);
  const projectionWork = new Map(), replacementWork = new Map();
  const textDigest = async text => {
    const bytes = new Uint8Array(text.length * 2);
    for (let index = 0; index < text.length; index++) { const unit = text.charCodeAt(index);
      bytes[index * 2] = unit & 255; bytes[index * 2 + 1] = unit >>> 8; }
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(value => value.toString(16).padStart(2, "0")).join("");
  };
  const metadataDigest = async message => {
    const { content, publicOutputSegments, ...metadata } = message;
    return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(metadata))))]
      .map(value => value.toString(16).padStart(2, "0")).join("");
  };
  function relationEntries(relation) {
    return [...relation.older, ...(relation.text || []).map(item => ({ ...item, text: true }))];
  }
  function finiteTextOutcome(scope) {
    return scope.reasons.size && [...scope.reasons].every(reason =>
      reason === "superseded-unperformed-work" || reason === "inline-text-representation-unavailable");
  }
  function settleReplacements() {
    for (const [id, candidate] of replacementWork) {
      const { relation, scope } = candidate;
      if (!scope.finished || scope.reasons.size || !scope.current()) continue;
      if (relationEntries(relation).some(item => {
        const old = projectionWork.get(item.sequence);
        const publication = old?.publications.find(value => value.sequence === item.sequence);
        return !old || !old.finished || old.pending || !publication || publication.hash !== item.hash
          || (item.text ? JSON.stringify(publication.textCursor) !== JSON.stringify(item.cursor)
            : old.publications.length !== 1 || publication.projection?.id !== relation.projection || publication.projection?.revision !== item.revision)
          || (item.text ? !finiteTextOutcome(old) : old.reasons.size !== 1 || !old.reasons.has("superseded-unperformed-work"));
      })) continue;
      replacementWork.delete(id);
      void Promise.resolve(vscode.presentationReplacement?.(relation)).catch(error =>
        console.warn("PKM state replacement remains unresolved", id, error.name));
    }
  }
  class PublicationWork {
    constructor(publication, completed) {
      uiApplications.add(this);
      this.identity = publication?.identity;
      this.completed = completed;
      this.version = ++applicationVersion;
      this.publications = [];
      this.pending = 0;
      this.reasons = new Set();
      this.tracked = new WeakSet();
      this.roots = new Set();
      this.layoutRevision = 0;
      if (publication) this.add(publication);
      if (publication?.projection || publication?.textCursor) projectionWork.set(publication.sequence, this);
      if (publication?.replacement) {
        replacementWork.set(publication.replacement.id, { relation: publication.replacement, scope: this });
        for (const item of relationEntries(publication.replacement)) {
          const old = projectionWork.get(item.sequence);
          if (!old || !old.publications.some(value => value.sequence === item.sequence && value.hash === item.hash))
            this.block("replacement-work-unavailable");
          else if (!old.finished) (old.replacementWaiters ||= []).push(this.ticket());
        }
      }
    }
    add(publication) {
      if (publication.identity !== this.identity) throw new Error("Publication crossed document identity.");
      publication.deferred = true;
      this.publications.push(publication);
      if (publication.textCursor) projectionWork.set(publication.sequence, this);
    }
    current() { return this.version === applicationVersion; }
    block(reason) { this.reasons.add(reason); }
    fail() { uiUnknown = true; this.block("render-failed"); }
    ticket() {
      if (this.finished) throw new Error("Completed publication cannot enroll render work.");
      this.pending++;
      let settled = false;
      return () => {
        if (settled) return;
        settled = true; this.pending--; this.advance();
      };
    }
    track(promise) {
      if (this.tracked.has(promise)) return;
      this.tracked.add(promise);
      const settle = this.ticket();
      promise.then(settle, () => { this.fail(); settle(); });
    }
    seal() { this.sealed = true; this.advance(); }
    layout() { this.layoutRevision++; }
    advance() {
      if (!this.sealed || this.pending || this.finished) return;
      if (presentationOnly && (uiUnknown || globalThis.PkmChatStyleFailure)) this.fail();
      if (!this.current()) this.block("superseded-unperformed-work");
      if (this.publications.some(publication => !applicationKinds.has(publication.kind)))
        this.block("owner-application-producer-unavailable");
      if (!this.reasons.size && !this.resourcesStarted) {
        this.resourcesStarted = true;
        try { withApplication(this, () => applicationResources(this)); }
        catch (error) { this.fail(); }
        this.advance(); return;
      }
      if (!this.reasons.size && this.observedRevision !== this.layoutRevision) {
        const revision = this.layoutRevision, settle = this.ticket();
        // Created after the permanent source observers: their actual callbacks
        // enroll any follow/layout jobs before this observation can finalize.
        const probe = new ResizeObserver(() => {
          probe.disconnect();
          this.observedRevision = revision;
          settle();
        });
        const targets = [...this.roots].filter(root => root.isConnected && root.getClientRects().length);
        if (!targets.length) { this.block("render-root-unavailable"); settle(); return; }
        for (const root of targets) probe.observe(root);
        return;
      }
      this.finished = true;
      uiApplications.delete(this);
      if (!this.reasons.size && this.current()) lastUiApplication = this;
      if (!this.reasons.size && this.current() && this.publications.some(publication => publication.kind === "state")
        && screen === "chat" && !navigation) {
        for (let index = pendingShowChat.length - 1; index >= 0; index--) {
          const pending = pendingShowChat[index];
          if (pending.requestId !== this.navigationRequestId) continue;
          pendingShowChat.splice(index, 1);
          vscode.presentationApplication?.(pending.publication, true);
        }
      }
      if (this.reasons.size) console.warn("PKM presentation application unsupported",
        this.publications.map(publication => publication.sequence), [...this.reasons]);
      if (presentationOnly && !this.reasons.size && this.publications.some(publication => publication.kind === "state")) {
        globalThis.PkmHostHealth.presentationApplied();
        if (presentationOnly.bindUiCustody) captureCandidateUiBaseline();
      }
      for (const publication of this.publications)
        vscode.presentationApplication?.(publication, !this.reasons.size && applicationKinds.has(publication.kind));
      for (const publication of this.publications)
        if (publication.textCursor ? finiteTextOutcome(this)
          : this.publications.length === 1 && publication.projection && this.reasons.size === 1 && this.reasons.has("superseded-unperformed-work"))
          vscode.presentationProjectionSettled?.(publication);
      for (const settle of this.replacementWaiters || []) settle();
      this.replacementWaiters = [];
      this.completed?.(!this.reasons.size);
      settleReplacements();
    }
  }
  function applicationResources(scope) {
    if (!scope.current()) {
      scope.block("superseded-unperformed-work");
      return;
    }
    for (const publication of scope.publications) for (const coverage of [
      ...(publication.textCoverage || []),
      ...(publication.textCursor ? [{ identity: publication.textCursor.identity, end: publication.textCursor.end,
        hash: publication.textCursor.after, prefix: true }] : []),
    ]) {
      const message = state?.chat.messages.find(value => value.id === coverage.identity.message);
      const article = [...element("messages").querySelectorAll("article[data-message-id]")]
        .find(value => value.dataset.messageId === coverage.identity.message);
      const root = article?.querySelector(":scope > .content"), paragraph = root?.querySelector(":scope > p");
      const segments = message?.publicOutputSegments;
      const sectionMatches = segments === undefined ? coverage.identity.section === "0"
        : Array.isArray(segments) && segments.length === 1 && segments[0]?.round === Number(coverage.identity.section)
          && segments[0].start === 0 && segments[0].end === message?.content.length;
      if (!message || state.chat.id !== coverage.identity.chat || message.progress?.attemptId !== coverage.identity.attempt
        || !sectionMatches || coverage.identity.policy !== "markdown-single-literal/v1" || !paragraph?.getClientRects().length
        || root.children.length !== 1 || paragraph.children.length || paragraph.textContent !== message.content
        || (coverage.prefix ? coverage.end > message.content.length : coverage.end !== message.content.length)
        || /^ | $| {2}|[\r\n\t]/.test(message.content)
        || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(message.content)) {
        scope.block("inline-text-representation-unavailable"); continue;
      }
      const content = paragraph.textContent;
      const checkpoint = coverage.checkpoint;
      if (coverage.terminal && (!checkpoint || checkpoint.protocol !== "pkm.presentation.terminal-text/v1"
        || !/^[a-f0-9]{64}$/.test(checkpoint.id) || checkpoint.settlement !== "http-stop-and-canonical-handler/v1"
        || ["owner", "generation", "revision", "frame", "nonce"].some(key => checkpoint[key] !== publication.identity?.[key])
        || JSON.stringify(checkpoint.identity) !== JSON.stringify(coverage.identity)
        || JSON.stringify(checkpoint.cursor) !== JSON.stringify(coverage.terminal.cursor)
        || checkpoint.cursor?.end !== coverage.end || checkpoint.cursor?.after !== coverage.hash
        || checkpoint.source?.projection?.id !== publication.projection?.id
        || !Number.isSafeInteger(checkpoint.source?.sequence) || checkpoint.source.sequence < 1
        || checkpoint.source.sequence >= publication.sequence || !/^[a-f0-9]{64}$/.test(checkpoint.source?.hash)
        || !Number.isSafeInteger(checkpoint.source?.projection?.revision) || checkpoint.source.projection.revision < 1
        || checkpoint.source.projection.revision >= publication.projection?.revision
        || checkpoint.end !== coverage.end || checkpoint.hash !== coverage.hash
        || checkpoint.finalMetadata !== coverage.terminal.finalMetadata)) {
        scope.block("terminal-text-checkpoint-unproven"); continue;
      }
      scope.track(Promise.all([textDigest(coverage.prefix ? content.slice(0, coverage.end) : content), metadataDigest(message)]).then(([hash, metadata]) => {
        if (hash !== coverage.hash || metadata !== (checkpoint ? checkpoint.finalMetadata : coverage.identity.metadata))
          scope.block("inline-text-coverage-mismatch");
      }));
    }
    if (!document.fonts?.load || !document.fonts?.check) scope.block("font-load-api-unavailable");
    const fonts = new Map(), images = new Set();
    const fontText = (computed, text) => {
      const font = computed.font || (["normal", "100%"].includes(computed.fontStretch)
        ? `${computed.fontStyle} ${computed.fontWeight} ${computed.fontSize} ${computed.fontFamily}` : "");
      if (!font) { scope.block("font-descriptor-unavailable"); return; }
      if (!fonts.has(font)) fonts.set(font, new Set());
      for (const character of text) fonts.get(font).add(character);
    };
    for (const root of scope.roots) {
      if (!root.isConnected) { scope.block("render-root-superseded"); continue; }
      root.getBoundingClientRect();
      for (const field of [...(root.matches("textarea,input") ? [root] : []), ...root.querySelectorAll("textarea,input")])
        if (field.value && field.getClientRects().length) fontText(getComputedStyle(field), field.value);
      for (const image of root.querySelectorAll("img")) images.add(image);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode, parent = node.parentElement;
        if (!parent || !node.textContent.trim() || parent.closest("script,style") || !parent.getClientRects().length) continue;
        fontText(getComputedStyle(parent), node.textContent);
      }
      for (const node of root.querySelectorAll("*")) {
        if (!node.getClientRects().length || node.matches("script,style")) continue;
        for (const pseudo of ["::before", "::after", "::marker"]) {
          const computed = getComputedStyle(node, pseudo);
          if (computed.display !== "none" && !["none", "normal", ""].includes(computed.content))
            fontText(computed, computed.content);
        }
      }
    }
    const fontLoads = [];
    if (document.fonts?.load && document.fonts?.check) for (const [font, characters] of fonts) {
      const text = [...characters].join("");
      const load = document.fonts.load(font, text).then(faces => {
        if (!document.fonts.check(font, text) || faces.some(face => face.status !== "loaded"))
          throw new Error("A publication font failed to load.");
      });
      fontLoads.push(load); scope.track(load);
    }
    if (document.fonts?.ready) scope.track(Promise.all(fontLoads).then(() => document.fonts.ready));
    else scope.block("font-readiness-api-unavailable");
    for (const image of images) {
      const source = image.currentSrc || image.src;
      if (typeof image.decode !== "function") { scope.block("image-decode-api-unavailable"); continue; }
      scope.track(image.decode().then(() => {
        if ((image.currentSrc || image.src) !== source) scope.block("image-resource-superseded");
        if (!image.naturalWidth) throw new Error("A publication image failed to decode.");
      }));
    }
    scope.layout();
    for (const root of scope.roots) for (const list of root.querySelectorAll(".activity-orbit > ol"))
      list.dispatchEvent(new Event("orbitlayout"));
  }
  function withApplication(scope, callback) {
    const previous = activeApplication; activeApplication = scope;
    try { return callback(); } finally { activeApplication = previous; }
  }
  function applicationFrame(callback, scope = activeApplication, stale = () => {}) {
    const settle = scope?.ticket();
    return requestAnimationFrame(time => {
      try {
        if (scope && !scope.current()) { scope.block("superseded-unperformed-work"); stale(); }
        else withApplication(scope, () => { scope?.layout(); callback(time); });
      } catch (error) { scope?.fail(); throw error; }
      finally { settle?.(); }
    });
  }
  function applicationScroll(node, top, behavior) {
    const scope = activeApplication;
    if (scope && behavior === "smooth") {
      const previous = scrollWork.get(node);
      if (previous) previous.scope.block("scroll-superseded");
      const target = Math.max(0, Math.min(top, node.scrollHeight - node.clientHeight));
      if (target !== node.scrollTop || previous) {
        if (!("onscrollend" in node)) scope.block("scrollend-api-unavailable");
        else {
          const settle = scope.ticket(), work = { scope };
          scrollWork.set(node, work);
          const completed = event => {
            if (!event.isTrusted || event.target !== node) return;
            node.removeEventListener("scrollend", completed);
            if (!scope.current() || !node.isConnected) scope.block("scroll-content-superseded");
            if (Math.abs(node.scrollTop - Math.max(0, Math.min(top, node.scrollHeight - node.clientHeight))) > 1)
              scope.block("scroll-interrupted");
            if (scrollWork.get(node) === work) scrollWork.delete(node);
            if (scope.current() && node.isConnected)
              withApplication(scope, () => node.dispatchEvent(new Event("orbitlayout")));
            settle();
          };
          node.addEventListener("scrollend", completed);
        }
      }
    }
    node.scrollTo({ top, behavior });
  }
  const element = id => document.getElementById(id);
  let uiStrings = {};
  globalThis.PkmChatText = (text, params = {}) => {
    let value = uiStrings[text] || text;
    for (const [key, replacement] of Object.entries(params)) value = value.split(`{${key}}`).join(String(replacement));
    return value;
  };
  const t = (...args) => globalThis.PkmChatText(...args);
  let diagnosticLoad, loadedDiagnostics;
  const staticLabels = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.textContent.trim() && !node.parentElement.closest("script, style, #tokens, #cost, #provider")) staticLabels.push({ node, text: node.textContent.trim() });
  }
  const staticAttributes = Array.from(document.querySelectorAll("[title], [aria-label], [placeholder]")).flatMap(node =>
    ["title", "aria-label", "placeholder"].filter(name => node.hasAttribute(name)).map(name => ({ node, name, text: node.getAttribute(name) })));
  function applyLocale(localization) {
    if (!localization) return;
    uiStrings = Object.fromEntries(Object.entries(localization.english || {}).map(([key, text]) => [text, localization.strings?.[key] || text]));
    document.documentElement.lang = localization.locale || "en";
    document.documentElement.dir = localization.direction === "rtl" ? "rtl" : "ltr";
    for (const { node, text } of staticLabels) if (node.isConnected) node.textContent = t(text);
    for (const { node, name, text } of staticAttributes) if (node.isConnected) node.setAttribute(name, t(text));
  }
  const saved = vscode.getState() || {};
  const workerPanelChats = new Set(saved.workerPanelChats || []);
  const workerNodes = new Map();
  const workerCounts = new Map();
  const approvalDrafts = new Map();
  const formDrafts = new Map();
  const approvalNodes = new Map();
  const approvalSubmissions = new Map();
  const confirmedApprovals = new Set();
  let approvalSequence = 0;
  function updateApprovalNotice(result = "") {
    const approvals = (state?.approvals || []).filter(item => !confirmedApprovals.has(item.id));
    const notice = element("approval-notice");
    notice.hidden = !approvals.length && !result;
    element("approval-notice-text").textContent = approvals.length ? `${t("Pending approval")}: ${approvals.length} · ${approvals[0].title}` : result;
    element("approval-jump").hidden = !approvals.length;
    element("approval-jump").onclick = () => {
      const card = approvalNodes.get(approvals[0]?.id)?.section;
      if (card) { followPaused = true; card.scrollIntoView({ block: "center" }); card.tabIndex = -1; card.focus({ preventScroll: true }); }
    };
  }
  function paintApprovalSubmission(section, submission) {
    if (!section) return;
    section.setAttribute("aria-busy", String(!!submission?.pending));
    for (const button of section.querySelectorAll(".approval-actions button")) button.disabled = !!submission?.pending || section.dataset.questioning === "true";
    const feedback = section.querySelector(".approval-feedback");
    if (feedback) { feedback.textContent = submission?.pending ? t("Submitting approval… Waiting for saved confirmation.") : submission?.error || ""; feedback.setAttribute("role", submission?.error ? "alert" : "status"); }
  }
  let workerNodesChatId;
  let revealDispatch;
  let screen = document.documentElement.dataset.pkmChatRefresh === "true" && saved.screen === "chat" ? "chat" : "library";
  let renderedChatId;
  let jumpToLatest = false;
  let followPaused = false;
  let upwardScrollPending = false;
  let observedScrollTop = 0;
  let followFrame;
  const messageResizeObserver = new ResizeObserver(() => {
    if (uiFreeze) { uiInvalid = true; return; }
    for (const [scope, settle] of messageApplications) followApplications.set(scope, settle);
    messageApplications.clear();
    const owner = layoutOwners.get(element("messages"));
    if (owner?.current() && !owner.finished) {
      owner.layout();
      if (!followApplications.has(owner)) followApplications.set(owner, owner.ticket());
    }
    if (followFrame) return;
    // Settling here can register the final layout probe inside this delivery
    // and produce an undelivered ResizeObserver loop, including while paused.
    followFrame = requestAnimationFrame(() => {
      followFrame = undefined;
      try {
        if (followPaused || screen !== "chat" || document.visibilityState !== "visible") return;
        const messages = element("messages");
        messages.scrollTop = messages.scrollHeight;
        observedScrollTop = messages.scrollTop;
        markResultRead();
      } finally {
        for (const settle of followApplications.values()) settle();
        followApplications.clear();
      }
    });
  });
  let library;
  const taskOverview = window.PkmChatTaskOverview({ post: (...args) => post(...args) });
  const drafts = saved.drafts || {};
  const queuedDrafts = saved.queuedDrafts || {};
  const queuedEditorNodes = new Map();
  const workflowSelection = new Map();
  const workflowExpanded = new Map();
  const finishedExpanded = new Map();
  const activityFilters = new Map();
  const activityOrbitPositions = new Map();
  window.addEventListener("resize", () => {
    if (uiFreeze) { uiInvalid = true; return; }
    for (const list of document.querySelectorAll(".activity-orbit > ol")) list.dispatchEvent(new Event("orbitlayout"));
  });
  const messageExpanded = new Set(saved.expandedMessageDetails || []);
  const activityAutoExpanded = new Map();
  const processStatuses = new Map();
  let processStatusVersion = 0;
  let state;
  let navigation;
  let navigationRequestId;
  let navigationSequence = 0;
  // Bound cold-switch DOM/rich rendering; older loaded records remain available locally.
  const chatViewportStates = new Map();
  let visibleHistoryStart = 0;
  let restoreChatViewport;
  let historyStart = 0;
  let historyPending;
  let historyLoaded = false;
  let historyPrepend = false;
  let pending;
  const submissions = new Map();
  let inputMode = saved.inputMode === "task" ? "task" : "steer";
  let frame;
  let clock;
  let budgetOwner;
  let creditTargets;
  let creditRequest;
  let presets = [];
  let advancedBudget = saved.advancedBudget === true;
  let acknowledgedResult;
  let renderedToolGroups;
  const expandedToolGroups = new Set();
  const post = (type, extra = {}) => {
    if (presentationOnly) presentationOnly.refuse("business", type);
    if (uiFreeze || uiBusinessFenced) throw new Error("UI business admission is fenced; action was not queued.");
    if (type === "select" || type === "new") {
      saveDraft();
      if (state && !navigation) {
        chatViewportStates.set(state.chat.id, { scrollTop:element("messages").scrollTop, followPaused,
          firstId:state.chat.messages[visibleHistoryStart]?.id });
        while (chatViewportStates.size > 20) chatViewportStates.delete(chatViewportStates.keys().next().value);
      }
      navigationRequestId = `chat-navigation-${++navigationSequence}`;
      navigation = { requestId: navigationRequestId, id: type === "select" ? extra.id : undefined };
      if (type === "select") {
        const picker = element("chats");
        const option = [...picker.options].find(option => option.value === extra.id);
        if (option) { picker.value = extra.id; picker.title = option.title; }
      }
      setNavigating(true);
      error("");
      element("messages").replaceChildren();
      historyPending = undefined;
      for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
      showScreen("chat");
      vscode.postMessage({ type, ...extra, requestId: navigationRequestId });
      return;
    }
    if (navigation && !["chatVisibility", "hostHealth", "libraryRefresh"].includes(type)) {
      error(t("Wait for the selected Chat to load."));
      return;
    }
    vscode.postMessage({ type, ...extra });
  };
  vscode.bindPresentationInput?.(() => !!uiFreeze || uiBusinessFenced || uiControlWork.size > 0, uiControlEvidence);
  const uiChallenges = new Set();
  const uiSnapshot = () => {
    const prompt = element("prompt"), messages = element("messages"), bounds = messages.getBoundingClientRect();
    const anchor = [...messages.querySelectorAll(":scope > article[data-message-id]")]
      .find(node => node.getBoundingClientRect().bottom > bounds.top);
    return { chat: state.chat.id, drafts: { ...drafts }, draft: prompt.value,
      selection: { start: prompt.selectionStart, end: prompt.selectionEnd, direction: prompt.selectionDirection },
      focus: document.activeElement === prompt ? "prompt" : "none",
      reading: { paused: followPaused, scrollTop: messages.scrollTop, height: messages.clientHeight, extent: messages.scrollHeight,
        anchor: anchor ? { message: anchor.dataset.messageId, offset: anchor.getBoundingClientRect().top - bounds.top } : null } };
  };
  const uiEqual = (before, after) => before.chat === after.chat && before.draft === after.draft
    && JSON.stringify(before.drafts) === JSON.stringify(after.drafts) && JSON.stringify(before.selection) === JSON.stringify(after.selection)
    && before.focus === after.focus && before.reading.paused === after.reading.paused
    && ["scrollTop", "height", "extent"].every(key => Math.abs(before.reading[key] - after.reading[key]) <= 1)
    && (before.reading.anchor?.message === after.reading.anchor?.message)
    && Math.abs((before.reading.anchor?.offset || 0) - (after.reading.anchor?.offset || 0)) <= 1;
  const uiLocalIdle = () => {
    const localLibrary = library?.localUiWork?.();
    return !uiBusinessFenced && !globalThis.PkmHostHealth?.unavailable && localLibrary && !localLibrary.pending
      && lastUiApplication?.finished && lastUiApplication.current() && !lastUiApplication.reasons.size
      && !uiUnknown && !uiComposing && !uiPointers.size && !uiApplications.size && !uiCallbacks.size && !uiPastes.size && !pendingRichRoots.size && !pendingShowChat.length
      && !followFrame && !messageApplications.size && !followApplications.size && !frame && !clock && !pending
      && state?.chat && screen === "chat" && !navigation && !historyPending && !diagnosticLoad
      && !state.chat.images?.length
      && !state.portal && !state.nativeWorkflow && !state.nativeMemory && !state.chat.workerState
      && !state.approvals?.length && !Object.keys(queuedDrafts).length && !formDrafts.size && !requestedMemorySegments.size
      && !document.querySelector("dialog[open]")
      && !element("messages").querySelector("img,.mermaid-diagram,.katex,.activity-orbit")
      && document.fonts?.status === "loaded"
      && (document.activeElement === element("prompt") || document.activeElement === document.body || document.activeElement === element("messages"));
  };
  const uiSupported = () => {
    const transport = vscode.presentationLocalWork?.();
    return typeof vscode.presentationUiRecovery === "function" && transport?.supported
      && transport.pending === uiControlWork.size && uiLocalIdle();
  };
  vscode.bindPresentationRetirement?.(async message => {
    await uiControlTail;
    const recovery = uiFreeze?.recovery;
    if (!recovery || uiUnknown || uiInvalid || uiDeferredMessages.length || !uiSupported()
      || message.protocol !== "pkm.presentation.ui-retirement/v1"
      || message.source.chat !== state?.chat?.id
      || !lastUiApplication.publications.some(value => value.sequence === message.source.sequence && value.hash === message.source.hash)
      || message.recovery.sequence !== recovery.publication.sequence || message.recovery.hash !== recovery.publication.hash
      || message.recovery.challenge !== recovery.challenge || !uiInputPolicyUnchanged(recovery)
      || !uiEqual(uiFreeze.before, uiSnapshot()))
      throw new Error("Source retirement preflight refused.");
    uiBusinessFenced = true;
    recovery.used = true; clearTimeout(recovery.timer); recovery.observer?.disconnect();
  });
  function captureCandidateUiBaseline() {
    if (candidateUiBaseline) throw new Error("Candidate UI source may initialize only once.");
    const observer = new MutationObserver(() => { candidateUiBaseline.changed = true; });
    candidateUiBaseline = { snapshot: uiSnapshot(), observer, changed: false };
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["disabled", "readonly", "inert"] });
  }
  function receiveCandidateUi(snapshot) {
    if (candidateUiUsed) throw new Error("Candidate receive-only UI custody is one-use.");
    candidateUiUsed = true;
    const baseline = candidateUiBaseline, prompt = element("prompt"), messages = element("messages");
    const policy = () => {
      if (baseline?.observer.takeRecords().length) baseline.changed = true;
      return baseline && !baseline.changed && prompt.readOnly && !element("composer").inert
        && !document.querySelector("button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not([readonly])");
    };
    const anchor = snapshot?.reading?.anchor;
    const node = anchor && [...messages.querySelectorAll(":scope > article[data-message-id]")]
      .find(item => item.dataset.messageId === anchor.message);
    if (!presentationOnly || !baseline || !policy() || !uiLocalIdle() || uiDestinationEdited
      || !uiEqual(baseline.snapshot, uiSnapshot()) || baseline.snapshot.draft || Object.values(baseline.snapshot.drafts).some(Boolean)
      || snapshot?.chat !== state.chat.id || snapshot.focus === "prompt" && prompt.disabled
      || snapshot.reading.paused && (!anchor || !node))
      throw new Error("Candidate UI destination changed or its current policy refuses restoration.");
    const matches = () => {
      const actual = uiSnapshot();
      return actual.chat === snapshot.chat && actual.draft === snapshot.draft
        && JSON.stringify(actual.drafts) === JSON.stringify(snapshot.drafts)
        && JSON.stringify(actual.selection) === JSON.stringify(snapshot.selection) && actual.focus === snapshot.focus
        && actual.reading.paused === snapshot.reading.paused
        && (snapshot.reading.paused ? actual.reading.anchor?.message === anchor.message
          && Math.abs(actual.reading.anchor.offset - anchor.offset) <= 1
          : Math.abs(messages.scrollHeight - messages.clientHeight - messages.scrollTop) <= 1);
    };
    return new Promise((resolve, reject) => {
      const scope = new PublicationWork(undefined, supported => {
        candidateUiWriting = false;
        if (supported && policy() && !uiDestinationEdited && uiLocalIdle() && matches()) resolve();
        else { uiUnknown = true; reject(new Error("Candidate UI custody application is uncertain.")); }
      });
      candidateUiWriting = true;
      try {
        withApplication(scope, () => {
          scope.roots.add(prompt); scope.roots.add(messages);
          for (const id of Object.keys(drafts)) delete drafts[id];
          Object.assign(drafts, snapshot.drafts);
          prompt.value = snapshot.draft;
          prompt.setSelectionRange(snapshot.selection.start, snapshot.selection.end, snapshot.selection.direction);
          if (snapshot.focus === "prompt") prompt.focus({ preventScroll: true });
          else if (document.activeElement === prompt) prompt.blur();
          followPaused = snapshot.reading.paused; upwardScrollPending = false;
          messages.scrollTop = snapshot.reading.paused ? snapshot.reading.scrollTop : messages.scrollHeight;
          if (snapshot.reading.paused)
            messages.scrollTop += node.getBoundingClientRect().top - messages.getBoundingClientRect().top - anchor.offset;
          observedScrollTop = messages.scrollTop;
        });
      } catch { scope.fail(); }
      finally { scope.seal(); }
    });
  }
  productionBoot?.bindRole(async () => {
    if (presentationOnly !== productionBoot || !candidateUiUsed || !uiLocalIdle() || uiUnknown || uiDestinationEdited)
      throw new Error("Production UI adoption refuses unsettled destination work.");
    const before = uiSnapshot();
    candidateUiBaseline.observer.disconnect();
    return new Promise((resolve, reject) => {
      const scope = new PublicationWork(undefined, supported => {
        candidateUiWriting = false;
        if (!supported || !uiEqual(before, uiSnapshot()) || !uiLocalIdle()) {
          uiUnknown = true; reject(new Error("Production UI policy application is uncertain.")); return;
        }
        presentationOnly = undefined;
        resolve();
      });
      candidateUiWriting = true;
      try {
        withApplication(scope, () => {
          scope.roots.add(element("prompt")); scope.roots.add(element("messages"));
          globalThis.PkmHostHealth.releaseControls();
          render();
          element("prompt").setSelectionRange(before.selection.start, before.selection.end, before.selection.direction);
          if (before.focus === "prompt") element("prompt").focus({ preventScroll: true });
        });
      } catch { scope.fail(); }
      finally { scope.seal(); }
    });
  });
  for (const type of ["focusin", "focusout", "selectionchange", "scroll"])
    document.addEventListener(type, () => {
      if (candidateUiBaseline && !candidateUiWriting) candidateUiBaseline.changed = true;
    }, true);
  function uiInputPolicyUnchanged(recovery) {
    if (recovery.observer?.takeRecords().length) { recovery.policyChanged = true; uiInvalid = true; }
    return !recovery.policyChanged;
  }
  function releaseUiInputGate(recovery) {
    uiInputPolicyUnchanged(recovery);
    recovery.observer?.disconnect();
    if (!recovery.policyChanged && recovery.prompt === element("prompt") && recovery.prompt.isConnected)
      recovery.prompt.readOnly = recovery.readonly;
  }
  function recoverUiInput(recovery, trigger) {
    if (!recovery || recovery.used || uiRecoveryActive !== recovery) return;
    recovery.used = true; clearTimeout(recovery.timer);
    uiBusinessFenced = true; uiUnknown = true; uiInvalid = true;
    if (uiFreeze?.recovery === recovery) {
      releaseUiInputGate(recovery);
      uiFreeze = undefined;
    }
    // Recovery must not move the reader's viewport when exposing its failure.
    Object.assign(element("error").style, { position: "fixed", top: "0", left: "0", right: "0", zIndex: "1000" });
    element("error").textContent = "Input recovered locally. Owner preparation failed; business actions remain fenced.";
    element("error").hidden = false;
    void vscode.presentationUiRecovery?.({ ...recovery.publication, challenge: recovery.challenge },
      "ui-input-recovered", { outcome: "input-gate-released-with-current-policy", trigger }).catch(() => {
        uiUnknown = true; uiBusinessFenced = true;
        element("error").textContent = "Input recovered locally. Owner recovery observation remains unconfirmed; business actions remain fenced.";
      });
  }
  function uiControl(message, publication) {
    if (!publication || !document.querySelector('meta[name="pkm-ui-state"]')
      || message.protocol !== "pkm.presentation.ui-state/v1" || typeof message.challenge !== "string" || !/^[a-f0-9]{64}$/.test(message.challenge)
      || !document.querySelector('meta[name="pkm-ui-input-recovery"]')
      || Object.keys(message).sort().join() !== (message.operation === "restore"
        ? "challenge,operation,protocol,recovery,source,transfer,type" : "challenge,operation,protocol,recovery,source,type")
      || !message.source || Object.keys(message.source).sort().join() !== "chat,hash,sequence"
      || !Number.isSafeInteger(message.source.sequence) || typeof message.source.hash !== "string" || !/^[a-f0-9]{64}$/.test(message.source.hash)
      || typeof message.source.chat !== "string"
      || typeof message.operation !== "string" || !["freeze", "capture", "resume", "restore"].includes(message.operation)
      || !message.recovery || Object.keys(message.recovery).sort().join() !== "challenge,cleanupAfterMs,protocol"
      || message.recovery.protocol !== "pkm.presentation.ui-input-recovery/v1"
      || typeof message.recovery.challenge !== "string" || !/^[a-f0-9]{64}$/.test(message.recovery.challenge)
      || message.recovery.cleanupAfterMs !== 10000
      || uiChallenges.has(message.challenge) || uiChallenges.size >= 64) return;
    uiChallenges.add(message.challenge);
    const ticket = { operation: message.operation };
    uiControlWork.add(ticket);
    // Owner receipt settlement can precede consumption of its HTTP/native acknowledgement.
    // Serialize only this bounded control lane; transport acknowledgements and business work still block preflight.
    uiControlTail = uiControlTail.then(() => applyUiControl(message, publication, uiSupported())).catch(() => {
      uiUnknown = true; uiBusinessFenced = true;
      recoverUiInput(uiRecoveryActive, "owner-rejected");
    }).finally(() => uiControlWork.delete(ticket));
  }
  async function applyUiControl(message, publication, supported) {
    const bound = { ...publication, challenge: message.challenge, operation: message.operation };
    let result = { outcome: "refused" };
    const current = () => state?.chat?.id === message.source.chat
      && lastUiApplication?.publications.some(value => value.sequence === message.source.sequence && value.hash === message.source.hash);
    if (message.operation === "freeze" && !uiFreeze && current() && supported && uiRecoveries.size < 64) {
      const before = uiSnapshot();
      if (JSON.stringify(before).length <= 65536 && Object.keys(before.drafts).length <= 20 && before.draft.length <= 16000
        && Object.entries(before.drafts).every(([id, text]) => id && id.length <= 200
          && !["__proto__", "prototype", "constructor"].includes(id) && typeof text === "string" && text.length <= 16000)) {
        const recovery = { challenge: message.recovery.challenge, publication, readonly: element("prompt").readOnly,
          prompt: element("prompt"), used: false };
        uiRecoveries.set(recovery.challenge, recovery); uiRecoveryActive = recovery;
        recovery.timer = setTimeout(() => recoverUiInput(recovery, "cleanup-deadline"), message.recovery.cleanupAfterMs);
        uiFreeze = { before, readonly: recovery.readonly, recovery }; uiInvalid = false;
        element("prompt").readOnly = true;
        recovery.observer = new MutationObserver(() => { recovery.policyChanged = true; uiInvalid = true; });
        recovery.observer.observe(recovery.prompt, { attributes: true, attributeFilter: ["readonly"] });
        result = { outcome: "completed" };
      }
    } else if (message.operation === "capture" && uiFreeze && uiFreeze.recovery.challenge === message.recovery.challenge
      && current() && uiInputPolicyUnchanged(uiFreeze.recovery) && supported && !uiInvalid && !uiDeferredMessages.length
      && uiEqual(uiFreeze.before, uiSnapshot())) result = { outcome: "completed", snapshot: uiSnapshot() };
    else if (message.operation === "restore") {
      const fresh = !uiTransferred;
      uiTransferred = true;
      const transfer = message.transfer, prompt = element("prompt"), messages = element("messages");
      const snapshot = transfer?.snapshot, source = transfer?.source, identity = publication.identity;
      const anchor = snapshot?.reading?.anchor;
      const node = anchor && [...messages.querySelectorAll(":scope > article[data-message-id]")]
        .find(node => node.dataset.messageId === anchor.message);
      const before = uiFreeze?.before;
      if (document.querySelector('meta[name="pkm-ui-transfer"]')?.content === "pkm.presentation.ui-transfer/v1"
        && transfer?.protocol === "pkm.presentation.ui-transfer/v1" && Object.keys(transfer).sort().join() === "protocol,snapshot,source"
        && identity && source && Object.keys(source).sort().join() === "chat,frame,generation,hash,nonce,owner,protocol,revision,sequence"
        && ["protocol", "owner", "generation", "revision"].every(key => source[key] === identity[key])
        && source.frame !== identity.frame && source.chat === message.source.chat
        && snapshot?.chat === message.source.chat && snapshot.selection && snapshot.reading
        && fresh && !uiDestinationEdited && uiFreeze && uiFreeze.recovery.challenge === message.recovery.challenge
        && current() && supported && !uiInvalid && !uiDeferredMessages.length
        && uiInputPolicyUnchanged(uiFreeze.recovery) && uiEqual(before, uiSnapshot())
        && !before.draft && Object.values(before.drafts).every(text => !text)
        && !state.chat.images?.length && !prompt.disabled && !uiFreeze.readonly && !element("composer").inert
        && (!snapshot.reading.paused || anchor && node)
        && Math.abs(messages.clientHeight - snapshot.reading.height) <= 1
        && Math.abs(messages.scrollHeight - snapshot.reading.extent) <= 1) {
        // The authenticated owner supplied a bounded private capture, never a renderer safety assertion.
        // Once any write occurs, failure retains uncertainty rather than claiming effect rollback.
        try {
          for (const id of Object.keys(drafts)) delete drafts[id];
          Object.assign(drafts, snapshot.drafts);
          prompt.value = snapshot.draft;
          prompt.setSelectionRange(snapshot.selection.start, snapshot.selection.end, snapshot.selection.direction);
          if (snapshot.focus === "prompt") prompt.focus({ preventScroll: true });
          else if (document.activeElement === prompt) prompt.blur();
          followPaused = snapshot.reading.paused; upwardScrollPending = false;
          messages.scrollTop = snapshot.reading.scrollTop;
          if (node) messages.scrollTop += node.getBoundingClientRect().top - messages.getBoundingClientRect().top - anchor.offset;
          observedScrollTop = messages.scrollTop;
          saveDraft();
          if (!uiEqual(snapshot, uiSnapshot()) || !uiInputPolicyUnchanged(uiFreeze.recovery))
            throw new Error("Restored UI geometry or current input policy changed.");
          uiFreeze.before = uiSnapshot();
          result = { outcome: "completed" };
        } catch {
          recoverUiInput(uiFreeze.recovery, "owner-rejected");
        }
      }
    }
    else if (message.operation === "resume" && uiFreeze && uiFreeze.recovery.challenge === message.recovery.challenge) {
      const before = uiFreeze.before;
      result = { outcome: uiInputPolicyUnchanged(uiFreeze.recovery) && uiEqual(before, uiSnapshot()) ? "completed" : "refused" };
      releaseUiInputGate(uiFreeze.recovery); uiFreeze = undefined; uiBusinessFenced = true;
    }
    const recovery = uiRecoveryActive;
    const ack = await vscode.presentationUiState(bound, result);
    if (message.operation !== "resume" || !recovery || recovery.used || recovery.challenge !== message.recovery.challenge) return;
    if (result.outcome !== "completed" || ack?.outcome !== "completed") { recoverUiInput(recovery, "owner-rejected"); return; }
    await vscode.presentationUiRecovery({ ...recovery.publication, challenge: recovery.challenge }, "ui-recovery-retired",
      { outcome: "resume-acknowledged", resumeSequence: publication.sequence, resumeHash: publication.hash });
    if (recovery.used || uiRecoveryActive !== recovery) return;
    recovery.used = true; clearTimeout(recovery.timer); uiBusinessFenced = uiTransferred;
    if (!uiTransferred) {
      const deferred = uiDeferredMessages.splice(0);
      queueMicrotask(() => deferred.forEach(receiveMessage));
    }
  }
  for (const type of ["pointerdown", "click", "keydown", "beforeinput", "input", "change", "paste", "cut", "drop", "dragover", "submit", "compositionstart", "wheel"])
    document.addEventListener(type, event => {
      if (!uiFreeze && (!uiBusinessFenced || event.target === element("prompt")
        || type === "wheel" || type === "input" || type === "beforeinput" || type === "compositionstart"
        || !event.target.closest?.("button,a,input,select,dialog,form"))) return;
      event.preventDefault(); event.stopImmediatePropagation();
    }, { capture: true, passive: false });
  document.addEventListener("pointerdown", event => { uiPointers.add(event.pointerId); }, true);
  for (const type of ["pointerup", "pointercancel"])
    document.addEventListener(type, event => { uiPointers.delete(event.pointerId); }, true);
  element("prompt").addEventListener("compositionstart", () => { uiComposing = true; });
  element("prompt").addEventListener("compositionend", () => { uiComposing = false; });
  for (const type of ["beforeinput", "input", "change", "paste", "cut", "drop", "compositionstart", "keydown", "pointerdown", "wheel"])
    document.addEventListener(type, () => { if (!uiFreeze) uiDestinationEdited = true; }, true);
  function setNavigating(value) {
    document.body.classList.toggle("chat-navigating", value);
    element("messages").setAttribute("aria-busy", String(value));
    element("chat-header-actions").inert = value;
    element("composer").inert = value;
    element("chat-navigation-status").hidden = !value;
    element("chat-navigation-status").textContent = value ? `${t("Loading PKM Chat")}...` : "";
    if (value) clearInterval(clock);
  }
  const visualization = globalThis.PkmChatVisualization({ post });
  window.addEventListener("pagehide", () => visualization.dispose());
  function markResultRead() {
    if (presentationOnly) return;
    if (uiFreeze || uiBusinessFenced || navigation || !state || screen === "library" || document.visibilityState !== "visible" || !state.chat.lastResultId || state.chat.lastResultId === state.chat.readResultId) return;
    const messages = element("messages");
    if (messages.scrollHeight - messages.scrollTop - messages.clientHeight > 1) return;
    const key = `${state.chat.id}:${state.chat.lastResultId}`;
    if (acknowledgedResult === key) return;
    acknowledgedResult = key;
    post("read", { id: state.chat.id, value: state.chat.lastResultId });
  }
  function contextPresets(maximum) {
    return [...new Set([16, 8, 4, 2, 1].map(divisor => Math.max(256, Math.floor(maximum / divisor))))];
  }
  function contextLengthLabel(value) {
    return new Intl.NumberFormat("en-US", { notation: "compact", compactDisplay: "short", maximumFractionDigits: value >= 1e6 ? 1 : 0 }).format(value);
  }
  function syncContextSlider() {
    const current = Number(element("window").value);
    const slider = element("window-slider");
    slider.value = presets.reduce((best, value, index) => Math.abs(value - current) < Math.abs(presets[best] - current) ? index : best, 0);
    element("window-label").textContent = contextLengthLabel(current);
    slider.setAttribute("aria-valuetext", `${presets.includes(current) ? "" : "Custom: "}${contextLengthLabel(current)} tokens`);
  }
  function commitContext() {
    if (!element("window").checkValidity()) { tokenEstimate(); element("window").reportValidity(); return; }
    const current = Number(element("window").value);
    element("output").value = Math.min(Number(element("output").value) || state.settings.maxOutputTokens, Math.floor(current / 4));
    element("output").max = Math.min(state.settings.selectedProfile?.maxOutputTokens || 1024, current - 1);
    syncContextSlider(); tokenEstimate();
    post("budget", { contextWindow: current, maxOutputTokens: Number(element("output").value) });
  }
  function syncCreditPolicy() {
    const custom = element("credit-limit-mode").value === "custom";
    element("credit-limit-value").hidden = !custom;
    element("credit-limit-value-label").hidden = !custom;
    element("credit-limit-value").disabled = !custom || !!creditRequest;
  }
  function configureCredits({ chatId, groupId }) {
    if (creditRequest) { error(t("Credit settings are still awaiting confirmation. Inspect before retrying.")); return; }
    const available = (state?.library?.chats || []).filter(chat => !chat.trashedAt);
    const targets = groupId === undefined
      ? [chatId === state?.chat?.id ? state.chat : available.find(chat => chat.id === chatId)].filter(Boolean)
      : available.filter(chat => chat.groupId === groupId);
    const defaultLimit = state?.settings?.activityCreditLimitDefault;
    if (!targets.length || !Number.isSafeInteger(defaultLimit) || defaultLimit < -1) {
      error(t("Credit settings are unavailable. Refresh the Chat list before configuring.")); return;
    }
    creditTargets = { chatIds: targets.map(chat => chat.id), ...(groupId === undefined ? {} : { groupId }) };
    const limit = targets[0].activityCreditLimit;
    const mixed = targets.some(chat => chat.activityCreditLimit !== limit);
    element("credit-limit-mode").value = mixed ? "custom" : limit === undefined ? "default" : limit === 0 || limit === -1 ? "unlimited" : "custom";
    element("credit-limit-value").value = !mixed && limit >= 0 ? limit : 1000;
    element("credit-limit-default").textContent = defaultLimit === 0 || defaultLimit === -1 ? t("Global default: Unlimited credits") : `${t("Global default")} · ${defaultLimit} credits`;
    element("credit-limit-scope").textContent = `${targets.length} ${t("Chats")} · ${groupId === undefined ? t("This Chat only") : t("Current group members only; future additions are not affected.")}`;
    element("credit-limit-targets").replaceChildren(...targets.map(chat => {
      const row = document.createElement("li"), id = document.createElement("code");
      row.append(document.createTextNode(chat.title || chat.id), document.createElement("br"));
      id.textContent = chat.id; row.append(id); return row;
    }));
    const bypassed = targets.some(chat => chat.activityBudgetBypass === "session");
    element("credit-limit-status").textContent = bypassed ? t("Re-enable existing Chat session activity limits before setting a credit limit.") : mixed ? t("These Chats have different limits. Saving replaces each with the selected policy.") : "";
    element("credit-limit-apply").disabled = bypassed;
    element("credit-limit-mode").disabled = false;
    element("credit-limit-cancel").disabled = false;
    element("credit-limit-cancel").textContent = t("Cancel");
    syncCreditPolicy(); closePopovers(); showDialog(element("credit-limit-dialog")); element("credit-limit-mode").focus();
  }
  const calculateDraft = () => {
    if (state && !navigation) drafts[state.chat.id] = element("prompt").value;
    return { drafts, queuedDrafts, inputMode, advancedBudget, screen, selectedChatId: state?.chat?.id, acknowledgedEdits: saved.acknowledgedEdits,
      manualChatOrder: library?.manualOrder || saved.manualChatOrder || false,
      workerPanelChats: [...workerPanelChats].slice(-500), chatListOrder: library?.order || saved.chatListOrder || [], expandedWorkerChats: library ? [...library.expandedWorkers].slice(-500) : saved.expandedWorkerChats || [], expandedMessageDetails: Array.from(messageExpanded).slice(-500), collapsedChatGroups: library ? Array.from(library.collapsed) : saved.collapsedChatGroups || [] };
  };
  const saveDraft = () => {
    const draft = calculateDraft();
    if (!presentationOnly) vscode.setState(draft);
    tokenEstimate();
    if (presentationOnly) globalThis.PkmHostHealth.restrictControls();
  };
  window.addEventListener("pagehide", () => {
    if (!presentationOnly && !uiFreeze && !uiBusinessFenced) saveDraft();
  });
  function tokenEstimate() {
    if (!state || navigation) return;
    const input = (state.settings.inputBaseTokens || 0) + new TextEncoder().encode(element("prompt").value).length;
    const output = Number(element("output").value) || state.settings.maxOutputTokens || 1024;
    const window = Number(element("window").value) || state.settings.contextWindow || 4096;
    const hasImages = state.chat.images?.length || state.chat.includeHistory && state.chat.messages.slice(-20).some(message => message.status === "complete" && message.images?.length);
    element("tokens").textContent = `~${input.toLocaleString()} ${hasImages ? "text input · image preflight pending" : "input"}`;
    element("tokens").title = "Conservative UTF-8 text estimate including context/skills, builtin schemas and history. Image messages require provider token counting before each call. This estimate is not billed usage.";
    const profile = state.settings.selectedProfile;
    const retired = profile?.status === "deprecated" || (profile?.deprecatedAt && Date.parse(profile.deprecatedAt) <= Date.now());
    element("send").disabled = !!pending || !!state.nativeMemory && !state.nativeMemory.adopted || state.settings.nativeExperiment === true && state.busy && state.settings.nativeQueueControls !== true || !!state.remoteBusy && !!state.chat.paused || (state.busy ? !element("prompt").value.trim() || !!state.chat.images?.length : !state.chat.paused && (!element("prompt").value.trim() || !element("window").checkValidity() || !element("output").checkValidity() || input + output > window || retired || state.settings.needsModelConnection || (state.settings.provider !== "vscode" && !state.settings.endpoint)));
    const managerReady = state.manager?.readiness;
    if (state.chat.managerSession?.mode === "manager" && (state.busy || !managerReady?.projectTree
      || !managerReady.sessionMemory || !managerReady.subagents || managerReady.blockers.length))
      element("send").disabled = true;
    if (isRoleCommand()) element("send").disabled = !!pending || !!state.busy || !!state.chat.queuedInputs?.length
      || !!state.chat.workerState || !!state.chat.workerActivity || !!state.settings.nativeExperiment;
    element("composer").noValidate = isRoleCommand();
    const budgetWarning = element("composer-budget-warning");
    budgetWarning.hidden = state.busy || state.chat.paused || input + output <= window;
    budgetWarning.setAttribute("aria-label", t("Estimated input plus reserved output exceeds this context budget. Increase the budget, reduce context/tools, or choose a larger model."));
    refreshComposerHelp();
    if (profile?.inputPricePerMillion !== undefined && profile?.outputPricePerMillion !== undefined) {
      const price = (input * profile.inputPricePerMillion + output * profile.outputPricePerMillion) / 1e6;
      element("cost").textContent = `First-call estimate: ${profile.currency} ${price.toFixed(6)}`;
      element("cost").title = "Input estimate plus reserved output for the first model call only, not a turn spending cap. Tool loops resend growing context and add input costs each round. Cache rates, pricing tiers and surcharges are excluded.";
    } else {
      const copilot = state.settings.provider === "vscode" && profile?.id?.startsWith("vscode:copilot:");
      element("cost").textContent = copilot ? t("Credits reported after the call") : state.settings.provider === "vscode" ? "Billing unavailable" : "Price unavailable";
      element("cost").title = copilot ? t("Actual Copilot credits come from provider billing metadata after each call, not from token estimates. Account plan and remaining quota are not reported here.") : state.settings.provider === "vscode" ? "Reported token usage is shown on assistant replies when supplied. This public API does not expose account billing or remaining quota." : "Configure verified model prices in API Chat model profiles.";
    }
  }
  const elapsed = milliseconds => `${Math.floor(milliseconds / 60000)}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, "0")}`;
  function updateClock(root = document) {
    for (const timer of root.querySelectorAll("[data-started]")) timer.textContent = elapsed(Math.max(0, Number(timer.dataset.finished || Date.now()) - Number(timer.dataset.started)));
  }
  function messageTokenLabel(message) {
    const usage = message.usage;
    if (!usage || ![usage.inputTokens, usage.outputTokens].every(value => Number.isSafeInteger(value) && value >= 0)) return "";
    return `${usage.inputTokens.toLocaleString()} in / ${usage.outputTokens.toLocaleString()} out tokens`;
  }
  function chatRole(chat = state.chat) {
    const role = globalThis.PkmChatRole(chat);
    return ["controller", "controlled"].includes(role) ? role : clothingRole(chat) || role;
  }
  function clothingRole(chat = state.chat) {
    const role = globalThis.PkmChatClothingRole(chat);
    const overviewRole = globalThis.PkmChatClothingRole(state.workerOverview?.nodes.find(node => node.chatId === chat.id));
    return role === "manager" || overviewRole === "manager" ? "manager" : role || overviewRole;
  }
  function toolActivityPresentation(line, body, tool) {
    const info = globalThis.PkmAgentHarness.toolActivityDetails(tool);
    let process;
    try { process = JSON.parse(tool.result || ""); } catch {}
    if (process?.schema === "pkm.chat.process/v1" && /^process_[a-f0-9]{64}$/.test(process.handle)) {
      const current = processStatuses.get(process.handle) || process;
      const controls = document.createElement("div"); controls.className = "process-controls";
      const status = document.createElement("span"); status.textContent = t("Background process: {state}", { state:current.state });
      if (current.detail) status.title = current.detail;
      controls.append(status);
      const addControl = (label, operation, icon) => {
        const button = iconButton(icon, label, () => {
          button.disabled = true;
          post("processControl", { chatId:state.chat.id, handle:process.handle, operation });
          uiTimeout(() => { if (button.isConnected) button.disabled = false; }, 2500);
        });
        button.append(document.createTextNode(t(label)));
        controls.append(button);
      };
      if (current.state === "running") {
        if (state.processControlSupported !== false) addControl("Pause process", "pause", "debug-pause");
        addControl("Refresh status", "status", "refresh");
      } else if (current.state === "paused") {
        if (state.processControlSupported !== false) addControl("Resume process", "resume", "debug-continue");
        addControl("Refresh status", "status", "refresh");
      } else if (["launching", "unknown"].includes(current.state)) addControl("Refresh status", "status", "refresh");
      if (["launching", "running", "paused"].includes(current.state)) addControl("Stop process", "stop", "debug-stop");
      if (state.processControlSupported === false && ["running", "paused"].includes(current.state)) {
        const note = document.createElement("span"); note.textContent = t("Pause/resume is not available on this platform."); controls.append(note);
      }
      body.append(controls);
    }
    if (!info) return;
    const targets = document.createElement("span"); targets.className = "activity-targets";
    if (info.paths) {
      for (const path of info.paths) {
        const chip = document.createElement("span"); chip.className = "activity-file";
        chip.title = path;
        chip.setAttribute("aria-label", `${info.operation}: ${path}`);
        const icon = document.createElement("span"); icon.className = "codicon codicon-file-code"; icon.setAttribute("aria-hidden", "true");
        const name = document.createElement("span"); name.textContent = path.split(/[\\/]/).pop() || path;
        chip.append(icon, name); targets.append(chip);
      }
      if (info.added !== undefined) {
        for (const [kind, value, prefix] of [["added", info.added, "+"], ["removed", info.removed, "-"]]) {
          const count = document.createElement("span"); count.className = `activity-lines-${kind}`; count.textContent = `${prefix}${value}`; targets.append(count);
        }
      }
    } else {
      const preview = document.createElement("code"); preview.className = "activity-command-preview";
      preview.textContent = info.command.replace(/\s+/g, " ").trim(); preview.title = info.command; targets.append(preview);
      const command = document.createElement("pre"); command.className = "activity-command";
      command.textContent = `${info.cwd ? `Working directory: ${info.cwd}\n` : ""}${info.argv ? "Program and arguments (display only; no automatic shell):\n" : ""}${info.command}`;
      body.prepend(command);
    }
    targets.setAttribute("aria-label", info.operation);
    line.querySelector(".activity-label").after(targets);
  }
  // Patch only Activity subtrees. Stable keyed events and their interactive DOM stay
  // attached during message streaming; rebuilding the enclosing article loses focus
  // and measures scroll anchors before the orbit gutter has been laid out.
  function patchActivity(target, source) {
    if (target.nodeType === Node.TEXT_NODE) { if (target.data !== source.data) target.data = source.data; return; }
    if (!(target instanceof Element)) return;
    for (const attr of [...target.attributes]) if (!source.hasAttribute(attr.name) && attr.name !== "style" && attr.name !== "data-orbit-current") target.removeAttribute(attr.name);
    for (const attr of source.attributes) {
      if (attr.name === "style" || attr.name === "data-orbit-current") continue;
      if (target.getAttribute(attr.name) !== attr.value) target.setAttribute(attr.name, attr.value);
    }
    const childCount = source.childNodes.length;
    const key = node => node.nodeType === Node.TEXT_NODE ? "#text" : `${node.nodeName}:${node.dataset?.activityId || node.className?.baseVal || node.className || ""}`;
    const available = [...target.childNodes];
    const used = new Set();
    for (const [index, child] of [...source.childNodes].entries()) {
      const existing = child.nodeName === "BUTTON" ? undefined : available.find(node => !used.has(node) && key(node) === key(child));
      const next = existing || child;
      if (existing) { used.add(existing); patchActivity(existing, child); }
      if (target.childNodes[index] !== next) target.insertBefore(next, target.childNodes[index] || null);
    }
    while (target.childNodes.length > childCount) target.lastChild.remove();
  }
  function retainMessageActivity(article, previous) {
    const old = previous.querySelector(":scope > .workflow.activity");
    const fresh = article.querySelector(":scope > .workflow.activity");
    if (!old || !fresh || old.dataset.attempt !== fresh.dataset.attempt) return article;
    const list = old.querySelector(".activity-orbit > ol");
    const rows = [...list.children];
    const bounds = list.getBoundingClientRect();
    const anchor = rows.find(row => row.dataset.activityId && row.getBoundingClientRect().bottom >= bounds.top);
    const anchorY = anchor?.getBoundingClientRect().top;
    updateClock(fresh);
    patchActivity(old, fresh);
    // Keep the article and Activity attached: moving either would blur a focused summary.
    const children = [...article.children].map(node => node === fresh ? old : node);
    for (const child of [...previous.children]) if (!children.includes(child)) child.remove();
    for (const [index, child] of children.entries()) if (previous.children[index] !== child) previous.insertBefore(child, previous.children[index] || null);
    const moved = anchor?.isConnected ? anchor.getBoundingClientRect().top - list.getBoundingClientRect().top - (anchorY - bounds.top) : 0;
    list.scrollTop += moved;
    list.dispatchEvent(new Event("orbitrefresh"));
    return previous;
  }
  function activityOrbit(list, key, following) {
    const frame = document.createElement("div"); frame.className = "activity-orbit";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("activity-orbit-track"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("focusable", "false");
    const path = document.createElementNS(svg.namespaceURI, "path"); svg.append(path);
    frame.append(svg, list);
    // This viewport has explicit stable-event anchoring. Native scroll anchoring
    // otherwise applies a second, deferred correction while details are patched.
    list.style.overflowAnchor = "none";
    list.tabIndex = 0; list.setAttribute("aria-label", t("Activity"));
    const positionKey = `${state.chat.id}:${key}`;
    const position = activityOrbitPositions.get(positionKey) || { following, scrollTop:0 };
    const previous = { ...position };
    activityOrbitPositions.set(positionKey, position);
    let pending, initialized = false, recenter = false;
    const layout = () => {
      if (!list.isConnected || !list.clientHeight) return;
      const radiusX = Math.min(84, Math.max(36, list.clientWidth * .1));
      list.style.setProperty("--orbit-gutter", `${radiusX + 18}px`);
      const bounds = list.getBoundingClientRect(), height = list.clientHeight;
      const rtl = getComputedStyle(list).direction === "rtl";
      const focusY = Math.min(148, height * .62), radius = Math.max(160, height * .65);
      const arcX = y => 10 + radiusX * Math.sqrt(Math.max(0, 1 - ((y - focusY) / radius) ** 2));
      const rows = [...list.children].filter(row => !row.hidden);
      const recorded = rows.filter(row => row.dataset.activityId && row.dataset.status !== "context" && row.dataset.status !== "planned");
      const current = recorded.findLast(row => ["running", "waiting"].includes(row.dataset.status)
        || row.querySelector(":scope > details > summary")?.dataset.status === "running") || recorded.at(-1);
      if (!initialized) {
        initialized = true;
        const anchor = previous.anchorId && rows.find(row => row.dataset.activityId === previous.anchorId);
        list.scrollTop = Math.max(0, previous.scrollTop + (anchor ? anchor.offsetTop - previous.anchorTop : 0));
        if (current && position.following && current.dataset.activityId !== previous.currentId) {
          const dot = current.querySelector(".workflow-dot");
          const y = dot ? dot.getBoundingClientRect().top + dot.offsetHeight / 2 - bounds.top
            : current.getBoundingClientRect().top - bounds.top + 18;
          applicationScroll(list, list.scrollTop + y - focusY,
            previous.currentId && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant");
        }
        position.currentId = current?.dataset.activityId;
      }
      if (recenter && position.following && current) {
        const dot = current.querySelector(".workflow-dot");
        if (dot) list.scrollTop += dot.getBoundingClientRect().top + dot.offsetHeight / 2 - bounds.top - focusY;
      }
      recenter = false;
      for (const row of rows) {
        row.toggleAttribute("data-orbit-current", row === current);
        if (row.offsetTop + row.offsetHeight < list.scrollTop - 40 || row.offsetTop > list.scrollTop + height + 40) continue;
        const dot = row.querySelector(":scope > .workflow-event-line > .workflow-dot, :scope > details > summary > .workflow-dot");
        const rect = (dot || row).getBoundingClientRect();
        const y = rect.top + (dot ? rect.height / 2 : 18) - bounds.top;
        const x = rtl ? bounds.right - rect.right - rect.width / 2 : rect.left + rect.width / 2 - bounds.left;
        const shift = parseFloat(row.style.getPropertyValue("--orbit-shift")) || 0;
        row.style.setProperty("--orbit-shift", `${shift + arcX(y) - x}px`);
        for (const label of row.querySelectorAll(".activity-label")) if (!label.title) label.title = label.textContent;
      }
      svg.style.width = `${radiusX + 22}px`; svg.setAttribute("viewBox", `0 0 ${radiusX + 22} ${height}`);
      path.setAttribute("d", Array.from({ length:33 }, (_, index) => {
        const y = height * index / 32; return `${index ? "L" : "M"}${arcX(y).toFixed(2)} ${y.toFixed(2)}`;
      }).join(" "));
      position.scrollTop = list.scrollTop;
      const anchor = position.following ? current : rows.find(row => row.dataset.activityId && row.offsetTop + row.offsetHeight >= list.scrollTop);
      position.anchorId = anchor?.dataset.activityId; position.anchorTop = anchor?.offsetTop;
    };
    const schedule = () => {
      const scrolling = scrollWork.get(list)?.scope;
      const scope = activeApplication || (scrolling?.current() && !scrolling.finished ? scrolling : undefined);
      if (pending && (!scope || pending.scope === scope)) return;
      const job = { scope }; pending = job;
      const clear = () => { if (pending === job) pending = undefined; };
      applicationFrame(() => { clear(); layout(); }, scope, clear);
    };
    const pause = () => { position.following = false; list.scrollTo({ top:list.scrollTop, behavior:"instant" }); };
    list.addEventListener("wheel", pause, { passive:true });
    list.addEventListener("touchstart", pause, { passive:true });
    list.addEventListener("pointerdown", pause);
    list.addEventListener("focusin", event => { if (event.target !== list) pause(); });
    list.addEventListener("keydown", event => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) pause(); });
    list.addEventListener("scroll", schedule, { passive:true });
    list.addEventListener("toggle", schedule, true);
    list.addEventListener("orbitlayout", () => { recenter = true; schedule(); });
    list.addEventListener("orbitrefresh", () => {
      const current = [...list.children].filter(row => row.dataset.activityId && !row.hidden).findLast(row => ["running", "waiting"].includes(row.dataset.status));
      recenter = position.following && current?.dataset.activityId !== position.currentId;
      position.currentId = current?.dataset.activityId;
      schedule();
    });
    applicationFrame(schedule);
    return { frame, schedule };
  }
  function activity(run = state.chat.progress, messageId = "", debug, message = {}) {
    if (!run) return null;
    const key = run.attemptId || messageId || String(run.startedAt);
    const active = state.busy && (run.attemptId ? state.chat.progress?.attemptId === run.attemptId : run === state.chat.progress);
    run = { ...run, steps: run.steps.filter((step, index, steps) => step.operation !== "token-count"
      && !/^Counting (input|output) tokens with VS Code model$/.test(step.label)
      && !(step.kind === "model" && ["Connecting to model API", "Requesting VS Code model"].includes(step.label)
        && steps[index + 1]?.label === "Starting Copilot SDK session")) };
    const statusOf = (step, index) => step.status || (index < run.steps.length - 1 ? "complete" : active ? "running" : run.status === "running" ? "failed" : run.status);
    const section = document.createElement("details"); section.className = "workflow activity"; section.dataset.attempt = key; const expandedState = active ? workflowExpanded : finishedExpanded; section.open = expandedState.get(key) ?? active;
    const summary = document.createElement("summary"); summary.className = "workflow-summary";
    summary.dataset.status = active && run.steps.length ? statusOf(run.steps[run.steps.length - 1], run.steps.length - 1) : run.status;
    const currentStatus = run.steps.at(-1)?.status === "waiting" ? "awaiting-input"
      : globalThis.PkmChatDisplayStatus(state.chat) === "awaiting-result" ? "awaiting-result" : "running";
    const icon = active ? globalThis.PkmChatStatusIndicator(currentStatus || "running", chatRole(), clothingRole()) : document.createElement("span");
    if (active) icon.setAttribute("aria-hidden", "true");
    if (!active) { icon.className = "workflow-dot"; icon.setAttribute("aria-hidden", "true"); }
    const label = document.createElement("span"); label.className = "activity-label";
    const completed = (run.completedDroppedSteps || 0) + run.steps.filter((step, index) => statusOf(step, index) === "complete").length;
    // Presentation only: retain recorded stages and round identities, including older Chats.
    const modelStageLabel = (step, status) => {
      if (!step || step.kind !== "model" || !Number.isSafeInteger(step.round) || step.round < 0) return step?.label;
      const model = step.model || run.model || message.model || "Model";
      return status === "running" ? `${model} working...` : model;
    };
    const latestStep = run.steps[run.steps.length - 1], latestTool = latestStep?.toolCallId && message.toolCalls?.find(tool => tool.id === latestStep.toolCallId);
    label.textContent = `Activity [${completed} / ${(run.droppedSteps || 0) + run.steps.length}] ${active ? latestTool ? globalThis.PkmAgentHarness.describeToolCall(latestTool, t) : modelStageLabel(latestStep, statusOf(latestStep || {}, run.steps.length - 1)) || "Preparing request" : { complete: "Completed", cancelled: "Cancelled", failed: "Failed or interrupted", running: t("Execution status unconfirmed") }[run.status] || run.status}`;
    label.title = `${run.model || ""} · Completed / recorded events; future work is shown only from recorded plans`;
    const currentStep = run.steps[run.steps.length - 1];
    const currentAttempt = run.attemptId ? state.chat.progress?.attemptId === run.attemptId : run === state.chat.progress;
    const approval = active && currentAttempt && state.approvals?.[0];
    const decision = active && currentAttempt && state.decisions?.[0];
    const diagnostic = document.createElement("p"); diagnostic.className = "activity-diagnostic";
    const stateLabel = active ? approval ? t("Awaiting permission") : decision || currentStep?.status === "waiting" ? t("Awaiting input")
      : latestTool?.status === "running" ? t("Tool running") : t("Request active")
      : run.status === "complete" ? t("Completed") : run.status === "cancelled" ? t("Stopped")
        : run.status === "running" ? t("Execution status unconfirmed") : t("Failed");
    const reason = active ? approval?.title || decision?.title || modelStageLabel(currentStep, currentStep?.status)
      : message.error || (run.status === "running" ? t("No active execution is reported for this recorded attempt.") : undefined);
    const nextAction = active ? approval ? t("Review the pending permission request below.")
      : decision || currentStep?.status === "waiting" ? t("Review the pending input request below.")
        : t("No new stage is not proof of a stall. Review Activity or Stop explicitly; no automatic retry.")
      : run.status === "complete" ? ""
        : t("Review the recorded tool results before sending new input or explicitly retrying. Effects are not undone.");
    diagnostic.textContent = [stateLabel, reason, nextAction].filter(Boolean).join(" · ");
    diagnostic.setAttribute("role", "status");
    if (!active && run.status !== "complete" && reason) label.textContent += ` · ${reason}`;
    if (active) {
      const recorded = run.steps.flatMap(step => [step.at, step.finishedAt]).filter(value => Number.isFinite(value) && value >= 0);
      const lastStageAt = Math.max(run.startedAt, ...recorded);
      const stageAge = document.createElement("span"); stageAge.className = "activity-stage-age";
      stageAge.append(t("Since last recorded stage"), " ");
      const age = document.createElement("span"); age.dataset.started = lastStageAt;
      age.textContent = elapsed(Math.max(0, Date.now() - lastStageAt));
      stageAge.append(age);
      stageAge.title = t("Stage timestamps do not measure token streaming, remote process health or task completion.");
      diagnostic.append(" · ", stageAge);
    }
    const timer = document.createElement("span"); timer.className = "elapsed"; timer.dataset.started = currentStep?.at ?? run.startedAt;
    if (!active) timer.dataset.finished = run.finishedAt ?? currentStep?.at ?? run.startedAt;
    timer.setAttribute("aria-hidden", "true"); timer.title = "Elapsed current step time";
    if (message.unattributedFileChanges) {
      summary.title = "Program/MCP file changes are not attributed.";
      summary.setAttribute("aria-description", summary.title);
    }
    summary.append(icon, label, timer); section.append(summary);
    const needsAttention = !!(approval || decision || currentStep?.status === "waiting" || !active && run.status !== "complete");
    const diagnostics = messageDisclosure(messageId || key, "diagnostics", "", "activity-diagnostics", needsAttention);
    const diagnosticSummary = diagnostics.firstElementChild;
    diagnosticSummary.title = t("Diagnostic details"); diagnosticSummary.setAttribute("aria-label", diagnosticSummary.title);
    const diagnosticIcon = document.createElement("span"); diagnosticIcon.className = "codicon codicon-info"; diagnosticIcon.setAttribute("aria-hidden", "true");
    diagnosticSummary.append(diagnosticIcon); diagnostics.append(diagnostic);
    section.append(diagnostics);
    const filterLabel = document.createElement("label"); filterLabel.className = "activity-filter";
    const filter = document.createElement("select"); filter.setAttribute("aria-label", "Activity type filter");
    for (const [value, text] of [["focused", "Current / recent"], ["all", "Full history"], ["llm", "LLM"], ["cmd", "CMD"], ["info", "INFO"]]) {
      const option = document.createElement("option"); option.value = value; option.textContent = text; filter.append(option);
    }
    filter.value = activityFilters.get(key) || "focused"; filterLabel.append(filter); section.append(filterLabel);
    const list = document.createElement("ol"); list.className = "workflow-events";
    const tools = new Map((message.toolCalls || []).map(tool => [tool.id, tool]));
    const rows = new Map();
    run.steps.forEach((step, index) => {
      const identity = step.toolCallId ? `tool:${step.toolCallId}` : step.kind === "model" && step.round !== undefined ? `model:${step.round}` : `step:${index}`;
      const previous = rows.get(identity);
      rows.set(identity, { ...step, firstAt: previous?.firstAt ?? step.at, status: statusOf(step, index), index });
    });
    const recentIds = new Set([...rows.keys()].slice(-8));
    const focused = filter.value === "focused";
    let earlierCompleted = 0;
    const sdkStarts = run.steps.map((step, index) => step.label === "Starting Copilot SDK session" ? index : -1).filter(index => index >= 0);
    const sdkGroupFor = step => {
      const index = sdkStarts.findLast(start => start <= step.index);
      if (index !== undefined && (step.index === index || step.kind === "model" || step.toolCallId || step.operation === "model-access")) return index;
      return undefined;
    };
    const sdkGroups = new Map();
    const appendRow = (id, label, status, at, finishedAt, body, usage, category = "info", operation = "display", tool, credits, thinking = false) => {
      const row = document.createElement("li"); row.dataset.activityId = id; row.dataset.status = status; row.dataset.category = category; row.dataset.operation = operation;
      const line = body ? document.createElement("summary") : document.createElement("div");
      line.className = "workflow-event-line";
      const glyph = document.createElement("span"); glyph.className = "workflow-dot";
      glyph.setAttribute("role", "img"); glyph.setAttribute("aria-label", status); glyph.title = status;
      const badge = document.createElement("span"); badge.className = "activity-category"; badge.textContent = category.toUpperCase();
      badge.title = category === "llm" ? operation === "token-count" ? "Model API token counting; not an inference or a reported token charge." : "Model inference; token usage is shown only when reported."
        : category === "cmd" ? "Tool / command execution. Output may consume input tokens in a later model request; tools may also call models internally."
        : "Local preparation, retrieval or display; not a model inference. Displayed data may also be included in later model input.";
      const text = document.createElement("span"); text.className = "activity-label"; text.textContent = label;
      const tokens = document.createElement("span"); tokens.className = "activity-usage";
      tokens.textContent = usage ? `${usage.inputTokens.toLocaleString()} in / ${usage.outputTokens.toLocaleString()} out`
        : category === "llm" && operation === "token-count" ? "Token count · not inference" : "";
      tokens.title = usage ? t("Provider-reported usage for this model round; reasoning tokens are included in output, not added again. Not a token charge for each tool.") : "No independent provider token usage is reported for this operation.";
      if (usage && category === "llm" && operation !== "token-count") {
        const cached = usage.cachedInputTokens;
        const cacheReported = Number.isSafeInteger(cached) && cached >= 0 && cached <= usage.inputTokens;
        if (cacheReported && cached > 0) tokens.textContent = `${usage.inputTokens.toLocaleString()} in (${cached.toLocaleString()} cached) / ${usage.outputTokens.toLocaleString()} out`;
        if (!cacheReported) tokens.title += " " + t("Cache usage not reported");
        tokens.title += " " + t("Cached tokens are included in input. Cache hits do not independently establish a credit discount.");
      }
      if (category === "llm" && operation !== "token-count") {
        tokens.textContent = [tokens.textContent, globalThis.PkmAgentHarness.creditLabel(credits, t, true)].filter(Boolean).join(" · ");
        const exactCredits = globalThis.PkmAgentHarness.creditLabel(credits, t);
        if (exactCredits) tokens.title += ` ${exactCredits}`;
      }
      tokens.hidden = !tokens.textContent;
      const timer = document.createElement("span"); timer.className = "elapsed";
      timer.title = t("Elapsed dispatch/result time, including waits; not CPU time or proof of remote-job completion.");
      if (Number.isFinite(at)) {
        timer.dataset.started = at;
        if (Number.isFinite(finishedAt)) timer.dataset.finished = finishedAt;
        else if (!active) timer.dataset.finished = run.finishedAt ?? at;
      } else timer.textContent = "-";
      line.append(glyph, badge, text, tokens, timer);
      if (tool) toolActivityPresentation(line, body, tool);
      if (body) {
        const detail = messageDisclosure(messageId || key, id, "", "activity-event", thinking);
        detail.firstElementChild.replaceWith(line); detail.append(body); row.append(detail);
      } else row.append(line);
      list.append(row);
      return row;
    };
    if (run.tools) {
      // Static request context, listed first so the newest (running) event stays last.
      const body = document.createElement("pre"); body.textContent = run.tools.join("\n") || "No tools advertised";
      appendRow("advertised-tools", t("Tools available to the model ({count})", { count:run.tools.length }), "context", undefined, undefined, body);
      list.lastElementChild.title = t("Tool definitions sent with every model round of this run; they count toward input tokens. Not an executed step.");
    }
    for (const [id, step] of rows) {
      const tool = tools.get(step.toolCallId);
      if (tool) tools.delete(tool.id);
      if (focused && step.status === "complete" && !recentIds.has(id)
        && !messageExpanded.has(`${state.chat.id}:${messageId || key}:${id}`)) {
        earlierCompleted++;
        continue;
      }
      const receipt = step.kind === "model" ? message.budgetReceipts?.find(item => item.round === step.round) : undefined;
      const summaries = step.kind === "model" ? message.reasoningSummaries?.filter(item => item.round === step.round) : [];
      let body;
      if (tool || receipt || summaries?.length) {
        body = document.createElement("div"); body.className = "activity-event-detail";
        if (tool) { const pre = document.createElement("pre"); pre.textContent = `${tool.name}\n${tool.arguments}\n\n${tool.result || ""}`; body.append(pre); }
        for (const summary of summaries || []) {
          const heading = document.createElement("strong"); heading.textContent = "Reasoning / thinking reported by the provider";
          const pre = document.createElement("pre"); pre.className = "activity-thinking"; pre.textContent = summary.text; body.append(heading, pre);
        }
        if (receipt) { const pre = document.createElement("pre"); pre.textContent = JSON.stringify(receipt, null, 2); body.append(pre); }
      }
      const usage = receipt?.ledger?.providerUsage;
      const reported = usage && [usage.inputTokens, usage.outputTokens].every(value => Number.isSafeInteger(value) && value >= 0) ? usage : undefined;
      const category = step.category || (step.kind === "tool" || step.toolCallId || /^(Running|Completed|Failed) tool:/.test(step.label) ? "cmd"
        : step.kind === "model" || /^Memory: (understanding the question|summarizing topic)$/.test(step.label) ? "llm" : "info");
      const operation = step.operation || (category === "llm" ? "inference" : category === "cmd" ? "command" : "display");
      const thinking = active && step.status === "running" && summaries?.map(item => item.text).join("").trim();
      const sdkStart = sdkGroupFor(step);
      let rowLabel = tool ? globalThis.PkmAgentHarness.describeToolCall(tool, t) : modelStageLabel(step, step.status);
      if (sdkStart !== undefined) {
        if (step.label === "Starting Copilot SDK session") rowLabel = "Start Session";
        else if (step.label.startsWith("Auto selected ")) rowLabel = `Select Model · ${step.label.slice("Auto selected ".length)}`;
        else if (step.kind === "model") rowLabel = `Inference · ${rowLabel}`;
      }
      const row = appendRow(id, `${rowLabel}${step.status === "complete" || category === "llm" && step.status === "running" ? "" : ` · ${step.status}`}`, step.status, tool?.startedAt ?? step.firstAt,
        tool?.finishedAt ?? step.finishedAt ?? (["complete", "failed", "cancelled"].includes(step.status) ? run.steps[step.index + 1]?.at ?? run.finishedAt : undefined), body, reported, category, operation, tool, receipt?.ledger?.credits, !!thinking);
      if (step.kind === "model") row.querySelector(".activity-label").title = `${t("Model round {round}", { round:step.round + 1 })}: ${step.label}`;
      if (sdkStart !== undefined) {
        let group = sdkGroups.get(sdkStart);
        if (!group) {
          const parent = document.createElement("li"); parent.className = "activity-model-call"; parent.dataset.activityId = `sdk:${sdkStart}`;
          const detail = messageDisclosure(messageId || key, `sdk:${sdkStart}`, "Model Call", "model-call", active && sdkStart === sdkStarts.at(-1));
          const children = document.createElement("ol"); children.className = "model-call-events";
          detail.append(children); parent.append(detail); row.before(parent);
          group = { parent, detail, children }; sdkGroups.set(sdkStart, group);
        }
        group.children.append(row);
      }
    }
    const recentTools = new Set([...tools.keys()].slice(-8));
    for (const tool of tools.values()) {
      if (focused && tool.status === "complete" && !recentTools.has(tool.id)
        && !messageExpanded.has(`${state.chat.id}:${messageId || key}:tool:${tool.id}`)) {
        earlierCompleted++;
        continue;
      }
      const body = document.createElement("pre"); body.textContent = `${tool.name}\n${tool.arguments}\n\n${tool.result || ""}`;
      const content = document.createElement("div"); content.className = "activity-event-detail"; content.append(body);
      appendRow(`tool:${tool.id}`, `${globalThis.PkmAgentHarness.describeToolCall(tool, t)}${tool.status === "complete" ? "" : ` · ${tool.status}`}`, tool.status, tool.startedAt, tool.finishedAt, content, undefined, "cmd", "command", tool);
    }
    const latest = state.chat.messages.filter(item => item.role === "assistant").at(-1);
    const taskPlan = !message.id || message.id === latest?.id && message.taskId === state.chat.sessionId ? state.taskPlan : undefined;
    const plan = taskPlan?.items?.length ? taskPlan.items.map(item => ({ label:item.title, status:item.status }))
      : message.planning?.possibilities?.filter(item => item.status !== "rejected") || [];
    for (const item of plan) {
      const row = document.createElement("li"); row.className = "activity-planned"; row.dataset.status = "planned";
      const line = document.createElement("div"); line.className = "workflow-event-line";
      const dot = document.createElement("span"); dot.className = "workflow-dot"; dot.setAttribute("aria-hidden", "true");
      const label = document.createElement("span"); label.className = "activity-label"; label.textContent = `TODO · ${item.label} · ${item.status}`;
      line.append(dot, label); row.append(line); row.title = "Agent-reported plan, not a guaranteed future execution order."; list.append(row);
    }
    if (taskPlan?.unavailable) {
      const note = document.createElement("li"); note.className = "activity-availability"; note.textContent = taskPlan.unavailable; list.append(note);
    }
    const orbit = activityOrbit(list, `${key}:${filter.value}`, focused);
    section.append(orbit.frame);
    if (earlierCompleted) {
      const history = document.createElement("button"); history.type = "button"; history.className = "activity-full-history";
      history.textContent = `${earlierCompleted} ${t("earlier completed events")}`;
      history.title = t("Full history"); history.setAttribute("aria-label", `${history.textContent} · ${history.title}`);
      history.onclick = () => { filter.value = "all"; filter.onchange(); };
      section.append(history);
    }
    for (const [start, group] of sdkGroups) {
      const children = [...group.children.children];
      const status = children.some(row => row.dataset.status === "failed") ? "failed"
        : active && start === sdkStarts.at(-1) ? "running"
        : start === sdkStarts.at(-1) && ["failed", "cancelled"].includes(run.status) ? run.status : "complete";
      const heading = group.detail.firstElementChild;
      heading.dataset.status = status;
      const dot = document.createElement("span"); dot.className = "workflow-dot";
      dot.setAttribute("role", "img"); dot.setAttribute("aria-label", status); dot.title = status;
      heading.prepend(dot);
    }
    const applyFilter = () => {
      for (const row of list.querySelectorAll("li:not(.activity-model-call)")) row.hidden = !["all", "focused"].includes(filter.value) && (row.dataset.category || "info") !== filter.value;
      for (const group of sdkGroups.values()) group.parent.hidden = ![...group.children.children].some(row => !row.hidden);
    };
    filter.onchange = () => {
      activityFilters.set(key, filter.value);
      expandedState.set(key, section.open);
      const cached = messageNodes.get(messageId);
      if (cached) cached.fingerprint = "";
      renderMessages();
      element("messages").querySelector(`[data-attempt="${CSS.escape(key)}"] select`)?.focus({ preventScroll: true });
    };
    applyFilter();
    if (run.droppedSteps) { const omitted = document.createElement("div"); omitted.className = "workflow-tools"; omitted.textContent = `${run.droppedSteps} earlier activity events omitted; tool results retained below.`; section.append(omitted); }
    if (debug?.hasChildNodes()) section.append(debug);
    section.ontoggle = () => { if (section.isConnected) { expandedState.set(key, section.open); orbit.schedule(); } };
    return section;
  }
  function error(text) {
    const container = element("error");
    const backendBlocked = text === "Compatibility custody belongs to another window or requires recovery. No fallback was started.";
    container.textContent = backendBlocked ? t("PKM could not connect to its backend. Chat is temporarily unavailable.") : text;
    container.hidden = !text;
    if (!text) return;
    const next = document.createElement("p");
    next.textContent = backendBlocked
      ? t("This is a PKM startup or connection problem, not a model or account setting. Resending your message will not repair the backend.")
      : t("Inspect saved results and tool activity before retrying. Earlier actions may already have occurred.");
    const actions = document.createElement("div"); actions.className = "chat-error-actions";
    for (const [label, action] of [
      ["Review model and account", () => element("model").click()],
      ["Open diagnostic log", () => post("showLogs")],
      ["View troubleshooting steps", () => post("openHelp", { value:"agents" })],
    ]) {
      if (backendBlocked && label !== "Open diagnostic log") continue;
      const button = document.createElement("button"); button.type = "button"; button.textContent = t(label);
      button.addEventListener("click", action); actions.append(button);
    }
    container.append(next, actions);
    if (backendBlocked) {
      const details = document.createElement("details"), summary = document.createElement("summary");
      summary.textContent = t("Diagnostic details");
      const diagnostic = document.createElement("p"); diagnostic.textContent = text;
      details.append(summary, diagnostic); container.append(details);
    }
  }
  function iconButton(icon, label, action) {
    const button = document.createElement("button"); button.type = "button";
    button.title = t(label); button.setAttribute("aria-label", t(label));
    const glyph = document.createElement("span"); glyph.className = `codicon codicon-${icon}`;
    button.append(glyph); button.addEventListener("click", action); return button;
  }
  function messageDisclosure(messageId, suffix, title, className, autoOpen) {
    const key = `${state.chat.id}:${messageId}:${suffix}`;
    if (autoOpen !== undefined) {
      const previous = activityAutoExpanded.get(key);
      if (autoOpen && previous !== true) messageExpanded.add(key);
      else if (!autoOpen && previous === true) messageExpanded.delete(key);
      activityAutoExpanded.set(key, autoOpen);
    }
    const node = document.createElement("details"); node.className = className; node.open = messageExpanded.has(key);
    const summary = document.createElement("summary"); summary.textContent = title; node.append(summary);
    node.ontoggle = () => {
      if (!node.isConnected) return;
      node.open ? messageExpanded.add(key) : messageExpanded.delete(key); saveDraft();
    };
    return node;
  }
  function proactiveRetrievalLabel(proactive) {
    return t({
      running:"Searching Skill / Note solutions before inference",
      found:"Matching Skill / Note references found",
      empty:"No matching Skill / Note references",
      unavailable:"Unavailable",
      blocked:"Read permission denied",
      cancelled:"Retrieval cancelled",
    }[proactive.status] || "Not recorded");
  }
  function renderAppliedEdits() {
    const panel = element("applied-edits"); panel.replaceChildren();
    const message = [...state.chat.messages].reverse().find(item => item.role === "assistant" && item.changes?.length);
    panel.hidden = !message;
    if (!message) return;
    const acknowledged = saved.acknowledgedEdits?.[state.chat.id];
    const baseline = acknowledged?.messageId === message.id ? acknowledged : { added: 0, removed: 0, changes: 0 };
    const known = message.changes.filter(change => change.attribution === "exact");
    const added = known.reduce((total, change) => total + change.added, 0);
    const removed = known.reduce((total, change) => total + change.removed, 0);
    if (baseline.changes === message.changes.length && baseline.added === added && baseline.removed === removed) { panel.hidden = true; return; }
    const details = messageDisclosure(message.id, "edits", t("Applied edits"), "applied-edits-summary");
    const summary = details.firstElementChild;
    const chevron = document.createElement("span"); chevron.className = "codicon codicon-chevron-right applied-edits-chevron"; chevron.setAttribute("aria-hidden", "true");
    const label = document.createElement("span"); label.className = "applied-edits-label"; label.textContent = t("Applied edits");
    const counts = document.createElement("span"); counts.className = "edit-counts";
    for (const [kind, value, prefix] of [["added", Math.max(0, added - baseline.added), "+"], ["removed", Math.max(0, removed - baseline.removed), "-"]]) {
      const count = document.createElement("span"); count.className = `edit-${kind}`; count.textContent = `${prefix}${value}`; counts.append(count);
    }
    summary.replaceChildren(chevron, label, counts);
    if (known.length !== message.changes.length) {
      const unknown = document.createElement("span"); unknown.className = "edit-counts-unknown"; unknown.textContent = t("some counts unknown"); unknown.title = unknown.textContent; summary.append(unknown);
    }
    summary.title = "Successful edit operations in this response, not a net Git diff. Edits are unsaved unless separately saved.";
    for (const change of message.changes) {
      const row = document.createElement("div"); row.textContent = `[${change.workspace}] ${change.path}: ${change.attribution === "exact" ? `+${change.added} -${change.removed}` : "count unknown"}`;
      details.append(row);
    }
    const acknowledge = iconButton("check", "Acknowledge", event => {
      event.preventDefault(); event.stopPropagation();
      saved.acknowledgedEdits ||= {};
      saved.acknowledgedEdits[state.chat.id] = { messageId: message.id, added, removed, changes: message.changes.length };
      saveDraft(); renderAppliedEdits();
    });
    acknowledge.className = "acknowledge-edits"; acknowledge.title = t("Clear these counters without changing files or history");
    acknowledge.firstElementChild.setAttribute("aria-hidden", "true");
    summary.append(acknowledge);
    panel.append(details);
  }
  const messageNodes = new Map();
  let messageNodesChatId;
  const richLibraries = new Map();
  const richStyles = new Map();
  let diagramSequence = 0;
  function richLibrary(name, scope) {
    if (!richLibraries.has(name)) {
      richLibraries.set(name, new Promise((resolve, reject) => {
        if (name === "katex") {
          const style = document.createElement("link"); style.rel = "stylesheet";
          style.href = document.querySelector('meta[name="pkm-katex-styles"]').content;
          const loaded = new Promise((resolveStyle, rejectStyle) => {
            style.onload = resolveStyle;
            style.onerror = () => {
              const error = new Error("KaTeX stylesheet could not be loaded.");
              rejectStyle(error); reject(error);
            };
          });
          loaded.catch(() => {});
          richStyles.set(name, loaded);
          document.head.append(style);
        }
        const script = document.createElement("script");
        script.src = document.querySelector(`meta[name="pkm-${name}-src"]`).content;
        script.nonce = document.querySelector("script[nonce]").nonce;
        script.onload = () => {
          if (!globalThis[name]) { reject(new Error(`${name} library is unavailable.`)); return; }
          try {
            if (name === "mermaid") globalThis.mermaid.initialize({
              startOnLoad: false, suppressErrorRendering: true, securityLevel: "strict",
              theme: /vscode-light|vscode-high-contrast-light/.test(document.body.className) ? "default" : "dark",
              flowchart: { htmlLabels: false }, maxTextSize: 50000,
            });
            resolve(globalThis[name]);
          } catch (error) { reject(error); }
        };
        script.onerror = () => reject(new Error(`${name} library could not be loaded.`));
        document.head.append(script);
      }));
    }
    return scope && richStyles.has(name)
      ? Promise.all([richLibraries.get(name), richStyles.get(name)]).then(([library]) => library)
      : richLibraries.get(name);
  }
  function renderRichContent(root, text) {
    const scope = activeApplication, version = { root, scopes: new Set(scope ? [scope] : []), work: new Set() };
    richVersions.set(root, version);
    const current = holder => richVersions.get(root) === version && holder.isConnected
      && (!scope || [...version.scopes].some(owner => owner.current()));
    const track = work => {
      version.work.add(work); pendingRichRoots.add(version);
      work.then(() => {
        version.work.delete(work);
        if (!version.work.size) pendingRichRoots.delete(version);
      });
      scope?.track(work);
    };
    const math = [];
    const escape = value => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const parser = new marked.Marked({
      renderer: { html: token => escape(token.text) },
      extensions: [
        { name: "blockMath", level: "block",
          start: source => { const index = source.search(/\$\$|\\\[/); return index < 0 ? undefined : index; },
          tokenizer: source => {
            const match = /^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])/.exec(source);
            if (match) return { type: "blockMath", raw: match[0], text: (match[1] || match[2]).trim() };
          },
          renderer: token => { math.push({ text: token.text, display: true }); return '<span class="chat-math"></span>'; } },
        { name: "inlineMath", level: "inline",
          start: source => { const index = source.search(/\$|\\\(/); return index < 0 ? undefined : index; },
          tokenizer: source => {
            const match = /^(?:\$(?!\$)((?:\\.|[^$\\\n])+?)\$(?!\d)|\\\(([\s\S]+?)\\\))/.exec(source);
            if (match && (match[1] || match[2]).trim()) return { type: "inlineMath", raw: match[0], text: match[1] || match[2] };
          },
          renderer: token => { math.push({ text: token.text, display: false }); return '<span class="chat-math"></span>'; } },
      ],
    });
    root.innerHTML = DOMPurify.sanitize(parser.parse(text || ""), {
      ALLOWED_TAGS: ["p", "br", "strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "table", "thead", "tbody", "tr", "th", "td", "a", "span"],
      ALLOWED_ATTR: ["href", "title", "start", "colspan", "rowspan", "class"],
      ALLOW_DATA_ATTR: false, ALLOWED_URI_REGEXP: /^(?:https?|pkm):\/\//i,
    });
    for (const link of root.querySelectorAll("a")) {
      const href = link.getAttribute("href") || "";
      if (!/^(?:https?|pkm):\/\//i.test(href)) link.removeAttribute("href");
      else link.addEventListener("click", event => { event.preventDefault(); post("openLink", { value: href }); });
    }
    const failed = (holder, error) => {
      for (const owner of version.scopes) owner.fail();
      if (!current(holder)) return;
      holder.className = "rich-render-error";
      holder.textContent = `Render error: ${String(error.message || error).slice(0, 500)}`;
    };
    for (const [index, holder] of [...root.querySelectorAll(".chat-math")].entries()) {
      const token = math[index];
      holder.textContent = token.text;
      const work = richLibrary("katex", scope).then(library => {
        if (!current(holder)) { scope?.block("superseded-unperformed-work"); return; }
        holder.innerHTML = DOMPurify.sanitize(library.renderToString(token.text, {
          displayMode: token.display, throwOnError: true, trust: false, strict: "warn",
          maxExpand: 1000, maxSize: 20,
        }), { USE_PROFILES: { html: true, mathMl: true } });
      }).catch(error => failed(holder, error));
      track(work);
    }
    for (const code of root.querySelectorAll("code.language-mermaid")) {
      const source = code.textContent;
      const holder = document.createElement("div"); holder.className = "mermaid-diagram";
      holder.textContent = source; code.closest("pre").replaceWith(holder);
      const work = richLibrary("mermaid", scope).then(async library => {
        if (!current(holder)) { scope?.block("superseded-unperformed-work"); return; }
        const id = `chat-diagram-${++diagramSequence}`;
        try {
          const result = await library.render(id, source);
          if (!current(holder)) { scope?.block("superseded-unperformed-work"); return; }
          holder.innerHTML = DOMPurify.sanitize(result.svg, {
            USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ["foreignObject", "a", "image"],
          });
        } finally {
          document.getElementById(`d${id}`)?.remove();
        }
      }).catch(error => failed(holder, error));
      track(work);
    }
  }
  function loadOlderMessages() {
    if (presentationOnly) return;
    if (uiFreeze || uiBusinessFenced || navigation) return;
    if (visibleHistoryStart > 0) {
      visibleHistoryStart = Math.max(0, visibleHistoryStart - 40);
      historyPrepend = true;
      renderMessages();
      return;
    }
    const beforeId = state?.chat.messages[0]?.id;
    if (!beforeId || historyPending || historyStart <= 0 || screen !== "chat" || document.visibilityState !== "visible") return;
    historyPending = beforeId;
    post("historyPage", { chatId: state.chat.id, id: beforeId }); renderMessages();
  }
  function portalCommandLine(command) {
    const quote = value => /^[\w@%+=:,./\\-]+$/.test(value) ? value : JSON.stringify(String(value));
    return [command.program, ...(Array.isArray(command.arguments) ? command.arguments : [])].map(quote).join(" ");
  }
  function portalCommandStatus(command) {
    const exit = command.exitCode === undefined ? "" : ` · exit ${command.exitCode === null ? "?" : command.exitCode}`;
    return ({ "awaiting-approval": t("Awaiting approval"), running: t("Running"), completed: t("Completed"), failed: t("Failed"),
      denied: t("Declined"), cancelled: t("Cancelled"), unknown: t("Outcome unknown") }[command.state] || command.state) + exit;
  }
  function portalCommandCard(command) {
    const article = document.createElement("article");
    article.className = `message portal-command portal-command-${command.state}`;
    article.dataset.portalCommand = command.requestId;
    const stateLabel = ({ "awaiting-approval": t("Awaiting approval"), running: t("Running"), completed: t("Completed"),
      failed: t("Failed"), denied: t("Declined"), cancelled: t("Cancelled"), unknown: t("Outcome unknown") }[command.state] || t("Outcome unknown"));
    const header = document.createElement("div"); header.className = "message-header";
    const role = document.createElement("strong");
    const roleLabel = command.role === "controller" ? `${t("Portal command")} → ${command.peerName}` : `${t("Portal command")} ← ${command.peerName}`;
    role.textContent = roleLabel;
    article.setAttribute("aria-label", `${roleLabel} · ${stateLabel}`);
    const status = document.createElement("span"); status.className = "model-name portal-command-status"; status.textContent = portalCommandStatus(command);
    status.setAttribute("aria-label", `${t("Status")}: ${stateLabel}${command.exitCode !== undefined ? ` · exit ${command.exitCode === null ? "?" : command.exitCode}` : ""}`);
    status.title = `${command.requestId}\n${command.startedAt}`;
    header.append(role, status);
    const line = document.createElement("pre"); line.className = "portal-command-line"; line.setAttribute("aria-label", t("Command"));
    const prompt = document.createElement("span"); prompt.className = "portal-command-prompt"; prompt.setAttribute("aria-hidden", "true"); prompt.textContent = "$";
    const code = document.createElement("code"); code.textContent = portalCommandLine(command);
    line.append(prompt, code);
    article.append(header, line);
    const meta = document.createElement("div"); meta.className = "portal-command-meta";
    if (command.cwd) {
      const cwd = document.createElement("span"); cwd.className = "portal-command-cwd";
      cwd.textContent = `cwd ${command.cwd}`; cwd.setAttribute("aria-label", `${t("Working directory")}: ${command.cwd}`); meta.append(cwd);
    }
    const timeout = document.createElement("span"); timeout.textContent = `${t("Timeout")} ${command.timeoutSeconds}s`; meta.append(timeout);
    const execution = document.createElement("span"); execution.textContent = t("No model was invoked"); meta.append(execution);
    article.append(meta);
    const sections = [["stdout", command.stdout], ["stderr", command.stderr], ["detail", command.detail]].filter(([, text]) => text);
    if (sections.length) {
      const output = document.createElement("section"); output.className = "portal-command-output";
      const title = document.createElement("div"); title.className = "portal-command-output-title";
      title.textContent = `${t("Output")}${command.truncated ? ` · ${t("tail only")}` : ""}`;
      const terminal = document.createElement("div"); terminal.className = "portal-command-terminal";
      terminal.tabIndex = 0; terminal.setAttribute("role", "region"); terminal.setAttribute("aria-label", t("Output"));
      for (const [label, text] of sections) {
        const heading = document.createElement("small"); heading.className = `portal-command-stream-label portal-command-stream-${label}`;
        heading.textContent = label; heading.id = `portal-command-${command.requestId}-${label}`;
        const body = document.createElement("pre"); body.className = `portal-command-stream portal-command-stream-${label}`;
        body.setAttribute("aria-labelledby", heading.id); body.textContent = text;
        terminal.append(heading, body);
      }
      output.append(title, terminal); article.append(output);
    }
    return article;
  }
  function portalTransferCard(transfer) {
    const article = document.createElement("article");
    article.className = `message portal-transfer portal-command-${transfer.state}`;
    article.dataset.portalTransfer = transfer.transferId;
    const incoming = transfer.direction === "incoming";
    const header = document.createElement("div"); header.className = "message-header";
    const role = document.createElement("strong");
    role.textContent = `${t("Portal files")} ${incoming ? "←" : "→"} ${transfer.peerName}`;
    const status = document.createElement("span"); status.className = "model-name";
    status.textContent = ({
      "awaiting-approval": incoming ? t("Choose a destination folder, then approve this batch") : t("Awaiting local batch approval"),
      offered: t("Waiting for receiver to choose a folder and approve"),
      transferring: t("Transferring"), completed: t("Completed · receipt verified"),
      cancelled: t("Cancelled"), failed: t("Failed"),
    })[transfer.state] || transfer.state;
    header.append(role, status); article.append(header);
    const names = document.createElement("pre"); names.className = "portal-command-line";
    names.textContent = transfer.files.map(file => `${file.name} · ${file.size.toLocaleString()} bytes`).join("\n");
    article.append(names);
    const progress = document.createElement("progress");
    progress.max = Math.max(1, transfer.totalBytes);
    progress.value = transfer.totalBytes === 0 && transfer.state === "completed" ? 1 : transfer.bytes;
    progress.setAttribute("aria-label", t("File transfer progress"));
    const amount = document.createElement("div"); amount.className = "message-tokens";
    amount.textContent = `${transfer.bytes.toLocaleString()} / ${transfer.totalBytes.toLocaleString()} bytes · ${t("No automatic installation or execution")}`;
    article.append(progress, amount);
    if (transfer.reason || transfer.savedPaths?.length) {
      const detail = document.createElement("pre"); detail.className = "portal-command-line";
      detail.textContent = [transfer.reason, ...(transfer.savedPaths || [])].filter(Boolean).join("\n");
      article.append(detail);
    }
    return article;
  }
  function renderMessages() {
    if (navigation || !state || screen !== "chat" || document.visibilityState !== "visible") {
      activeApplication?.block("messages-not-rendered"); return;
    }
    const target = element("messages");
    if (activeApplication) {
      activeApplication.roots.add(target);
      activeApplication.resourcesStarted = false;
      layoutOwners.set(target, activeApplication);
    }
    renderAppliedEdits();
    const previousScrollTop = target.scrollTop;
    const previousScrollHeight = target.scrollHeight;
    if (jumpToLatest || renderedChatId !== state.chat.id) { followPaused = false; upwardScrollPending = false; }
    // Layout growth can move the bottom before rendering; only reader intent pauses following.
    const follow = !followPaused;
    renderedChatId = state.chat.id;
    jumpToLatest = false;
    if (messageNodesChatId !== state.chat.id) { messageNodes.clear(); messageNodesChatId = state.chat.id; }
    const children = [];
    const visibleMessages = state.chat.messages.slice(visibleHistoryStart);
    if (historyStart + visibleHistoryStart > 0) {
      const older = document.createElement("button");
      older.type = "button"; older.className = "history-load";
      older.textContent = historyPending ? t("Loading older messages...") : `${t("Load older messages")} (${historyStart + visibleHistoryStart})`;
      older.disabled = !!historyPending;
      older.onclick = loadOlderMessages;
      children.push(older);
    }
    const retained = new Set();
    const firstLoaded = visibleMessages[0]?.recordedAt;
    const commands = [
      ...(state.chat.portalCommands || []).map(command => ({ record: command, key: `portal-command:${command.requestId}`, render: portalCommandCard })),
      ...(state.chat.portalTransfers || []).map(transfer => ({ record: transfer, key: `portal-transfer:${transfer.transferId}`, render: portalTransferCard })),
    ].filter(item => historyStart + visibleHistoryStart <= 0 || !firstLoaded || item.record.startedAt >= firstLoaded)
      .sort((a, b) => a.record.startedAt.localeCompare(b.record.startedAt));
    const flushCommands = before => {
      while (commands.length && (before === undefined || commands[0].record.startedAt < before)) {
        const { record: command, key, render } = commands.shift();
        const fingerprint = JSON.stringify([command, document.documentElement.lang]);
        retained.add(key);
        const cached = messageNodes.get(key);
        const article = cached?.fingerprint === fingerprint ? cached.article : render(command);
        messageNodes.set(key, { fingerprint, article });
        children.push(article);
      }
    };
    const latestUser = [...state.chat.messages].reverse().find(message => message.role === "user");
    const pendingUserId = state.busy && state.chat.messages.at(-1)?.status === "streaming" ? latestUser?.id : undefined;
    for (const message of visibleMessages) {
      if (message.recordedAt) flushCommands(message.recordedAt);
      const sleeping = message.id === state.chat.messages.at(-1)?.id && state.chat.workerState?.sleeping;
      const sourceChat = message.fromChatId && state.library?.chats.find(chat => chat.id === message.fromChatId);
      const fingerprint = JSON.stringify([message, sourceChat?.title, state.taskPlan, state.busy, state.chat.paused, pendingUserId, sleeping, chatRole(), document.documentElement.lang, processStatusVersion]);
      retained.add(message.id);
      const cached = messageNodes.get(message.id);
      if (cached?.fingerprint === fingerprint) { children.push(cached.article); continue; }
      const article = document.createElement("article"); article.className = `message ${message.role}`;
      article.dataset.messageId = message.id;
      const header = document.createElement("div"); header.className = "message-header";
      const role = document.createElement("strong");
      const agentInput = message.inputOrigin === "agent" || !!message.fromChatId || !!message.fromSessionId || !!message.portalSource || !!message.portalReview;
      role.textContent = message.portalReview ? "PKM · Portal status event" : message.portalSource
        ? `Controller · ${message.portalSource.hostname} · ${message.portalSource.endpoint} · ${message.portalSource.chatName}`
        : message.role === "user" ? agentInput ? `${t("Agent")}${sourceChat ? ` · ${sourceChat.title}` : ""}`
          : message.inputOrigin === "local-user" || message.submissionId ? t("You") : t("Sender unknown") : "PKM";
      if (message.role === "user" && agentInput) article.classList.add("agent-message");
      if (message.portalSource) article.classList.add("portal-message");
      const model = document.createElement("span"); model.className = "model-name"; model.textContent = message.model || (message.contextLabels || []).join(", "); model.title = model.textContent;
      header.append(role, model);
      if (message.recordedAt && Number.isFinite(Date.parse(message.recordedAt))) {
        const stamp = document.createElement("time"); stamp.className = "message-time";
        stamp.dateTime = message.recordedAt; stamp.textContent = workerTime(Date.parse(message.recordedAt));
        stamp.title = new Intl.DateTimeFormat(document.documentElement.lang || "en",
          { dateStyle: "full", timeStyle: "long" }).format(new Date(message.recordedAt));
        header.append(stamp);
      }
      header.append(iconButton("copy", "Copy message", () => post("copy", { id: message.id })));
      if (message.deferredDiagnostics || message.retrievalActivity || message.retrieval || message.budgetReceipts?.length) {
        header.append(iconButton("references", "Memory", () => {
          memoryActivityId = message.id;
          const knowledgeAttempt = message.retrievalActivity?.proactive
            ? message.retrievalActivity.attempts?.findLastIndex(attempt => attempt.kind === "knowledge") : -1;
          memoryStepId = knowledgeAttempt >= 0 ? `attempt-${knowledgeAttempt}` : "latest";
          togglePopover("memory", true);
        }));
      }
      if (message.role === "assistant" && message.id === state.chat.messages[state.chat.messages.length - 1]?.id && ["failed", "cancelled", "interrupted"].includes(message.status)) {
        const retry = iconButton("refresh", "Retry response in place (new request; earlier tools may have run)", () => post("retry", { id: message.id }));
        retry.disabled = state.busy || state.chat.paused; header.append(retry);
      }
      const content = document.createElement("div"); content.className = "content";
      if (message.role === "user") content.textContent = message.content;
      else renderRichContent(content, message.content);
      article.append(header, content);
      if (message.role === "assistant" && message.retrievalActivity?.proactive) {
        const badge = document.createElement("div"); badge.className = "message-status proactive-retrieval";
        badge.setAttribute("role", "status");
        badge.textContent = `${t("Proactive Retrieval")} · ${proactiveRetrievalLabel(message.retrievalActivity.proactive)}`;
        badge.title = t("Retrieved references are not proof of skill application.");
        article.append(badge);
      }
      if (message.role === "assistant" && message.profileContext) {
        const snapshot = message.profileContext;
        const card = messageDisclosure(message.id, "profiles",
          `Attempt Profiles · User ${snapshot.user ? `r${snapshot.user.revision}` : "not configured"} · Agent ${snapshot.agent ? `${snapshot.agent.name} r${snapshot.agent.revision}` : "not assigned"}`,
          "profile-snapshot");
        const body = document.createElement("pre");
        body.textContent = JSON.stringify({
          ...snapshot,
          evidence: (message.budgetReceipts || []).map(round => ({
            round: round.round, status: round.status, accounting: round.countingMethod,
            messageInPlan: !!round.contextPlan?.manifest.some(item => item.hash === snapshot.messageHash),
            transportPrepared: !!round.transport,
          })),
          retention: "Historical snapshot retained after Profile edits/deletion; current revision may differ.",
        }, null, 2);
        card.append(body); article.append(card);
      }
      if (message.fromChatId) {
        const source = document.createElement("div"); source.className = "worker-provenance";
        const manager = iconButton("history", "Source manager", () => { saveDraft(); post("select", { id: message.fromChatId }); });
        manager.append(document.createTextNode(`${t("Source manager")}: ${message.fromChatId}`));
        source.append(manager);
        if (message.delegationId) source.append(document.createTextNode(` · ${t("Activity receipt")}: ${message.delegationId}`));
        const dispatchedAt = state.chat.messages[state.chat.messages.indexOf(message) + 1]?.progress?.startedAt;
        if (dispatchedAt !== undefined) source.append(document.createTextNode(` · ${t("Dispatched")}: ${workerTime(dispatchedAt)}`));
        article.append(source);
      }
      if (sleeping) {
        const sleep = document.createElement("div"); sleep.className = "message-status manager-sleep";
        sleep.textContent = t("Manager sleeping · wakes on worker events · no model polling");
        article.append(sleep);
      }
      for (const record of message.delegations || []) {
        const result = messageDisclosure(message.id, `delegation:${record.id}`, "", "delegation-result");
        const heading = result.firstElementChild; heading.className = "delegation-heading";
        const indicator = document.createElement("span"); indicator.className = "worker-state-dot";
        indicator.dataset.status = record.status; indicator.setAttribute("aria-hidden", "true"); heading.append(indicator);
        const link = document.createElement("a"); link.href = record.archived ? "#" : record.chatUrl; link.textContent = record.title || t(record.archived ? "Archived result" : "Delegated Chat");
        link.title = link.textContent;
        link.addEventListener("click", event => { event.preventDefault(); record.archived ? post("workerArchive", { id: record.id }) : post("openLink", { value: record.chatUrl }); });
        const phase = document.createElement("span"); phase.className = "worker-phase";
        phase.textContent = t(record.error ? "Failed" : record.status === "complete" ? "Completed" : record.status === "cancelled" ? "Stopped" : "Running");
        heading.append(link, phase);
        if (record.title || record.dispatchedAt !== undefined) {
          const dispatch = document.createElement("div"); dispatch.className = "worker-dispatch-stamp";
          dispatch.textContent = [record.title, record.dispatchedAt !== undefined ? `${t("Dispatched")}: ${workerTime(record.dispatchedAt)}` : ""].filter(Boolean).join(" · ");
          result.append(dispatch);
        }
        if (record.answer) { const answer = document.createElement("div"); answer.className = "content delegation-answer"; renderRichContent(answer, record.answer); result.append(answer); }
        if (record.error) { const failure = document.createElement("div"); failure.className = "message-error"; failure.textContent = record.error; result.append(failure); }
        article.append(result);
      }
      if (message.images?.length) article.append(imagePreviews(message.images, (index) => post("saveImage", { id: message.id, value: index }), "save", "Save image"));
      const run = message.progress || (message.role === "assistant" && message.id === state.chat.messages[state.chat.messages.length - 1]?.id ? state.chat.progress : undefined);
      const debug = document.createElement("div"); debug.className = "debug-information";
      if (message.unattributedFileChanges && !run) {
        const warning = document.createElement("div"); warning.className = "message-status"; warning.textContent = "Program/MCP file changes are not attributed."; debug.append(warning);
      }
      for (const tool of run ? [] : message.toolCalls || []) {
        const detail = messageDisclosure(message.id, tool.id, "", "activity tool-call");
        const summary = document.createElement("summary");
        const glyph = document.createElement("span"); glyph.className = tool.status === "running" && state.busy ? "codicon codicon-loading codicon-modifier-spin" : `codicon codicon-${tool.status === "complete" ? "check" : "error"}`;
        const name = document.createElement("span"); name.className = "activity-label"; name.textContent = `${globalThis.PkmAgentHarness.describeToolCall(tool, t)} · ${tool.status === "running" && !state.busy ? "interrupted" : tool.status}`;
        summary.append(glyph, name);
        const result = document.createElement("pre"); result.textContent = `${tool.name}\n${tool.arguments}\n\n${tool.result || ""}`;
        const body = document.createElement("div"); body.className = "activity-event-detail"; body.append(result);
        toolActivityPresentation(summary, body, tool);
        detail.firstElementChild.replaceWith(summary); detail.append(body); debug.append(detail);
      }
      if (run) article.insertBefore(activity(run, message.id, debug, message), content);
      else if (message.unattributedFileChanges || message.toolCalls?.length) { const log = messageDisclosure(message.id, "activity", "Activity", "activity"); log.append(debug); article.insertBefore(log, content); }
      if (message.elapsedMs !== undefined || message.estimatedCost !== undefined) {
        const metadata = document.createElement("div"); metadata.className = "message-status";
        metadata.textContent = [message.elapsedMs !== undefined ? elapsed(message.elapsedMs) : "", message.estimatedCost !== undefined ? `Estimated ${message.currency} ${message.estimatedCost.toFixed(6)}` : ""].filter(Boolean).join(" · ");
        metadata.title = "Elapsed request time; cost uses configured rates, not provider billing.";
        article.append(metadata);
      }
      if (message.status !== "complete") {
        const status = document.createElement("div"); status.className = "message-error";
        status.textContent = message.status === "streaming" ? ""
          : message.status === "cancelled" && message.error === "Request cancelled. In-flight tool execution may already have occurred."
            ? t("Response stopped. Earlier tool actions may already have taken effect; stopping does not undo them. Review the tool results before retrying.")
            : t(message.error || message.status);
        if (["streaming", "cancelled"].includes(message.status)) status.className = "message-status";
        article.append(status);
        if (["error", "failed", "cancelled"].includes(message.status)) {
          const guide = document.createElement("button"); guide.type = "button";
          guide.className = "message-recovery-guide"; guide.textContent = t("Review recovery steps before retrying");
          guide.addEventListener("click", () => post("openHelp", { value:"agents" }));
          article.append(guide);
        }
      }
      if (message.outputBudgetWarning && ![
        "Copilot SDK models do not expose output token counting.",
        "Output token counting is unavailable.",
      ].some(notice => message.outputBudgetWarning.startsWith(notice))) {
        const warning = document.createElement("p"); warning.className = "message-status"; warning.textContent = message.outputBudgetWarning; article.append(warning);
      }
      const tokens = document.createElement("div"); tokens.className = "message-tokens";
      tokens.textContent = messageTokenLabel(message);
      tokens.title = message.role === "user" ? "Independent user-message token usage is unavailable unless the provider reports it; request input includes history/context/tools." : "Provider-reported tokens for reported rounds only; other rounds may omit usage. Input includes history/context/tools, not just the latest user message.";
      if (message.role === "assistant") {
        const credits = document.createElement("span"); credits.className = "message-tokens message-credits";
        credits.textContent = globalThis.PkmAgentHarness.creditLabel(message.creditUsage, t, true);
        credits.title = t("Provider-reported Copilot credits for Chat rounds and quota clarification. Memory and workers are accounted separately. Missing reports are not zero.");
        const exactCredits = globalThis.PkmAgentHarness.creditLabel(message.creditUsage, t);
        if (exactCredits) credits.title += ` ${exactCredits}`;
        if (credits.textContent) {
          if (tokens.textContent) tokens.append(" · ");
          tokens.append(credits);
        }
      }
      if (tokens.textContent) article.append(tokens);
      const retainedArticle = cached ? retainMessageActivity(article, cached.article) : article;
      messageNodes.set(message.id, { fingerprint, article:retainedArticle });
      children.push(retainedArticle);
    }
    flushCommands();
    for (const id of messageNodes.keys()) if (!retained.has(id)) messageNodes.delete(id);
    for (const submission of submissions.values()) {
      if (submission.id !== state.chat.id) continue;
      if (!submission.article) {
        const article = document.createElement("article"); article.className = "message user optimistic-message";
        article.dataset.submissionId = submission.submissionId;
        const role = document.createElement("strong"); role.textContent = t("You");
        const content = document.createElement("div"); content.className = "content"; content.textContent = submission.text;
        const status = document.createElement("div"); status.className = "message-status"; status.setAttribute("role", "status");
        article.append(role, content, status); submission.article = article;
      }
      submission.article.lastElementChild.textContent = t(submission.accepted ? "Accepted · awaiting sync" : "Sending");
      children.push(submission.article);
    }
    const latest = state.chat.messages[state.chat.messages.length - 1];
    if (state.chat.progress && (latest?.role !== "assistant" || latest.progress && latest.progress.attemptId !== state.chat.progress.attemptId)) children.push(activity());
    const confirmations = [...(state.approvals || []).filter(item => !confirmedApprovals.has(item.id)), ...(state.decisions || []).map(decision => ({ ...decision, decision: true, scope: "Chat decision" }))];
    for (const approval of confirmations) {
      const fingerprint = JSON.stringify([approval, document.documentElement.lang]);
      const cached = approvalNodes.get(approval.id);
      if (cached?.fingerprint === fingerprint) { paintApprovalSubmission(cached.section, approvalSubmissions.get(approval.id)); children.push(cached.section); continue; }
      const section = document.createElement("section"); section.className = "approval"; section.setAttribute("aria-label", t(approval.decision ? "Chat decision" : "Tool approval"));
      section.dataset.confirmationId = approval.id;
      section.dataset.questioning = String(!!approval.questioning);
      const title = document.createElement("strong"); title.textContent = approval.title;
      const details = document.createElement("details"); details.open = !!approval.decision || !!approval.background;
      const summary = document.createElement("summary"); summary.textContent = t(approval.scope);
      const input = document.createElement("pre"); input.textContent = approval.detail; details.append(summary, input);
      const actions = document.createElement("div"); actions.className = "approval-actions";
      section.append(title, details);
      if (approval.background) {
        const policy = document.createElement("p"); policy.className = "approval-policy";
        policy.textContent = approval.detail.split("\n\n")[0]; section.append(policy);
      }
      let readForm;
      if (approval.form) {
        const form = document.createElement("form"); form.className = "chat-question-form";
        const draft = formDrafts.get(approval.id) || Object.create(null);
        const fields = [];
        const updateVisibility = () => {
          if (!approval.localOnly || !approval.fieldVisibility) return;
          for (const field of fields) {
            const condition = approval.fieldVisibility[field.name];
            const dependency = condition && fields.find(item => item.name === condition.field);
            field.label.hidden = !!dependency && !condition.values.includes(dependency.read());
          }
        };
        for (const [name, field] of Object.entries(approval.form.properties)) {
          const choices = field.enum || field.items?.enum;
          const label = document.createElement(choices ? "fieldset" : "label"); label.className = "chat-question-field";
          const title = document.createElement(choices ? "legend" : "span"); title.textContent = field.title || name;
          const required = approval.form.required?.includes(name);
          if (required) title.textContent += " *";
          let control;
          let readChoices;
          if (choices) {
            control = document.createElement("div"); control.className = "chat-question-choices";
            const multiple = field.type === "array", inputs = [];
            const previous = Object.prototype.hasOwnProperty.call(draft,name) ? draft[name] : field.default;
            choices.forEach((choice, index) => {
              const row = document.createElement("label"); row.className = "chat-question-choice";
              const option = document.createElement("input"); option.type = multiple ? "checkbox" : "radio";
              option.name = `${approval.id}:${name}`; option.value = String(index);
              option.checked = multiple ? Array.isArray(previous) && previous.includes(choice) : previous === choice;
              option.required = !multiple && !!required;
              const text = document.createElement("span"); text.textContent = String(choice);
              row.append(option, text); control.append(row); inputs.push(option);
            });
            readChoices = () => multiple ? inputs.filter(option => option.checked).map(option => choices[Number(option.value)])
              : inputs.some(option => option.checked) ? choices[Number(inputs.find(option => option.checked).value)] : undefined;
            if (!multiple && !required) {
              const clear = document.createElement("button"); clear.type = "button"; clear.textContent = t("Clear answer");
              clear.onclick = () => { inputs.forEach(option => { option.checked = false; }); draft[name] = undefined; formDrafts.set(approval.id,draft); };
              control.append(clear);
            }
          } else {
            control = document.createElement(approval.localOnly && approval.secretFields?.includes(name) ? "input"
              : field.type === "array" || field.type === "string" && field.maxLength >= 2000 ? "textarea" : "input");
            if (control.tagName === "INPUT") control.type = approval.localOnly && approval.secretFields?.includes(name) ? "password" : field.type === "boolean" ? "checkbox" : ["integer", "number"].includes(field.type) ? "number" : "text";
            if (approval.localOnly && approval.secretFields?.includes(name)) control.autocomplete = "off";
            if (field.type === "boolean") control.checked = draft[name] ?? field.default ?? false;
            else { const previous = draft[name] ?? field.default ?? ""; control.value = Array.isArray(previous) ? previous.join("\n") : String(previous); }
            if (field.type === "integer") control.step = "1";
            else if (field.type === "number") control.step = "any";
            if (field.minimum !== undefined) control.min = String(field.minimum);
            if (field.maximum !== undefined) control.max = String(field.maximum);
            if (field.minLength !== undefined) control.minLength = field.minLength;
            control.maxLength = Math.min(field.maxLength ?? 4000, 4000);
          }
          control.name = name; control.required = !!required && field.type !== "boolean";
          const read = () => choices ? readChoices()
            : field.type === "boolean" ? control.checked : control.value === "" ? undefined
            : ["integer", "number"].includes(field.type) ? Number(control.value)
            : field.type === "array" ? control.value.split("\n").filter(Boolean) : control.value;
          control.oninput = control.onchange = () => { draft[name] = read(); formDrafts.set(approval.id, draft); updateVisibility(); };
          label.append(title, control);
          if (field.description) { const description = document.createElement("small"); description.textContent = field.description; label.append(description); }
          form.append(label); fields.push({ name, control, read, label });
        }
        const feedback = document.createElement("p"); feedback.className = "message-error"; feedback.setAttribute("role", "alert"); form.append(feedback);
        updateVisibility();
        readForm = () => {
          if (!form.reportValidity()) return undefined;
          const answer = Object.create(null);
          for (const field of fields) { const value = field.read(); if (value !== undefined) answer[field.name] = value; }
          return answer;
        };
        form.onsubmit = event => { event.preventDefault(); actions.querySelector("button")?.click(); };
        section.append(form);
      }
      const choices = approval.decision ? approval.choices.map(choice => [choice.value, choice.value === "cancel" ? "close" : "check", choice.label])
        : [...(!approval.once ? [["approve-once", "check", "Allow once"]] : []), ["approve", "check", approval.quota ? "Yes" : approval.once ? "Approve" : "Approve & remember"], ["deny", "close", approval.quota ? "No" : "Deny"], ...(approval.portal ? [["portal-permissions", "clock", "Timed Portal permissions"]] : []), ...(!approval.once ? [["allow-all", "shield", "Allow All"]] : [])];
      for (const [value, icon, label] of choices) {
        const button = iconButton(icon, label, () => {
          const answer = value === "submit" && readForm ? readForm() : undefined;
          if (value === "submit" && readForm && answer === undefined) return;
          if (approvalSubmissions.get(approval.id)?.pending) return;
          const submission = { pending: true, requestId: `${state.chat.id}:${++approvalSequence}`, chatId: state.chat.id, attemptId: state.chat.progress?.attemptId };
          approvalSubmissions.set(approval.id, submission);
          paintApprovalSubmission(section, submission);
          post(approval.localOnly ? "portalDecision" : approval.decision ? "decision" : "approval", { id: approval.id, value, chatId: submission.chatId,
            ...(!approval.decision && !approval.localOnly ? { requestId: submission.requestId, params: { attemptId: submission.attemptId } } : {}), ...(answer ? { answer } : {}) });
        });
        const text = document.createElement("span"); text.textContent = t(label); button.disabled = !!approval.questioning; button.append(text); actions.append(button);
      }
      section.append(actions);
      const feedback = document.createElement("p"); feedback.className = "approval-feedback"; feedback.setAttribute("role", "status"); section.append(feedback);
      if (approval.quota) {
        const question = document.createElement("textarea"); question.maxLength = 2000; question.rows = 2; question.placeholder = t("Question about this quota"); question.value = approvalDrafts.get(approval.id) || ""; question.disabled = !!approval.questioning;
        question.oninput = () => approvalDrafts.set(approval.id, question.value);
        const ask = iconButton("question", "Let me ask a question", () => { if (!question.value.trim()) { question.focus(); return; } ask.disabled = true; post("approvalQuestion", { id: approval.id, text: question.value }); });
        ask.append(document.createTextNode(t("Let me ask a question"))); ask.disabled = !!approval.questioning; actions.append(ask);
        const billing = document.createElement("p"); billing.textContent = t("Questions do not approve or change quota. Model clarification may incur charges.");
        section.append(question, billing);
        for (const item of approval.questions || []) {
          const entry = document.createElement("div"); const prompt = document.createElement("strong"); prompt.textContent = item.question;
          const answer = document.createElement("div"); answer.className = "content"; renderRichContent(answer, item.answer);
          entry.append(prompt, answer);
          if (item.error) { const error = document.createElement("p"); error.className = "message-error"; error.textContent = item.error; entry.append(error); }
          section.append(entry);
        }
      }
      paintApprovalSubmission(section, approvalSubmissions.get(approval.id));
      approvalNodes.set(approval.id, { fingerprint, section }); children.push(section);
    }
    for (const id of approvalNodes.keys()) if (!confirmations.some(approval => approval.id === id)) { approvalNodes.delete(id); approvalDrafts.delete(id); formDrafts.delete(id); approvalSubmissions.delete(id); }
    for (const [index, child] of children.entries()) if (target.children[index] !== child) target.insertBefore(child, target.children[index] || null);
    while (target.children.length > children.length) target.lastElementChild.remove();
    if (activeApplication) {
      for (const version of pendingRichRoots) {
        if (richVersions.get(version.root) !== version || !target.contains(version.root)) continue;
        version.scopes.add(activeApplication);
        for (const work of version.work) activeApplication.track(work);
      }
      for (const list of target.querySelectorAll(".activity-orbit > ol"))
        list.dispatchEvent(new Event("orbitrefresh"));
    }
    for (const terminal of target.querySelectorAll(".portal-command-terminal:not([data-initialized])")) {
      terminal.scrollTop = terminal.scrollHeight;
      terminal.dataset.initialized = "true";
    }
    updateClock();
    target.setAttribute("aria-busy", String(state.busy || !!historyPending));
    if (restoreChatViewport) followPaused = restoreChatViewport.followPaused;
    target.scrollTop = restoreChatViewport?.followPaused ? restoreChatViewport.scrollTop
      : historyPrepend ? previousScrollTop + target.scrollHeight - previousScrollHeight : follow ? target.scrollHeight : previousScrollTop;
    restoreChatViewport = undefined;
    observedScrollTop = target.scrollTop;
    messageResizeObserver.disconnect();
    if (activeApplication && !messageApplications.has(activeApplication) && !followApplications.has(activeApplication))
      messageApplications.set(activeApplication, activeApplication.ticket());
    messageResizeObserver.observe(target);
    for (const child of target.children) messageResizeObserver.observe(child);
    updateApprovalNotice();
    historyPrepend = false;
  }
  function imagePreviews(images, action, icon, label) {
    const list = document.createElement("div"); list.className = "chat-images";
    images.forEach((image, index) => {
      if (!["image/png", "image/jpeg"].includes(image.mimeType) || typeof image.dataBase64 !== "string" || image.dataBase64.length > 700000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.dataBase64)) return;
      const item = document.createElement("figure");
      const preview = document.createElement("img"); preview.alt = image.label; preview.src = `data:${image.mimeType};base64,${image.dataBase64}`;
      const caption = document.createElement("figcaption"); caption.textContent = image.label; caption.title = image.label;
      item.append(preview, caption, iconButton(icon, `${label}: ${image.label}`, () => action(index))); list.append(item);
    });
    return list;
  }
  function renderTools(force = false) {
    const groups = state.toolGroups || [];
    const fingerprint = JSON.stringify([groups, state.chat.id, state.remoteBusy]);
    if (!force && renderedToolGroups === fingerprint) return;
    renderedToolGroups = fingerprint;
    const query = element("tool-search").value.toLowerCase().trim();
    const tree = element("tool-tree"); tree.replaceChildren();
    for (const group of groups) {
      const matches = group.tools.filter(tool => `${group.label} ${tool.label} ${tool.description}`.toLowerCase().includes(query));
      if (query && !matches.length) continue;
      const details = document.createElement("details"); details.className = "tool-source"; details.open = !!query || expandedToolGroups.has(group.id);
      const summary = document.createElement("summary"); summary.title = group.description;
      const arrow = document.createElement("span"); arrow.className = `codicon codicon-chevron-${details.open ? "down" : "right"}`;
      const label = document.createElement("label"); const checkbox = document.createElement("input"); checkbox.type = "checkbox";
      checkbox.setAttribute("aria-label", `Enable ${group.label}`); checkbox.disabled = !!state.remoteBusy || !group.tools.length;
      const count = group.tools.filter(tool => tool.enabled).length;
      checkbox.checked = count > 0 && count === group.tools.length; checkbox.indeterminate = count > 0 && count < group.tools.length;
      checkbox.onclick = event => event.stopPropagation(); checkbox.onchange = () => post("toolSelection", { id: group.id, value: checkbox.checked });
      const name = document.createElement("span"); name.textContent = group.label; label.append(checkbox, name); label.onclick = event => event.stopPropagation();
      const counts = document.createElement("span"); counts.className = "tool-source-count"; counts.textContent = `${count}/${group.tools.length}`;
      const only = iconButton("filter", `Enable only ${group.label}`, () => post("toolSelection", { id: group.id, value: true, only: true }));
      only.disabled = !!state.remoteBusy || !group.tools.length; only.addEventListener("click", event => event.stopPropagation());
      summary.append(arrow, label, counts, only); details.append(summary);
      details.ontoggle = () => { arrow.className = `codicon codicon-chevron-${details.open ? "down" : "right"}`; if (!query) { if (details.open) expandedToolGroups.add(group.id); else expandedToolGroups.delete(group.id); } };
      for (const tool of matches) {
        const leaf = document.createElement("label"); leaf.className = "tool-leaf"; leaf.title = tool.description;
        const check = document.createElement("input"); check.type = "checkbox"; check.checked = tool.enabled; check.disabled = !!state.remoteBusy;
        check.setAttribute("aria-label", `Enable ${tool.label}`); check.onchange = () => post("toolSelection", { id: tool.id, value: check.checked });
        const text = document.createElement("span"); text.textContent = tool.label; leaf.append(check, text); details.append(leaf);
      }
      tree.append(details);
    }
  }
  let memoryActivityId;
  let memoryStepId = "latest";
  let memoryFingerprint;
  const memorySegments = new Map();
  const expandedMemorySegments = new Set();
  const requestedMemorySegments = new Set();
  const memoryGroupOpen = new Map();
  function memoryEntry(segment, metadata = "") {
    const details = document.createElement("details"); details.className = "memory-segment";
    details.dataset.memoryId = segment.id;
    const summary = document.createElement("summary");
    summary.textContent = Array.from(segment.preview || memorySegments.get(segment.id)?.content || t("Preview unavailable")).slice(0, 30).join("");
    const info = document.createElement("div"); info.className = "memory-metadata";
    info.textContent = `${metadata}\n${segment.id}`;
    const content = document.createElement("pre");
    content.textContent = memorySegments.get(segment.id)?.content || t("Expand to read this memory");
    details.append(summary, info, content);
    details.open = expandedMemorySegments.has(segment.id);
    details.ontoggle = () => {
      if (!details.isConnected) return;
      if (details.open) {
        expandedMemorySegments.add(segment.id);
        if (!memorySegments.has(segment.id) && !requestedMemorySegments.has(segment.id)) {
          requestedMemorySegments.add(segment.id);
          content.textContent = t("Loading...");
          post("memorySegment", { id: segment.id });
        }
      } else expandedMemorySegments.delete(segment.id);
    };
    return details;
  }
  function renderMemory() {
    if (!state || document.visibilityState !== "visible" || element("memory-panel").hidden) return;
    const policy = state.chat.memoryPolicy || { recallDays:30, includeWorkers:true, grants:[] };
    element("memory-policy-status").textContent = `${policy.recallDays === null ? "All time" : `Last ${policy.recallDays} days`} · Current Chat${policy.includeWorkers ? " + descendant workers" : ""} · ${policy.grants.length} explicit grants`;
    if (!element("retrieval-activity")) {
      const row = document.createElement("div"); row.className = "settings-row retrieval-timeline";
      for (const [id, label] of [["retrieval-activity", "Activity"], ["retrieval-step", "Memory"]]) {
        const select = document.createElement("select"); select.id = id; select.setAttribute("aria-label", t(label)); row.append(select);
        select.onchange = () => { if (id === "retrieval-activity") { memoryActivityId = select.value; memoryStepId = "latest"; } else memoryStepId = select.value; memoryFingerprint = undefined; renderMemory(); };
      }
      element("retrieval-status").before(row);
    }
    const activities = state.chat.messages.filter(message => message.role === "assistant"
      && (message.deferredDiagnostics || message.retrieval || message.retrievalActivity || message.budgetReceipts?.length));
    let activity = activities.find(message => message.id === memoryActivityId) || activities.at(-1);
    const selector = element("retrieval-activity");
    selector.replaceChildren(...activities.map((message, index) => new Option(`${t("Activity")} ${index + 1} · ${(state.chat.messages[state.chat.messages.indexOf(message) - 1]?.content || "").slice(0, 60)}`, message.id)));
    selector.value = activity?.id || ""; selector.disabled = !activities.length;
    let loader = element("load-message-diagnostics");
    if (!loader) {
      loader = document.createElement("button"); loader.id = "load-message-diagnostics"; loader.type = "button";
      element("retrieval-status").before(loader);
    }
    const descriptor = activity?.deferredDiagnostics;
    const loaded = descriptor && loadedDiagnostics?.chatId === state.chat.id && loadedDiagnostics.id === activity.id
      && loadedDiagnostics.hash === descriptor.hash;
    loader.hidden = !descriptor || !!loaded;
    loader.disabled = !!diagnosticLoad;
    loader.textContent = diagnosticLoad ? t("Loading detailed diagnostics...") : t("Load full saved diagnostics");
    loader.onclick = () => {
      if (!descriptor || diagnosticLoad) return;
      diagnosticLoad = { chatId: state.chat.id, id: activity.id, hash: descriptor.hash, requestId: crypto.randomUUID(),
        content: "", start: 0 };
      post("messageDiagnostics", { chatId: diagnosticLoad.chatId, id: diagnosticLoad.id, contentHash: diagnosticLoad.hash,
        requestId: diagnosticLoad.requestId, params: { start: 0 } });
      renderMemory();
    };
    if (loaded) activity = { ...activity, ...loadedDiagnostics.data };
    const timeline = activity?.retrievalActivity;
    const budgets = activity?.budgetReceipts || [];
    const rounds = new Map((timeline?.rounds || []).map(round => [round.index, round]));
    for (const budget of budgets) if (!rounds.has(budget.round)) rounds.set(budget.round, { index:budget.round });
    const proactiveRecall = timeline?.proactive && !activity?.retrieval
      ? timeline.attempts?.findLast(attempt => attempt.kind === "knowledge")?.receipt : undefined;
    const steps = [
      { id: "latest", label: t("Memory"), receipt: activity?.retrieval || proactiveRecall, recalled:!!proactiveRecall },
      ...(timeline?.attempts || []).map((attempt, index) => ({ id: `attempt-${index}`, label: `${t("Memory")} ${index + 1} · ${attempt.kind} · ${attempt.durationMs} ms`, receipt: attempt.receipt })),
      ...[...rounds.values()].sort((a, b) => a.index - b.index).map(round => {
        const budget = budgets.find(item => item.round === round.index);
        return { id:`round-${round.index}`, label:`${t(budget?.status === "sent" || round.receipt?.phase === "sent" ? "Sent" : "Prepared")} ${round.index + 1} · ${budget?.consumed?.estimatedInputTokens ?? round.inputTokens ?? "?"}/${budget?.effective?.inputBudget ?? round.inputBudget ?? "?"}`,
          receipt:round.receipt, budget };
      }),
    ];
    const step = steps.find(item => item.id === memoryStepId) || steps[0];
    element("retrieval-step").replaceChildren(...steps.map(item => new Option(item.label, item.id)));
    element("retrieval-step").value = step.id;
    const receipt = step.receipt;
    const segmentMetadata = new Map((state.memoryTree?.tasks || []).flatMap(task => task.segments).map(segment => [segment.id, segment]));
    const displayReceipt = receipt && { ...receipt, candidates: receipt.candidates.map(candidate => {
      const preview = segmentMetadata.get(candidate.id)?.preview;
      return preview ? { ...candidate, label: preview } : candidate;
    }) };
    const budget = step.budget || (step.id === "latest" && !step.recalled ? budgets.at(-1) : undefined);
    const fingerprint = JSON.stringify([state.chat.id, state.chat.sessionId, state.chat.includeHistory, state.busy, state.localization?.locale, state.chat.taskContextCheckpoints, activity?.id, activity?.retrievalLearning, activity?.progress?.attemptId, timeline?.proactive, step.id, step.recalled, receipt, budget, state.memoryTree, policy, element("retrieval-kind").value, element("retrieval-top").value, element("retrieval-flow").clientWidth]);
    if (fingerprint === memoryFingerprint) return;
    memoryFingerprint = fingerprint;
    const type = element("retrieval-kind"); const previousType = type.value;
    type.replaceChildren(new Option(t("All types"), "all"));
    for (const kind of [...new Set((receipt?.candidates || []).map(candidate => candidate.kind))].sort()) type.add(new Option(kind, kind));
    type.value = [...type.options].some(option => option.value === previousType) ? previousType : "all";
    element("retrieval-status").textContent = receipt ? (receipt.warning || t("{selected} selected overall · {count} candidates · per-method ranking", { selected: receipt.selectedCount, count: receipt.candidates.length }))
      + " · " + t(step.recalled || step.id.startsWith("attempt-") ? "Recall shortlist, not sent context" : step.id.startsWith("round-")
        ? receipt.phase === "sent" ? "Accepted transport; not proof of model completion" : "Prepared context; not confirmed sent" : "Latest budget selection")
      + (timeline?.droppedRounds ? " · " + t("{count} earlier sends omitted", { count: timeline.droppedRounds }) : "") : t("No retrieval receipt");
    const evidence = element("retrieval-evidence"); evidence.replaceChildren();
    if (state.chat.sessionId && state.chat.includeHistory) {
      const checkpoint = [...state.chat.taskContextCheckpoints || []].reverse().find(item => item.taskId === state.chat.sessionId);
      const review = document.createElement("button");
      review.type = "button"; review.textContent = t("Review Task checkpoint"); review.disabled = state.busy;
      review.onclick = () => post("taskCheckpoint", { chatId: state.chat.id });
      evidence.append(review);
      if (checkpoint && !checkpoint.revokedAt) {
        const details = document.createElement("details"), summary = document.createElement("summary"), text = document.createElement("pre");
        summary.textContent = t("Approved Task checkpoint") + ` · ${checkpoint.sourceInputIds.length}`;
        text.textContent = checkpoint.summary;
        const revoke = document.createElement("button");
        revoke.type = "button"; revoke.textContent = t("Revoke checkpoint"); revoke.disabled = state.busy;
        revoke.onclick = () => post("revokeTaskCheckpoint", { chatId: state.chat.id });
        details.append(summary, text, revoke); evidence.append(details);
      }
    }
    const line = (label, value) => {
      const row = document.createElement("p"), title = document.createElement("strong");
      title.textContent = t(label) + ": "; row.append(title, document.createTextNode(t(String(value ?? "Not recorded")))); evidence.append(row);
    };
    if (timeline?.proactive) {
      const summary = document.createElement("p"); summary.setAttribute("role", "status");
      const title = document.createElement("strong"); title.textContent = t("Proactive Retrieval") + ": ";
      summary.append(title, document.createTextNode(proactiveRetrievalLabel(timeline.proactive))); evidence.append(summary);
      if (timeline.proactive.reason) {
        const reason = document.createElement("p"); reason.textContent = timeline.proactive.reason; evidence.append(reason);
      }
      const caution = document.createElement("p"); caution.textContent = t("Retrieved references are not proof of skill application.");
      evidence.append(caution);
    }
    line("Chat / attempt", `${state.chat.id} / ${activity?.progress?.attemptId || t("Not recorded")}`);
    line("Query", receipt?.query);
    if (activity?.retrievalLearning) {
      const learning = activity.retrievalLearning;
      line("Online learning", `${learning.status} · ${learning.provenance} · ${learning.judgedSources} sources`);
      if (learning.selectionApplied) line("Reference selection", `Pre-answer model filter applied · ${learning.unknownSources || 0} unknown sources remain eligible for context`);
      if (learning.relevantSourceIds) line(learning.selectionApplied ? "Relevant sources" : "Learning update", learning.relevantSourceIds.join("\n") || "No relevant sources");
      if (learning.error) line("Learning error", learning.error);
      if (learning.acknowledgment) line("Learning update", JSON.stringify(learning.acknowledgment));
    }
    line("Recorded scope", receipt ? `${receipt.chatId}${receipt.sessionId ? " / " + receipt.sessionId : ""}` : undefined);
    line("Retrieval methods", receipt ? [...new Set(receipt.candidates.map(candidate => candidate.method))].join(", ") || t("Not recorded") : undefined);
    if (receipt?.invocation) {
      const invocation = receipt.invocation;
      line("Requested / served retrieval", `${invocation.requestedRoute} / ${invocation.servedRoute} · semantic ${invocation.semanticStatus}`);
      line("Model invoked", invocation.modelInvoked ? "Yes" : "No");
      if (invocation.onlineLearning) {
        const learning = invocation.onlineLearning;
        line("Online learning", `${learning.enabled ? "enabled" : "disabled"} · ${learning.applied ? "applied" : "baseline"} · ranker ${learning.ranker_revision} · calibrator ${learning.calibrator_revision} · embedding unchanged`);
      }
      line("Retrieval invocation", `${invocation.requestId} · generation ${invocation.readyGeneration} · ${invocation.retrievalId || t("Not recorded")}`);
      if (invocation.reason) line("Retrieval reason", invocation.reason);
      if (invocation.adaptive) line("Adaptive result count", `${invocation.adaptive.reason} · ${invocation.adaptive.returned_count}/${invocation.adaptive.original_count}`);
      if (invocation.retrievalId && invocation.modelInvoked && invocation.semanticStatus === "ready"
        && invocation.onlineLearning?.enabled === true) {
        const review = document.createElement("button");
        review.type = "button"; review.textContent = t("Review relevance");
        review.disabled = state.busy;
        review.onclick = () => post("reviewRetrieval", { chatId: state.chat.id, id: activity.id });
        evidence.append(review);
      }
    }
    if (budget) {
      line("Model / round", `${budget.modelId} / ${budget.round + 1}`);
      line("Dispatch evidence", budget.status === "sent" ? "Accepted transport; not proof of model completion"
        : budget.transport ? "Transport prepared; not confirmed sent" : "Plan prepared; not confirmed sent");
      line("Input estimate / budget", `${budget.consumed?.estimatedInputTokens ?? "?"} / ${budget.effective?.inputBudget ?? "?"} (${budget.countingMethod})`);
      line("Reserved output", budget.effective?.outputTokens);
      line("Actual transport", budget.transport ? `${budget.transport.provider} / ${budget.transport.inputTokens} (${budget.transport.countingMethod})` : undefined);
      const plan = budget.contextPlan, transport = budget.transport;
      if (transport?.payloadBytes) line("Local serialized input bytes",
        `${transport.payloadBytes.total} (messages ${transport.payloadBytes.messages}, tool schemas ${transport.payloadBytes.tools}); not provider tokens or cache usage`);
      if (transport?.prefix) line("Unchanged message prefix bytes",
        `${transport.prefix.bytes} / ${transport.prefix.messages} messages; tool schemas ${transport.prefix.toolsUnchanged ? "unchanged" : "changed"}; not a provider cache-hit measurement`);
      if (transport?.automaticKnowledge) line("Automatic PKM reference input / cap",
        `${transport.automaticKnowledge.inputTokens} / ${transport.automaticKnowledge.inputBudget} (${transport.automaticKnowledge.countingMethod})`);
      else if (plan?.automaticKnowledge) line("Automatic PKM reference estimate / cap",
        `${plan.automaticKnowledge.estimatedAfter} / ${plan.automaticKnowledge.inputBudget} (${plan.automaticKnowledge.countingMethod})`);
      line("Plan stop reason", plan?.stopReason);
      line("Selected reference IDs", budget.selectedReferenceIds?.join(", ") || t("None"));
      line("Omitted reference IDs", plan?.omittedIds?.join(", ") || (plan ? t("None") : undefined));
      line("Unresolved reference IDs", plan?.unresolved?.join(", ") || (plan ? t("None") : undefined));
      const hashes = plan?.manifest?.map(item => item.hash);
      line("HTTP message hash comparison", transport?.provider === "http" && hashes
        ? JSON.stringify(hashes) === JSON.stringify(transport.messageHashes) ? "Match" : "Mismatch"
        : transport?.provider === "vscode" ? "Native message conversion; raw plan hashes are not comparable" : undefined);
      const recorded = document.createElement("details"), summary = document.createElement("summary"), data = document.createElement("pre");
      summary.textContent = t("Recorded plan and transport");
      data.textContent = JSON.stringify({ contextPlan:plan, transport, ledger:budget.ledger }, null, 2);
      recorded.append(summary, data); evidence.append(recorded);
    }
    globalThis.PkmRetrievalFlow(element("retrieval-flow"), displayReceipt, Number(element("retrieval-top").value), type.value, candidate => {
      element("memory-preview").textContent = JSON.stringify(candidate, null, 2); element("memory-preview").hidden = false;
      const entry = [...element("retrieval-candidates").querySelectorAll(".memory-segment")].find(entry => entry.dataset.memoryId === candidate.id);
      if (entry) { entry.open = true; entry.scrollIntoView({ block: "nearest" }); }
    });
    const candidates = element("retrieval-candidates"); candidates.replaceChildren();
    const groups = new Map();
    for (const candidate of (receipt?.candidates || []).filter(candidate => type.value === "all" || candidate.kind === type.value).slice(0, Number(element("retrieval-top").value))) {
      const segment = segmentMetadata.get(candidate.id);
      const kind = candidate.kind === "memory" ? segment?.sourceKind === "tool" || candidate.id.includes(":tool:") ? "Tool receipts" : "Chat history" : candidate.kind;
      if (!groups.has(kind)) {
        const group = document.createElement("details"); group.className = "memory-source-group"; group.open = memoryGroupOpen.get(kind) ?? true;
        group.ontoggle = () => { if (group.isConnected) memoryGroupOpen.set(kind, group.open); };
        const heading = document.createElement("summary"); heading.textContent = t(kind);
        group.append(heading); candidates.append(group); groups.set(kind, group);
      }
      const metadata = `${t(candidate.selected ? "Selected" : "Not selected")} · ${candidate.evidenceState || t("Not recorded")} · ${candidate.method}\n${candidate.reason}\n${candidate.sourceUri}`
        + `\n${t("Source revision")}: ${candidate.sourceRevision || t("Not recorded")}`
        + (candidate.range ? `\n[${candidate.range.start}, ${candidate.range.end}) ${candidate.range.unit} · ${candidate.offsetEncoding || t("Not recorded")}` : "")
        + (candidate.contentHash ? `\nSHA256: ${candidate.contentHash}` : "")
        + (candidate.serving ? `\n${JSON.stringify(candidate.serving)}` : "");
      if (candidate.kind === "memory") groups.get(kind).append(memoryEntry(segment || { id: candidate.id }, metadata));
      else {
        const entry = document.createElement("details"); entry.className = "memory-segment";
        const title = document.createElement("summary"); title.textContent = Array.from(candidate.label).slice(0, 30).join("");
        const detail = document.createElement("pre"); detail.className = "memory-metadata";
        detail.textContent = `${metadata}\n${candidate.id}\n${t("This receipt contains source metadata, not the full resource.")}`;
        entry.append(title, detail);
        if (/^(?:https?|pkm):\/\//i.test(candidate.sourceUri || "")) {
          const link = document.createElement("a"); link.href = candidate.sourceUri; link.textContent = candidate.sourceUri;
          link.addEventListener("click", event => { event.preventDefault(); post("openLink", { value:candidate.sourceUri }); });
          entry.append(link);
        }
        groups.get(kind).append(entry);
      }
    }
    const tree = element("memory-tree"); tree.replaceChildren();
    if (!state.memoryTree) return;
    const root = document.createElement("details"); root.open = true;
    const summary = document.createElement("summary"); summary.textContent = state.memoryTree.title; root.append(summary);
    for (const task of state.memoryTree.tasks) {
      const branch = document.createElement("details"); branch.open = task.id === state.chat.sessionId;
      const title = document.createElement("summary"); title.textContent = `${task.title} · ${task.segments.length} segments`; branch.append(title);
      for (const [index, segment] of task.segments.entries()) {
        branch.append(memoryEntry(segment, `${segment.role === "user" ? "User" : "Assistant"} · ${index + 1} · ${segment.characters} chars`));
      }
      root.append(branch);
    }
    tree.append(root);
  }
  const PORTAL_ENDPOINT_SCOPES = {
    "forwarded-localhost": "forwarded localhost: reachable only on the computer running the VS Code UI",
    lan: "local network address",
    remote: "remote address",
  };
  function portalEndpointText(endpoint, scope) {
    return endpoint ? `${endpoint}${PORTAL_ENDPOINT_SCOPES[scope] ? ` (${PORTAL_ENDPOINT_SCOPES[scope]})` : ""}` : "";
  }
  function portalPendingMinutes(pending) {
    return Math.max(0, Math.ceil((pending.expiresAt - Date.now()) / 60000));
  }
  function portalHeadline(portal) {
    const binding = portal?.binding;
    if (!binding && portal?.pending) return `Portal link sent · waiting for the other side to accept (expires in ${portalPendingMinutes(portal.pending)} min)`;
    if (!binding) return "Portal open · waiting for a peer to pair";
    const peer = [binding.peerMachine || binding.peerName, binding.peerChatName].filter(Boolean).join(" · ") || "peer";
    const review = binding.role === "controlled"
      ? { auto: "progress auto-sent to controller", manual: "controller checks status manually" }[portal.reviewMode]
      : { auto: "auto-review on remote progress", manual: "check remote status manually" }[portal.reviewMode];
    return [`${binding.role === "controller" ? "Controlling" : "Controlled by"} ${peer}`, portal.connected ? review : "reconnecting…"].filter(Boolean).join(" · ");
  }
  function portalPermissionLabel(permissions) {
    if (!permissions?.active) return "No active reusable authorization";
    return `Permissions: ${permissions.mode} · ${permissions.expiresAt == null ? "Until disconnected"
      : `${Math.max(0, Math.ceil((permissions.expiresAt - Date.now()) / 1000))}s remaining · expires ${new Date(permissions.expiresAt).toLocaleTimeString()}`}`;
  }
  function portalCompactLabel(portal) {
    if (!portal.binding && portal.pending) return `Portal Pairing - expires in ${portalPendingMinutes(portal.pending)} min`;
    const permission = portal.permissions?.active ? portal.permissions.mode : "Ask";
    return `Portal ${portal.connected ? "Connected" : "Reconnecting"} - Permission ${permission}${portal.permissions?.active && portal.permissions.expiresAt == null ? " · Until disconnected" : ""}`;
  }
  let portalFingerprint;
  function renderPortal() {
    const container = element("portal-state");
    let host = container;
    const portal = state?.portal;
    const connected = !!portal?.connected && !!portal.binding;
    const button = element("chat-portal");
    if (button.dataset.connection !== (connected ? "connected" : "disconnected")) button.replaceChildren(globalThis.PkmChatPortalIcon(connected, undefined, false));
    button.dataset.connection = connected ? "connected" : "disconnected";
    button.setAttribute("aria-pressed", String(connected));
    button.title = connected ? `Chat Portal: connected (open) · ${portal.binding.role} · ${portal.binding.peerMachine || portal.binding.peerName || ""} · ${portal.binding.peerChatName || ""}`
      : "Chat Portal: disconnected / awaiting pairing (closed)";
    element("chat-status").classList.toggle("portal-role-active", !!portal?.execution);
    const role = portal?.binding?.role;
    if (portal?.execution) {
      const waiting = portal.execution.state === "awaiting-approval";
      const peer = portal.binding?.peerMachine || portal.binding?.peerName || "peer";
      const label = document.createElement("span");
      label.textContent = `${waiting ? "Remote request awaiting approval" : "Controlled execution"} · ${peer}`;
      label.className = "portal-headline visually-hidden";
      element("chat-status").title = label.textContent;
      element("chat-status").setAttribute("aria-label", label.textContent);
      const scene = globalThis.PkmChatPortalIcon(connected, "controlled", true, clothingRole());
      scene.classList.toggle("chat-role-still", waiting);
      scene.setAttribute("role", "img"); scene.setAttribute("aria-label", label.textContent);
      element("chat-status").replaceChildren(scene, label);
    }
    host.hidden = !portal?.binding && !portal?.pending;
    const fingerprint = JSON.stringify([state?.chat?.id, clothingRole(), portal && { ...portal,
      permissions: portal.permissions && { ...portal.permissions, now: undefined } }]);
    if (fingerprint === portalFingerprint) return;
    portalFingerprint = fingerprint;
    const expanded = new Map([...host.querySelectorAll("details[data-portal-detail]")].map(node => [node.dataset.portalDetail, node.open]));
    host.replaceChildren();
    if (host.hidden) return;
    const compact = document.createElement("button");
    compact.className = "portal-compact";
    compact.dataset.portalCompact = "true";
    compact.textContent = portalCompactLabel(portal);
    compact.setAttribute("aria-describedby", "portal-details");
    compact.onclick = () => post("peerCollaboration", { chatId: state.chat.id });
    host.append(compact);
    host = document.createElement("section");
    host.id = "portal-details";
    host.className = "portal-details";
    host.setAttribute("aria-label", "Portal connection details");
    container.append(host);
    const title = document.createElement("strong");
    title.dataset.portalHeadline = "true";
    title.textContent = portalHeadline(portal);
    const wizard = globalThis.PkmChatPortalIcon(true, role || "controller", true, clothingRole());
    wizard.classList.add("portal-wizard", role === "controlled" ? "portal-controlled" : "portal-controller");
    wizard.setAttribute("aria-label", role === "controlled" ? "Controlled wizard beside the open Portal" : "Controller wizard beside the open Portal");
    wizard.setAttribute("role", "img");
    if (connected) host.append(wizard);
    host.append(title);
    const target = document.createElement("div");
    target.textContent = [portalEndpointText(portal.endpoint, portal.endpointScope),
      portal.peerEndpoint && `peer endpoint ${portalEndpointText(portal.peerEndpoint, portal.peerEndpointScope)}`].filter(Boolean).join(" · ");
    host.append(target);
    if (portal.pending && !portal.binding) {
      const pending = document.createElement("div");
      pending.className = "portal-pending";
      pending.dataset.portalPending = "true";
      const copy = document.createElement("button");
      copy.textContent = "Copy link again";
      copy.disabled = !portal.pending.linkAvailable;
      copy.title = portal.pending.linkAvailable ? "Copy the unredeemed one-time link to the clipboard" : "The link is only kept in memory while this window is open";
      copy.onclick = () => post("portalPendingLink", { chatId: state.chat.id, value: "copy" });
      const revoke = document.createElement("button");
      revoke.textContent = "Void link";
      revoke.title = "Invalidate the unredeemed link and close this pending Portal";
      revoke.onclick = () => post("portalPendingLink", { chatId: state.chat.id, value: "void" });
      const note = document.createElement("span");
      note.textContent = `${portal.pending.role === "controller" ? "This Chat will control the peer" : "The peer will control this Chat"} · link via ${portalEndpointText(portal.pending.endpoint || portal.endpoint, portal.pending.endpointScope || portal.endpointScope)}`;
      pending.append(note, copy, revoke);
      host.append(pending);
    }
    if (portal.externalAuthorization) {
      const external = document.createElement("div");
      external.textContent = `External MCP access: ${portal.externalAuthorization.expiresAt == null ? "until disconnected" : `until ${new Date(portal.externalAuthorization.expiresAt).toLocaleTimeString()}`}`;
      host.append(external);
    }
    const permissions = document.createElement("button");
    permissions.textContent = "Permissions / transfers";
    permissions.onclick = () => post("peerCollaboration", { chatId: state.chat.id });
    host.append(permissions);
    const lease = document.createElement("div");
    lease.dataset.portalClock = "true";
    lease.textContent = portalPermissionLabel(portal.permissions);
    host.append(lease);
    const matrix = document.createElement("details");
    matrix.dataset.portalDetail = "permissions";
    matrix.open = expanded.get("permissions") ?? false;
    const heading = document.createElement("summary"); heading.textContent = "Permission matrix (this Chat / Portal only)"; matrix.append(heading);
    const table = document.createElement("table");
    for (const [dimension, allowed] of Object.entries(portal.permissions?.effective || {})) {
      const row = document.createElement("tr");
      const scopes = [...new Set((portal.permissions?.grants || []).flatMap(grant => grant.scopes?.[dimension] || []))];
      for (const value of [dimension, allowed ? scopes.length ? `Allowed only in: ${scopes.join(", ")}` : "Allowed" : "Ask / not granted"]) {
        const cell = document.createElement("td"); cell.textContent = value; row.append(cell);
      }
      table.append(row);
    }
    const fileRow = document.createElement("tr");
    for (const value of ["file-transfer", "Controlled user must permit EACH batch"]) {
      const cell = document.createElement("td"); cell.textContent = value; fileRow.append(cell);
    }
    table.append(fileRow); matrix.append(table); host.append(matrix);
    const evidence = document.createElement("div");
    evidence.textContent = portal.binding && !portal.binding.peerCapabilities?.includes("observations-v1")
      ? "Remote Host does not advertise live snapshots; receipts alone do not reveal its visible Chat state."
      : "Public task snapshots only; not screen sharing. Hidden reasoning and unrelated history are not exported. Bounded tool output is mirrored only while progress-read and that tool's dimension are granted without folder limits.";
    host.append(evidence);
    for (const receipt of portal.receipts || []) {
      const observed = (portal.observations || []).find(item => item.requestId === receipt.requestId);
      if (observed && (!["completed", "failed", "cancelled", "denied", "unknown"].includes(receipt.state) || observed.state === receipt.state)) continue;
      const row = document.createElement("div");
      row.textContent = `Remote task · ${receipt.state}${receipt.error ? ` · ${receipt.error}` : ""}${observed ? " · Final receipt supersedes the previous task snapshot" : " · No task snapshot received yet"}`;
      host.append(row);
    }
    for (const observation of portal.observations || []) {
      const row = document.createElement("details");
      row.dataset.portalDetail = `observation:${observation.requestId}`;
      row.open = expanded.get(row.dataset.portalDetail) ?? true;
      const summary = document.createElement("summary");
      const stale = !portal.connected || Date.now() - (observation.receivedAt || observation.at) > 15000;
      summary.dataset.observedAt = String(observation.receivedAt || observation.at);
      summary.textContent = `Remote · ${observation.state} · ${observation.stage || ""} · ${new Date(observation.at).toLocaleTimeString()}${stale ? " · last observation (not live evidence)" : ""}`;
      row.append(summary);
      const body = document.createElement("pre");
      body.textContent = observation.visibility === "restricted" ? "Not authorized to share remote progress."
        : [observation.answer, observation.error, ...(observation.approvals || []).map(item => `Waiting for remote authorization: ${item.title}`),
          ...(observation.tools || []).map(item => `${item.name}: ${item.status}${item.output ? `\n  ${item.output.replace(/\n/g, "\n  ")}` : item.outputWithheld ? " · output withheld (not authorized)" : ""}`)].filter(Boolean).join("\n");
      row.append(body); host.append(row);
    }
    for (const transfer of portal.transfers || []) {
      const row = document.createElement("p"); row.textContent = `File transfer · ${transfer.state || "Status not reported"}`; host.append(row);
    }
  }

  let composerHelpTarget, composerHelpTimer;
  const composerHelpTooltip = element("composer-help-tooltip");
  function hideComposerHelp() {
    clearUiTimeout(composerHelpTimer);
    composerHelpTarget = undefined;
    composerHelpTooltip.hidden = true;
  }
  function refreshComposerHelp() {
    if (!composerHelpTarget) return;
    if (composerHelpTarget.hidden) { hideComposerHelp(); return; }
    composerHelpTooltip.textContent = composerHelpTarget.getAttribute("aria-label");
    composerHelpTooltip.hidden = false;
    const anchor = composerHelpTarget.getBoundingClientRect();
    const box = composerHelpTooltip.getBoundingClientRect();
    composerHelpTooltip.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - box.width - 8))}px`;
    composerHelpTooltip.style.top = `${Math.max(8, Math.min(anchor.top - box.height - 6, innerHeight - box.height - 8))}px`;
  }
  const delayComposerHelpHide = () => { composerHelpTimer = uiTimeout(hideComposerHelp, 120); };
  for (const id of ["planning-advice", "composer-budget-warning"]) {
    const target = element(id);
    const show = () => { clearUiTimeout(composerHelpTimer); composerHelpTarget = target; refreshComposerHelp(); };
    target.addEventListener("mouseenter", show);
    target.addEventListener("focus", show);
    target.addEventListener("click", show);
    target.addEventListener("mouseleave", () => { if (document.activeElement !== target) delayComposerHelpHide(); });
    target.addEventListener("blur", delayComposerHelpHide);
  }
  composerHelpTooltip.addEventListener("mouseenter", () => clearUiTimeout(composerHelpTimer));
  composerHelpTooltip.addEventListener("mouseleave", delayComposerHelpHide);
  document.addEventListener("keydown", event => { if (event.key === "Escape") hideComposerHelp(); });
  document.addEventListener("scroll", hideComposerHelp, true);
  window.addEventListener("resize", hideComposerHelp);

  let planFingerprint = "";
  function renderPlan() {
    const mode = state.chat.workflowMode || "chat", plan = state.chat.plans?.at(-1);
    element("workflow-mode").value = mode === "execute" ? "plan" : mode;
    const held = !!state.busy || !!state.remoteBusy || !!state.portal?.execution || !!state.chat.queuedInputs?.length || !!state.chat.workerState || !!state.decisions?.length;
    element("workflow-mode").disabled = held;
    element("planning-advice").hidden = mode !== "chat";
    refreshComposerHelp();
    const fingerprint = JSON.stringify([state.chat.id, plan, mode, held, state.planExecutionReady, state.localization?.locale]);
    if (fingerprint === planFingerprint) return;
    const changedPlan = element("plan-review").dataset.planHash !== plan?.contentHash;
    planFingerprint = fingerprint;
    element("plan-review").hidden = !plan || mode === "chat";
    if (!plan) return;
    if (changedPlan) element("plan-review").open = true;
    element("plan-review").dataset.planHash = plan.contentHash;
    element("plan-label").textContent = t("Plan revision {revision}", { revision: plan.revision });
    element("plan-status").textContent = t(plan.openQuestions.length ? "Resolve open questions before approval" : state.planExecutionReady ? "Approved for this execution context" : "Awaiting local review");
    const body = element("plan-body"); body.replaceChildren();
    const section = (label, content) => {
      const heading = document.createElement("h4"); heading.textContent = t(label);
      const paragraph = document.createElement("p"); paragraph.textContent = content;
      body.append(heading, paragraph);
    };
    section("Objective", plan.objective);
    for (const [label, key] of [["Scope", "scope"], ["Non-goals", "nonGoals"], ["Facts", "facts"], ["Open questions", "openQuestions"], ["Risks", "risks"]]) {
      if (plan[key].length) section(label, plan[key].map(item => `- ${item}`).join("\n"));
    }
    section("Execution environment", `${plan.context.cwd || plan.context.knowledgeRoot}\n${plan.context.permissionMode}`);
    section("Revision reason", plan.changeReason);
    for (const step of plan.steps) {
      section(`${step.id}: ${step.title}`, `${t("Depends on: {dependencies}", { dependencies: step.dependsOn.join(", ") || t("None") })}\n${t("Verification")}: ${step.verification}`);
    }
    element("approve-plan").hidden = !!state.planExecutionReady;
    element("approve-plan").disabled = held || !!plan.openQuestions.length;
    element("execute-plan").hidden = !state.planExecutionReady;
    element("execute-plan").disabled = held;
    element("revise-plan").disabled = held;
  }

  function render() {
    if (navigation || !state || document.visibilityState !== "visible") {
      activeApplication?.block("state-not-rendered"); return;
    }
    if (activeApplication) {
      activeApplication.roots.add(document.body);
      activeApplication.resourcesStarted = false;
      layoutOwners.set(element("retrieval-flow"), activeApplication);
    }
    element("copy-chat-id").disabled = !state.chat?.id;
    element("promote-project").disabled = !state.chat?.id;
    document.body.classList.toggle("chat-backgrounded", document.visibilityState === "hidden");
    renderMessages();
    renderWorkers();
    revealWorkerDispatch();
    renderTools();
    renderMemory();
    element("activity-budget-session").hidden = state.chat.activityBudgetBypass !== "session";
    element("permission-mode").value = state.chat.permissionMode || "protective";
    element("permission-mode").disabled = !!state.remoteBusy || state.settings.nativePermissionReset === true;
    element("permission-mode").parentElement.hidden = state.settings.nativePermissionReset === true;
    element("permission-boundary").textContent = state.settings.nativePermissionReset === true
      ? "Only the exact selected Next process scope can be remembered. Reset closes this Chat after managed work drains."
      : "Allow All skips PKM tool approvals only. VS Code tools may still require a separate native confirmation. Loop, retry and Task decisions remain in this Chat.";
    const grants = state.chat.permissionGrants?.length || 0;
    element("permission-grants").textContent = state.settings.nativePermissionReset === true
      ? "Clear this Chat's remembered process approvals" : t("{count} remembered approvals", { count: grants });
    element("reset-permissions").disabled = state.settings.nativePermissionReset === true ? false : !grants || !!state.remoteBusy;
    library?.render(state.library);
    const chats = element("chats"); chats.replaceChildren();
    const available = new Map(state.chats.map(chat => [chat.id, chat]));
    const groups = state.library ? library.pickerGroups
      : [{ name: t("Ungroup"), entries: state.chats.map(chat => ({ chat, depth: 0, path: chat.title })) }];
    for (const group of groups) {
      const options = document.createElement("optgroup"); options.label = group.name;
      for (const { chat, depth, path } of group.entries) {
        const item = available.get(chat.id);
        if (!item) continue;
        const status = item.id === state.chat.id ? globalThis.PkmChatStatusIndicator(globalThis.PkmChatDisplayStatus(item), chatRole(item), clothingRole(item)) : undefined;
        const option = new Option(`${"\u00a0\u00a0".repeat(depth)}${depth ? "> " : ""}${item.title}`, item.id);
        option.title = `${group.name} / ${path} - ${status?.title || globalThis.PkmChatStatusLabel(globalThis.PkmChatDisplayStatus(item), chatRole(item))}`;
        option.selected = item.id === state.chat.id; options.append(option);
        if (option.selected) {
          chats.title = option.title;
          const host = element("chat-status"), previous = host.firstElementChild;
          const identity = JSON.stringify([item.id, globalThis.PkmChatDisplayStatus(item), chatRole(item), clothingRole(item), status.title]);
          status.dataset.presentationIdentity = identity;
          if (previous?.dataset.presentationIdentity !== identity) host.replaceChildren(status);
        }
      }
      if (options.children.length) chats.append(options);
    }
    chats.value = state.chat.id;
    if (state.chat.projection && !state.portal?.execution) {
      const projection = state.chat.projection;
      const status = element("chat-status");
      status.title = `${projection.objectKind} · ${projection.state} · Next: ${projection.nextOwner} · ${projection.reason} ${projection.resume}`;
      status.setAttribute("aria-label", status.title);
    }
    renderPortal();
    if (!presentationOnly) post("chatVisibility", { chatId: state.chat.id, value: screen === "chat" && document.visibilityState === "visible" });
    const native = state.settings.provider === "vscode";
    const disconnected = state.settings.needsModelConnection || (!native && !state.settings.endpoint);
    const modelLabel = disconnected ? t("Choose model") : state.settings.selectedProfile?.label || state.settings.model;
    element("model-label").textContent = modelLabel;
    element("model").title = `Choose model: ${modelLabel} (${native ? "VS Code" : state.settings.provider}). ${state.busy ? "Applies to the next request; current response keeps its model." : ""}`;
    element("model").setAttribute("aria-label", `Choose model: ${modelLabel}`);
    const creditLimit = state.chat.activityCreditLimit ?? state.settings.activityCreditLimit ?? state.settings.activityCreditLimitDefault;
    element("credit-limit-summary").textContent = state.chat.activityBudgetBypass === "session" ? t("Activity limits are disabled for this Chat session.")
      : creditLimit === 0 || creditLimit === -1 ? t("Unlimited credits") : `${t("Credit limit")} · ${creditLimit ?? "?"} credits`;
    const window = element("window");
    const maximum = state.settings.selectedProfile?.contextWindow || 4096;
    const current = Math.min(state.settings.contextWindow || maximum, maximum);
    const editing = budgetOwner === state.chat.id;
    if (!editing || document.activeElement !== window && document.activeElement !== element("window-slider")) window.value = current;
    window.max = maximum;
    presets = contextPresets(maximum);
    const slider = element("window-slider"); slider.max = presets.length - 1; slider.disabled = presets.length < 2;
    element("window-presets").replaceChildren(...presets.map((value, index) => new Option(contextLengthLabel(value), index)));
    slider.title = `Context presets: ${presets.map(contextLengthLabel).join(" / ")}`;
    syncContextSlider();
    window.title = state.settings.selectedProfile?.status === "unknown" ? "Unverified model: conservative 4K-token local budget. Configure the provider's verified maximum." : "Total input + output token budget; applies to the next request.";
    if (!editing || document.activeElement !== element("output")) element("output").value = state.settings.maxOutputTokens || 1024;
    element("output").max = Math.min(state.settings.selectedProfile?.maxOutputTokens || 1024, Number(window.value) - 1);
    if (document.activeElement !== element("tool-rounds")) element("tool-rounds").value = state.settings.maxToolRounds || 30;
    element("tool-rounds").title = "Tool rounds before asking to continue; applies to the next request";
    element("output").title = native ? "Local per-response token guard using the model tokenizer when available (otherwise conservative UTF-8 bytes); not a provider-enforced billing or reasoning-token limit. Applies to the next request." : "Maximum output tokens sent to the API; applies to the next request.";
    budgetOwner = state.chat.id;
    element("contexts").replaceChildren();
    element("images").replaceChildren(imagePreviews(state.chat.images || [], index => post("removeImage", { value: index }), "close", "Remove image"));
    element("images").hidden = !state.chat.images?.length;
    element("image").disabled = (!native && state.settings.nativeImageTransport !== true) || state.settings.selectedProfile?.imageInput !== true || disconnected;
    element("image").title = element("image").disabled ? "Choose a vision-capable VS Code model to attach images" : "Attach PNG/JPEG image (up to two, 512 KB each)";
    for (const item of state.chat.context) {
      const chip = document.createElement("div"); chip.className = "context-item";
      const label = document.createElement("span"); label.textContent = item.label; label.title = `${item.label} (${item.characters.toLocaleString()} characters)`;
      chip.append(label, iconButton("close", `Remove ${item.label}`, () => post("removeContext", { id: item.id })));
      element("contexts").append(chip);
    }
    element("history").checked = state.chat.includeHistory;
    element("context").title = `Add context${state.chat.context.length ? ` (${state.chat.context.length} attached)` : ""}`;
    element("options").title = state.chat.context.length ? `Model settings (${state.chat.context.length} attached)` : "Model settings";
    element("send").hidden = false; element("stop").hidden = !state.busy && !state.chat.workerState?.sleeping;
    if (state.remoteBusy && state.settings.nativeQueueControls !== true) inputMode = "task";
    element("input-mode").hidden = state.settings.nativeExperiment === true && state.settings.nativeQueueControls !== true || !state.busy || !!state.chat.workflowMode && state.chat.workflowMode !== "chat";
    renderPlan();
    renderManager();
    if (state.chat.workflowMode && state.chat.workflowMode !== "chat" && state.busy) element("send").disabled = true;
    element("steer-mode").disabled = !!state.remoteBusy && state.settings.nativeQueueControls !== true
      || state.settings.nativeQueueControls === true && !state.nativeWorkflow?.activeAttemptId;
    element("steer-mode").setAttribute("aria-checked", String(inputMode === "steer"));
    element("task-mode").setAttribute("aria-checked", String(inputMode === "task"));
    const sendLabel = isRoleCommand() ? "Apply role command" : state.chat.paused ? "Resume Chat" : state.busy ? inputMode === "steer" ? "Steer" : "Queue new task" : "Send";
    element("send").title = t(sendLabel); element("send").setAttribute("aria-label", t(sendLabel));
    element("send").firstElementChild.className = `codicon codicon-${state.chat.paused && !isRoleCommand() ? "debug-start" : "send"}`; 
    element("stop").disabled = !!state.remoteBusy && state.settings.nativeTaskControls !== true;
    const queued = state.chat.queuedInputs || [];
    for (const key of Object.keys(queuedDrafts)) if (key.startsWith(`${state.chat.id}:`) && !queued.some(input => key === `${state.chat.id}:${input.id}`)) {
      delete queuedDrafts[key]; queuedEditorNodes.delete(key); saveDraft();
    }
    const focusedEditor = document.activeElement?.dataset.queuedEditor;
    const editorSelection = focusedEditor ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : undefined;
    element("queued-inputs").hidden = !queued.length; element("queued-inputs").replaceChildren();
    if (queued.length) {
      const heading = document.createElement("div"); heading.className = "queued-input-row";
      const count = document.createElement("strong"); count.textContent = t("{count} queued", { count: queued.length }); heading.append(count);
      const run = iconButton("play", "Run queued inputs", () => post("runQueued")); run.disabled = state.busy || state.chat.paused || queued.some(input => input.editToken); heading.append(run);
      element("queued-inputs").append(heading);
      for (const input of queued) {
        const row = document.createElement("div"); row.className = "queued-input-row";
        const key = `${state.chat.id}:${input.id}`;
        let draft = queuedDrafts[key];
        if (draft?.pending && !input.editToken && (draft.pending === "cancel" || input.text === draft.text)) {
          delete queuedDrafts[key]; queuedEditorNodes.delete(key); draft = undefined; saveDraft();
        }
        if (draft) {
          let editor = queuedEditorNodes.get(key);
          if (!editor) {
            editor = document.createElement("textarea"); editor.dataset.queuedEditor = key;
            editor.setAttribute("aria-label", t("Edit queued message")); editor.maxLength = 16000;
            editor.value = draft.text; editor.style.cssText = "width:100%;min-height:72px;box-sizing:border-box";
            editor.oninput = () => { queuedDrafts[key].text = editor.value; saveDraft(); };
            queuedEditorNodes.set(key, editor);
          }
          row.style.flexWrap = "wrap"; row.append(editor);
          const ready = input.editToken === draft.token;
          const save = iconButton("check", "Save queued message", () => {
            queuedDrafts[key].pending = "save"; saveDraft();
            post("saveQueuedEdit", { chatId:state.chat.id, id:input.id, editToken:draft.token, text:editor.value });
          });
          save.disabled = !ready; row.append(save);
          const cancel = iconButton("close", "Cancel queued edit", () => {
            queuedDrafts[key].pending = "cancel"; saveDraft();
            if (ready) post("cancelQueuedEdit", { chatId:state.chat.id, id:input.id, editToken:draft.token });
            render();
          });
          cancel.disabled = !ready; row.append(cancel);
          element("queued-inputs").append(row);
          if (focusedEditor === key) { editor.focus(); editor.setSelectionRange(...editorSelection); }
          continue;
        }
        const label = document.createElement("span"); label.textContent = `${t(input.mode === "steer" ? "Steer" : "New task")}: ${input.text}`; label.title = input.text; row.append(label);
        const edit = iconButton("edit", "Edit queued message", () => {
          queuedDrafts[key] = { token:crypto.randomUUID(), text:input.text };
          saveDraft(); post("beginQueuedEdit", { chatId:state.chat.id, id:input.id, editToken:queuedDrafts[key].token });
          render(); queuedEditorNodes.get(key)?.focus();
        });
        edit.disabled = !!input.editToken || !!input.portalReview; row.append(edit);
        const remove = iconButton("close", "Remove queued input", () => post("removeQueuedInput", { id: input.id })); remove.disabled = !!state.remoteBusy && state.settings.nativeQueueControls !== true || !!input.editToken; row.append(remove);
        element("queued-inputs").append(row);
      }
    }
    const taskLabel = state.chat.sessionId ? "Complete Task" : "Start Task";
    element("task").title = t(taskLabel); element("task").setAttribute("aria-label", t(taskLabel));
    element("task").disabled = state.busy;
    element("task").firstElementChild.className = `codicon codicon-${state.chat.sessionId ? "check" : "checklist"}`;
    const harnessSummary = element("harness-summary");
    harnessSummary.hidden = !state.chat.sessionId;
    if (!harnessSummary.hidden) {
      const reports = state.chat.messages.filter(message => message.taskId === state.chat.sessionId)
        .flatMap(message => (message.harnessReports || []).filter(report => report.taskId === state.chat.sessionId));
      const task = [...reports].reverse().find(report => report.kind === "task");
      const validation = [...reports].reverse().find(report => report.kind === "validation");
      element("harness-summary-text").textContent = [
        task ? t("Agent-reported goal: {goal}", { goal:task.goal }) : t("No explicit task-state report yet"),
        validation ? t("Recorded validation: {status}", { status:validation.status }) : t("Task validation not recorded"),
        state.chat.progress?.status ? t("Response: {status}", { status:state.chat.progress.status }) : ""
      ].filter(Boolean).join(" · ");
    }
    const permissionModes = { protective: "Protective", ask: "Ask before changes", "read-only": "Read only", "allow-all": "Allow All (PKM)" };
    const permissionMode = Object.hasOwn(permissionModes, state.chat.permissionMode) ? state.chat.permissionMode : "protective";
    const permissionLabel = state.settings.nativePermissionReset === true ? "Selected process approvals" : permissionModes[permissionMode];
    element("permissions").dataset.permissionMode = permissionMode;
    element("permissions").title = `${t("Permissions")}: ${t(permissionLabel)} · next request`;
    element("permissions").setAttribute("aria-label", element("permissions").title);
    const selected = (state.toolGroups || []).flatMap(group => group.tools.filter(tool => tool.enabled));
    const builtinCount = selected.filter(tool => tool.id.startsWith("builtin:") && (tool.name !== "record_harness" || state.chat.sessionId) && (state.chat.permissionMode !== "read-only" || ["read_file", "find_files", "search_text", "list_directory", "ask_user", "pkm_search", "pkm_read", "session_info", "list_chats", "record_harness"].includes(tool.name))).length;
    const mcpCount = state.chat.permissionMode === "read-only" ? 0 : selected.filter(tool => tool.id.startsWith("mcp:")).length;
    const hostCount = state.chat.permissionMode === "read-only" ? 0 : selected.filter(tool => tool.id.startsWith("vscode:")).length;
    element("tools-label").textContent = t("{count} tools", { count: builtinCount + mcpCount + hostCount });
    element("tools").title = `Tools: ${builtinCount} builtin / ${mcpCount} HTTP MCP / ${hostCount} VS Code · next request`;
    element("tools").setAttribute("aria-label", element("tools").title);
    element("send").disabled = !element("prompt").value.trim();
    element("provider").textContent = disconnected ? "Not connected" : native ? "VS Code" : "API";
    element("provider").title = native ? "VS Code Language Model API · access and quota controlled by the model provider" : `${state.settings.provider} · ${state.settings.endpoint || "Not configured"}`;
    const nativeNotice = element("native-chat-experiment");
    document.body.classList.toggle("native-chat-workflows", state.settings.nativeExperiment === true && state.settings.nativeQueueControls === true);
    if (nativeNotice) {
      nativeNotice.hidden = state.settings.nativeExperiment !== true;
      nativeNotice.textContent = nativeNotice.hidden ? "" : "Experimental native history and freshly granted workflows only. Archived queues and legacy grants, executables and Portal remain inert; fresh queue/steer needs explicit host authority. Production switching remains disabled.";
      let workflow = element("native-workflow-controls");
      if (!workflow) { workflow = document.createElement("section"); workflow.id = "native-workflow-controls"; nativeNotice.after(workflow); }
      const recipeDetailsOpen = workflow.querySelector("details[data-native-recipes]")?.open === true;
      const taskSessionsOpen = workflow.querySelector("details[data-native-task-sessions]")?.open === true;
      workflow.replaceChildren();
      workflow.hidden = state.settings.nativeExperiment !== true;
      if (!workflow.hidden) {
        if (state.nativeWorkflow?.taskSessions?.length) {
          const detail = document.createElement("details"), summary = document.createElement("summary");
          detail.dataset.nativeTaskSessions = "true";
          detail.open = taskSessionsOpen;
          summary.textContent = "Task Sessions · read-only history";
          detail.append(summary);
          const chatId = state.chat.id;
          for (const task of state.nativeWorkflow.taskSessions) {
            if (!/^agent_session_[a-f0-9]{32}$/.test(task.id)) continue;
            const button = document.createElement("button");
            button.dataset.nativeTaskSession = task.id;
            button.textContent = `Inspect Task · ${task.title}`;
            button.onclick = () => post("openTaskSession", { chatId, sessionId: task.id });
            detail.append(button);
          }
          workflow.append(detail);
        }
        if (state.nativeRecipes) {
          const recipes = state.nativeRecipes;
          const detail = document.createElement("details"), summary = document.createElement("summary");
          detail.dataset.nativeRecipes = "true";
          detail.open = recipeDetailsOpen;
          summary.textContent = recipes.libraryEnabled
            ? "Recipe library · definitions and trusted runs"
            : "Recipe runs · trusted installed adapters only";
          detail.append(summary);
          const warning = document.createElement("p");
          warning.textContent = recipes.libraryEnabled
            ? "Native library saves persist definitions only; they grant no execution authority. Original runs are historical; UNKNOWN is never replayed."
            : "Original runs are historical evidence only. UNKNOWN is never replayed. Authoring and full original executor/control parity are not enabled.";
          detail.append(warning);
          const refresh = document.createElement("button"); refresh.textContent = "Refresh Recipe state";
          refresh.onclick = () => post("nativeRecipeRefresh"); detail.append(refresh);
          if (recipes.publicLazyEnabled) {
            const authorize = document.createElement("button");
            authorize.dataset.nativeRecipeLazyAuthorize = "true";
            authorize.textContent = "Review exact lazy Recipe request";
            authorize.onclick = () => post("nativeRecipeLazyAuthorize"); detail.append(authorize);
            if (recipes.lazyPublicRequest) {
              const request = document.createElement("pre"); request.dataset.nativeLazyPublicRequest = "true";
              request.textContent = JSON.stringify(recipes.lazyPublicRequest); detail.append(request);
            }
          }
          if (recipes.libraryEnabled && recipes.recipes.length) {
            const create = document.createElement("button"); create.textContent = "New Recipe library definition";
            create.onclick = () => post("nativeRecipeNew", {
              recipeId: (recipes.recipes.find(recipe => recipe.available) || recipes.recipes[0]).recipeId });
            detail.append(create);
          }
          for (const recipe of recipes.recipes ?? []) {
            const button = document.createElement("button");
            button.dataset.nativeRecipeId = recipe.recipeId;
            button.textContent = `${recipe.name} · r${recipe.revision} · ${recipe.available ? "Run with trusted adapter" : "No qualified executor"}`;
            button.disabled = !recipe.available;
            button.onclick = () => post("nativeRecipeCreate", { recipeId: recipe.recipeId, expectedDigest: recipes.digest });
            detail.append(button);
            if (recipes.libraryEnabled) {
              const edit = document.createElement("button"); edit.textContent = `Edit definition · ${recipe.name}`;
              edit.dataset.nativeRecipeEditId = recipe.recipeId;
              edit.onclick = () => post("nativeRecipeEdit", { recipeId: recipe.recipeId });
              detail.append(edit);
              const copy = document.createElement("button"); copy.textContent = `Copy definition · ${recipe.name}`;
              copy.onclick = () => post("nativeRecipeNew", { recipeId: recipe.recipeId });
              detail.append(copy);
              if (recipes.publicApiEnabled && recipe.available) {
                const authorize = document.createElement("button");
                authorize.textContent = `Authorize public run · ${recipe.name}`;
                authorize.dataset.nativeRecipePublicId = recipe.recipeId;
                authorize.onclick = () => post("nativeRecipePublicAuthorize", { recipeId: recipe.recipeId, expectedDigest: recipes.digest });
                detail.append(authorize);
              }
              if (recipes.publicRequest?.args?.recipeId === recipe.recipeId) {
                const request = document.createElement("pre");
                request.dataset.nativePublicRecipeRequest = "true";
                request.textContent = JSON.stringify(recipes.publicRequest);
                detail.append(request);
              }
            }
          }
          for (const run of [...(recipes.originalRuns ?? []), ...(recipes.runs ?? [])]) {
            const row = document.createElement("p"); row.dataset.nativeRecipeRunId = run.runId;
            const uncertain = run.state === "unknown" || run.nodes?.some(node => node.effect === "unknown");
            row.textContent = `${run.name || run.runId}: ${run.state}${uncertain ? " · effect UNKNOWN" : ""} · never replayed`;
            if (run.execution === "historical-only") {
              row.textContent += " · original historical evidence";
              const inspect = document.createElement("button");
              inspect.textContent = "Inspect original Recipe history (no resume)";
              inspect.dataset.nativeRecipeHistory = run.runId;
              inspect.onclick = () => post("nativeRecipeHistoryGet", { runId: run.runId, expectedSha256: run.sha256 });
              row.append(inspect);
            }
            else {
              const output = document.createElement("pre");
              output.textContent = JSON.stringify(run.nodes.map(node => ({ nodeId: node.nodeId, state: node.state,
                effect: node.effect, outputs: node.outputs })), null, 2);
              row.append(output);
              if (["ready", "running"].includes(run.state)) {
                const cancel = document.createElement("button"); cancel.textContent = "Cancel Recipe run";
                cancel.onclick = () => post("nativeRecipeCancel", { runId: run.runId,
                  expectedVersion: run.version, expectedDigest: recipes.digest }); row.append(cancel);
              }
            }
            detail.append(row);
          }
          workflow.append(detail);
        }
        if (state.nativeMemory) {
          const note = document.createElement("p"); note.textContent = state.nativeMemory.adopted
            ? "Original explicit Memory: fresh profile-local scope active. Retrieved text grants no authority."
            : "Original explicit Memory is archived; fresh exact-scope approval required after restart.";
          workflow.append(note);
          if (!state.nativeMemory.adopted) {
            const adopt = document.createElement("button"); adopt.textContent = "Adopt original Memory scope";
            adopt.onclick = () => post("nativeMemoryAdopt"); workflow.append(adopt);
          }
          for (const decision of state.nativeMemory.decisions ?? []) {
            const review = document.createElement("button"); review.textContent = `Review Memory ${decision.request.operation.split(".").at(-1)}`;
            review.onclick = () => post("nativeMemoryDecision", { id: decision.id }); workflow.append(review);
          }
        }
        if (state.nativeWorkflow?.unknown && state.nativeWorkflow.reviewAvailable) {
          const review = document.createElement("button"); review.textContent = "Review unknown outcomes";
          review.onclick = () => post("reviewUnknown"); workflow.append(review);
        }
        if (state.nativeWorkflow?.reviewedUnknown) {
          const note = document.createElement("p"); note.textContent = "User-reviewed intent abandoned. Effect remains UNKNOWN; never replayed."; workflow.append(note);
        }
        if (state.nativeWorkflow?.needsReview && queued.length) {
          const note = document.createElement("p"); note.textContent = "Queue retained for explicit review. Resume does not run it; use Run queued inputs."; workflow.append(note);
        }
        for (const input of state.nativeWorkflow?.archivedQueue ?? []) {
          const detail = document.createElement("details"), summary = document.createElement("summary");
          summary.textContent = `Archived queued ${input.mode}: ${input.text.slice(0, 100)}`;
          const text = document.createElement("pre"); text.textContent = input.text;
          detail.append(summary, text);
          if (!input.imported && state.settings.nativeQueueControls === true) {
            const adopt = document.createElement("button"); adopt.textContent = "Queue as fresh user input";
            adopt.onclick = () => post("adoptOriginalQueued", { id: input.id }); detail.append(adopt);
          }
          workflow.append(detail);
        }
      }
    }
    if (state.settings.nativeExperiment === true) {
      if (state.nativeMemory && !state.nativeMemory.adopted) element("send").disabled = true;
      if (state.settings.nativePermissionReset === true) element("permissions").disabled = false;
      for (const id of ["model", "context", "history", "window", "window-slider", "output", "tool-rounds", "permissions", "tools",
        "group-new", "list-new", "task", "chat-portal", "promote-project", "persona-profiles", "rename", "workflow-mode", "stop"])
        if (element(id) && !(state.settings.nativeTaskControls === true
          && (id === "task" || id === "stop" && state.settings.nativeManaged === true))
          && !(id === "permissions" && state.settings.nativePermissionReset === true)) element(id).disabled = true;
    }
    tokenEstimate();
    clearInterval(clock); clock = state.busy ? setInterval(updateClock, 250) : undefined;
    if (presentationOnly) globalThis.PkmHostHealth.restrictControls();
  }
  window.addEventListener("message", receiveMessage);
  function receiveMessage(event) {
    const message = event.data;
    const application = event.pkmPublication;
    if (!application && (message?.type === "hostHealth" || message?.command === "hostHealth")) return;
    if (message.type === "ui-state-control") { uiControl(message, application); return; }
    if (uiFreeze || uiBusinessFenced) {
      uiInvalid = true;
      if (uiDeferredMessages.length >= 32) { uiUnknown = true; throw new Error("Frozen UI publication budget exhausted; no publication was restamped."); }
      uiDeferredMessages.push(event); return;
    }
    const previousApplication = activeApplication;
    let stateApplication;
    try {
    if (presentationOnly && message.type !== "state") presentationOnly.refuse("source", message.type);
    if (message.type === "messageDiagnostics") {
      const load = diagnosticLoad;
      if (!load || message.requestId !== load.requestId || message.chatId !== load.chatId || message.id !== load.id) return;
      if (state?.chat?.id !== load.chatId) { diagnosticLoad = undefined; return; }
      if (message.error || message.hash !== load.hash || message.start !== load.start || message.end <= message.start
        || typeof message.content !== "string" || message.content.length !== message.end - message.start) {
        diagnosticLoad = undefined;
        element("error").textContent = message.error || t("Diagnostic response changed or was invalid. Refresh and retry.");
        element("error").hidden = false; renderMemory(); return;
      }
      load.content += message.content; load.start = message.end;
      if (message.end < message.total) {
        post("messageDiagnostics", { chatId: load.chatId, id: load.id, contentHash: load.hash, requestId: load.requestId,
          params: { start: load.start } });
      } else {
        try { loadedDiagnostics = { chatId: load.chatId, id: load.id, hash: load.hash, data: JSON.parse(load.content) }; }
        catch (error) { element("error").textContent = String(error.message); element("error").hidden = false; }
        diagnosticLoad = undefined; memoryFingerprint = undefined; renderMemory();
      }
      return;
    }
    if (message.type === "processControlResult") {
      if (message.chatId !== state?.chat.id || !message.record || !/^process_[a-f0-9]{64}$/.test(message.record.handle)) return;
      processStatuses.set(message.record.handle, message.record);
      processStatusVersion++;
      renderMessages(); return;
    }
    if (message.type === "queuedEditRejected") {
      const key = `${message.chatId}:${message.id}`;
      if (message.operation === "beginQueuedEdit") { delete queuedDrafts[key]; queuedEditorNodes.delete(key); }
      else if (queuedDrafts[key]) delete queuedDrafts[key].pending;
      saveDraft(); render(); return;
    }
    if (message.type === "historyPage") {
      if (message.chatId !== state?.chat.id || message.beforeId !== historyPending) return;
      historyPending = undefined;
      const current = new Set(state.chat.messages.map(item => item.id));
      const older = message.messages.filter(item => !current.has(item.id));
      state.chat.messages = [...older, ...state.chat.messages];
      historyStart = message.start; historyLoaded = true; historyPrepend = older.length > 0;
      render(); return;
    }
    if (message.type === "sendAccepted") {
      const submission = submissions.get(message.submissionId);
      if (submission?.id !== message.chatId) return;
      submission.accepted = true;
      if (pending === submission) pending = undefined;
      saveDraft(); renderMessages(); error(""); return;
    }
    if (message.type === "modelPickerClosed") {
      element("model").removeAttribute("aria-busy");
      vscode.presentationApplication?.(application, true);
      return;
    }
    if (message.type === "activityCreditsSaved") {
      if (message.requestId !== creditRequest) return;
      creditRequest = undefined;
      element("credit-limit-mode").disabled = false; element("credit-limit-cancel").disabled = false;
      element("credit-limit-cancel").textContent = t("Cancel");
      element("credit-limit-apply").disabled = false; syncCreditPolicy();
      element("credit-limit-status").textContent = message.error || `${t("Saved credit settings for Chats")} · ${message.saved.length}`;
      if (message.error && !element("credit-limit-dialog").open) error(message.error);
      return;
    }
    if (message.type === "showChat") {
      if (application && applicationKinds.has("showChat")) {
        if (pendingShowChat.length >= 16) { uiUnknown = true; throw new Error("Canonical show-Chat application budget exhausted."); }
        application.deferred = true;
        pendingShowChat.push({ publication: application, requestId: message.requestId });
      }
      if (navigation || message.requestId && message.requestId !== navigationRequestId) return;
      showScreen("chat"); return;
    }
    if (message.type === "showTools") { togglePopover("tools", true); element("tool-search").focus(); return; }
    if (message.type === "showMemory") { togglePopover("memory", true); return; }
    if (message.type === "workerArchive" && message.chatId === state?.chat.id) {
      const dialog = document.createElement("dialog"); dialog.className = "worker-archive";
      const heading = document.createElement("h2"); heading.textContent = message.title;
      const content = document.createElement("div"); content.className = "content"; renderRichContent(content, message.answer);
      const close = iconButton("close", "Close", () => dialog.close()); dialog.append(close, heading, content);
      if (message.error) { const failure = document.createElement("p"); failure.className = "message-error"; failure.textContent = message.error; dialog.append(failure); }
      if (message.truncated) { const more = document.createElement("p"); more.textContent = t("Preview limited to 12,000 characters; read_chat_result supports paging."); dialog.append(more); }
      const evidence = document.createElement("pre"); evidence.textContent = message.tools.map(tool => `${tool.name}: ${tool.status}`).join("\n"); dialog.append(evidence);
      dialog.onclose = () => dialog.remove(); document.body.append(dialog); showDialog(dialog); return;
    }
    if (message.type === "memorySegment" && message.chatId === state?.chat.id) {
      requestedMemorySegments.delete(message.segment.id); memorySegments.set(message.segment.id, message.segment);
      for (const entry of document.querySelectorAll(".memory-segment")) {
        if (entry.dataset.memoryId === message.segment.id) entry.querySelector("pre").textContent = message.segment.content;
      }
      element("memory-preview").textContent = message.segment.content; element("memory-preview").hidden = false; return;
    }
    if (message.type === "memorySegmentUnavailable" && message.chatId === state?.chat.id) {
      requestedMemorySegments.delete(message.id);
      memorySegments.set(message.id, { id: message.id, content: message.error, unavailable: true });
      for (const entry of document.querySelectorAll(".memory-segment")) {
        if (entry.dataset.memoryId === message.id) entry.querySelector("pre").textContent = message.error;
      }
      return;
    }
    if (message.type === "nativeOutcomeReviewed" && state?.settings.nativeExperiment === true && message.chatId === state.chat.id) {
      error(""); return;
    }
    if (message.type === "approvalResult") {
      const submission = approvalSubmissions.get(message.id);
      if (!submission || submission.requestId !== message.requestId || submission.chatId !== message.chatId || submission.attemptId !== message.attemptId) return;
      if (message.status === "approved" || message.status === "denied") {
        confirmedApprovals.add(message.id);
        while (confirmedApprovals.size > 500) confirmedApprovals.delete(confirmedApprovals.values().next().value);
        approvalSubmissions.delete(message.id);
        renderMessages();
        updateApprovalNotice(t(message.status === "denied" ? "Denied" : "Approval saved"));
      } else {
        submission.pending = false;
        submission.error = message.status === "error" ? message.error || t("Approval failed") : "";
        paintApprovalSubmission(approvalNodes.get(message.id)?.section, submission);
      }
      return;
    }
    if (message.type === "error") {
      if (message.requestId) {
        if (message.requestId !== navigationRequestId) return;
        navigation = undefined; setNavigating(false);
        if (state) render(); else showScreen("library");
      }
      if (message.profileError) {
        const dialog = element("persona-dialog");
        if (dialog.open && message.chatId === state?.chat?.id && dialog.dataset.chatId === message.chatId) {
          const content = element("persona-content");
          content.textContent = message.message;
          const retry = document.createElement("button"); retry.textContent = "Retry";
          retry.onclick = () => { content.textContent = "Loading current Profiles..."; element("persona-edit").disabled = true; post("personaProfiles"); };
          content.append(retry);
        }
        return;
      }
      if (message.confirmationId) {
        approvalSubmissions.delete(message.confirmationId);
        const card = approvalNodes.get(message.confirmationId)?.section;
        if (card) {
          for (const button of card.querySelectorAll(".approval-actions button")) button.disabled = false;
          const feedback = card.querySelector(".chat-question-form .message-error");
          if (feedback) feedback.textContent = message.message;
          paintApprovalSubmission(card, { error: message.message });
        }
      }
      if (!message.chatId || message.chatId === state?.chat.id) historyPending = undefined;
      const restoreSubmission = submission => {
        if (!submission || submission.accepted) return;
        const current = state?.chat.id === submission.id ? element("prompt").value : drafts[submission.id] || "";
        const restored = [submission.text, current].filter(Boolean).join("\n\n");
        drafts[submission.id] = restored;
        if (state?.chat.id === submission.id) element("prompt").value = restored;
      };
      if (message.submissionId) {
        const submission = submissions.get(message.submissionId);
        if (submission && (!message.chatId || submission.id === message.chatId)) {
          restoreSubmission(submission);
          submissions.delete(message.submissionId);
          if (pending === submission) pending = undefined;
        }
      } else if (pending && (!message.chatId || pending.id === message.chatId)) {
        restoreSubmission(pending);
        submissions.delete(pending.submissionId); pending = undefined;
      }
      if (!message.chatId || message.chatId === state?.chat.id) error(message.message);
      saveDraft(); renderMessages(); return;
    }
    if (message.type === "personaProfiles") {
      const dialog = element("persona-dialog");
      if (!dialog.open || message.chatId !== state?.chat?.id || dialog.dataset.chatId !== message.chatId) return;
      element("persona-content").replaceChildren(globalThis.PkmAgentHarness.profileCards(message.data));
      element("persona-edit").disabled = false;
      return;
    }
    if (message.type === "state") {
      if (message.navigationRequestId && message.navigationRequestId !== navigationRequestId) return;
      if (navigation) {
        if (message.navigationRequestId !== navigation.requestId || navigation.id && message.chat?.id !== navigation.id) return;
        navigation = undefined; setNavigating(false);
      }
      if (application) {
        activeApplication = stateApplication = new PublicationWork(application);
        stateApplication.navigationRequestId = message.navigationRequestId;
        stateApplication.roots.add(document.body);
        layoutOwners.set(element("retrieval-flow"), stateApplication);
      }
      if (presentationOnly && (!message.chat || message.busy || message.remoteBusy || message.portal || message.nativeWorkflow
        || message.nativeMemory || message.approvals?.length || message.chat.images?.length || message.chat.workerState
        || message.chat.queuedInputs?.length || message.chat.messages.some(item => item.images?.length || item.toolCalls?.length
          || item.progress || typeof item.content !== "string"
          || marked.lexer(item.content).some(token => !["paragraph", "space"].includes(token.type)
            || token.tokens?.some(child => child.type !== "text")))))
        presentationOnly.refuse("source", "idle plain-text full state required");
      if (element("persona-dialog").open && element("persona-dialog").dataset.chatId !== message.chat?.id) element("persona-dialog").close();
      applyLocale(message.localization);
      taskOverview.update(message.taskOverview);
      const previous = state?.chat.id;
      if (message.chat?.id !== previous) { diagnosticLoad = undefined; loadedDiagnostics = undefined; }
      if (state) drafts[state.chat.id] = element("prompt").value;
      const retained = new Set((message.library?.chats || message.chats || []).map(chat => chat.id));
      for (const id of Object.keys(drafts)) if (!retained.has(id)) delete drafts[id];
      if (!message.chat) {
        visualization.setChat(undefined);
        state = undefined; pending = undefined; submissions.clear(); budgetOwner = undefined;
        historyStart = 0; historyPending = undefined; historyLoaded = false;
        clearInterval(clock); element("messages").replaceChildren(); element("chats").replaceChildren();
        element("prompt").value = ""; element("applied-edits").hidden = true;
        library?.render(message.library); showScreen("library"); if (!presentationOnly) globalThis.PkmHostHealth?.ready(); return;
      }
      if (previous === message.chat.id && historyLoaded) {
        const latest = new Set(message.chat.messages.map(item => item.id));
        const boundary = state.chat.messages.findIndex(item => latest.has(item.id));
        if (boundary >= 0) {
          message.chat.messages = [...state.chat.messages.slice(0, boundary), ...message.chat.messages];
        } else {
          historyStart = message.history?.start || 0; historyPending = undefined; historyLoaded = false;
        }
      } else {
        historyStart = message.history?.start || 0; historyPending = undefined; historyLoaded = false;
      }
      if (previous !== message.chat.id) {
        processStatuses.clear(); processStatusVersion++;
        restoreChatViewport = chatViewportStates.get(message.chat.id);
        const restoredIndex = restoreChatViewport?.firstId
          ? message.chat.messages.findIndex(item => item.id === restoreChatViewport.firstId) : -1;
        visibleHistoryStart = restoredIndex >= 0 ? restoredIndex : Math.max(0, message.chat.messages.length - 40);
      } else if (state?.chat.messages[visibleHistoryStart]) {
        const boundary = message.chat.messages.findIndex(item => item.id === state.chat.messages[visibleHistoryStart].id);
        visibleHistoryStart = boundary >= 0 ? boundary : Math.max(0, message.chat.messages.length - 40);
      }
      state = message;
      visualization.setChat(state.chat.id);
      if (previous !== state.chat.id) {
        memorySegments.clear(); expandedMemorySegments.clear(); requestedMemorySegments.clear(); memoryGroupOpen.clear(); memoryFingerprint = undefined;
        element("prompt").value = drafts[state.chat.id] || ""; element("memory-preview").textContent = ""; element("memory-preview").hidden = true;
      }
      for (const [id, submission] of submissions) {
        if (!retained.has(submission.id)) { submissions.delete(id); if (pending === submission) pending = undefined; continue; }
        if (submission.id !== state.chat.id || !state.chat.messages.some(item => item.role === "user" && item.submissionId === id) && !state.chat.queuedInputs?.some(item => item.id === id)) continue;
        submissions.delete(id); if (pending === submission) pending = undefined; error("");
      }
      saveDraft(); render();
      if (presentationOnly) globalThis.PkmHostHealth.presentationRendered();
      else globalThis.PkmHostHealth?.ready();
      markResultRead(); return;
    }
    if (!navigation && message.type === "delta" && message.chatId === state?.chat.id) {
      const reply = state.chat.messages.find(item => item.id === message.id);
      const prefix = reply?.content;
      const metadata = reply && { ...reply };
      if (reply) reply.content += message.text;
      if (application) {
        if (deltaApplication?.current() && !deltaApplication.sealed) deltaApplication.add(application);
        else {
          const batch = deltaApplication = new PublicationWork(application);
          const complete = () => { if (deltaApplication === batch) deltaApplication = undefined; batch.seal(); };
          applicationFrame(() => {
            try { renderMessages(); }
            finally { complete(); }
          }, batch, complete);
        }
        if (!reply || typeof message.text !== "string") deltaApplication?.block("delta-target-or-content-unavailable");
        if (application.textCursor) {
          const scope = deltaApplication, cursor = application.textCursor;
          if (!reply || cursor.identity.chat !== state.chat.id || cursor.identity.message !== message.id
            || cursor.identity.attempt !== reply.progress?.attemptId || cursor.start !== prefix.length
            || cursor.end !== prefix.length + message.text.length)
            scope.block("text-cursor-unproven");
          else scope.track(Promise.all([textDigest(prefix), textDigest(prefix + message.text), metadataDigest(metadata)])
            .then(([before, after, digest]) => {
              if (before !== cursor.before || after !== cursor.after || digest !== cursor.identity.metadata)
                scope.block("text-cursor-unproven");
            }));
        }
      } else if (!frame) frame = uiFrame(() => { frame = undefined; renderMessages(); });
    }
    } catch (error) {
      stateApplication?.fail();
      throw error;
    } finally {
      activeApplication = previousApplication;
      stateApplication?.seal();
      if (application && !application.finished && !application.deferred)
        vscode.presentationApplication?.(application, false);
    }
  }
  element("messages").addEventListener("scroll", markResultRead);
  element("messages").addEventListener("scroll", () => {
    if (uiFreeze || uiBusinessFenced) return;
    const messages = element("messages");
    if (!upwardScrollPending && messages.scrollHeight - messages.scrollTop - messages.clientHeight <= 1) followPaused = false;
    else if (messages.scrollTop < observedScrollTop - 1) { followPaused = true; upwardScrollPending = false; }
    observedScrollTop = messages.scrollTop;
    if (screen === "chat" && messages.scrollTop < 120) loadOlderMessages();
  }, { passive: true });
  element("messages").addEventListener("wheel", event => {
    upwardScrollPending = event.deltaY < 0;
    if (event.deltaY >= 0) return;
    followPaused = true;
    if (screen === "chat" && element("messages").scrollTop < 120) loadOlderMessages();
  }, { passive: true });
  element("rename").onclick = () => post("rename");
  element("copy-chat-id").onclick = () => { if (state?.chat?.id) post("copyChatId", { id: state.chat.id }); };
  element("promote-project").onclick = () => { if (state?.chat?.id) post("promoteProject"); };
  element("chat-portal").onclick = () => post("peerCollaboration", { chatId: state?.chat.id });
  const showScreen = next => {
    if (presentationOnly && next !== screen) presentationOnly.refuse("navigation");
    if (next === "chat" && screen !== "chat") jumpToLatest = true;
    screen = next; document.body.classList.toggle("chat-library-visible", screen === "library");
    if (!presentationOnly) post("chatVisibility", { chatId: navigation ? undefined : state?.chat?.id, value: !navigation && screen === "chat" && document.visibilityState === "visible" });
    element("library-view").hidden = screen !== "library"; saveDraft();
    if (next === "chat" && state) { renderMessages(); markResultRead(); }
  };
  function workerTime(at) {
    return new Intl.DateTimeFormat(document.documentElement.lang || "en", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(at));
  }
  function revealWorkerDispatch() {
    if (!revealDispatch || revealDispatch.chatId !== state?.chat.id) return;
    const article = [...element("messages").querySelectorAll("[data-message-id]")].find(node => node.dataset.messageId === revealDispatch.messageId);
    if (!article) { error(t("Dispatch message is unavailable")); revealDispatch = undefined; return; }
    article.scrollIntoView({ block: "center", behavior: "instant" }); article.classList.add("dispatch-highlight");
    uiTimeout(() => article.classList.remove("dispatch-highlight"), 2000); revealDispatch = undefined;
  }
  function renderWorkers() {
    if (!state) return;
    const overview = state.workerOverview || { rootChatId: state.chat.id, nodes: [] };
    const children = overview.nodes.filter(node => node.chatId !== overview.rootChatId && node.chatId !== state.chat.id);
    const dispatching = state.chat.messages.at(-1)?.toolCalls?.some(tool => tool.name === "spawn_workers" && tool.status === "running");
    element("workers").hidden = !children.length && !overview.warning && !dispatching;
    const counts = new Map();
    const labels = { running: "Running", starting: "Starting", "awaiting-input": "Waiting for Input", "awaiting-result": "Sleeping", completed: "Completed", "new-result": "Completed", failed: "Failed", stopped: "Stopped", paused: "Paused", idle: "Idle", unavailable: "Unavailable" };
    for (const node of children) {
      const key = node.status === "new-result" ? "completed" : node.status;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const summary = [...counts].map(([status, count]) => `${count} ${t(labels[status] || "Unavailable")}`).join(" · ");
    element("workers-count").textContent = String(children.length);
    element("workers-summary").textContent = summary || overview.warning || (dispatching ? t("Dispatching workers") : "");
    element("workers-toggle").title = [t("Workers"), overview.quota === undefined ? "" : `${t("Capacity")}: ${overview.activeWorkers}/${overview.quota} (${t("Maximum")}: ${overview.maximum})`].filter(Boolean).join(" · ");
    const live = element("workers-announcement");
    const announcement = `${t("Workers")}: ${children.length}. ${summary}`;
    if (live.textContent !== announcement) live.textContent = announcement;
    workerCounts.set(state.chat.id, children.length);
    const opened = workerPanelChats.has(state.chat.id);
    element("workers-toggle").setAttribute("aria-expanded", String(opened));
    element("workers-panel").hidden = !opened;
    if (!opened) return;
    const batchApproval = state.approvals?.some(approval => approval.once);
    element("workers-notice").textContent = overview.warning || (batchApproval ? t("Worker batch awaiting approval") : dispatching ? t("Dispatching workers") : !children.length ? t("No workers dispatched") : "");
    if (workerNodesChatId !== state.chat.id) { workerNodes.clear(); workerNodesChatId = state.chat.id; }
    const ordered = [];
    const pendingNodes = [...overview.nodes];
    const visited = new Set();
    const append = (id, depth) => {
      if (visited.has(id)) return;
      visited.add(id);
      const node = pendingNodes.find(node => node.chatId === id);
      if (!node) return;
      ordered.push({ node, depth });
      for (const child of pendingNodes.filter(node => node.parentChatId === id)) append(child.chatId, depth + 1);
    };
    append(overview.rootChatId, 0);
    for (const node of pendingNodes) if (!visited.has(node.chatId)) append(node.chatId, 0);
    const rendered = [];
    for (const { node, depth } of ordered) {
      if (node.chatId === overview.rootChatId || node.chatId === state.chat.id) continue;
      const fingerprint = JSON.stringify([node, depth, document.documentElement.lang]);
      const cached = workerNodes.get(node.chatId);
      if (cached?.fingerprint === fingerprint) { rendered.push(cached.article); continue; }
      const article = document.createElement("details"); article.className = "worker-node"; article.dataset.chatId = node.chatId; article.setAttribute("role", "listitem");
      article.style.marginInlineStart = `${Math.min(Math.max(0, depth - 1), 4) * 10}px`;
      article.open = cached?.article.open || false;
      const heading = document.createElement("summary"); heading.className = "worker-node-heading";
      const indicator = document.createElement("span"); indicator.className = "worker-state-dot";
      indicator.dataset.status = node.status; indicator.setAttribute("aria-hidden", "true");
      const title = document.createElement("strong"); title.textContent = node.title || t("Unavailable");
      const phase = document.createElement("span"); phase.className = "worker-phase"; phase.textContent = `${t(labels[node.status] || "Unavailable")}${node.archived ? ` · ${t("Archived result")}` : ""}`;
      const titleBox = document.createElement("div"); titleBox.className = "worker-node-title";
      const task = document.createElement("span"); task.className = "worker-task";
      task.textContent = node.question || node.activity?.label || ""; task.title = task.textContent;
      title.title = title.textContent;
      titleBox.append(title, task); heading.append(indicator, titleBox, phase); article.append(heading);
      heading.title = [node.title, node.question, node.error, node.reason].filter(Boolean).join(" · ");
      const meta = document.createElement("div"); meta.className = "worker-node-meta";
      const role = node.chatId === overview.rootChatId ? t("Manager") : node.manager ? t("Worker / Manager") : `${t("Worker")} · ${t("Level")} ${depth}`;
      meta.textContent = `${role}${node.chatId === state.chat.id ? ` · ${t("Current Chat")}` : ""}`;
      const dispatched = document.createElement("div"); dispatched.className = "worker-dispatch-stamp";
      dispatched.textContent = node.chatId === overview.rootChatId ? "" : `${t("Dispatched")}: ${node.dispatchedAt === undefined ? t("Time not recorded") : workerTime(node.dispatchedAt)}`;
      const recent = document.createElement("div"); recent.className = "worker-recent";
      recent.textContent = node.activity ? `${t(node.activity.label)} · ${workerTime(node.activity.at)}` : "";
      if (node.status === "awaiting-result") recent.textContent = t("Sleeping · wakes on worker events · no model polling");
      if (node.reason) recent.textContent = `${t("Needs decision")}: ${t({ clarification: "Clarification", suggestion: "Suggestion", permission: "Permission", "runtime-limit": "Runtime limit", "suspected-loop": "Suspected loop" }[node.reason])}`;
      const detail = document.createElement("div"); detail.className = "worker-node-detail";
      detail.append(meta, dispatched, recent);
      if (node.error) { const failure = document.createElement("p"); failure.className = "message-error worker-failure"; failure.textContent = node.error; detail.append(failure); }
      if (node.question) { const question = document.createElement("p"); question.textContent = node.question; detail.append(question); }
      if (node.outputBudgetWarning) { const warning = document.createElement("p"); warning.className = "message-status"; warning.textContent = node.outputBudgetWarning; detail.append(warning); }
      const actions = document.createElement("div"); actions.className = "worker-actions";
      if (node.canResume) {
        const resume = iconButton("debug-continue", "Resume worker", () => { resume.disabled = true; post("workerResume", { id: node.receiptId, value: node.attemptId, chatId: state.chat.id }); });
        resume.append(document.createTextNode(t("Resume worker"))); actions.append(resume);
        const notice = document.createElement("p"); notice.textContent = t("Resume retains execution evidence and starts a continuation. It may incur charges; verify uncertain tool effects before repeating them."); detail.append(notice);
      }
      const open = iconButton("go-to-file", node.archived ? "Archived result" : "Open Chat", () => { saveDraft(); node.archived ? post("workerArchive", { id: node.receiptId }) : post("select", { id: node.chatId }); });
      open.append(document.createTextNode(t(node.archived ? "Archived result" : "Open Chat"))); open.disabled = node.status === "unavailable" || node.chatId === state.chat.id; actions.append(open);
      if (node.parentChatId && node.sourceMessageId) {
        const source = iconButton("history", "Show dispatch message", () => {
          revealDispatch = { chatId: node.parentChatId, messageId: node.sourceMessageId };
          if (node.parentChatId === state.chat.id) revealWorkerDispatch();
          else { saveDraft(); post("select", { id: node.parentChatId }); }
        });
        source.append(document.createTextNode(t("Show dispatch message"))); actions.append(source);
      }
      detail.append(actions); article.append(detail);
      let retained = article;
      if (cached) {
        retained = cached.article;
        const focused = retained.contains(document.activeElement) && document.activeElement.getAttribute("aria-label");
        patchActivity(retained.firstElementChild, heading);
        retained.lastElementChild.replaceWith(detail);
        retained.style.marginInlineStart = article.style.marginInlineStart;
        if (focused) [...retained.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === focused)?.focus({ preventScroll:true });
      }
      workerNodes.set(node.chatId, { fingerprint, article:retained }); rendered.push(retained);
    }
    for (const id of workerNodes.keys()) if (!visited.has(id)) workerNodes.delete(id);
    const tree = element("workers-tree");
    for (const [index, child] of rendered.entries()) if (tree.children[index] !== child) tree.insertBefore(child, tree.children[index] || null);
    while (tree.children.length > rendered.length) tree.lastElementChild.remove();
    revealWorkerDispatch();
  }
  element("workers-toggle").onclick = () => {
    if (!state) return;
    workerPanelChats.has(state.chat.id) ? workerPanelChats.delete(state.chat.id) : workerPanelChats.add(state.chat.id);
    renderWorkers(); saveDraft();
  };
  library = window.PkmChatLibrary({ post, save: saveDraft, saved, configureCredits });
  const headerActions = element("chat-header-actions"), actionsPanel = element("chat-actions-panel"), actionsToggle = element("chat-actions-toggle");
  let restoringActionsFocus = false;
  function setHeaderActions(open, restoreFocus = false) {
    actionsPanel.hidden = !open;
    actionsToggle.setAttribute("aria-expanded", String(open));
    if (restoreFocus) {
      restoringActionsFocus = true;
      actionsToggle.focus({ preventScroll: true });
      restoringActionsFocus = false;
    }
  }
  headerActions.addEventListener("pointerenter", () => setHeaderActions(true));
  headerActions.addEventListener("pointerleave", () => {
    if (!actionsPanel.contains(document.activeElement)) setHeaderActions(false);
  });
  headerActions.addEventListener("focusin", () => { if (!restoringActionsFocus) setHeaderActions(true); });
  headerActions.addEventListener("focusout", event => {
    if (!headerActions.contains(event.relatedTarget) && !headerActions.matches(":hover")) setHeaderActions(false);
  });
  actionsToggle.onclick = () => setHeaderActions(true);
  actionsPanel.addEventListener("click", event => {
    if (event.target.closest("button")) setHeaderActions(false, actionsPanel.contains(document.activeElement));
  });
  headerActions.addEventListener("keydown", event => {
    if (event.key === "Escape" && !actionsPanel.hidden) {
      event.preventDefault(); event.stopPropagation(); setHeaderActions(false, true);
    }
  });
  document.addEventListener("pointerdown", event => {
    if (!headerActions.contains(event.target)) setHeaderActions(false);
  });
  element("back").onclick = () => { showScreen("library"); post("libraryRefresh"); };
  showScreen(screen);
  element("task").onclick = () => post(state.chat.sessionId ? "completeTask" : "startTask");
  element("open-harness").onclick = () => post("openHarness");
  const popovers = { permissions: "permissions-panel", tools: "tools-panel", memory: "memory-panel", options: "advanced-budget", "agent-config": "agent-config-panel" };
  function closePopovers() { for (const [button, panel] of Object.entries(popovers)) { element(panel).hidden = true; element(button).setAttribute("aria-expanded", "false"); } }
  function positionPopover(panel) { const top = element("composer").getBoundingClientRect().top; panel.style.bottom = `${Math.max(8, Math.min(innerHeight - 90, innerHeight - top + 6))}px`; panel.style.maxHeight = `${Math.max(72, top - 16)}px`; }
  element("retrieval-flow").parentElement.addEventListener("toggle", () => { memoryFingerprint = undefined; renderMemory(); });
  function togglePopover(button, forceOpen = false) { const panel = element(popovers[button]); const open = forceOpen || panel.hidden; closePopovers(); if (open) { panel.hidden = false; positionPopover(panel); element(button).setAttribute("aria-expanded", "true"); if (button === "memory") renderMemory(); } }
  for (const button of Object.keys(popovers)) element(button).onclick = () => togglePopover(button);
  document.addEventListener("pointerdown", event => { if (!event.target.closest(".chat-settings") && !event.target.closest("[aria-controls]")) closePopovers(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape") { const button = Object.keys(popovers).find(id => element(id).getAttribute("aria-expanded") === "true"); closePopovers(); if (button) { element(button).focus(); event.preventDefault(); } } });
  window.addEventListener("resize", () => { for (const panel of Object.values(popovers)) if (!element(panel).hidden) positionPopover(element(panel)); });
  element("permission-mode").onchange = () => post("permissionMode", { value: element("permission-mode").value });
  element("reset-permissions").onclick = () => post("resetPermissions", { chatId: state.chat.id });
  element("reset-activity-budget").onclick = () => {
    if (state?.chat) post("resetActivityBudget", { chatId: state.chat.id });
  };
  element("credit-limit-open").onclick = () => configureCredits({ chatId: state?.chat?.id });
  element("credit-limit-mode").onchange = syncCreditPolicy;
  element("credit-limit-cancel").onclick = () => element("credit-limit-dialog").close();
  element("credit-limit-form").onsubmit = event => {
    event.preventDefault();
    if (creditRequest || !creditTargets || element("credit-limit-apply").disabled || !event.target.reportValidity()) return;
    const mode = element("credit-limit-mode").value;
    const limit = mode === "default" ? null : mode === "unlimited" ? 0 : Number(element("credit-limit-value").value);
    creditRequest = crypto.randomUUID();
    element("credit-limit-status").textContent = t("Saving credit settings; no task is resumed.");
    element("credit-limit-mode").disabled = true; element("credit-limit-apply").disabled = true;
    element("credit-limit-cancel").textContent = t("Close"); syncCreditPolicy();
    post("activityCredits", { requestId: creditRequest, params: { ...creditTargets, limit } });
  };
  element("diagnostics").onclick = () => post("diagnostics");
  element("persona-profiles").onclick = () => {
    element("persona-content").textContent = "Loading current Profiles...";
    element("persona-dialog").dataset.chatId = state.chat.id;
    element("persona-edit").disabled = true;
    showDialog(element("persona-dialog"));
    post("personaProfiles");
  };
  element("persona-close").onclick = () => element("persona-dialog").close();
  element("persona-edit").onclick = () => {
    element("persona-dialog").close();
    post("agentConfig", { value: "profiles" });
  };
  for (const button of document.querySelectorAll("[data-agent-config]")) button.onclick = () => {
    if (button.dataset.agentConfig === "model") {
      togglePopover("options", true); element("window-slider").focus(); return;
    }
    closePopovers(); post("agentConfig", { value: button.dataset.agentConfig });
  };
  element("budget-model").onclick = () => { closePopovers(); element("model").focus(); element("model").click(); };
  element("memory-close").onclick = closePopovers;
  element("memory-policy").onclick = () => post("memoryPolicy");
  element("retrieval-top").onchange = renderMemory;
  element("retrieval-kind").onchange = renderMemory;
  let retrievalWidth = 0;
  new ResizeObserver(entries => {
    if (uiFreeze) { uiInvalid = true; return; }
    const owner = layoutOwners.get(element("retrieval-flow"));
    const scope = owner?.current() && !owner.finished ? owner : undefined;
    const settle = scope?.ticket();
    try {
      scope?.layout();
      const width = Math.round(element("retrieval-flow").getBoundingClientRect().width);
      if (width === retrievalWidth) return;
      retrievalWidth = width;
      if (width > 0 && state) withApplication(scope, () => {
        if (scope) { scope.roots.add(element("retrieval-flow")); scope.resourcesStarted = false; }
        renderMemory();
      });
    } catch (error) { scope?.fail(); throw error; }
    finally { settle?.(); }
  }).observe(element("retrieval-flow"));
  element("tool-search").oninput = () => renderTools(true);
  element("tool-connections").onclick = () => post("agentConfig", { value: "mcps" });
  element("context").onclick = () => post("context");
  element("image").onclick = () => post("image");
  element("prompt").addEventListener("paste", async event => {
    if (presentationOnly) { event.preventDefault(); return; }
    const files = Array.from(event.clipboardData?.items || []).filter(item => item.kind === "file" && item.type.startsWith("image/"))
      .map(item => item.getAsFile()).filter(Boolean);
    if (!files.length) return;
    event.preventDefault();
    if (uiBusinessFenced) { error("Owner unavailable; images were not sent. Text drafts remain editable."); return; }
    const chatId = state?.chat.id;
    const paste = {}; uiPastes.add(paste);
    try {
      if (!chatId || element("image").disabled) throw new Error("Choose a vision-capable VS Code model to paste images.");
      if ((state.chat.images?.length || 0) + files.length > 2) throw new Error("Attach at most two images.");
      const images = await Promise.all(files.map(async (file, index) => {
        if (!["image/png", "image/jpeg"].includes(file.type)) throw new Error("Paste a PNG/JPEG image.");
        if (!file.size || file.size > 512 * 1024) throw new Error("Pasted images must be at most 512 KB each.");
        const dataBase64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.onerror = () => reject(new Error("The clipboard image could not be read. Paste again."));
          reader.onabort = () => reject(new Error("Reading the clipboard image was cancelled. Paste again."));
          reader.readAsDataURL(file);
        });
        return { label:`Pasted image ${index + 1}.${file.type === "image/png" ? "png" : "jpg"}`, mimeType:file.type, dataBase64 };
      }));
      if (state?.chat.id !== chatId) throw new Error("The selected Chat changed while the clipboard was loading. Paste again in the intended Chat.");
      post("pasteImages", { chatId, images });
    } catch (cause) { error(cause instanceof Error ? cause.message : String(cause)); }
    finally { uiPastes.delete(paste); }
  });
  element("stop").onclick = () => post("cancel");
  element("chats").onchange = event => { saveDraft(); error(""); post("select", { id: event.target.value }); };
  element("model").onclick = () => { if (element("model").getAttribute("aria-busy") === "true") return; element("model").setAttribute("aria-busy", "true"); post("chooseModel"); };
  document.addEventListener("visibilitychange", () => {
    if (uiFreeze) { uiInvalid = true; return; }
    if (uiBusinessFenced) return;
    const visible = document.visibilityState === "visible";
    if (!presentationOnly) post("chatVisibility", { chatId: state?.chat?.id, value: screen === "chat" && visible });
    document.body.classList.toggle("chat-backgrounded", !visible);
    if (visible && state) render();
    else if (!visible) { clearInterval(clock); clock = undefined; }
    markResultRead();
  });
  window.addEventListener("focus", () => { if (uiFreeze) { uiInvalid = true; return; } markResultRead(); });
  setInterval(() => {
    if (uiFreeze) return;
    if (state?.portal && document.visibilityState === "visible") {
      if (state.portal.permissions?.active && state.portal.permissions.expiresAt != null && state.portal.permissions.expiresAt <= Date.now()) {
        state.portal.permissions.active = false;
        for (const key of Object.keys(state.portal.permissions.effective || {})) state.portal.permissions.effective[key] = false;
        renderPortal();
        return;
      }
      const lease = element("portal-state").querySelector("[data-portal-clock]");
      if (lease) {
        const label = portalPermissionLabel(state.portal.permissions);
        if (lease.textContent !== label) lease.textContent = label;
      }
      const compact = element("portal-state").querySelector("[data-portal-compact]");
      if (compact) {
        const label = portalCompactLabel(state.portal);
        if (compact.textContent !== label) compact.textContent = label;
      }
      if (state.portal.pending && !state.portal.binding) {
        const title = element("portal-state").querySelector("[data-portal-headline]");
        const label = portalHeadline(state.portal);
        if (title && title.textContent !== label) title.textContent = label;
      }
      for (const summary of element("portal-state").querySelectorAll("[data-observed-at]")) {
        if (Date.now() - Number(summary.dataset.observedAt) > 15000 && !summary.textContent.includes("not live evidence")) summary.textContent += " · last observation (not live evidence)";
      }
    }
  }, 1000);
  element("window-slider").oninput = event => { element("window").value = presets[Number(event.target.value)]; syncContextSlider(); tokenEstimate(); };
  element("window-slider").onchange = commitContext;
  element("window").oninput = () => { syncContextSlider(); tokenEstimate(); };
  element("window").onchange = commitContext;
  element("output").oninput = tokenEstimate;
  element("output").onchange = event => { if (event.target.checkValidity()) post("budget", { maxOutputTokens: Number(event.target.value) }); else event.target.reportValidity(); tokenEstimate(); };
  element("tool-rounds").onchange = event => { if (event.target.checkValidity()) post("toolRounds", { maxToolRounds: Number(event.target.value) }); else event.target.reportValidity(); };
  element("history").onchange = event => post("history", { value: event.target.checked });
  function isRoleCommand() {
    return ["/manager", "/normal"].includes(element("prompt").value.trim());
  }
  function renderRoleCommands() {
    const text = element("prompt").value.trim(), list = element("role-commands");
    const matches = text.startsWith("/") && !/\s/.test(text);
    for (const button of list.querySelectorAll("[data-role-command]"))
      button.hidden = !matches || !button.dataset.roleCommand.startsWith(text);
    list.hidden = !matches || ![...list.children].some(button => !button.hidden);
  }
  function renderManager() {
    const session = state.chat.managerSession, active = session?.mode === "manager";
    element("manager-role").textContent = active ? `Manager${session.binding ? ` · ${session.binding.projectName}` : " · unbound"}` : "Normal";
    const select = element("manager-project"); select.hidden = !active;
    if (active) {
      const selected = session.binding?.projectId || "";
      select.replaceChildren(new Option("Bind Project Tree", ""), ...(state.manager?.projects || [])
        .map(project => { const option = new Option(`${project.name}${project.enabled ? "" : " (enforcement disabled)"}`, project.projectId);
          option.disabled = !project.enabled; return option; }));
      select.value = selected;
      select.disabled = !!state.busy || !!state.chat.queuedInputs?.length || !!session.binding;
    }
    const readiness = element("manager-readiness"); readiness.hidden = !active;
    if (active) {
      const value = state.manager?.readiness;
      readiness.textContent = value ? [
        `Tree: ${value.projectTree ? "ready" : "missing"}`, `Session memory: ${value.sessionMemory ? "ready" : "missing"}`,
        `Subagent runtime: ${value.subagents ? "ready" : "missing"}`, ...value.blockers,
      ].join(" · ") : "Manager backend unavailable; ordinary-mode fallback is prohibited.";
    }
    renderRoleCommands();
  }
  element("manager-project").onchange = event => {
    if (event.target.value) post("managerProject", { chatId: state.chat.id, value: event.target.value,
      managerRevision: state.chat.managerSession?.revision || 0 });
  };
  for (const button of element("role-commands").querySelectorAll("[data-role-command]"))
    button.onclick = () => {
      element("prompt").value = button.dataset.roleCommand; element("prompt").focus();
      saveDraft(); renderRoleCommands(); tokenEstimate();
    };
  element("prompt").oninput = () => { saveDraft(); renderRoleCommands(); tokenEstimate(); };
  element("workflow-mode").onchange = event => post("workflowMode", { chatId: state.chat.id, value: event.target.value });
  element("revise-plan").onclick = () => post("workflowMode", { chatId: state.chat.id, value: "plan" });
  for (const [id, type] of [["approve-plan", "approvePlan"], ["execute-plan", "executePlan"]]) {
    element(id).onclick = () => {
      const plan = state.chat.plans?.at(-1);
      if (!plan || element(id).disabled) return;
      post(type, { chatId: state.chat.id, id: plan.id, contentHash: plan.contentHash });
    };
  }
  for (const mode of ["steer", "task"]) element(`${mode}-mode`).onclick = () => {
    inputMode = mode; saveDraft(); render();
  };
  element("input-mode").onkeydown = event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const mode = event.key === "Home" || event.key === "ArrowLeft" ? "steer" : "task";
    element(`${mode}-mode`).click(); element(`${mode}-mode`).focus();
  };
  element("composer").onsubmit = event => {
    event.preventDefault();
    if (presentationOnly) presentationOnly.refuse("business", "send");
    if (uiFreeze || uiBusinessFenced || globalThis.PkmHostHealth?.unavailable || !state || pending || element("send").disabled) return;
    if (state.chat.paused && !isRoleCommand()) { post("resume"); return; }
    if (!element("prompt").value.trim()) return;
    const text = element("prompt").value, roleCommand = isRoleCommand(); error("");
    pending = { id: state.chat.id, submissionId: crypto.randomUUID(), text };
    submissions.set(pending.submissionId, pending); jumpToLatest = true;
    element("prompt").value = "";
    saveDraft(); renderMessages();
    const request = { text, chatId: pending.id, submissionId: pending.submissionId,
      ...(roleCommand || state.chat.managerSession ? { managerRevision: state.chat.managerSession?.revision || 0 } : {}),
      ...(state.settings.nativeQueueControls ? { nativeTaskSessionId: state.nativeWorkflow?.taskSessionId,
        nativeQueueRevision: state.nativeWorkflow?.queueRevision, nativeAttemptId: state.nativeWorkflow?.activeAttemptId } : {}),
      ...(state.busy ? { mode: state.remoteBusy && !state.settings.nativeQueueControls ? "task" : inputMode } : {}) };
    uiFrame(() => uiTimeout(() => post("send", request), 0));
  };
  element("prompt").onkeydown = event => {
    if (presentationOnly) { if (event.key === "Enter") event.preventDefault(); return; }
    if (uiBusinessFenced) return;
    if (event.key === "Escape") { element("role-commands").hidden = true; return; }
    if (event.key === "Tab" && !event.shiftKey && !element("role-commands").hidden) {
      const candidate = [...element("role-commands").children].find(button => !button.hidden);
      if (candidate) { event.preventDefault(); candidate.click(); }
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); element("composer").requestSubmit(); }
  };
  if (presentationOnly) {
    presentationOnly.bindUiCustody?.(receiveCandidateUi);
    presentationOnly.initialize();
  }
  else post("ready", { chatId: saved.selectedChatId });
})();