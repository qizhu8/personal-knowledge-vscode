import hashlib
import os
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


origin = os.environ["PKM_TEST_ORIGIN"]
root = Path(__file__).resolve().parent.parent


def identical(context, url, filename):
    response = context.request.get(url)
    assert response.ok, response.status
    assert hashlib.sha256(response.body()).digest() == hashlib.sha256(filename.read_bytes()).digest()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    try:
        context = browser.new_context(viewport={"width": 1280, "height": 900})
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(origin + "/pkm/")
        page.wait_for_load_state("networkidle")
        page.get_by_label("Access token").fill(os.environ["PKM_TEST_TOKEN"])
        page.get_by_role("button", name="Connect", exact=True).click()
        page.wait_for_url(origin + "/pkm/panel")
        workspace = page
        view_loads = []
        workspace.on("request", lambda request: view_loads.append(request.url)
                     if request.is_navigation_request() and "/pkm/view/" in request.url else None)
        expect(workspace.locator("#pkm-view-panel iframe")).to_be_visible()
        page = workspace.locator("#pkm-view-panel iframe").element_handle().content_frame()
        # SSE intentionally keeps the authenticated pages' network active.
        page.wait_for_load_state("domcontentloaded")
        expect(page.locator("#workspace-shell")).to_be_visible()
        assert page.evaluate("""async () => {
            const fonts = await document.fonts.load('16px codicon', '\\uea60');
            return fonts.length > 0 && fonts.every(font => font.status === 'loaded');
        }""")
        expect(page.locator('[data-workspace="tools"]')).to_be_enabled()
        expect(page.locator('[data-workspace="automation"]')).to_be_enabled()
        identical(context, page.locator('script[src$="/panel.js"]').get_attribute("src"), root / "dist/webview/panel.js")
        identical(context, page.locator('link[href$="/panel.css"]').get_attribute("href"), root / "dist/webview/panel.css")
        assert not errors, errors
        page.locator('[data-workspace="knowledge"]').click()
        page.locator('.tab[data-tab="notes"]').click()
        expect(page.locator('.tab[data-tab="notes"]')).to_have_attribute("aria-selected", "true")
        panel = page
        panel.locator("body").press("Control+f")
        panel.locator("#searchbox").fill("retained panel filter")
        panel.evaluate("window.__retainedPanelDocument = true")
        page.locator("#open-applications-button").click()
        workspace.wait_for_url(origin + "/pkm/applications")
        expect(workspace.locator("#pkm-view-applications iframe")).to_be_visible()
        page = workspace.locator("#pkm-view-applications iframe").element_handle().content_frame()
        expect(page.locator("#title")).to_have_text("Applications")
        page.locator("#search").fill("GitHub")
        expect(page.locator("#apps article:visible")).to_have_count(1)
        workspace.get_by_role("tab", name="Chat", exact=True).click()
        workspace.wait_for_url(origin + "/pkm/chat")
        expect(workspace.locator("#pkm-view-chat iframe")).to_be_visible()
        page = workspace.locator("#pkm-view-chat iframe").element_handle().content_frame()
        page.wait_for_load_state("domcontentloaded")
        expect(page.locator("#composer")).to_be_visible()
        page.evaluate("window.dispatchEvent(new MessageEvent('message', {data:{type:'error', message:'untrusted opener fixture'}}))")
        expect(page.get_by_text("untrusted opener fixture", exact=True)).to_have_count(0)
        identical(context, page.locator('script[src$="/api-chat.js"]').get_attribute("src"), root / "dist/chat-plugin/ui/api-chat.js")
        identical(context, page.locator("#pkm-chat-styles").get_attribute("href"), root / "dist/chat-plugin/ui/api-chat.css")
        assert not errors, errors
        page.locator("#model").click()
        expect(page.get_by_role("dialog")).to_be_visible()
        for width in (1280, 390):
            workspace.set_viewport_size({"width": width, "height": 900})
            for button in page.get_by_role("dialog").get_by_role("button").all():
                assert button.evaluate("""node => {
                    const box = node.getBoundingClientRect();
                    return box.width >= 60 && box.height >= 32 &&
                        node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight;
                }"""), "Browser dialog text must fit its button despite Chat's icon-button styles."
        page.get_by_role("button", name="Fixture model", exact=True).click()
        workspace.set_viewport_size({"width": 1280, "height": 900})
        expect(page.get_by_role("dialog")).not_to_be_visible()
        message = page.get_by_role("textbox", name="Message", exact=True)
        message.fill("retained Chat draft")
        page.wait_for_function("document.getElementById('messages').scrollHeight > document.getElementById('messages').clientHeight")
        chat_scroll = page.locator("#messages").evaluate("""async node => {
            node.scrollTop = 100;
            node.dispatchEvent(new Event('scroll'));
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return node.scrollTop;
        }""")
        assert chat_scroll > 0
        loads_before = len(view_loads)
        for _ in range(3):
            workspace.get_by_role("tab", name="PKM", exact=True).click()
            expect(panel.locator("#searchbox")).to_have_value("retained panel filter")
            expect(panel.locator('.tab[data-tab="notes"]')).to_have_attribute("aria-selected", "true")
            assert panel.evaluate("window.__retainedPanelDocument === true")
            workspace.get_by_role("tab", name="Chat", exact=True).click()
            expect(message).to_have_value("retained Chat draft")
            assert page.locator("#messages").evaluate("node => node.scrollTop") == chat_scroll
        assert len(view_loads) == loads_before, "Tab switches must not request or reload renderer documents."
        page.get_by_role("textbox", name="Message", exact=True).fill("browser transport fixture")
        page.get_by_role("button", name="Send", exact=True).click()
        workspace.get_by_role("tab", name="PKM", exact=True).click()
        expect(page.locator("#messages")).to_contain_text("Streaming fixture delta")
        workspace.get_by_role("tab", name="Chat", exact=True).click()
        expect(page.locator("#messages")).to_contain_text("Streaming fixture delta")
        page.locator("#stop").click()
        expect(page.locator("#stop")).to_be_hidden()
        assert page.evaluate("PkmWebviewApi.getState().selectedChatId") == "shared_fixture"
        workspace.reload(wait_until="domcontentloaded")
        expect(workspace.locator("#pkm-view-chat iframe")).to_be_visible()
        page = workspace.locator("#pkm-view-chat iframe").element_handle().content_frame()
        expect(page.locator("#composer")).to_be_visible()
        assert not errors, errors
        workspace.set_viewport_size({"width": 390, "height": 844})
        expect(page.locator("#composer")).to_be_visible()
        workspace.get_by_role("tab", name="PKM", exact=True).click()
        expect(workspace.locator("#pkm-view-panel iframe")).to_be_visible()
        page = workspace.locator("#pkm-view-panel iframe").element_handle().content_frame()
        page.wait_for_load_state("domcontentloaded")
        expect(page.locator("#workspace-shell")).to_be_visible()
        expect(page.locator(".workspace-rail-actions button")).to_have_count(2)
        expect(page.locator("#open-applications-button")).to_have_accessible_name("Plugin Marketplace")
        expect(page.locator("#open-browser-button")).to_have_accessible_name("Open in Browser")
        for width, height in ((1280, 900), (390, 480), (320, 360)):
            workspace.set_viewport_size({"width": width, "height": height})
            page.locator("#open-browser-button").scroll_into_view_if_needed()
            for button in ("#open-applications-button", "#open-browser-button"):
                expect(page.locator(button)).to_be_in_viewport()
                assert page.locator(button).evaluate("""node => {
                    const box = node.getBoundingClientRect(), rail = node.closest('nav').getBoundingClientRect();
                    return box.width >= 24 && box.height >= 24 && box.left >= rail.left && box.right <= rail.right;
                }""")
        workspace.set_viewport_size({"width": 1280, "height": 900})
        page.locator("#open-browser-button").focus()
        workspace.keyboard.press("Enter")
        expect(page.locator("#pkm-browser-connection").get_by_role("link", name="Open PKM panel", exact=True)).to_be_visible()
        assert workspace.url == origin + "/pkm/panel"
        workspace.get_by_role("tab", name="PKM", exact=True).focus()
        workspace.keyboard.press("ArrowRight")
        expect(workspace.get_by_role("tab", name="Chat", exact=True)).to_be_focused()
        expect(workspace.get_by_role("tab", name="Chat", exact=True)).to_have_attribute("aria-selected", "true")
        workspace.evaluate("window.postMessage({type:'pkm-browser-navigate',surface:'applications'}, location.origin)")
        expect(workspace.get_by_role("tab", name="Chat", exact=True)).to_have_attribute("aria-selected", "true")
        assert not errors, errors
        context.close()
        print("shared browser UI verified: identical assets, full main renderer, real Chat renderer, prompts, send/delta/stop")
    finally:
        browser.close()
