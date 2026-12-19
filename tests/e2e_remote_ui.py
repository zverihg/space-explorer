"""UI integration test: connect a mock WebDAV server through the modal and browse it."""
from __future__ import annotations

import logging
import shutil
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

logging.getLogger("werkzeug").setLevel(logging.ERROR)

from werkzeug.serving import make_server  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

from backend.api import create_app  # noqa: E402
from test_remote_webdav import make_dav_app, USER, PASSWORD  # noqa: E402

SHOTS = Path(tempfile.gettempdir()) / "se_e2e_shots"


def main():
    SHOTS.mkdir(parents=True, exist_ok=True)
    dav_root = Path(tempfile.mkdtemp(prefix="se_dav_ui_root_"))
    cfg_dir = Path(tempfile.mkdtemp(prefix="se_dav_ui_cfg_"))
    (dav_root / "Космические дали").mkdir()
    (dav_root / "Космические дали" / "привет.txt").write_text("Привет из облака!\nЭто WebDAV-звезда.", encoding="utf-8")
    (dav_root / "Космические дали" / "[NNMClub.to] привет.txt").write_text("Найдено в глубине облака", encoding="utf-8")
    (dav_root / "README.md").write_text("# Облачное хранилище\n\n- пункт 1\n- пункт 2\n", encoding="utf-8")
    (dav_root / "схема.txt").write_text("Звезда -> Планета -> Спутник\n" * 15, encoding="utf-8")

    dav = make_server("127.0.0.1", 0, make_dav_app(dav_root), threaded=True)
    threading.Thread(target=dav.serve_forever, daemon=True).start()
    dav_url = f"http://127.0.0.1:{dav.server_port}/dav/"

    app = create_app(config_path=cfg_dir / "config.json", token="tok")
    server = make_server("127.0.0.1", 0, app, threaded=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/"

    pageerrors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(
                channel="msedge",
                headless=True,
                args=["--enable-unsafe-swiftshader", "--use-angle=swiftshader", "--ignore-gpu-blocklist", "--disable-gpu-sandbox"],
            )
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1, locale="ru-RU")
            page = ctx.new_page()
            page.on("pageerror", lambda e: pageerrors.append(f"{e}\n{getattr(e, 'stack', '')}"))
            page.goto(url, wait_until="load")
            page.wait_for_selector("body:not(.is-booting)", timeout=30000)
            page.wait_for_timeout(2500)
            initial_cards = page.locator(".system-card").count()
            assert initial_cards >= 1, "galaxy has no local systems"
            initial_names = page.locator(".system-card .sc-name").all_inner_texts()

            # Open modal, connect WebDAV
            page.locator("#btn-add-storage").click()
            page.wait_for_selector(".modal .kind-card")
            page.locator(".modal .field input.input").nth(0).fill("Облако")  # storage name
            page.locator('.modal input[type="url"]').fill(dav_url)
            page.locator('.modal input[placeholder*="Имя пользователя"]').fill(USER)
            page.locator('.modal .field-stack:not([hidden]) input[type="password"]').fill(PASSWORD)
            page.locator('.modal .swatch').nth(0).click()
            page.wait_for_timeout(250)
            page.screenshot(path=str(SHOTS / "20_add_storage_filled.png"))
            page.locator(".modal .btn-accent").click()
            page.wait_for_selector(".modal", state="detached", timeout=20000)
            page.wait_for_timeout(2600)
            assert page.locator(".system-card").count() == initial_cards + 1, page.locator(".system-card").count()
            names = page.locator(".system-card .sc-name").all_inner_texts()
            assert "Облако" in names, names
            page.screenshot(path=str(SHOTS / "21_galaxy_with_cloud.png"))
            print("1. WebDAV storage connected via modal; galaxy now has", names)

            # Enter the new system by clicking its card
            page.locator(".system-card", has_text="Облако").click()
            page.wait_for_timeout(2600)
            shown = page.evaluate("() => window.__SPACE_DEBUG__.state.shownEntries.map(e => e.name)")
            assert set(shown) == {"Космические дали", "README.md", "схема.txt"}, shown
            page.screenshot(path=str(SHOTS / "22_cloud_folder.png"))
            print("2. Entered remote system, entries:", shown)

            # select text file via debug star coords
            def star_center(name):
                return page.evaluate(
                    """(name) => {
                        const { scene } = window.__SPACE_DEBUG__;
                        const e = scene.entities.find((x) => x.entry.name === name);
                        const v = e.group.position.clone().project(scene.camera);
                        const rect = scene.canvas.getBoundingClientRect();
                        return [rect.left + (v.x * 0.5 + 0.5) * rect.width, rect.top + (-v.y * 0.5 + 0.5) * rect.height];
                    }""",
                    name,
                )

            x, y = star_center("README.md")
            page.mouse.click(x, y)
            page.wait_for_timeout(1700)
            page.wait_for_selector("#d-preview pre", timeout=8000)
            assert "Облачное хранилище" in page.locator("#d-preview pre").inner_text()
            # Remote file should NOT offer "В проводнике"
            labels = page.locator("#details-panel .d-actions-row .btn").all_inner_texts()
            assert any("Скачать" in t for t in labels) and not any("проводнике" in t for t in labels), labels
            page.screenshot(path=str(SHOTS / "23_cloud_file_preview.png"))
            print("3. Remote preview works; actions:", labels)

            # create folder, upload file, delete folder
            page.keyboard.press("Escape")
            page.wait_for_timeout(500)
            page.locator("#btn-new-folder").click()
            page.wait_for_selector(".modal input.input")
            page.locator(".modal input.input").fill("Облачная папка")
            page.locator(".modal .btn-accent").click()
            page.wait_for_selector(".modal", state="detached", timeout=10000)
            page.wait_for_timeout(2200)
            assert (dav_root / "Облачная папка").is_dir()
            page.set_input_files("#file-input", files=[{"name": "upload.txt", "mimeType": "text/plain", "buffer": "в облако".encode("utf-8")}])
            page.wait_for_timeout(3500)
            assert (dav_root / "upload.txt").exists(), list(dav_root.iterdir())
            print("4. Remote mkdir + upload work")

            # delete uploaded file (into the remote root, auto-selected after upload)
            page.locator("#details-panel button", has_text="Удалить").click()
            page.wait_for_selector(".modal-foot .btn-danger")
            page.locator(".modal-foot .btn-danger").click()
            page.wait_for_selector(".modal", state="detached", timeout=8000)
            page.wait_for_timeout(1500)
            assert not (dav_root / "upload.txt").exists()

            # --- recursive search across the remote storage ("Везде") -----------------
            page.locator("#btn-search-scope").click()
            page.locator("#search-input").fill("[NNMClub.to]")
            page.locator("#search-input").press("Enter")
            page.wait_for_function(
                "() => { const s = window.__SPACE_DEBUG__.state.search; return s.active && s.status === 'done'; }",
                timeout=15000,
            )
            page.wait_for_timeout(2600)
            info = page.evaluate(
                "() => { const s = window.__SPACE_DEBUG__.state.search; return {matchKind: s.matchKind, names: s.results.map(e => e.name), parents: s.results.map(e => e.parent), scanned: s.scanned}; }"
            )
            assert info["names"] == ["[NNMClub.to] привет.txt"], info
            assert info["parents"] == ["/Космические дали"], info
            assert info["matchKind"] == "substring" and info["scanned"] >= 5, info
            assert "Поиск" in page.locator("#crumbs").inner_text()
            page.screenshot(path=str(SHOTS / "26_remote_search.png"))
            print("4b. Remote recursive search works:", info)
            rx, ry = star_center("[NNMClub.to] привет.txt")
            page.mouse.click(rx, ry)
            page.wait_for_timeout(1500)
            assert page.locator(".d-name").inner_text() == "[NNMClub.to] привет.txt"
            page.locator("#details-panel button", has_text="Перейти к папке").click()
            page.wait_for_timeout(2300)
            assert not page.evaluate("() => window.__SPACE_DEBUG__.state.search.active")
            assert page.evaluate("() => window.__SPACE_DEBUG__.state.listing.path") == "/Космические дали"
            assert page.evaluate("() => window.__SPACE_DEBUG__.state.selectedPath") == "/Космические дали/[NNMClub.to] привет.txt"
            page.keyboard.press("Escape")
            page.wait_for_timeout(500)
            print("4c. Remote search result opened in its folder")

            # galaxy -> remote delete storage via card remove button
            page.locator("#btn-up").click()
            page.wait_for_timeout(1200)
            # now at remote root? Up from root -> galaxy
            if page.evaluate("() => window.__SPACE_DEBUG__.state.mode") != "galaxy":
                page.locator("#btn-up").click()
                page.wait_for_timeout(2500)
            assert page.evaluate("() => window.__SPACE_DEBUG__.state.mode") == "galaxy"
            card = page.locator(".system-card", has_text="Облако")
            card.hover()
            page.wait_for_timeout(200)
            card.locator(".sc-remove").click()
            page.wait_for_selector(".modal-foot .btn-danger")
            page.wait_for_timeout(300)
            page.screenshot(path=str(SHOTS / "24_remove_storage_confirm.png"))
            page.locator(".modal-foot .btn-danger").click()
            page.wait_for_selector(".modal", state="detached", timeout=8000)
            page.wait_for_timeout(2500)
            assert page.locator(".system-card").count() == initial_cards
            names_after = page.locator(".system-card .sc-name").all_inner_texts()
            assert "Облако" not in names_after and set(names_after) == set(initial_names), (initial_names, names_after)
            page.screenshot(path=str(SHOTS / "25_galaxy_after_remove.png"))
            print("5. Remote delete + disconnect storage work")
            browser.close()
    finally:
        server.shutdown()
        dav.shutdown()
        shutil.rmtree(dav_root, ignore_errors=True)
        shutil.rmtree(cfg_dir, ignore_errors=True)

    if pageerrors:
        print("PAGE ERRORS:")
        for e in pageerrors:
            print(e)
        raise SystemExit(1)
    print("REMOTE UI INTEGRATION TEST PASSED")


if __name__ == "__main__":
    main()
