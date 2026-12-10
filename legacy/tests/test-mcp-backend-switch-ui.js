const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("MCP component rows expand in place and the optional setup wizard stays out of daily settings", async t => {
  const { chromium } = require("playwright");
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:960, height:800 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<main id="detail"></main>');
  await page.addStyleTag({ path:join(__dirname, "../src/webview/panel.css") });
  await page.addStyleTag({ content:"body{margin:8px;--muted:#999;--border:#444;--panel:#222;--text:#ddd;--input:#333;--accent:#69f;--bg:#181818;background:var(--bg);color:var(--text);font:13px sans-serif}*{transition:none!important}" });
  const strings = require("../resources/locales/en.json").strings;
  await page.evaluate(strings => {
    window.sent = [];
    window.state = { tab:"mcp" };
    window.vscode = { getState:() => ({}), setState:() => {}, postMessage:value => sent.push(value) };
    window.ask = (command, payload) => sent.push({ command, ...payload });
    window.helpText = en => en;
    window.t = (key, params = {}) => (strings[key] || key).replace(/\{(\w+)\}/g, (_, name) => params[name] ?? "");
    window.esc = value => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    window.uiIcon = () => "";
    window.settingsTabBar = window.languageOptionsHtml = () => "";
    window.selectSettingsSubtab = window.applySettingsSubtab = () => {};
  }, strings);
  const core = readFileSync(join(__dirname, "../src/webview/panel/00-core.js"), "utf8");
  await page.addScriptTag({ content:core.slice(core.indexOf("function captureRefreshInputs("), core.indexOf("function updateLoadingProgress(")) });
  await page.addScriptTag({ path:join(__dirname, "../src/webview/panel/50-mcp.js") });
  await page.evaluate(() => {
    renderMcpDashboard = renderLoadProfiling = renderMcpLifecycle = () => "";
    window.fixture = {
      installed:false, automaticSetup:{state:"ready"},
      mcpPython:{valid:true, path:'/python/<script>window.unsafe=1</script>/"quoted"/' + "long/".repeat(30), version:"3.12", source:"configured"},
      mcpRuntime:{healthy:true, exists:true, registered:true, python:"/runtime/bin/python", version:"3.12"},
      clientRegistration:{vscode:{definitionAvailable:true}}
    };
    mcpStatusCache = fixture;
    renderMcpPane(fixture);
  });
  const table = page.locator(".mcp-component-table");
  assert.deepEqual(await table.locator("thead th").allTextContents(), ["Item", "Status", "Actions"]);
  assert.equal(await table.locator(".mcp-component-row").count(), 3);
  assert.equal(await table.locator(".mcp-component-details:visible").count(), 0);
  assert.equal(await page.getByText("Why run this?", {exact:true}).count(), 0);
  assert.equal(await page.locator("#mcp-setup-wizard").count(), 0, "returning users do not get an automatic wizard");
  assert.equal(await page.locator("#detail .pkm-getting-started").count(), 0, "General Setting does not show onboarding");
  assert.equal(await page.getByRole("button", {name:"Create your first Note",exact:true}).count(), 0);
  assert.equal(await page.locator("#mcp-account-registration,#mcp-cfg-code,#mcp-copilot-registration").count(), 0,
    "client definition previews and account registration are absent from daily settings");
  assert.equal(await page.evaluate(() => renderIntegrationGuide({firstRunGuide:{visible:false}})), "");
  assert.match(await page.evaluate(() => renderIntegrationGuide({firstRunGuide:{visible:true, step:"python"}})), /openMcpSetupWizard/);
  const toggle = page.locator("#mcp-component-python-toggle");
  await toggle.focus(); await page.keyboard.press("Enter");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  const details = page.locator("#mcp-component-python-details");
  assert.equal(await details.isVisible(), true);
  assert.equal(await details.locator("td").getAttribute("colspan"), "3");
  assert.equal(await toggle.evaluate(node => node.closest("tr").nextElementSibling.id), "mcp-component-python-details");
  assert.equal(await table.locator("script").count(), 0);
  assert.equal(await page.evaluate(() => window.unsafe), undefined);
  const input = page.locator("#mcp-python-path");
  assert.match(await input.inputValue(), /<script>window.unsafe=1<\/script>\/"quoted"/);
  await input.fill("/unsaved/python");
  await page.evaluate(() => renderMcpPane(fixture));
  assert.equal(await input.inputValue(), "/unsaved/python", "refresh preserves an unfinished configuration edit");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true", "refresh preserves expanded rows");
  assert.equal(await page.evaluate(() => sent.length), 0, "expansion and refresh do not trigger maintenance");
  await table.locator(".mcp-component-row").nth(1).locator("td").first().click();
  assert.equal(await details.isVisible(), false, "clicking the status area toggles only the adjacent details");
  await table.getByRole("button", {name:"Configure", exact:true}).click();
  await input.waitFor({state:"visible"});
  await page.waitForFunction(() => document.activeElement?.id === "mcp-python-path");
  await table.getByRole("button", {name:"List Pythons", exact:true}).click();
  assert.deepEqual(await page.evaluate(() => sent), [{command:"mcpDetectPython"}]);
  assert.equal(await details.isVisible(), true, "an action click does not bubble into the row toggle");
  await page.evaluate(() => renderMcpPythonCandidates({candidates:[{path:"/detected/python",version:"3.12",valid:true}]}));
  assert.equal(await page.locator("#mcp-python-candidates").isVisible(), true);
  await toggle.click();
  await page.evaluate(() => renderMcpPythonResult({valid:false,error:"Python validation failed"}));
  assert.equal(await details.isVisible(), true, "validation errors are not hidden in collapsed details");
  assert.match(await page.locator("#mcp-python-status").innerText(), /Python validation failed/);
  for (const width of [320,960]) {
    await page.setViewportSize({width,height:800});
    for (const direction of ["ltr","rtl"]) {
      await page.evaluate(direction => { document.documentElement.dir = direction; }, direction);
      assert.equal(await table.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true, `${width}px ${direction}: table and expanded paths fit`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
  }
  await table.getByRole("button", {name:"Repair / Reinstall"}).click();
  assert.equal(await page.locator("#mcp-component-runtime-details").isVisible(), true);
  assert.equal(await page.evaluate(() => sent.filter(item => item.command === "mcpRepairRuntime").length), 1);
  await page.evaluate(() => { setMcpComponentExpanded("runtime",false); openMcpSetup("progress"); });
  await page.waitForFunction(() => document.activeElement?.id === "mcp-runtime-status");
  const before = await page.evaluate(() => sent.length);
  const launcher = page.getByRole("button", {name:"Setup wizard",exact:true});
  await launcher.click();
  const wizard = page.getByRole("dialog", {name:"Getting started",exact:true});
  assert.equal(await wizard.isVisible(), true);
  assert.equal(await wizard.getByRole("button", {name:"Create your first Note",exact:true}).isVisible(), true);
  assert.equal(await wizard.getByText("Optional: connect AI tools with MCP", {exact:true}).isVisible(), true);
  const wizardBounds = await wizard.boundingBox();
  assert(Math.abs(wizardBounds.x * 2 + wizardBounds.width - 960) <= 2, "wizard is centered in the viewport");
  assert.equal(await wizard.locator("li").count(), 4);
  assert.equal(await wizard.getByRole("button", {name:"Back",exact:true}).count(), 0);
  await page.evaluate(() => renderMcpPane(fixture));
  assert.equal(await wizard.isVisible(), true, "background settings refresh does not destroy an open wizard");
  await wizard.getByRole("button", {name:"Next",exact:true}).click();
  const connect = page.getByRole("dialog", {name:"Connect your assistant"});
  assert.equal(await connect.locator("#mcp-account-registration").isVisible(), true);
  assert.equal(await connect.locator("#mcp-register-copilot-user").isDisabled(), true, "missing runtime setup cannot register a client");
  await connect.getByRole("button", {name:"Back",exact:true}).click();
  await page.keyboard.press("Escape");
  await page.locator("#mcp-setup-wizard").waitFor({state:"detached"});
  assert.equal(await launcher.evaluate(node => node === document.activeElement), true, "closing returns focus even if settings refreshed");
  assert.equal(await page.evaluate(() => sent.length), before, "reading, backing out or dismissing the wizard never applies setup");
  await launcher.click();
  await page.getByRole("dialog").getByRole("button", {name:"Next",exact:true}).click();
  await page.getByRole("dialog").getByRole("button", {name:"Continue setup",exact:true}).click();
  await page.locator("#mcp-setup-wizard").waitFor({state:"detached"});
  await page.waitForFunction(() => document.activeElement?.id === "mcp-regenerate-server-code");
  assert.equal(await page.evaluate(() => sent.length), before, "Continue navigates to the required setup control, not a maintenance command");
  await page.evaluate(() => {
    fixture.installed = true;
    fixture.combinedRegistry = JSON.stringify({servers:{pkm:{command:"/runtime/bin/python",args:["/server/<unsafe>.py"],env:{KEEP:"yes"}}}});
    fixture.clientRegistration.copilot = {state:"matching",path:"/account/<unsafe>/mcp-config.json",detail:"Client discovery is separate."};
    renderMcpPane(fixture);
    openMcpSetup("client");
  });
  await page.locator("#mcp-wizard-definition").waitFor({state:"visible"});
  assert.equal(await page.locator("#detail #mcp-account-registration,#detail #mcp-cfg-code").count(), 0);
  assert.match(await page.locator("#mcp-cfg-code").textContent(), /<unsafe>/);
  assert.equal(await page.locator("#mcp-copy-copilot-cfg").isEnabled(), true);
  const snippet = JSON.parse(await page.locator("#mcp-copilot-cfg-code").textContent());
  assert.equal(snippet.mcpServers.pkm.type, "local");
  assert.deepEqual(snippet.mcpServers.pkm.tools, ["*"]);
  assert.deepEqual(snippet.mcpServers.pkm.env, {KEEP:"yes"});
  await page.evaluate(() => {
    window.copied = "";
    Object.defineProperty(navigator, "clipboard", {configurable:true, value:{writeText:async text => { window.copied = text; }}});
  });
  await page.locator("#mcp-copy-copilot-cfg").click();
  assert.deepEqual(await page.evaluate(() => JSON.parse(window.copied)), snippet, "copying uses the wizard's actual generated CLI configuration");
  assert.match(await page.locator("#mcp-copilot-registration-status").innerText(), /matching/);
  assert.equal(await page.locator("#mcp-setup-wizard unsafe").count(), 0, "paths are displayed as escaped text");
  await page.setViewportSize({width:320,height:640});
  assert.equal(await page.locator("#mcp-setup-wizard").evaluate(node => node.scrollWidth <= node.clientWidth), true,
    "registration instructions and snippets fit the narrow wizard");
  await page.locator("#mcp-register-copilot-user").click();
  assert.equal(await page.evaluate(() => sent.filter(item => item.command === "registerCopilotMcp").length), 1,
    "registration remains an explicit host-reviewed action");
  await page.evaluate(() => {
    fixture.clientRegistration.copilot.state = "updated";
    renderMcpPane(fixture);
    completeMcpUiAction("Client configuration updated; verify discovery separately.");
  });
  assert.match(await page.locator("#mcp-copilot-registration-status").innerText(), /updated/);
  assert.match(await page.locator("#mcp-wizard-notice").innerText(), /Client configuration updated/);
  await page.keyboard.press("Escape");
  await page.locator("#mcp-setup-wizard").waitFor({state:"detached"});
  await page.evaluate(() => {
    fixture.current = true; fixture.store = {valid:true};
    openMcpSetupWizard(1);
  });
  await page.getByRole("dialog").getByRole("button", {name:"Finish",exact:true}).click();
  await page.locator("#mcp-setup-wizard").waitFor({state:"detached"});
  assert.equal(await page.locator("#mcp-account-registration").count(), 0, "finishing does not reopen client setup");
  await page.evaluate(() => openMcpSetupWizard());
  await page.getByRole("dialog").getByRole("button", {name:"Create your first Note",exact:true}).click();
  await page.locator("#mcp-setup-wizard").waitFor({state:"detached"});
  assert.equal(await page.evaluate(() => sent.filter(item => item.command === "createKnowledgeItem").length), 1,
    "first Note creation closes the modal and uses the existing explicit command exactly once");
  await page.evaluate(() => openMcpSetupWizard());
  await page.getByRole("dialog").getByText("Optional: connect AI tools with MCP", {exact:true}).click();
  await page.getByRole("dialog").getByRole("button", {name:"Review client connection",exact:true}).click();
  await page.locator("#mcp-wizard-definition").waitFor({state:"visible"});
  await page.keyboard.press("Escape");
  await page.locator("#mcp-setup-wizard").waitFor({state:"detached"});
  assert.deepEqual(errors, []);
});

test("missing relay roles have exact diagnostics and an explicit connection-only recovery action", () => {
  const sent = [], slot = { innerHTML:"", contains:() => false };
  let onMessage;
  const ui = { state:{tab:"mcp"}, window:{addEventListener:(_, listener) => { onMessage = listener; }},
    vscode:{getState:() => ({}), postMessage:value => sent.push(value)}, helpText:en => en, esc:String,
    document:{getElementById:() => slot}, setTimeout:() => 1, clearTimeout() {} };
  vm.createContext(ui);
  vm.runInContext(readFileSync(join(__dirname, "../src/webview/panel/50-mcp.js"), "utf8"), ui);
  const active = { mode:"original", version:"3.0.0", generation:"old", backendPid:100, phase:"accepting",
    inFlight:0, uncertain:0, backgroundActive:0, backgroundUncertain:0 };
  const candidates = [{ generation:"next", mode:"bundled-v5", version:"3.0.3", runtimeBuild:"b".repeat(64), compatible:true }];
  ui.requestMcpBackend("Read");
  onMessage({ data:{ command:"mcpBackendSwitchResult", data:{ requestId:1, active, candidates,
    serviceId:"service", error:"relayUnverified", missingRelays:["chat"], participants:2 } } });
  ui.selectMcpBackend("next");
  assert.match(slot.innerHTML, /data-status="workbench"[^>]*aria-label="Workbench: Live connection verified\./);
  assert.match(slot.innerHTML, /data-status="chat"[^>]*aria-label="PKM Chat: Not connected in one or more windows\./);
  assert.match(slot.innerHTML, /id="mcp-backend-connect"/);
  assert.match(slot.innerHTML, /Other windows may need reconnection/);
  assert.equal((slot.innerHTML.match(/data-status="chat"/g) || []).length, 1);
  assert.doesNotMatch(slot.innerHTML, /Connection & safety details|<p>|<ul>/);
  assert.match(slot.innerHTML, /id="mcp-backend-apply"[^>]*disabled/);
  ui.requestMcpBackend("Connect");
  assert.equal(sent.at(-1).command, "mcpBackendSwitchConnect");
  assert.equal(sent.at(-1).generation, undefined, "Connection recovery cannot carry a switch target");
  onMessage({ data:{ command:"mcpBackendSwitchResult", data:{ requestId:2, active, candidates,
    serviceId:"service", missingRelays:[], participants:1 } } });
  assert.doesNotMatch(slot.innerHTML, /id="mcp-backend-apply"[^>]*disabled/);
  assert(sent.every(message => message.command !== "mcpBackendSwitchApply"), "A verified connection never auto-switches");
});

test("connection lights stay compact, keyboard-inspectable and distinguish unknown, blocked and verified state", async t => {
  const { chromium } = require("playwright");
  const ui = { state:{tab:"mcp"}, window:{}, vscode:{getState:() => ({})}, helpText:en => en,
    esc:value => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;") };
  vm.createContext(ui);
  vm.runInContext(readFileSync(join(__dirname, "../src/webview/panel/50-mcp.js"), "utf8"), ui);
  const browser = await chromium.launch({ headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{ width:320, height:640 } });
  const render = async data => {
    ui.fixture = data;
    vm.runInContext('mcpBackendView = fixture; mcpBackendSelection = "next";', ui);
    await page.setContent(ui.renderMcpBackendSwitch());
    await page.addStyleTag({ path:join(__dirname, "../src/webview/panel.css") });
    await page.addStyleTag({ content:"body{margin:8px;--muted:#999;--border:#444;--panel:#222;--text:#ddd;--input:#333;--accent:#69f;--bg:#181818;background:var(--bg);color:var(--text)}.mcp-backend-switch .tbtn{transition:none}" });
  };
  await render({});
  const indicators = page.locator(".mcp-backend-indicators");
  assert.equal(await indicators.getByRole("img").count(), 4);
  assert.equal(await indicators.locator(".mcp-status-good").count(), 0, "missing observations are never presented as healthy");
  const active = { mode:"original", version:"3.0.0", generation:"old", backendPid:100, phase:"accepting",
    inFlight:0, uncertain:0, backgroundActive:0, backgroundUncertain:0 };
  const candidates = [{ generation:"next", mode:"bundled-v5", version:"3.0.3", compatible:true }];
  await render({ active, candidates, error:"relayUnverified", missingRelays:["chat"], participants:2 });
  assert.equal(await indicators.innerText(), "Workbench\nPKM Chat\nTasks\nSwitch\nReconnect");
  assert.equal(await page.locator("p,ul,.mcp-backend-advanced").count(), 0);
  const workbench = indicators.locator('[data-status="workbench"]');
  const chat = indicators.locator('[data-status="chat"]');
  assert.equal(await workbench.locator(".mcp-status-good").count(), 1);
  assert.equal(await chat.locator(".mcp-status-warn").count(), 1);
  await chat.focus();
  assert.equal(await chat.evaluate(node => node === document.activeElement), true);
  assert.equal(await chat.getAttribute("title"), await chat.getAttribute("aria-label"));
  const colors = await indicators.locator(".mcp-status-dot").evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
  assert.notEqual(colors[0], colors[1], "verified and disconnected states have different colors");
  for (const width of [320, 960]) {
    await page.setViewportSize({ width, height:640 });
    for (const dir of ["ltr", "rtl"]) {
      await page.evaluate(value => { document.documentElement.dir = value; }, dir);
      assert.equal(await indicators.evaluate(node => node.scrollWidth <= node.clientWidth), true, `${width}px ${dir}: status indicators fit`);
      assert((await indicators.boundingBox()).height <= 70, "status indicators replace paragraphs with at most two compact rows");
    }
  }
  assert.equal(await page.locator("#mcp-backend-apply").isDisabled(), true);
  await render({ active, candidates, missingRelays:[] });
  assert.equal(await indicators.locator(".mcp-status-good").count(), 4);
  assert.equal(await page.locator("#mcp-backend-apply").isDisabled(), false);
  const { themes, applyTheme } = require("./ui-theme-fixtures");
  const rgb = hex => `rgb(${hex.slice(1).match(/../g).map(value => parseInt(value, 16)).join(", ")})`;
  for (const [theme, tokens] of Object.entries(themes)) {
    await render({ active, candidates, error:"relayUnverified", missingRelays:["chat"] });
    await applyTheme(page, theme);
    await page.emulateMedia({ reducedMotion:"reduce" });
    const reconnect = page.locator("#mcp-backend-connect"), apply = page.locator("#mcp-backend-apply");
    const style = await reconnect.evaluate(node => {
      const css = getComputedStyle(node);
      return { background:css.backgroundColor, foreground:css.color, border:css.borderTopWidth,
        height:node.getBoundingClientRect().height, padding:parseFloat(css.paddingInlineStart) };
    });
    assert.equal(style.background, rgb(tokens.secondary), `${theme}: secondary action uses the VS Code button theme`);
    assert.equal(style.foreground, rgb(tokens.secondaryForeground));
    assert.equal(style.border, "2px", "button boundaries are visibly defined");
    assert(style.height >= 32 && style.padding >= 14, "buttons have a generous, consistent hit area");
    const disabled = await apply.evaluate(node => {
      const css = getComputedStyle(node); return { background:css.backgroundColor, foreground:css.color, opacity:css.opacity, filter:css.filter };
    });
    assert.equal(disabled.background, rgb(tokens.secondary), "disabled primary buttons lose the active action fill");
    assert.equal(disabled.foreground, rgb(tokens.muted));
    assert.equal(disabled.opacity, "1", "disabled text is not faded twice");
    assert.equal(disabled.filter, "none");
    await reconnect.focus();
    assert.equal(await reconnect.evaluate(node => getComputedStyle(node).outlineWidth), "2px");
    await page.evaluate(() => { document.documentElement.style.setProperty("--vscode-button-secondaryHoverBackground", "#545454"); });
    await reconnect.hover();
    assert.equal(await reconnect.evaluate(node => getComputedStyle(node).backgroundColor), "rgb(84, 84, 84)");
    await page.mouse.move(0, 0);
    await render({ active, candidates, missingRelays:[] });
    await applyTheme(page, theme);
    assert.equal(await apply.evaluate(node => getComputedStyle(node).backgroundColor), rgb(tokens.focus), `${theme}: enabled primary uses the VS Code primary fill`);
    assert.equal(await apply.evaluate(node => getComputedStyle(node).fontWeight), "400", "primary actions do not use a nonstandard bold treatment");
  }
  await render({ active:{ ...active, uncertain:1 }, candidates, missingRelays:[], outcome:"unknownOutcome",
    detail:'Unconfirmed <script>window.__unsafe=true</script> "result"' });
  assert.equal(await indicators.locator(".mcp-status-bad").count(), 2);
  assert.match(await indicators.locator('[data-status="switch"]').getAttribute("aria-label"), /do not retry or replay/);
  assert.equal(await page.locator("#mcp-backend-apply").isDisabled(), true);
  assert.equal(await page.locator("script").count(), 0);
  assert.equal(await page.evaluate(() => window.__unsafe), undefined);
});

test("Settings keeps selection separate from manager observations and locks unknown outcomes", () => {
  const first = "53e6cab2-f06f-47e7-9e45-03c7c19335ac";
  const second = "41ca1427-cc2a-4654-ab68-3844434b6124";
  const serviceId = "50ea9a20-9c4a-48ba-8abe-4bc2891bc574";
  const candidates = [
    { mode: "original", version: "2.19.0", generation: first, runtimeBuild: "a".repeat(64), compatible: true },
    { mode: "bundled-v5", version: "0.1.0", generation: second, runtimeBuild: "b".repeat(64), compatible: true },
  ];
  const sent = [], slot = { innerHTML: "", contains: () => false };
  let onMessage;
  const ui = {
    state: { tab: "mcp" },
    window: { addEventListener: (_, listener) => { onMessage = listener; } },
    vscode: { getState: () => ({}), postMessage: value => sent.push(value) },
    helpText: en => en, esc: value => String(value),
    document: { getElementById: () => slot },
    setTimeout: () => 1, clearTimeout: () => {},
  };
  vm.createContext(ui);
  vm.runInContext(readFileSync(join(__dirname, "../src/webview/panel/50-mcp.js"), "utf8"), ui);
  const active = (generation, phase = "accepting", backendPid = 100) => ({
    ...candidates.find(item => item.generation === generation),
    generation, phase, backendPid, inFlight: 0, uncertain: 0, backgroundActive: 0, backgroundUncertain: 0,
  });

  const reply = (requestId, data) => onMessage({ data: { command: "mcpBackendSwitchResult", data: { requestId, ...data } } });
  const applyDisabled = () => /id="mcp-backend-apply"[^>]*disabled/.test(slot.innerHTML);
  ui.requestMcpBackend("Read");
  reply(1, { error: "unbound" });
  assert.match(slot.innerHTML, /native pkm provider/);
  assert(applyDisabled());
  ui.requestMcpBackend("Read");
  reply(2, { active: active(first), serviceId, candidates });
  ui.selectMcpBackend(second);
  assert.equal(sent.length, 2, "Selecting a target does not send anything to the host.");
  assert.match(slot.innerHTML, /PKM MCP · Accepting calls<\/strong>\s*<small>v2\.19\.0/);
  assert.match(slot.innerHTML, /PKM MCP · v0\.1\.0<\/option>/);
  const visible = slot.innerHTML.replace(/<details[\s\S]*?<\/details>/g, "").replace(/<[^>]*>/g, "");
  assert(!visible.includes(first));
  assert(!visible.includes("a".repeat(64)));
  assert.match(slot.innerHTML, /<details[^>]*>\s*<summary>Diagnostic details/);
  assert(!applyDisabled());
  ui.requestMcpBackend("Apply");
  ui.requestMcpBackend("Apply");
  assert.equal(sent.length, 3, "Duplicate apply cannot dispatch while pending.");
  assert.equal(sent[2].generation, second);
  assert.equal(sent[2].activeGeneration, first);
  assert.equal(sent[2].runtimeBuild, "b".repeat(64), "Display versions never replace the exact switch digest.");
  reply(2, { error: "unbound" });
  reply(3, { active: active(first, "draining"), serviceId, progress: true });
  assert.match(slot.innerHTML, /PKM MCP · Draining calls<\/strong>\s*<small>v2\.19\.0/);
  assert(applyDisabled());
  reply(3, { active: active(second, "accepting", 200), serviceId, candidates, outcome: "completed" });
  assert.match(slot.innerHTML, /PKM MCP · Accepting calls<\/strong>\s*<small>v0\.1\.0/);
  assert.match(slot.innerHTML, /confirmed completion/);
  ui.selectMcpBackend(first);
  ui.requestMcpBackend("Apply");
  assert.equal(sent[3].activePid, 200);
  assert.doesNotMatch(slot.innerHTML, /confirmed completion/,
    "A new switch must not report the previous switch as completed while the current result is pending.");
  reply(4, { active: active(second, "accepting", 200), serviceId, candidates, outcome: "unknownOutcome" });
  assert.match(slot.innerHTML, /do not retry or replay/);
  assert(applyDisabled());
  assert.equal(sent.length, 4);
});

test("Reloaded Settings automatically follows backend startup, failures and recovery without user refresh", () => {
  const sent = [], timers = new Map(), slot = { innerHTML: "", contains: () => false };
  let onMessage, timerId = 0;
  const ui = {
    state: { tab: "mcp" },
    window: { addEventListener: (_, listener) => { onMessage = listener; } },
    vscode: { getState: () => ({}), postMessage: value => sent.push(value) },
    helpText: en => en, esc: value => String(value).replace(/</g, "&lt;"),
    document: { getElementById: () => slot },
    tabCacheIsFresh: () => true, ask: () => {},
    setTimeout: (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout: id => timers.delete(id),
  };
  vm.createContext(ui);
  vm.runInContext(readFileSync(join(__dirname, "../src/webview/panel/50-mcp.js"), "utf8"), ui);
  vm.runInContext("mcpStatusCache = {}; renderMcpPane = () => refreshMcpBackendSection();", ui);
  const reply = data => onMessage({ data: { command: "mcpBackendSwitchResult",
    data: { requestId: sent.at(-1).requestId, ...data } } });
  const advance = delay => {
    const entry = [...timers.entries()].find(([, timer]) => timer.delay === delay);
    assert(entry, `Expected a ${delay}ms timer`);
    timers.delete(entry[0]);
    entry[1].callback();
  };
  ui.showMcpTab();
  assert.match(slot.innerHTML, /Loading backend status/);
  assert.doesNotMatch(slot.innerHTML, /MCP version Not verified/);
  assert.equal(sent.length, 1);
  ui.showMcpTab();
  assert.equal(sent.length, 1, "Opening Settings twice does not duplicate the pending status request.");
  reply({ error: "notAdmitted" });
  assert.match(slot.innerHTML, /Backend not started/);
  assert.doesNotMatch(slot.innerHTML, /<span>MCP version/);
  const notStartedMarkup = slot.innerHTML;
  advance(10_000);
  assert.equal(slot.innerHTML, notStartedMarkup, "Background reads do not introduce loading text or toggle controls.");
  assert.equal(sent.length, 2, "Backend startup is checked automatically.");
  reply({ active: { mode: "original", version: "2.19.0", phase: "accepting", backendPid: 100,
    generation: "original", runtimeBuild: "a".repeat(64), inFlight: 0, uncertain: 0, backgroundUncertain: 0 } });
  assert.match(slot.innerHTML, /<small>v2\.19\.0<\/small>/);
  const stable = { active: { mode: "original", version: "2.19.0", phase: "accepting", backendPid: 100,
    generation: "original", runtimeBuild: "a".repeat(64), inFlight: 0, uncertain: 0, backgroundUncertain: 0 } };
  let writes = 0, markup = slot.innerHTML;
  Object.defineProperty(slot, "innerHTML", { get: () => markup, set: value => { writes++; markup = value; } });
  advance(30_000);
  reply(stable);
  assert.equal(writes, 0, "Identical status never replaces DOM or collapses diagnostic details.");
  assert.doesNotMatch(markup, /Reading manager status/);
  advance(30_000);
  reply({ error: "busy" });
  assert.equal(writes, 0, "A concurrent host operation does not replace known status with a transient busy state.");
  ui.document.hidden = true;
  const beforeHidden = sent.length;
  advance(30_000);
  assert.equal(sent.length, beforeHidden, "Hidden windows do not query the host.");
  ui.document.hidden = false;
  advance(30_000);
  reply({ error: "loadingFailed", detail: "Admission denied <root>" });
  assert.match(slot.innerHTML, /Backend status failed/);
  assert.match(slot.innerHTML, /Admission denied &lt;root>/);
  advance(10_000);
  advance(30_000);
  assert.match(slot.innerHTML, /Manager status could not be verified/);
  advance(10_000);
  reply({ active: { mode: "bundled-v5", version: "0.1.0", phase: "accepting", backendPid: 100,
    generation: "v5", runtimeBuild: "b".repeat(64), inFlight: 0, uncertain: 0, backgroundUncertain: 0 } });
  assert.match(slot.innerHTML, /<small>v0\.1\.0<\/small>/);
  assert(sent.every(message => message.command === "mcpBackendSwitchRead"), "Automatic updates never start or switch a backend.");
  ui.state.tab = "notes";
  const beforeLeaving = sent.length;
  advance(30_000);
  assert.equal(sent.length, beforeLeaving, "Polling stops after leaving Settings.");
  ui.state.tab = "mcp";
  ui.showMcpTab();
  reply({ outcome: "unknownOutcome" });
  assert.equal(timers.size, 0, "Unknown switch outcomes still require explicit review; no operation is replayed.");
});
