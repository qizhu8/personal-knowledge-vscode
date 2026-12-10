(() => {
  "use strict";
  const csrf = document.querySelector('meta[name="pkm-browser-csrf"]')?.content;
  const client = document.querySelector('meta[name="pkm-browser-client"]')?.content;
  async function post(url, value) {
    const response = await fetch(url, { method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(csrf ? { "X-PKM-CSRF": csrf } : {}) },
      body: JSON.stringify(value) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `PKM request failed (${response.status}).`);
    return result;
  }
  if (!client) {
    document.addEventListener("DOMContentLoaded", () => {
      if (document.body.classList.contains("pkm-browser-workspace")) {
        const surfaces = ["panel", "chat", "applications"];
        const frames = new Map(), pendingStates = new Map();
        const tabs = [...document.querySelectorAll('[role="tab"]')];
        const report = error => {
          const notice = document.getElementById("pkm-browser-error");
          notice.textContent = error.message; notice.hidden = false;
        };
        function activate(surface, navigationState) {
          if (!surfaces.includes(surface)) return;
          if (navigationState) {
            try {
              const key = `pkm:${location.origin}:/pkm/${surface}:view-state`;
              const previous = JSON.parse(sessionStorage.getItem(key) || "null");
              sessionStorage.setItem(key, JSON.stringify({ ...previous, ...navigationState }));
            } catch (error) { report(error); return; }
          }
          for (const tab of tabs) {
            const selected = tab.dataset.surface === surface;
            tab.setAttribute("aria-selected", String(selected)); tab.tabIndex = selected ? 0 : -1;
            document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
          }
          let frame = frames.get(surface);
          if (!frame) {
            frame = document.createElement("iframe"); frame.title = tabs.find(tab => tab.dataset.surface === surface).textContent;
            frame.src = `/pkm/view/${surface}`;
            frames.set(surface, frame);
            frame.addEventListener("load", () => {
              frame.dataset.ready = "true";
              frame.contentWindow.postMessage({ type: "pkm-browser-activate", state: pendingStates.get(surface) }, location.origin);
              pendingStates.delete(surface);
            });
            document.getElementById(`pkm-view-${surface}`).append(frame);
          } else if (frame.dataset.ready) {
            frame.contentWindow.postMessage({ type: "pkm-browser-activate", state: navigationState }, location.origin);
          } else if (navigationState) pendingStates.set(surface, navigationState);
          history.replaceState(null, "", `/pkm/${surface}`);
        }
        tabs.forEach((tab, index) => {
          tab.onclick = () => activate(tab.dataset.surface);
          tab.onkeydown = event => {
            const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
              : event.key === "ArrowRight" ? (index + 1) % tabs.length
              : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : -1;
            if (next < 0) return;
            event.preventDefault(); tabs[next].focus(); activate(tabs[next].dataset.surface);
          };
        });
        window.addEventListener("message", event => {
          if (event.origin !== location.origin || ![...frames.values()].some(frame => frame.contentWindow === event.source)
            || event.data?.type !== "pkm-browser-navigate") return;
          activate(event.data.surface, event.data.state);
        });
        document.getElementById("pkm-browser-sign-out").onclick = () => {
          void post("/pkm/sign-out", {}).then(() => location.replace("/pkm/"), report);
        };
        activate(document.body.dataset.surface);
      }
      document.getElementById("pkm-browser-sign-in")?.addEventListener("submit", async event => {
        event.preventDefault();
        const form = event.target, button = form.querySelector("button");
        button.disabled = true;
        try {
          await post("/pkm/sign-in", { token: new FormData(form).get("token") });
          form.reset();
          location.replace("/pkm/panel");
        } catch (error) {
          document.getElementById("pkm-browser-error").textContent = error.message;
        } finally { button.disabled = false; }
      });
    });
    return;
  }
  const base = `/pkm/client/${client}`;
  const hostMessages = new WeakSet();
  window.addEventListener("message", event => {
    if (hostMessages.has(event)) return;
    if (parent !== window && event.source === parent && event.origin === location.origin && event.data?.type === "pkm-browser-activate") {
      event.stopImmediatePropagation();
      const message = new MessageEvent("message", { data: { command: "browserNavigate", state: event.data.state } });
      hostMessages.add(message); window.dispatchEvent(message); hostMessages.delete(message);
      return;
    }
    const embedded = [...document.querySelectorAll("iframe")].some(frame => frame.contentWindow === event.source);
    if (!embedded) event.stopImmediatePropagation();
  }, true);
  const key = `pkm:${location.origin}:${location.pathname.replace("/pkm/view/", "/pkm/")}:view-state`;
  let state, connected = false, started = false, pending = [];
  const descriptor = document.querySelector('meta[name="pkm-presentation-frame"]')?.content;
  const frame = descriptor ? JSON.parse(atob(descriptor)) : undefined;
  const bootDescriptor = document.querySelector('meta[name="pkm-production-boot"]')?.content;
  const boot = bootDescriptor ? JSON.parse(atob(bootDescriptor)) : undefined;
  let productionPhase = "held", productionInitialized = false, productionUi, productionRole, productionHealth;
  let productionWork = 0, productionTail = Promise.resolve();
  const productionUsed = new Set(), productionCommands = [];
  if (boot && (boot.protocol !== "pkm.presentation.production-adoption/v1"
    || JSON.stringify(boot.target) !== JSON.stringify(frame) || boot.client !== client))
    throw new Error("Production boot document binding is invalid.");
  let negotiated = false, negotiating = false, commandSequence = 0, uncertain = false, inputFrozen = () => false, controlWork;
  let dialogWork = 0, recoveryWork = 0, uiResultWork = 0, applicationReplies = 0;
  let retirementProducer, retiring = false;
  const commandResults = new Map();
  let commandAdmission = Promise.resolve();
  let receiptTail = Promise.resolve();
  const frameReceipt = (operation, publication) => {
    const applicationReply = ["applied", "unsupported", "projection-settled", "replaced"].includes(operation);
    if (applicationReply) applicationReplies++;
    const settled = receiptTail.then(() => post(`${base}/receipt`, {
    ...frame, operation,
    ...(operation === "hello" && document.querySelector('meta[name="pkm-state-replacement"]')?.content
      ? { replacementProtocol: document.querySelector('meta[name="pkm-state-replacement"]').content } : {}),
    ...(operation === "hello" && document.querySelector('meta[name="pkm-text-coverage"]')?.content
      ? { textProtocol: document.querySelector('meta[name="pkm-text-coverage"]').content } : {}),
    ...(operation === "hello" && document.querySelector('meta[name="pkm-terminal-text"]')
      ? { terminalProtocol: document.querySelector('meta[name="pkm-terminal-text"]').content } : {}),
    ...(operation === "hello" && document.querySelector('meta[name="pkm-host-dialog"]')
      ? { hostDialogProtocol: document.querySelector('meta[name="pkm-host-dialog"]').content } : {}),
    ...(operation === "hello" && document.querySelector('meta[name="pkm-ui-state"]')
      ? { uiStateProtocol: document.querySelector('meta[name="pkm-ui-state"]').content } : {}),
    ...(operation === "hello" && document.querySelector('meta[name="pkm-ui-input-recovery"]')
      ? { uiRecoveryProtocol: document.querySelector('meta[name="pkm-ui-input-recovery"]').content } : {}),
    ...(operation === "hello" && document.querySelector('meta[name="pkm-ui-transfer"]')
      ? { uiTransferProtocol: document.querySelector('meta[name="pkm-ui-transfer"]').content } : {}),
    ...(operation === "ui-state-result" ? { challenge: publication.challenge, ...publication.result } : {}),
    ...(operation === "replaced" ? { relation: publication.id }
      : publication ? { sequence: publication.sequence, hash: publication.hash } : {}),
    })).finally(() => { if (applicationReply) applicationReplies--; });
    receiptTail = settled;
    void settled.catch(() => {});
    return settled;
  };
  try { state = boot ? { screen: "chat", selectedChatId: boot.source.chat } : JSON.parse(sessionStorage.getItem(key) || "null"); }
  catch (error) { console.error("PKM browser view-state could not be restored.", error); }
  const warning = message => {
    const show = () => {
      let bar = document.getElementById("pkm-browser-connection");
      if (!bar) {
        bar = document.createElement("aside"); bar.id = "pkm-browser-connection"; bar.setAttribute("role", "alert");
        document.body.append(bar);
      }
      bar.replaceChildren();
      const text = document.createElement("span"); text.textContent = message;
      const reload = document.createElement("button"); reload.textContent = "Reload interface";
      reload.onclick = () => (parent === window ? location : parent.location).reload();
      bar.append(text, reload);
    };
    if (document.body) show(); else document.addEventListener("DOMContentLoaded", show, { once: true });
  };
  const send = message => {
    if (boot && (productionPhase !== "active" || productionWork) && !(productionPhase === "admitting"
      && message?.type === "hostHealth" && message.command === "hostHealth"
      && Object.keys(message).sort().join() === "command,id,type" && /^host-health-[0-9]{1,12}$/.test(message.id)))
      throw Object.assign(new Error("Production admission is held; nothing was queued."), { code: "PKM_PRODUCTION_HELD" });
    if (retiring) throw Object.assign(new Error("This presentation is retiring; no command was queued."), { code: "PKM_UI_RETIRED" });
    if (inputFrozen() && !(message?.type === "hostHealth" && message.command === "hostHealth"
      && Object.keys(message).sort().join() === "command,id,type" && /^host-health-[0-9]{1,12}$/.test(message.id)))
      throw Object.assign(new Error("UI-only input admission is frozen; command was not queued."), { code: "PKM_UI_INPUT_FROZEN" });
    if (negotiating) {
      if (pending.length >= 64) { warning("Presentation negotiation queue exhausted; command was not sent."); return; }
      pending.push(message); return;
    }
    if (!connected) {
      if (!started && pending.length < 64) { pending.push(message); return; }
      warning("PKM is disconnected. This action was not sent; reconnect before trying again.");
      return;
    }
    if (negotiated && (commandSequence >= 4096 || commandResults.size >= 128)) {
      warning("Presentation command budget exhausted; this command was not sent."); return;
    }
    const sequence = negotiated ? ++commandSequence : undefined;
    const completion = negotiated ? new Promise((resolve, reject) => commandResults.set(sequence, { resolve, reject })) : undefined;
    if (boot && productionPhase === "admitting" && completion) productionCommands.push(completion);
    // Existing fire-and-forget callers remain compatible, without suppressing uncertainty reporting.
    completion?.catch(error => warning(error.message));
    // Order HTTP admissions, not handler completion; handlers can themselves await UI.
    const admission = negotiated
      ? commandAdmission.then(() => post(`${base}/message`, { ...frame, sequence, message }))
      : post(`${base}/message`, message);
    if (negotiated) { commandAdmission = admission.then(() => undefined); void commandAdmission.catch(() => {}); }
    void admission.catch(error => {
      uncertain = true;
      commandResults.get(sequence)?.reject(error); commandResults.delete(sequence);
      warning(`${error.message} This action was not automatically retried; inspect its result before repeating it.`);
    });
    return completion;
  };
  let dialogs = Promise.resolve();
  const dialogIds = new Set();
  function showDialog(value, publication) {
    return new Promise((resolve, reject) => {
      const box = document.createElement("dialog"); box.className = "pkm-browser-dialog";
      const form = document.createElement("form"); form.method = "dialog";
      const title = document.createElement("h2"); title.textContent = value.title; form.append(title);
      if (value.prompt) { const prompt = document.createElement("p"); prompt.textContent = value.prompt; form.append(prompt); }
      if (value.detail) { const detail = document.createElement("p"); detail.textContent = value.detail; form.append(detail); }
      let input, picks = [];
      if (value.kind === "input" || value.kind === "editor") {
        input = document.createElement(value.kind === "editor" ? "textarea" : "input");
        if (value.kind === "editor") { box.classList.add("pkm-browser-editor"); input.spellcheck = false; }
        else input.type = value.password ? "password" : "text";
        input.value = value.value || ""; input.placeholder = value.placeholder || ""; input.autocomplete = "off";
        input.setAttribute("aria-label", value.prompt || value.title); form.append(input);
      }
      const list = document.createElement("div"); list.className = "pkm-browser-choices";
      for (const [index, item] of (value.items || []).entries()) {
        if (value.kind === "pick" && value.multiple) {
          const label = document.createElement("label"), choice = document.createElement("input");
          choice.type = "checkbox"; choice.checked = !!item.picked; choice.disabled = !!item.separator;
          picks.push({ choice, index }); label.append(choice, document.createTextNode(item.label));
          if (item.description || item.detail) {
            const detail = document.createElement("small"); detail.textContent = [item.description, item.detail].filter(Boolean).join(" — "); label.append(detail);
          }
          list.append(label);
        } else {
          const button = document.createElement("button"); button.type = "button"; button.disabled = !!item.separator;
          button.textContent = [item.label, item.description, item.detail].filter(Boolean).join(" — ");
          button.onclick = () => finish(value.kind === "pick" ? [index] : index); list.append(button);
        }
      }
      form.append(list);
      if (value.error) { const error = document.createElement("p"); error.setAttribute("role", "alert"); error.textContent = value.error; form.append(error); }
      const buttons = document.createElement("footer");
      if (input || value.multiple) {
        const submit = document.createElement("button"); submit.type = "submit"; submit.textContent = value.kind === "editor" ? "Save" : "Continue"; buttons.append(submit);
      }
      const cancel = document.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel";
      cancel.onclick = () => finish(null); buttons.append(cancel); form.append(buttons);
      form.onsubmit = event => { event.preventDefault(); finish(input ? input.value : picks.filter(item => item.choice.checked).map(item => item.index)); };
      box.oncancel = event => { event.preventDefault(); finish(null); };
      let finished = false;
      function finish(result) {
        if (finished) return;
        finished = true;
        if (publication) {
          box.addEventListener("close", () => {
            box.remove();
            const bound = { ...frame, sequence: publication.sequence, hash: publication.hash, requestId: value.id };
            void (async () => {
              const receipt = await post(`${base}/receipt`, { ...bound, operation: "host-dialog-reply", value: result });
              if (receipt.kind !== "host-dialog-reply-handler-settled-not-task-completed"
                || Object.keys(bound).some(key => receipt[key] !== bound[key]))
                throw new Error("Owner dialog reply handler settlement is unconfirmed.");
              await post(`${base}/receipt`, { ...bound, operation: "host-dialog-applied" });
              resolve();
            })().catch(error => {
              void post(`${base}/receipt`, { ...frame, operation: "delivery-uncertain",
                sequence: publication.sequence, hash: publication.hash }).catch(() => {});
              reject(error);
            });
          }, { once: true });
          box.close();
          return;
        }
        box.remove();
        void Promise.resolve(negotiated ? send({ type: "__pkmHostDialog", id: value.id, value: result })
          : post(`${base}/message`, { type: "__pkmHostDialog", id: value.id, value: result }))
          .catch(error => warning(error.message)).finally(resolve);
      }
      box.append(form); document.body.append(box); box.showModal(); input?.focus();
    });
  }
  globalThis.PkmWebviewApi = {
    ...(boot ? { productionBoot: Object.freeze({
      protocol: boot.protocol, mode: "held-production",
      get held() { return productionPhase !== "active"; },
      get phase() { return productionPhase; },
      initialState: Object.freeze({ screen: "chat", selectedChatId: boot.source.chat }),
      refuse() { throw Object.assign(new Error("Production capability is held."), { code: "PKM_PRODUCTION_HELD" }); },
      initialize() {
        if (productionInitialized) throw new Error("Production initialization is one-use.");
        productionInitialized = true;
        void receiptTail.then(async () => {
          const receipt = await post(`${base}/production`, { ...boot, operation: "ready" });
          if (receipt.kind !== "production-source-issued") throw new Error("Production initialization acknowledgement is unknown.");
        }).catch(() => { uncertain = true; productionPhase = "unknown"; warning("Production initialization is unknown."); });
      },
      reportError() {
        uncertain = true; productionPhase = "unknown";
        void post(`${base}/production`, { ...boot, operation: "error", code: "PKM_PRODUCTION_UI_ERROR" })
          .then(receipt => {
            if (receipt.kind !== "production-error-recorded" || receipt.code !== "PKM_PRODUCTION_UI_ERROR")
              throw new Error("Production error acknowledgement is unknown.");
          })
          .catch(() => warning("Production error reporting is unconfirmed."));
      },
      bindUiCustody(receiver) { if (productionUi || typeof receiver !== "function") throw new Error("Production UI custody binding is one-use."); productionUi = receiver; },
      bindRole(receiver) { if (productionRole || typeof receiver !== "function") throw new Error("Production role binding is one-use."); productionRole = receiver; },
      bindLiveHealth(receiver) { if (productionHealth || typeof receiver !== "function") throw new Error("Production health binding is one-use."); productionHealth = receiver; },
    }) } : {}),
    getState: () => state,
    setState(value) {
      if (boot && productionPhase !== "active")
        throw Object.assign(new Error("Held production cannot persist UI state."), { code: "PKM_PRODUCTION_HELD" });
      if (retiring) throw Object.assign(new Error("Retiring presentation cannot persist UI state."), { code: "PKM_UI_RETIRED" });
      state = value;
      try { sessionStorage.setItem(key, JSON.stringify(value)); }
      catch (error) { warning(`PKM view-state could not be saved: ${error.message}`); }
      return value;
    },
    postMessage: send,
    bindPresentationInput(check, work) {
      if (typeof check !== "function" || work !== undefined && typeof work !== "function")
        throw new Error("Missing first-party input admission producer.");
      inputFrozen = check; controlWork = work;
    },
    bindPresentationRetirement(producer) {
      if (retirementProducer || typeof producer !== "function") throw new Error("Source retirement producer was already bound or invalid.");
      retirementProducer = producer;
    },
    presentationLocalWork: () => {
      const control = controlWork?.(), acknowledgements = uiResultWork + recoveryWork;
      return { supported: negotiated && connected && !uncertain,
        pending: pending.length + commandResults.size + dialogWork + acknowledgements + productionWork + (control?.pending || 0),
        ...(negotiated && control ? {
          render: { pending: (control.renderPending || 0) + applicationReplies,
            ready: connected && !uncertain && control.renderReady === true && !control.renderPending && !applicationReplies },
          uiControl: { phase: control.phase, pending: control.pending + acknowledgements,
            ready: control.ready && !acknowledgements } } : {}) };
    },
    async presentationUiState(publication, result) {
      uiResultWork++;
      try {
        const receipt = await frameReceipt("ui-state-result", { ...publication, result });
        if (receipt.kind !== "ui-only-control-settled-not-task-completed" || receipt.sequence !== publication.sequence
          || receipt.hash !== publication.hash || receipt.challenge !== publication.challenge
          || receipt.operation !== publication.operation || receipt.outcome !== result.outcome
          || ["protocol", "owner", "generation", "revision", "frame", "nonce"].some(key => receipt[key] !== frame[key]))
          throw new Error("UI-only owner control settlement is unconfirmed.");
        return receipt;
      } catch (error) {
        uncertain = true; warning(`UI-only control settlement is uncertain: ${error.message}`);
        throw error;
      } finally { uiResultWork--; }
    },
    async presentationUiRecovery(publication, operation, result) {
      recoveryWork++;
      try {
        const receipt = await post(`${base}/receipt`, { ...frame, operation, sequence: publication.sequence, hash: publication.hash,
          challenge: publication.challenge, ...result });
        if (!(receipt.kind === "ui-input-recovery-settled-not-task-completed"
            || operation === "ui-input-recovered" && receipt.kind === "ui-input-recovery-observed-not-reconciled")
          || receipt.sequence !== publication.sequence || receipt.hash !== publication.hash || receipt.challenge !== publication.challenge
          || receipt.outcome !== result.outcome
          || ["protocol", "owner", "generation", "revision", "frame", "nonce"].some(key => receipt[key] !== frame[key]))
          throw new Error("UI input recovery observation is unconfirmed.");
        return receipt;
      } catch (error) {
        uncertain = true; warning(`UI input recovery observation is uncertain: ${error.message}`); throw error;
      } finally { recoveryWork--; }
    },
    negotiatePresentation() {
      if (!frame || negotiating || negotiated) return;
      negotiating = true;
      return frameReceipt("hello").then(() => {
        negotiated = true; negotiating = false;
        if (connected) { const initial = pending; pending = []; initial.forEach(send); }
      }).catch(error => warning(`Presentation negotiation failed: ${error.message}. No queued command was replayed.`));
    },
    presentationApplication(publication, supported) {
      if (!frame || !publication || publication.finished) return;
      publication.finished = true;
      const result = frameReceipt(supported ? "applied" : "unsupported", publication);
      if (boot && publication.sequence === 1) return result.then(async () => {
        const applied = await post(`${base}/production`, { ...boot, operation: supported ? "source-applied" : "error", code: "PKM_PRODUCTION_SOURCE" });
        if (applied.kind !== "production-source-applied") throw new Error("Production source acknowledgement is unknown.");
        const consumed = await post(`${base}/production`, { ...boot, operation: "source-consumed" });
        if (consumed.kind !== "production-source-consumed") throw new Error("Production source consumption is unknown.");
      });
      return result.catch(error => warning(`Presentation application was not settled: ${error.message}`));
    },
    presentationReplacement(relation) {
      return frameReceipt("replaced", relation);
    },
    presentationProjectionSettled(publication) {
      return frameReceipt("projection-settled", publication);
    },
  };
  const events = new EventSource(`${base}/events`);
  events.addEventListener("production", event => {
    if (!boot) throw new Error("Unexpected production control.");
    const value = JSON.parse(event.data), operation = value.operation;
    if (JSON.stringify(value.binding) !== JSON.stringify(boot) || !/^[a-f0-9]{64}$/.test(value.challenge)
      || productionUsed.has(operation) || !["restore", "role", "admit", "discard"].includes(operation))
      throw new Error("Production control is foreign or reused.");
    productionUsed.add(operation); productionWork++;
    productionTail = productionTail.then(async () => {
      await receiptTail;
      if (operation === "discard") {
        if (productionPhase !== "held") throw new Error("Production cleanup cannot roll back an adopted role.");
        productionPhase = "discarding"; retiring = true; events.close();
        location.replace(`${base}/production/${value.challenge}`); return;
      }
      if (operation === "restore") {
        if (productionPhase !== "held" || !productionUi) throw new Error("Production restore is unavailable.");
        await productionUi(value.snapshot);
      } else if (operation === "role") {
        if (productionPhase !== "held" || !productionUsed.has("restore") || !productionRole) throw new Error("Production role is unavailable.");
        await productionRole(); productionPhase = "role-ready";
      } else {
        if (productionPhase !== "role-ready" || !productionHealth) throw new Error("Production admission is unavailable.");
        productionPhase = "admitting"; productionHealth();
        await Promise.all(productionCommands); await commandAdmission; await receiptTail;
      }
      const receipt = await post(`${base}/production`, { ...boot, operation: operation + "-applied", challenge: value.challenge });
      if (receipt.kind !== "production-control-applied" || receipt.operation !== operation || receipt.challenge !== value.challenge)
        throw new Error("Production control owner acknowledgement is unknown.");
      const consumed = await post(`${base}/production`, { ...boot, operation: operation + "-consumed", challenge: value.challenge });
      if (consumed.kind !== "production-control-consumed" || consumed.operation !== operation || consumed.challenge !== value.challenge)
        throw new Error("Production control consumption is unknown.");
      if (operation === "admit") productionPhase = "active";
    }).catch(() => {
      uncertain = true; productionPhase = "unknown";
      globalThis.PkmWebviewApi.productionBoot.reportError();
    }).finally(() => { productionWork--; });
  });
  events.addEventListener("retirement", event => {
    const value = JSON.parse(event.data);
    if (!frame || retiring || !retirementProducer
      || Object.keys(value).sort().join() !== "challenge,identity,protocol,recovery,source,transaction,url"
      || value.protocol !== "pkm.presentation.ui-retirement/v1"
      || ["protocol", "owner", "generation", "revision", "frame", "nonce"].some(key => value.identity?.[key] !== frame[key])
      || !/^[a-f0-9]{64}$/.test(value.challenge)
      || value.url !== `${base}/retirement/${value.challenge}`)
      throw new Error("Source retirement delivery belongs to another document.");
    retiring = true;
    void Promise.resolve().then(() => retirementProducer(value)).then(() => {
      events.close();
      location.replace(value.url);
    }).catch(() => { uncertain = true; warning("Source retirement is unknown. No business actions were enabled."); });
  });
  events.addEventListener("open", () => {
    connected = true; started = true;
    document.getElementById("pkm-browser-connection")?.remove();
    const initial = pending; pending = [];
    initial.forEach(send);
  });
  events.addEventListener("message", event => {
    let data = JSON.parse(event.data), publication;
    if (data?.protocol === frame?.protocol && data.kind === "publication") {
      if (!frame || ["owner", "generation", "revision", "frame", "nonce"].some(key => data[key] !== frame[key])) {
        warning("Stale presentation publication rejected."); return;
      }
      publication = { sequence: data.sequence, hash: data.hash, identity: frame, kind: data.message.type,
        projection: data.projection, replacement: data.replacement,
        textCursor: data.textCursor, textCoverage: data.textCoverage };
      data = data.message;
    }
    const message = new MessageEvent("message", { data });
    if (publication) Object.defineProperty(message, "pkmPublication", { value: publication });
    hostMessages.add(message);
    window.dispatchEvent(message);
    hostMessages.delete(message);
  });
  events.addEventListener("receipt", event => {
    const value = JSON.parse(event.data);
    if (!frame || ["protocol", "owner", "generation", "revision", "frame", "nonce"].some(key => value[key] !== frame[key])) return;
    const pending = commandResults.get(value.sequence);
    if (!pending) return;
    commandResults.delete(value.sequence);
    if (value.kind === "handler-settled-not-task-completed") pending.resolve(value);
    else { uncertain = true; pending.reject(new Error("Handler outcome is uncertain; no command was replayed.")); }
  });
  events.addEventListener("host", event => {
    const value = JSON.parse(event.data);
    if (value.kind === "host-control") {
      if (!negotiated || !frame || ["protocol", "owner", "generation", "revision", "frame", "nonce"].some(key => value[key] !== frame[key])
        || value.message?.type !== "host-dialog" || value.message.protocol !== "pkm.presentation.host-dialog/v1"
        || !["pick", "message"].includes(value.message.kind) || typeof value.message.requestId !== "string"
        || !Number.isSafeInteger(value.sequence) || value.sequence < 1 || !/^[a-f0-9]{64}$/.test(value.hash)
        || dialogIds.has(value.message.requestId) || dialogIds.size >= 4096) {
        warning("Stale or unsupported host dialog rejected."); return;
      }
      dialogIds.add(value.message.requestId);
      dialogWork++;
      dialogs = dialogs.then(() => showDialog({ ...value.message.payload, id: value.message.requestId, kind: value.message.kind }, value))
        .then(() => { dialogWork--; }, error => { uncertain = true; warning(`PKM host dialog outcome is uncertain: ${error.message}`); });
    } else if (value.dialog) {
      dialogWork++;
      dialogs = dialogs.then(() => {
        if (document.body) return showDialog(value.dialog);
        return new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true })).then(() => showDialog(value.dialog));
      }).then(() => { dialogWork--; }, error => { uncertain = true; warning(`PKM host prompt failed: ${error.message}`); });
    } else if (value.error) warning(value.error);
    else if (value.reload) location.reload();
    else if (value.navigate && ["/pkm/panel", "/pkm/chat", "/pkm/applications"].includes(value.navigate)) {
      if (parent !== window && !value.newTab) {
        parent.postMessage({ type: "pkm-browser-navigate", surface: value.navigate.slice("/pkm/".length), state: value.state }, location.origin);
        return;
      }
      if (value.state) {
        try {
          const targetKey = `pkm:${location.origin}:${value.navigate}:view-state`;
          const previous = JSON.parse(sessionStorage.getItem(targetKey) || "null");
          sessionStorage.setItem(targetKey, JSON.stringify({ ...previous, ...value.state }));
        } catch (error) { warning(`PKM navigation state could not be saved: ${error.message}`); return; }
      }
      if (value.newTab) {
        warning("Open the requested PKM interface:");
        const link = document.createElement("a"); link.href = value.navigate; link.target = "_blank"; link.rel = "noopener";
        link.textContent = value.navigate.endsWith("chat") ? "Open Chat" : "Open PKM panel";
        document.getElementById("pkm-browser-connection")?.append(link);
      }
      else location.assign(value.navigate);
    }
  });
  events.addEventListener("error", () => {
    connected = false;
    warning("The PKM connection was interrupted. In-flight changes are not replayed. Reload if the session has expired.");
  });
  window.addEventListener("pagehide", () => {
    events.close();
    if (retiring) return;
    void fetch(`${base}/close`, { method: "POST", keepalive: true, credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-PKM-CSRF": csrf }, body: "{}" })
      .catch(error => console.error("PKM browser view detach was not confirmed.", error));
  }, { once: true });
  document.addEventListener("DOMContentLoaded", () => {
    document.body.classList.add("vscode-dark");
  });
})();
