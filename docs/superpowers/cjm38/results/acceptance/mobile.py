"""Browser companion to mobile.cjs, with one generated local session."""
import json
import os
from shutil import which
import sys
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect


def check(page, selector):
    panel = page.locator(selector)
    expect(panel).to_be_visible()
    for width in (320, 360, 390, 768, 1280):
        page.set_viewport_size({"width": width, "height": 844})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
        assert panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1"), width


def run():
    data = json.load(sys.stdin)
    base = data["base"]
    origin = urlsplit(base)
    if origin.scheme != 'http' or origin.hostname != '127.0.0.1' or not origin.port:
        raise ValueError('Local test server required')
    errors = []

    def gate(route):
        if route.request.url.startswith(base + '/'):
            return route.continue_()
        errors.append('Unexpected external request')
        return route.abort()

    with sync_playwright() as pw:
        exe = os.getenv("TEST_CHROMIUM") or which("chromium")
        browser = pw.chromium.launch(executable_path=exe, headless=True)
        ctx = browser.new_context(locale="ru-RU", service_workers="block")
        name, value = data["session"].split("=", 1)
        ctx.add_cookies([dict(name=name, value=value, url=base)])
        ctx.route("**/*", gate)
        page = ctx.new_page()
        page.set_default_timeout(15000)
        page.on("response", lambda r: errors.append(r.status) if r.status >= 400 else None)
        page.on("pageerror", lambda e: errors.append("Page error"))
        assert page.goto(base + "/admin/exchange").status == 200
        page.get_by_role("link", name="Контроль перехода").click()
        check(page, ".cut-review")
        save = page.get_by_role("button", name="Зафиксировать состояние")
        save.focus()
        page.keyboard.press("Enter")
        page.get_by_role("button", name="Сверить", exact=True).click()
        expect(page.get_by_text("Расхождений нет", exact=False).first).to_be_visible()
        check(page, ".cut-review")
        page.locator("#result summary").focus()
        page.keyboard.press("Enter")
        check(page, "#result")
        assert page.goto(base + "/admin/sku").status == 200
        page.get_by_text("Тестовый импорт", exact=True).click()
        page.locator('textarea[name="snapshot"]').fill(json.dumps(data["packet"], ensure_ascii=False))
        page.get_by_role("button", name="Сверить без сохранения").click()
        expect(page.get_by_text("Сверка УТ · версия 2", exact=True)).to_be_visible()
        check(page, "main")
        for text in ("Уточнить цену", "Заводчики · 3 из 3", "Владельцы · 2 из 3"):
            expect(page.get_by_text(text, exact=False).first).to_be_visible()
        ctx.close()
        browser.close()
        assert not errors, errors


if __name__ == "__main__":
    run()
