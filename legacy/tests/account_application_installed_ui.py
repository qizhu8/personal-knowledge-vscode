"""Real installed VS Code review dialogs and authenticated account browser UI."""
import json
import os
import sys
import time
import re
from pathlib import Path
from playwright.sync_api import Error as PlaywrightError, expect, sync_playwright

fixture = Path(os.environ["PKM_ACCOUNT_INSTALLED_FIXTURE"])
phase = sys.argv[1]


def receipt(name, timeout=120):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if (fixture / "native-failure.json").exists():
            raise AssertionError((fixture / "native-failure.json").read_text())
        target = fixture / name
        if target.exists():
            return json.loads(target.read_text()) if target.suffix == ".json" else True
        time.sleep(0.1)
    raise AssertionError(f"Missing qualification receipt: {name}")


def modal(page, text):
    button = page.get_by_role("button", name=re.compile(re.escape(text)))
    expect(button).to_be_visible(timeout=90000)
    button.click()


def pick(page, label):
    row = page.locator(".quick-input-list .monaco-list-row").filter(has_text=label)
    expect(row).to_have_count(1, timeout=90000)
    row.click()


def dismiss_notification(page, text):
    row = page.locator(".notification-list-item").filter(has_text=text)
    expect(row).to_be_visible(timeout=90000)
    row.hover()
    row.get_by_role("button", name=re.compile(r"^Clear Notification")).click()


def native_frame(page, selector):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        for frame in page.frames:
            try:
                if not frame.is_detached() and frame.locator(selector).count():
                    return frame
            except PlaywrightError:
                if not frame.is_detached():
                    raise
        page.wait_for_timeout(150)
    raise AssertionError(f"Native account presentation did not appear: {selector}")


def native_navigation_journey(page):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.wait_for_load_state("networkidle")
    (fixture / f"{phase}-initial-tree.txt").write_text(
        page.locator(".monaco-workbench").aria_snapshot()
    )

    def tree_row(label):
        return page.get_by_role("treeitem").filter(
            has=page.locator(".label-name", has_text=re.compile(f"^{re.escape(label)}$"))
        )

    def expand(label):
        row = tree_row(label)
        expect(row).to_have_count(1, timeout=30000)
        row.scroll_into_view_if_needed()
        if row.get_attribute("aria-expanded") == "false":
            row.locator(".monaco-tl-twistie").click()
        expect(row).to_have_attribute("aria-expanded", "true")

    def open_item(label, content):
        row = tree_row(label)
        expect(row).to_have_count(1, timeout=30000)
        row.scroll_into_view_if_needed()
        row.click()
        panel = native_frame(page, "#workspace-shell")
        panel.evaluate("""
            if (!window.__pkmNavigationErrors) {
                window.__pkmNavigationErrors = [];
                window.addEventListener('message', event => {
                    const message = event.data;
                    if (message?.command === 'accountApplicationError')
                        window.__pkmNavigationErrors.push({operation: message.operation, error: message.error});
                });
            }
        """)
        expect(panel.locator("#detail")).to_contain_text(content, timeout=30000)
        expect(panel.locator('[role="alert"]:visible')).to_have_count(0)

    expand("Knowledge")
    expand("Notes")
    expand("NoteTree")
    expand("EmptyNotes")
    expand("NotesNested")
    tree_row("Navigation Note").click(button="right")
    copy_menu = page.get_by_role("menuitem", name="Copy Path", exact=True)
    copy_menu.press("ArrowDown")
    copy_menu.press("Enter")
    expect(copy_menu).not_to_be_visible()
    open_item("Navigation Note", "PKM_NATIVE_NOTE_CONTENT")
    expand("(uncategorized)")
    open_item("Navigation Unclassified", "PKM_NATIVE_UNCLASSIFIED_CONTENT")
    (fixture / f"{phase}-request-locator").write_text("")
    locator_input = page.get_by_placeholder("pkm://knowledge/knowledge_ee2a7651bc4adc35bbf81ef7", exact=True)
    expect(locator_input).to_have_value(receipt("expected.json")["navigationNoteLocator"])
    locator_input.press("Enter")
    receipt(f"{phase}-locator-opened")
    expect(native_frame(page, "#workspace-shell").locator("#detail")).to_contain_text("PKM_NATIVE_NOTE_CONTENT")
    if phase == "navigation":
        (fixture / f"{phase}-request-refresh").write_text("")
        receipt(f"{phase}-refreshed")
        for label in ["Knowledge", "Notes", "NoteTree", "NotesNested"]:
            expand(label)
    open_item("Navigation Added", "PKM_NATIVE_REFRESHED_CONTENT")
    expand("Skills")
    expand("SkillTree")
    expand("SkillsNested")
    open_item("navigation-skill", "PKM_NATIVE_SKILL_CONTENT")
    expand("Papers")
    expand("PaperTree")
    expand("PapersNested")
    open_item("Navigation Paper", "PKM_NATIVE_PAPER_CONTENT")
    expand("Tools")
    expand("Envs")
    open_item("Navigation Environment", "Navigation Environment")
    panel = native_frame(page, "#workspace-shell")
    expect(panel.locator('.tab.active[data-tab="environments"]')).to_be_visible()
    expect(panel.locator('.env-card[data-env-id="navigation-environment"]')).to_be_visible()
    panel.locator('.workspace-button[data-workspace="help"]').click()
    expect(panel.locator(".pkm-help-content")).to_contain_text("Your practical guide to PKM")
    expect(panel.locator(".pkm-help-toc a")).to_have_count(14)
    panel.locator('.workspace-button[data-workspace="settings"]').click()
    expect(panel.locator('.tab.active[data-tab="githubSync"]')).to_be_visible()
    expect(panel.locator("#detail")).to_contain_text("Original installed Sync target")
    expect(panel.locator("#detail")).to_contain_text("not proof that a Sync worker is running")
    expect(panel.get_by_role("button", name="Import Knowledge", exact=True)).to_be_disabled()
    panel.get_by_role("button", name="Refresh GitHub Sync", exact=True).click()
    expect(panel.get_by_role("button", name="Refresh GitHub Sync", exact=True)).to_be_enabled()
    expect(panel.locator("#detail")).to_contain_text("Original installed Sync target")
    owner_errors = native_frame(page, "#workspace-shell").evaluate("window.__pkmNavigationErrors")
    assert isinstance(owner_errors, list), owner_errors
    assert not owner_errors, owner_errors
    assert not errors, errors
    (fixture / f"{phase}-browser.json").write_text(json.dumps({
        "actualNativeTree": True, "nestedFolders": True, "emptyFolder": True,
        "uncategorizedFolder": True, "originalOpenCommands": ["openNote", "openSkill", "openPaper"],
        "canonicalContent": True, "refreshedNoteVisible": True, "pageErrors": errors,
        "originalCopyPathMenu": True, "originalGoToPathInput": True, "selectedEnvironmentDashboard": True,
        "bundledHelp": True, "originalSavedSyncVisible": True, "syncMutationsDisabled": True,
    }))


def default_native_journey(playwright, page, status):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    panel_started = time.monotonic()
    panel = native_frame(page, "#workspace-shell")
    panel.locator('[data-workspace="knowledge"]').click()
    panel.locator('.tab[data-tab="notes"]').click()
    expect(panel.locator("#item-list")).to_contain_text("packaged-prior", timeout=30000)
    panel_to_notes_ms = round((time.monotonic() - panel_started) * 1000)
    panel.locator('[data-workspace="tools"]').click()
    panel.locator('.tab[data-tab="scripts"]').click()
    expect(panel.locator("#item-list")).to_contain_text("packaged.sh", timeout=30000)
    for folder in panel.locator(".tree-cat-hdr[aria-expanded=false]:visible").all():
        folder.click()
    panel.locator("#item-list .li").filter(has_text="packaged.sh").click()
    expect(panel.locator("#detail")).to_contain_text("PACKAGED_CANONICAL_SCRIPT_BROWSER_SAVE", timeout=15000)
    panel.locator('[onclick="startEditScript()"]').click()
    panel.locator("#se-script").fill("echo PACKAGED_CANONICAL_SCRIPT_NATIVE_SAVE\n")
    panel.locator('[onclick="submitScriptEdit()"]').click()
    expect(panel.locator("#se-script")).to_have_count(0, timeout=15000)
    expect(panel.locator("#detail")).to_contain_text("PACKAGED_CANONICAL_SCRIPT_NATIVE_SAVE", timeout=15000)
    expect(panel.locator('[role="alert"]:visible')).to_have_count(0)
    chat_started = time.monotonic()
    chat = native_frame(page, "#composer")
    chat.locator(".chat-list-open").first.click()
    expect(chat.locator("#messages")).to_contain_text("PACKAGED_ACCOUNT_OWNER_REPLY", timeout=30000)
    expect(chat.locator("#composer")).to_be_visible(timeout=30000)
    chat_to_composer_ms = round((time.monotonic() - chat_started) * 1000)
    chat.locator("#prompt").fill("Explicit default native-client fourth request.")
    expect(chat.locator("#send")).to_be_enabled(timeout=30000)
    chat.locator("#send").click()
    receipt("accepted-4.json")
    expect(chat.locator("#messages [data-message-id]").filter(has_text="PACKAGED_ACCOUNT_OWNER_REPLY")).to_have_count(4, timeout=30000)
    expect(chat.locator("#stop")).to_be_hidden(timeout=30000)
    environment = dict(os.environ)
    environment.update(TMPDIR="/proc/self/cwd/local", TMP="/proc/self/cwd/local", TEMP="/proc/self/cwd/local",
                       DBUS_SESSION_BUS_ADDRESS="unix:path=/proc/self/cwd/no-bus",
                       DBUS_SYSTEM_BUS_ADDRESS="unix:path=/proc/self/cwd/no-bus")
    browser = playwright.chromium.launch(headless=True, executable_path=os.environ["PKM_ACCOUNT_CHROMIUM"], env=environment)
    try:
        shared = browser.new_page(viewport={"width": 1440, "height": 1000})
        shared.on("pageerror", lambda error: errors.append(str(error)))
        shared.goto(status["connection"]["origin"] + "/pkm/")
        shared.get_by_label("Access token").fill(status["connection"]["token"])
        shared.get_by_role("button", name="Connect", exact=True).click()
        shared.wait_for_url("**/pkm/panel")
        shared_workspace = shared
        expect(shared_workspace.locator("#pkm-view-panel iframe")).to_be_visible()
        shared = shared_workspace.locator("#pkm-view-panel iframe").element_handle().content_frame()
        shared.locator('[data-workspace="tools"]').click()
        shared.locator('.tab[data-tab="scripts"]').click()
        expect(shared.locator("#item-list")).to_contain_text("packaged.sh", timeout=30000)
        for folder in shared.locator(".tree-cat-hdr[aria-expanded=false]:visible").all():
            folder.click()
        shared.locator("#item-list .li").filter(has_text="packaged.sh").click()
        expect(shared.locator("#detail")).to_contain_text("PACKAGED_CANONICAL_SCRIPT_NATIVE_SAVE", timeout=15000)
        shared_workspace.get_by_role("tab", name="Chat", exact=True).click()
        expect(shared_workspace.locator("#pkm-view-chat iframe")).to_be_visible()
        shared = shared_workspace.locator("#pkm-view-chat iframe").element_handle().content_frame()
        shared.locator(".chat-list-open").first.click()
        expect(shared.locator("#messages [data-message-id]").filter(has_text="PACKAGED_ACCOUNT_OWNER_REPLY")).to_have_count(4, timeout=30000)
        assert not errors, errors
        (fixture / "native-browser.json").write_text(json.dumps({
            "actualNativeThinClient": True, "browserObservedNativeWrite": True, "browserChat": True,
            "panelWarnings": [], "panelToNotesMs": panel_to_notes_ms, "chatToComposerMs": chat_to_composer_ms,
        }))
    finally:
        browser.close()


with sync_playwright() as playwright:
    receipt(f"{phase}-ready.json")
    native = playwright.chromium.connect_over_cdp("http://127.0.0.1:9357", timeout=30000)
    page = next(page for page in native.contexts[0].pages if page.url.startswith("vscode-file:"))
    page.bring_to_front()
    if phase.startswith("navigation"):
        receipt(f"{phase}-status.json")
        native_navigation_journey(page)
        native.close()
        print("Installed account navigation expanded real folders and opened canonical content", flush=True)
        sys.exit(0)
    if phase == "native":
        default_native_journey(playwright, page, receipt("native-status.json"))
        print("Installed default native clients and browser share the same canonical owner", flush=True)
        sys.exit(0)
    if phase == "first":
        modal(page, "Review and start account Host")
        pick(page, "Open account-owned workspace panel")
        dismiss_notification(page, "access token stays separate from the URL.")
        receipt("first-panel-ready")
        pick(page, "Review and attach credential adapter")
    else:
        pick(page, "Open account-owned Chat")
    modal(page, "Attach reviewed adapter")
    dismiss_notification(page, "Account Node Host process" if phase == "first"
                         else "access token stays separate from the URL.")
    status = receipt(f"{phase}-status.json")
    browser_environment = dict(os.environ)
    browser_environment.update(TMPDIR="/proc/self/cwd/local", TMP="/proc/self/cwd/local", TEMP="/proc/self/cwd/local",
                               DBUS_SESSION_BUS_ADDRESS="unix:path=/proc/self/cwd/no-bus",
                               DBUS_SYSTEM_BUS_ADDRESS="unix:path=/proc/self/cwd/no-bus")
    browser = playwright.chromium.launch(headless=True, executable_path=os.environ["PKM_ACCOUNT_CHROMIUM"],
                                         env=browser_environment)
    try:
        context = browser.new_context(viewport={"width": 1440, "height": 1000})
        account = context.new_page()
        errors = []
        account.on("pageerror", lambda error: errors.append(str(error)))
        account.add_init_script("""
          window.accountQualifierErrors = [];
          window.addEventListener('message', event => {
            if (event.data?.command === 'accountApplicationError')
              window.accountQualifierErrors.push(event.data.error);
          });
        """)
        panel_started = time.monotonic()
        account.goto(status["connection"]["origin"] + "/pkm/")
        account.wait_for_load_state("networkidle")
        account.get_by_label("Access token").fill(status["connection"]["token"])
        account.get_by_role("button", name="Connect", exact=True).click()
        account.wait_for_url("**/pkm/panel")
        account_workspace = account
        expect(account_workspace.locator("#pkm-view-panel iframe")).to_be_visible()
        account = account_workspace.locator("#pkm-view-panel iframe").element_handle().content_frame()
        expect(account.locator("#workspace-shell")).to_be_visible(timeout=30000)
        account.locator('[data-workspace="knowledge"]').click()
        account.locator('.tab[data-tab="notes"]').click()
        expect(account.locator("#item-list")).to_contain_text("packaged-prior", timeout=30000)
        panel_to_notes_ms = round((time.monotonic() - panel_started) * 1000)
        refresh = account.locator('[onclick="doReload()"]')
        if not refresh.is_visible():
            account.locator("#more-btn").click()
        refresh.click()
        expect(refresh).to_be_enabled(timeout=15000)
        expect(account.locator("#item-list")).to_contain_text("packaged-prior", timeout=15000)
        expect(account.locator('[role="alert"]:visible')).to_have_count(0)
        account.locator('.tab[data-tab="skills"]').click()
        expect(account.locator("#item-list")).to_contain_text("packaged-skill", timeout=30000)
        expect(account.locator('[role="alert"]:visible')).to_have_count(0)
        account.locator('[data-workspace="tools"]').click()
        account.locator('.tab[data-tab="scripts"]').click()
        expect(account.locator("#item-list")).to_contain_text("packaged.sh", timeout=30000)
        for folder in account.locator(".tree-cat-hdr[aria-expanded=false]:visible").all():
            folder.click()
        account.locator("#item-list .li").filter(has_text="packaged.sh").click()
        expect(account.locator("#detail")).to_contain_text("PACKAGED_CANONICAL_SCRIPT", timeout=15000)
        if phase == "first":
            account.locator('[onclick="startEditScript()"]').click()
            account.locator("#se-script").fill("echo PACKAGED_CANONICAL_SCRIPT_BROWSER_SAVE\n")
            account.locator('[onclick="submitScriptEdit()"]').click()
            expect(account.locator("#se-script")).to_have_count(0, timeout=15000)
        else:
            expect(account.locator("#detail")).to_contain_text("PACKAGED_CANONICAL_SCRIPT_BROWSER_SAVE")
        expect(account.locator("#detail")).to_contain_text("PACKAGED_CANONICAL_SCRIPT_BROWSER_SAVE", timeout=15000)
        expect(account.locator('[role="alert"]:visible')).to_have_count(0)
        warnings = account.locator('[role="alert"]:visible').all_text_contents() + account.evaluate("window.accountQualifierErrors")
        assert not warnings, warnings
        chat_started = time.monotonic()
        account_workspace.get_by_role("tab", name="Chat", exact=True).click()
        expect(account_workspace.locator("#pkm-view-chat iframe")).to_be_visible()
        account = account_workspace.locator("#pkm-view-chat iframe").element_handle().content_frame()
        if phase == "first":
            account.locator("#list-new").click()
        else:
            account.locator(".chat-list-open").first.click()
        expect(account.locator("#composer")).to_be_visible(timeout=30000)
        chat_to_composer_ms = round((time.monotonic() - chat_started) * 1000)
        if phase == "first":
            account.locator("#model").click()
            dialog = account.locator("dialog.pkm-browser-dialog")
            dialog.get_by_role("button", name="Connect API provider...", exact=False).click()
            dialog.get_by_role("button", name="OpenAI-compatible", exact=True).click()
            for value in [json.loads((fixture / "expected.json").read_text())["endpoint"], "installed-owner-model",
                          "SYNTHETIC_INSTALLED_SECRET"]:
                expect(dialog.locator("input")).to_be_visible(timeout=15000)
                dialog.locator("input").fill(value)
                dialog.get_by_role("button", name="Continue", exact=True).click()
            expect(dialog).to_have_count(0, timeout=15000)
        else:
            expect(account.locator("#messages")).to_contain_text("PACKAGED_ACCOUNT_OWNER_REPLY", timeout=30000)
        account.locator("#permissions").click()
        account.locator("#permission-mode").select_option("read-only")
        account.locator("#permissions").click()
        account.locator("#prompt").fill("Describe the PACKAGED_PRIOR_SOLUTION saved table." if phase == "first"
                                       else f"Explicit {phase} installed request.")
        expect(account.locator("#send")).to_be_enabled(timeout=30000)
        account.locator("#send").click()
        if phase == "first":
            receipt("accepted.json")
        else:
            count = 2 if phase == "second" else 3
            receipt(f"accepted-{count}.json")
            expect(account.locator("#messages [data-message-id]").filter(has_text="PACKAGED_ACCOUNT_OWNER_REPLY")).to_have_count(count, timeout=30000)
            expect(account.locator("#stop")).to_be_hidden(timeout=30000)
        assert not errors, errors
        (fixture / f"{phase}-browser.json").write_text(json.dumps({"actualReviews": True, "browserChat": True,
                                                                "panelWarnings": warnings,
                                                                "panelToNotesMs": panel_to_notes_ms,
                                                                "chatToComposerMs": chat_to_composer_ms}))
        if phase == "cold":
            (fixture / "cold-request-client-route").write_text("")
            pick(page, "Use the account Backend for normal VS Code clients after drain")
            modal(page, "Review thin clients and drain this window")
            modal(page, "Drain this window")
            dismiss_notification(page, "Account Backend selected for this Root")
            receipt("cold-client-route-ready")
        else:
            (fixture / f"{phase}-request-drain").write_text("")
            modal(page, "Drain this window")
            receipt(f"{phase}-drained")
        print(f"Installed account application {phase} native/browser UI passed", flush=True)
    finally:
        browser.close()
