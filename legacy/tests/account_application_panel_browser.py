"""Canonical source panel, served by the reviewed actual account Node owner."""
import json
import sys
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

input_path = Path(sys.argv[1])
fixture = json.loads(input_path.read_text())
commands = []
errors = []
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    try:
        page = browser.new_page(viewport={"width": 1440, "height": 1000})
        page.on("pageerror", lambda error: errors.append(str(error)))

        def request_seen(request):
            if request.method == "POST" and "/message" in request.url:
                message = request.post_data_json
                if message.get("command"):
                    commands.append(message["command"])
                if message.get("command") == "webviewDiagnostic" and message.get("kind") != "heartbeat":
                    errors.append(message)

        page.on("request", request_seen)
        page.add_init_script("""
          window.panelProofErrors = [];
          window.panelProofBackends = [];
          window.addEventListener('message', event => {
            const m = event.data;
            if (!m || typeof m !== 'object') return;
            if (m.command === 'aiBackends') window.panelProofBackends.push(m.data);
            if (m.command === 'accountApplicationError' || m.command?.endsWith('Failed') ||
                m.data?.error || m.error)
              window.panelProofErrors.push({command:m.command,error:m.error || m.data?.error});
          });
        """)
        page.goto(fixture["connection"]["origin"] + "/pkm/")
        page.wait_for_load_state("networkidle")
        page.get_by_label("Access token").fill(fixture["connection"]["token"])
        page.get_by_role("button", name="Connect", exact=True).click()
        page.wait_for_url("**/pkm/panel")
        workspace = page
        expect(workspace.locator("#pkm-view-panel iframe")).to_be_visible()
        page = workspace.locator("#pkm-view-panel iframe").element_handle().content_frame()
        expect(page.locator("#workspace-shell")).to_be_visible(timeout=20000)
        assert page.evaluate("""async () => {
          const fonts = await document.fonts.load('16px codicon', '\\uea60');
          return fonts.length > 0 && fonts.every(font => font.status === 'loaded');
        }"""), "Canonical browser Codicon font must load, not render missing-glyph boxes."

        def assert_clean():
            observed = errors + page.evaluate("window.panelProofErrors")
            observed += page.locator('[role="alert"]:visible').all_text_contents()
            assert not observed, observed

        def open_item(name):
            row = page.locator("#item-list .li").filter(has_text=name).first
            for _ in range(10):
                if row.is_visible():
                    break
                folder = page.locator(".tree-cat-hdr[aria-expanded=false]:visible").first
                expect(folder).to_be_visible()
                folder.click()
                page.wait_for_timeout(100)
            row.click()
            expect(page.locator("#detail")).to_contain_text(name)

        page.locator('.workspace-button[data-workspace="help"]').click()
        expect(page.locator(".pkm-help-content")).to_contain_text("Your practical guide to PKM")
        expect(page.locator(".pkm-help-toc a")).to_have_count(14)
        assert_clean()
        page.locator('.workspace-button[data-workspace="settings"]').click()
        expect(page.locator('.tab[data-tab="githubSync"]')).to_be_enabled()
        expect(page.locator("#detail")).to_contain_text("Original browser Sync target")
        expect(page.locator("#detail")).to_contain_text("not proof that a Sync worker is running")
        expect(page.get_by_role("button", name="Refresh GitHub Sync", exact=True)).to_be_enabled()
        expect(page.get_by_role("button", name="Import Knowledge", exact=True)).to_be_disabled()
        page.get_by_role("button", name="Refresh GitHub Sync", exact=True).click()
        expect(page.get_by_role("button", name="Refresh GitHub Sync", exact=True)).to_be_enabled()
        assert_clean()
        page.locator('.workspace-button[data-workspace="knowledge"]').click()
        expect(page.locator('.tab[data-tab="notes"]')).to_be_visible()
        page.locator('.tab[data-tab="notes"]').click()
        expect(page.locator("#item-list")).to_contain_text("browser-note")
        assert_clean()
        open_item("browser-note")
        page.locator('#detail [onclick^="openMarkdownItem"]').click()
        expect(page.locator("#note-form")).to_be_visible()
        page.locator("#note-content").fill("# SOURCE_BROWSER_NOTE_SAVE\n")
        page.locator('[onclick="saveNote()"]').click()
        expect(page.locator("#note-form")).to_be_hidden()
        expect(page.locator("#detail")).to_contain_text("SOURCE_BROWSER_NOTE_SAVE")
        assert_clean()
        refresh = page.locator('[onclick="doReload()"]')
        if not refresh.is_visible():
            page.locator("#more-btn").click()
        refresh.click()
        expect(refresh).to_be_enabled()
        expect(page.locator("#detail")).to_contain_text("SOURCE_BROWSER_NOTE_SAVE")
        page.locator('[data-note-view="table"]').click()
        expect(page.locator("#note-todo")).to_contain_text("Read only.")
        expect(page.locator("[data-todo-new]")).to_have_count(0)
        page.locator('[data-note-view="markdown"]').click()

        page.locator('.tab[data-tab="skills"]').click()
        expect(page.locator("#item-list")).to_contain_text("browser-skill")
        open_item("browser-skill")
        page.locator('#detail [onclick^="openMarkdownItem"]').click()
        page.locator("#se-content").fill("# SOURCE_BROWSER_SKILL_SAVE\n")
        page.locator('[onclick="submitSkillEdit()"]').click()
        expect(page.locator("#detail")).to_contain_text("SOURCE_BROWSER_SKILL_SAVE")
        expect(page.locator("#se-content")).to_have_count(0)
        assert_clean()

        page.locator('[data-workspace="tools"]').click()
        page.locator('.tab[data-tab="scripts"]').click()
        expect(page.locator("#item-list")).to_contain_text("browser.sh")
        open_item("browser.sh")
        expect(page.locator("#ai-backend-select")).to_contain_text("account-provider-model")
        expect(page.locator('[onclick="doAiSummary()"]')).to_be_disabled()
        expect(page.locator("#ai-summary")).to_contain_text("not migrated")
        assert_clean()
        page.locator('[onclick="startEditScript()"]').click()
        script_draft = "echo SOURCE_BROWSER_SCRIPT_SAVE\n" + "# retained draft line\n" * 100
        page.locator("#se-script").fill(script_draft)
        draft_position = page.locator("#se-script").evaluate("""node => {
          node.scrollTop = 96; node.setSelectionRange(10, 20);
          return {scroll:node.scrollTop,start:node.selectionStart,end:node.selectionEnd};
        }""")
        assert draft_position["scroll"] > 0
        workspace.get_by_role("tab", name="Chat", exact=True).click()
        expect(workspace.locator("#pkm-view-chat iframe")).to_be_visible()
        workspace.get_by_role("tab", name="PKM", exact=True).click()
        expect(page.locator("#se-script")).to_have_value(script_draft)
        assert page.locator("#se-script").evaluate("""node =>
          ({scroll:node.scrollTop,start:node.selectionStart,end:node.selectionEnd})
        """) == draft_position
        page.locator("#se-script").fill("echo SOURCE_BROWSER_SCRIPT_SAVE\n")
        page.locator('[onclick="submitScriptEdit()"]').click()
        expect(page.locator("#se-script")).to_have_count(0)
        expect(page.locator("#detail")).to_contain_text("SOURCE_BROWSER_SCRIPT_SAVE")
        expect(page.locator("#ai-summary")).to_contain_text("not migrated")
        page.wait_for_timeout(200)
        errors.extend(page.evaluate("window.panelProofErrors"))
        errors.extend(page.locator('[role="alert"]:visible').all_text_contents())
        backends = page.evaluate("window.panelProofBackends")
        assert backends and all(data["availability"]["status"] == "configured" for data in backends)
        assert all(backend["kind"] == "openai-compatible" for data in backends for backend in data["backends"])
        assert "SOURCE_PANEL_SECRET" not in json.dumps(backends)
        proof = {"commands": sorted(set(commands)), "errors": errors,
                 "canonicalNoteSkillScriptSaved": True, "configuredHttpProvider": True,
                 "nativeProvidersEnabled": False, "fullBusinessHostCutover": False}
        Path(fixture["output"]).write_text(json.dumps(proof, indent=2))
        assert not errors, errors
    finally:
        browser.close()
