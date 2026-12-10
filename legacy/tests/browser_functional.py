import json
import os
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


origin = os.environ["PKM_TEST_ORIGIN"]
result_path = Path(os.environ["PKM_TEST_RESULT"])
phase = os.environ["PKM_TEST_PHASE"]
title = "Browser functional acceptance"
body = "Persisted by the real PKM document provider through the shared browser."
reply = "Real browser backend acceptance"
expect.set_options(timeout=20000)


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    try:
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.set_default_timeout(20000)
        page.add_init_script("""window.__hostEvents = []; window.__panelResults = {}; window.addEventListener('message', event => {
            if (event.data?.command) window.__panelResults[event.data.command] = event.data;
            if (event.data?.command === 'list' && event.data.tab === 'notes') window.__notesReady = true;
            if (event.data?.type === 'state') window.__chatState = event.data;
            if (event.data?.type) window.__hostEvents.push({type:event.data.type, requestId:event.data.requestId,
                chatId:event.data.chat?.id, error:event.data.message});
        });""")
        errors = []
        requests = []
        page.on("request", lambda request: requests.append(request.post_data_json.get("type") or request.post_data_json.get("command"))
                if request.method == "POST" and request.url.endswith("/message") else None)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(origin + "/pkm/")
        page.wait_for_load_state("networkidle")
        page.get_by_label("Access token").fill(os.environ["PKM_TEST_TOKEN"])
        page.get_by_role("button", name="Connect", exact=True).click()
        page.wait_for_url(origin + "/pkm/panel")
        workspace = page
        expect(workspace.locator("#pkm-view-panel iframe")).to_be_visible()
        page = workspace.locator("#pkm-view-panel iframe").element_handle().content_frame()
        if phase == "exercise":
            expect(page.locator('.tab[data-tab="prompts"]')).to_be_disabled()
            expect(page.locator('.tab[data-tab="projects"]')).to_be_disabled()
            for workspace, tab, command in [
                ("tools", "scripts", "list"),
                ("tools", "environments", "envList"),
                ("tools", "servers", "serverList"),
                ("automation", "recipes", "projectState"),
                ("projects", "portalConnections", "portalConnections"),
            ]:
                page.locator(f'.workspace-button[data-workspace="{workspace}"]').click()
                page.evaluate("(command) => delete window.__panelResults[command]", command)
                page.locator(f'.tab[data-tab="{tab}"]').click()
                page.wait_for_function(
                    "(command) => window.__panelResults[command] !== undefined", arg=command
                )
                result = page.evaluate("(command) => window.__panelResults[command]", command)
                assert result.get("error") is None, result
                assert result.get("data") is not None, result
                if command in ("list", "envList", "serverList"):
                    assert isinstance(result["data"], list), result
        page.locator('[data-workspace="knowledge"]').click()
        page.locator('.tab[data-tab="notes"]').click()
        page.wait_for_function("window.__notesReady === true")
        if phase == "exercise":
            page.locator("#btn-add-knowledge").click()
            page.get_by_role("dialog").get_by_role("button", name=re.compile("Select this folder")).click()
            page.get_by_role("dialog").get_by_role("textbox", name="New note title", exact=True).fill(title)
            page.get_by_role("dialog").get_by_role("button", name="Continue", exact=True).click()
            page.get_by_role("dialog").get_by_role("button", name=re.compile("^Markdown")).click()
            editor = page.locator(".pkm-browser-editor")
            expect(editor).to_be_visible()
            editor.locator("textarea").fill(body)
            editor.get_by_role("button", name="Save", exact=True).click()
            expect(editor).not_to_be_visible()
        page.locator(".tree-cat-hdr").filter(has_text="(uncategorized)").first.click()
        page.locator("[data-note-slug]").filter(has_text=title).first.click()
        expect(page.locator("#detail")).to_contain_text(body)
        workspace.get_by_role("tab", name="Chat", exact=True).click()
        workspace.wait_for_url(origin + "/pkm/chat")
        expect(workspace.locator("#pkm-view-chat iframe")).to_be_visible()
        page = workspace.locator("#pkm-view-chat iframe").element_handle().content_frame()
        page.wait_for_function("window.PkmHostHealth && !PkmHostHealth.unavailable")
        if phase == "exercise":
            page.locator("#list-new").click()
            expect(page.locator("#composer")).to_be_visible(timeout=60000)
            page.locator("#options").click()
            page.get_by_role("checkbox", name="Use earlier Chat context", exact=True).uncheck()
            page.wait_for_function("window.__chatState?.chat?.includeHistory === false")
            page.locator("#options").click()
            page.locator("#permissions").click()
            page.get_by_role("combobox", name="Permission mode", exact=True).select_option("read-only")
            page.wait_for_function("window.__chatState?.chat?.permissionMode === 'read-only'")
            page.locator("#permissions").click()
            page.get_by_role("textbox", name="Message", exact=True).fill("browser backend request")
            page.get_by_role("button", name="Send", exact=True).click()
            expect(page.locator("#messages")).to_contain_text(reply, timeout=60000)
            expect(page.locator("#stop")).to_be_hidden()
            chat_id = page.evaluate("PkmWebviewApi.getState().selectedChatId")
            assert chat_id
            with page.expect_navigation(wait_until="domcontentloaded"):
                result_path.write_text(json.dumps({"chatId": chat_id}), encoding="utf-8")
            expect(page.locator("#messages")).to_contain_text(reply)
            assert page.evaluate("PkmWebviewApi.getState().selectedChatId") == chat_id
        else:
            chat_id = json.loads(result_path.read_text(encoding="utf-8"))["chatId"]
            page.locator(f'.chat-list-open[data-chat-id="{chat_id}"]').click()
            expect(page.locator("#messages")).to_contain_text(reply)
            expect(page.locator("#messages")).to_contain_text("browser backend request")
        assert not errors, errors
        print(f"real browser functional {phase} passed: platform/system availability, canonical document and Chat handlers, storage and transport")
    except Exception:
        print("Browser errors:", errors)
        print("Browser state:", page.locator("body").inner_text()[:4000])
        print("Host events:", page.evaluate("window.__hostEvents"))
        print("Browser commands:", requests[-40:])
        dialogs = page.get_by_role("dialog")
        if dialogs.count():
            dialogs.get_by_role("button", name="Cancel", exact=True).click()
        if phase == "exercise" and page.locator("#stop").is_visible():
            page.locator("#stop").click()
            expect(page.locator("#stop")).to_be_hidden()
        raise
    finally:
        browser.close()
