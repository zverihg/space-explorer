"""End-to-end UI test for Space Explorer using headless Edge + Playwright.

Creates a temporary fixture folder in the user's home directory (SpaceExplorerE2E),
drives the real UI, checks results on disk and removes the fixture afterwards.

Run: python tests/e2e_ui.py
"""
from __future__ import annotations

import logging
import math
import shutil
import struct
import sys
import tempfile
import threading
import wave
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

logging.getLogger("werkzeug").setLevel(logging.ERROR)

from PIL import Image, ImageDraw  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402
from werkzeug.serving import make_server  # noqa: E402

from backend.api import create_app  # noqa: E402

FIXTURE = Path.home() / "SpaceExplorerE2E"
FIXTURE_NAME = FIXTURE.name
SHOTS = Path(tempfile.gettempdir()) / "se_e2e_shots"


def make_image(path: Path, palette: tuple[str, str, str], size=(640, 420)):
    img = Image.new("RGB", size, palette[0])
    draw = ImageDraw.Draw(img)
    w, h = size
    for y in range(h):
        t = y / h
        c = tuple(int(int(palette[0][i : i + 2], 16) * (1 - t) + int(palette[1][i : i + 2], 16) * t) for i in (1, 3, 5))
        draw.line([(0, y), (w, y)], fill=c)
    # stars
    import random

    rnd = random.Random(42)
    for _ in range(140):
        x, y = rnd.randint(0, w - 1), rnd.randint(0, h - 1)
        r = rnd.choice([1, 1, 1, 2, 2, 3])
        draw.ellipse((x - r, y - r, x + r, y + r), fill="#ffffff")
    # orb
    draw.ellipse((w * 0.55, h * 0.2, w * 0.86, h * 0.62), fill=palette[2])
    draw.ellipse((w * 0.49, h * 0.4, w * 1.02, h * 0.52), outline="#ffe3a1", width=4)
    img.save(path)


def setup_fixture():
    if FIXTURE.exists():
        shutil.rmtree(FIXTURE, ignore_errors=True)
    FIXTURE.mkdir(parents=True)
    for d in ["Документы", "Изображения", "Проекты", "Архивы", "Музыка"]:
        (FIXTURE / d).mkdir()
    (FIXTURE / "Документы" / "договор.txt").write_text("Договор аренды\n" * 20, encoding="utf-8")
    (FIXTURE / "Документы" / "смета.csv").write_text("статья,сумма\nсерверы,120000\nлицензии,54000\n", encoding="utf-8")
    # Files for the recursive whole-drive search test (brackets must be literal)
    (FIXTURE / "Документы" / "[NNMClub.to] E2E Заметка.txt").write_text("найдено в глубине", encoding="utf-8")
    (FIXTURE / "[NNMClub.to] E2E Обзор.torrent").write_bytes(b"d8:announce4:teste")
    (FIXTURE / "Изображения" / "туманность.png").write_bytes(b"")
    make_image(FIXTURE / "Изображения" / "туманность.png", ("#0a1238", "#3a1a5e", "#ffd166"), (720, 480))
    (FIXTURE / "Проекты" / "engine.py").write_text("def launch():\n    return 'ready'\n" * 12, encoding="utf-8")
    (FIXTURE / "Музыка" / "трек.mp3").write_bytes(b"ID3" + b"\x00" * 2048)
    with zipfile.ZipFile(FIXTURE / "Архивы" / "исходники.zip", "w") as z:
        z.writestr("readme.txt", "archive")

    (FIXTURE / "отчёт.txt").write_text(
        "Квартальный отчёт\n=================\n\nВыручка выросла на 24%.\nНовых клиентов: 18.\n"
        "Команда подготовила три релиза, а телескоп — четыре наблюдения.\n" * 3,
        encoding="utf-8",
    )
    (FIXTURE / "заметки.md").write_text("# Идеи\n\n- Запустить спутник\n- Нарисовать созвездия\n- Добавить WebDAV\n", encoding="utf-8")
    (FIXTURE / "main.py").write_text("import sys\n\n\ndef main():\n    print('hello, space')\n\n\nif __name__ == '__main__':\n    main()\n", encoding="utf-8")
    (FIXTURE / "index.html").write_text("<!doctype html><html><body><h1>Космос</h1></body></html>", encoding="utf-8")
    (FIXTURE / "photo.png").write_bytes(b"")
    make_image(FIXTURE / "photo.png", ("#06122e", "#14315c", "#ff6fd8"), (640, 420))
    (FIXTURE / "photo2.jpg").write_bytes(b"")
    make_image(FIXTURE / "photo2.jpg", ("#12061f", "#3b1454", "#7fe9ff"), (520, 520))
    (FIXTURE / "data.csv").write_text("name,value\nalpha,1\nbeta,2\n", encoding="utf-8")
    (FIXTURE / "config.json").write_text('{\n  "theme": "space",\n  "stars": 150\n}\n', encoding="utf-8")
    (FIXTURE / "README.md").write_text("# E2E fixture\n\nTemporary folder for UI tests.\n", encoding="utf-8")
    (FIXTURE / "archive.zip").write_bytes(b"PK\x03\x04" + b"0" * 80000)
    (FIXTURE / "backup.7z").write_bytes(b"7z\xbc\xaf\x27\x1c" + b"0" * 180000)
    (FIXTURE / "installer.exe").write_bytes(b"MZ" + b"0" * 240000)
    (FIXTURE / "model.glb").write_bytes(b"glTF" + b"0" * 40000)
    # Valid PDF (one page with a picture) and a short WAV tone for preview tests
    pdf_img = Image.open(FIXTURE / "photo2.jpg")
    pdf_img.save(FIXTURE / "presentation.pdf", "PDF", resolution=72.0)
    with wave.open(str(FIXTURE / "signal.wav"), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(22050)
        frames = b"".join(struct.pack("<h", int(9000 * math.sin(2 * math.pi * 440 * i / 22050))) for i in range(11025))
        w.writeframes(frames)
    (FIXTURE / "song.mp3").write_bytes(b"ID3" + b"0" * 32000)
    (FIXTURE / ".hidden_note.txt").write_text("hidden treasure", encoding="utf-8")


def star_center(page, name):
    coords = page.evaluate(
        """(name) => {
            const { scene } = window.__SPACE_DEBUG__;
            const e = scene.entities.find((x) => x.entry.name === name);
            if (!e) return null;
            const v = e.group.position.clone().project(scene.camera);
            const rect = scene.canvas.getBoundingClientRect();
            return [rect.left + (v.x * 0.5 + 0.5) * rect.width, rect.top + (-v.y * 0.5 + 0.5) * rect.height];
        }""",
        name,
    )
    if not coords:
        raise AssertionError(f"Star not found on scene: {name}")
    return coords


def dblclick_star(page, name):
    x, y = star_center(page, name)
    page.mouse.dblclick(x, y, delay=60)


def click_star(page, name, button="left"):
    x, y = star_center(page, name)
    page.mouse.click(x, y, button=button)


def wait_scene(page, ms=2000):
    page.wait_for_timeout(ms)


def assert_js(page, expr, message=""):
    ok = page.evaluate(f"() => Boolean({expr})")
    assert ok, f"JS assertion failed: {expr} {message}"


def main():
    setup_fixture()
    SHOTS.mkdir(parents=True, exist_ok=True)
    cfg = Path(tempfile.gettempdir()) / "se_e2e_cfg.json"
    if cfg.exists():
        cfg.unlink()
    app = create_app(config_path=cfg, token="e2e-token")
    server = make_server("127.0.0.1", 0, app, threaded=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/"

    pageerrors: list[str] = []
    console_errors: list[str] = []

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
            page.on(
                "console",
                lambda m: console_errors.append(m.text)
                if m.type == "error" and "ReadPixels" not in m.text and "ERR_CONNECTION_REFUSED" not in m.text and "Failed to load resource" not in m.text
                else None,
            )
            page.goto(url, wait_until="load")
            page.wait_for_selector("body:not(.is-booting)", timeout=30000)
            page.wait_for_timeout(2500)
            print("1. Galaxy loaded")

            # --- navigate to fixture (Home -> SpaceExplorerE2E) ----------------------
            page.locator(".system-card").first.click()
            page.wait_for_timeout(2300)
            dblclick_star(page, FIXTURE_NAME)
            page.wait_for_timeout(2400)
            assert_js(page, "window.__SPACE_DEBUG__.state.mode === 'folder'")
            assert_js(page, "window.__SPACE_DEBUG__.state.listing.entries.some(e => e.name === 'отчёт.txt')")
            names_shown = page.evaluate("() => window.__SPACE_DEBUG__.state.shownEntries.map(e => e.name)")
            assert ".hidden_note.txt" not in names_shown, "hidden file must be hidden by default"
            assert len(names_shown) >= 20, names_shown
            page.screenshot(path=str(SHOTS / "01_showcase.png"))
            print("2. Showcase folder:", len(names_shown), "visible entries")

            # --- text preview + panel docking ---------------------------------------
            click_star(page, "отчёт.txt")
            page.wait_for_timeout(500)
            assert_js(page, "document.body.classList.contains('panel-open')", "panel should open immediately")
            page.wait_for_timeout(1100)
            assert_js(page, "document.body.classList.contains('panel-docked')", "panel should dock after pause")
            page.wait_for_selector("#d-preview pre", timeout=8000)
            text = page.locator("#d-preview pre").inner_text()
            assert "Квартальный отчёт" in text, text[:80]
            page.screenshot(path=str(SHOTS / "02_text_preview.png"))
            print("3. Text preview works, panel docked")

            # close with Escape
            page.keyboard.press("Escape")
            page.wait_for_timeout(450)
            assert_js(page, "!document.body.classList.contains('panel-open')")
            assert_js(page, "!document.body.classList.contains('panel-docked')")

            # --- image preview + lightbox --------------------------------------------
            click_star(page, "photo.png")
            page.wait_for_timeout(1300)
            page.wait_for_selector("#d-preview img", timeout=8000)
            page.wait_for_function("() => { const i = document.querySelector('#d-preview img'); return i && i.complete && i.naturalWidth > 0; }", timeout=8000)
            page.screenshot(path=str(SHOTS / "03_image_preview.png"))
            page.locator("#d-preview img").click()
            page.wait_for_selector(".modal.is-image", timeout=3000)
            page.wait_for_timeout(300)
            page.screenshot(path=str(SHOTS / "04_lightbox.png"))
            page.keyboard.press("Escape")
            page.wait_for_timeout(300)
            assert page.locator(".modal.is-image").count() == 0
            assert_js(page, "document.body.classList.contains('panel-open')")
            print("4. Image preview + lightbox work")
            page.keyboard.press("Escape")
            page.wait_for_timeout(500)

            # --- PDF & audio previews ----------------------------------------------------
            click_star(page, "presentation.pdf")
            page.wait_for_timeout(1200)
            page.wait_for_selector("#d-preview iframe", timeout=8000)
            page.keyboard.press("Escape")
            page.wait_for_timeout(450)
            click_star(page, "signal.wav")
            page.wait_for_timeout(1300)
            page.wait_for_selector("#d-preview audio", timeout=8000)
            page.keyboard.press("Escape")
            page.wait_for_timeout(450)
            print("4b. PDF and audio previews render")

            # --- camera controls: drag, wheel zoom, reset --------------------------------
            cam_before = page.evaluate("() => window.__SPACE_DEBUG__.scene.camera.position.toArray()")
            page.mouse.move(260, 430)
            page.mouse.down()
            page.mouse.move(410, 470, steps=10)
            page.mouse.up()
            page.wait_for_timeout(600)
            cam_after_drag = page.evaluate("() => window.__SPACE_DEBUG__.scene.camera.position.toArray()")
            assert cam_after_drag != cam_before, "orbit drag did not move the camera"
            dist_before = page.evaluate("() => { const s = window.__SPACE_DEBUG__.scene; return s.camera.position.distanceTo(s.controls.target); }")
            page.mouse.move(640, 450)
            page.mouse.wheel(0, -600)
            page.wait_for_timeout(700)
            dist_after = page.evaluate("() => { const s = window.__SPACE_DEBUG__.scene; return s.camera.position.distanceTo(s.controls.target); }")
            assert dist_after < dist_before, (dist_before, dist_after)
            page.locator("#btn-reset-view").click()
            page.wait_for_timeout(1300)
            home_err = page.evaluate(
                "() => { const s = window.__SPACE_DEBUG__.scene; return s.camera.position.distanceTo(s.homeView.pos); }"
            )
            assert home_err < 0.8, home_err
            page.keyboard.press("+")
            page.wait_for_timeout(700)
            dist_plus = page.evaluate("() => { const s = window.__SPACE_DEBUG__.scene; return s.camera.position.distanceTo(s.controls.target); }")
            assert dist_plus < dist_before
            page.keyboard.press("r")
            page.wait_for_timeout(1100)
            print("4c. Camera drag, wheel zoom, reset button and shortcuts work")

            # --- search ----------------------------------------------------------------
            page.locator("#search-input").click()
            page.locator("#search-input").fill("отчёт")
            page.wait_for_timeout(500)
            names_filtered = page.evaluate("() => window.__SPACE_DEBUG__.state.shownEntries.map(e => e.name)")
            assert names_filtered == ["отчёт.txt"], names_filtered
            page.screenshot(path=str(SHOTS / "05_search.png"))
            page.locator("#search-clear").click()
            page.wait_for_timeout(500)
            assert_js(page, "window.__SPACE_DEBUG__.state.shownEntries.length >= 20")
            print("5. Search + clear work")

            # --- no-results empty state -------------------------------------------------
            page.locator("#search-input").fill("zzzz-нет-такого")
            page.wait_for_timeout(500)
            assert page.locator("#empty-state").is_visible()
            title = page.locator("#empty-state .empty-title").inner_text()
            assert "ничего не найдено" in title, title
            page.screenshot(path=str(SHOTS / "06_empty_search.png"))
            page.locator("#empty-state .btn-accent").click()
            page.wait_for_timeout(500)
            assert not page.locator("#empty-state").is_visible()
            print("6. Empty search state works")

            # --- new folder -> rename -> delete -----------------------------------------
            page.locator("#btn-new-folder").click()
            page.wait_for_selector(".modal input.input")
            assert page.locator(".modal input.input").input_value() == "Новая папка"
            page.locator(".modal input.input").fill("Проект Альфа")
            page.locator(".modal .btn-accent").click()
            page.wait_for_selector(".modal", state="detached", timeout=5000)
            page.wait_for_timeout(2300)
            alpha = FIXTURE / "Проект Альфа"
            assert alpha.is_dir(), "new folder was not created on disk"
            assert_js(page, "window.__SPACE_DEBUG__.state.selectedPath?.endsWith('Проект Альфа')")
            assert_js(page, "document.body.classList.contains('panel-docked')")
            page.screenshot(path=str(SHOTS / "07_new_folder_selected.png"))
            print("7. New folder created & selected")

            page.locator("#details-panel button", has_text="Переименовать").click()
            page.wait_for_selector(".modal input.input")
            page.locator(".modal input.input").fill("Проект Бета")
            page.locator(".modal .btn-accent").click()
            page.wait_for_selector(".modal", state="detached", timeout=5000)
            page.wait_for_timeout(1800)
            beta = FIXTURE / "Проект Бета"
            assert beta.is_dir() and not alpha.exists(), "rename failed on disk"
            assert_js(page, "window.__SPACE_DEBUG__.state.selectedPath?.endsWith('Проект Бета')")
            assert page.locator(".d-name").inner_text() == "Проект Бета"
            print("8. Rename works")

            page.locator("#details-panel button", has_text="Удалить").click()
            page.wait_for_selector(".modal .btn-danger")
            page.wait_for_timeout(350)
            page.screenshot(path=str(SHOTS / "08_delete_confirm.png"))
            page.locator(".modal-foot .btn-danger").click()
            page.wait_for_selector(".modal", state="detached", timeout=5000)
            page.wait_for_timeout(1900)
            assert not beta.exists(), "delete failed on disk"
            assert_js(page, "!document.body.classList.contains('panel-open')")
            assert_js(page, "!window.__SPACE_DEBUG__.state.listing.entries.some(e => e.name === 'Проект Бета')")
            print("9. Delete works")

            # --- upload via file input ----------------------------------------------------
            page.set_input_files(
                "#file-input",
                files=[
                    {"name": "upload_test.txt", "mimeType": "text/plain", "buffer": "Привет из загрузки!".encode("utf-8")},
                    {"name": "upload_pic.png", "mimeType": "image/png", "buffer": (FIXTURE / "photo.png").read_bytes()},
                ],
            )
            page.wait_for_selector(".modal", state="detached", timeout=3000)  # no modal expected
            page.wait_for_timeout(600)
            uploaded_disk = FIXTURE / "upload_test.txt"
            assert uploaded_disk.exists(), "uploaded file missing on disk"
            assert (FIXTURE / "upload_pic.png").exists()
            page.wait_for_timeout(1800)
            assert_js(page, "window.__SPACE_DEBUG__.state.selectedPath?.endsWith('upload_test.txt')")
            page.wait_for_timeout(900)
            assert page.locator(".d-name").inner_text() == "upload_test.txt"
            assert "Привет из загрузки" in page.locator("#d-preview pre").inner_text()
            page.screenshot(path=str(SHOTS / "09_uploaded_selected.png"))
            print("10. Upload + auto-select works")

            # delete uploaded file to clean up
            page.locator("#details-panel button", has_text="Удалить").click()
            page.wait_for_selector(".modal-foot .btn-danger")
            page.locator(".modal-foot .btn-danger").click()
            page.wait_for_selector(".modal", state="detached", timeout=5000)
            page.wait_for_timeout(1600)
            assert not uploaded_disk.exists()
            # remove second uploaded file through API to avoid another UI cycle
            leftover = FIXTURE / "upload_pic.png"
            if leftover.exists():
                leftover.unlink()
            print("11. Cleanup of uploaded file via UI works")

            # --- drag & drop upload ---------------------------------------------------------
            page.evaluate(
                """() => {
                    const dt = new DataTransfer();
                    dt.items.add(new File(['drop-body'], 'drop_test.txt', { type: 'text/plain' }));
                    for (const type of ['dragenter', 'dragover', 'drop']) {
                        window.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
                    }
                }"""
            )
            page.wait_for_timeout(3200)
            dropped = FIXTURE / "drop_test.txt"
            assert dropped.exists(), "drag&drop upload did not create the file"
            assert_js(page, "window.__SPACE_DEBUG__.state.selectedPath?.endsWith('drop_test.txt')")
            assert page.locator(".d-name").inner_text() == "drop_test.txt"
            print("11b. Drag & drop upload works")
            page.locator("#details-panel button", has_text="Удалить").click()
            page.wait_for_selector(".modal-foot .btn-danger")
            page.wait_for_timeout(150)
            page.locator(".modal-foot .btn-danger").click()
            page.wait_for_selector(".modal", state="detached", timeout=5000)
            page.wait_for_timeout(1600)
            assert not dropped.exists()
            print("11c. Drag & drop uploaded file deleted via UI")

            # --- hidden toggle -------------------------------------------------------------
            page.locator("#btn-hidden").click()
            page.wait_for_timeout(1600)
            names_hidden = page.evaluate("() => window.__SPACE_DEBUG__.state.shownEntries.map(e => e.name)")
            assert ".hidden_note.txt" in names_hidden, names_hidden
            assert page.locator("#btn-hidden").get_attribute("aria-pressed") == "true"
            page.locator("#btn-hidden").click()
            page.wait_for_timeout(1600)
            names_hidden2 = page.evaluate("() => window.__SPACE_DEBUG__.state.shownEntries.map(e => e.name)")
            assert ".hidden_note.txt" not in names_hidden2
            print("12. Hidden files toggle works")

            # --- sort by size ----------------------------------------------------------------
            page.locator("#sort-select").select_option("size")
            page.wait_for_timeout(600)
            sizes = page.evaluate("() => window.__SPACE_DEBUG__.state.shownEntries.filter(e => !e.is_dir).map(e => e.size)")
            assert sizes == sorted(sizes, reverse=True), sizes
            page.locator("#sort-select").select_option("name")
            page.wait_for_timeout(500)
            print("13. Sort works")

            # --- breadcrumb navigation & Backspace --------------------------------------------
            dblclick_star(page, "Архивы")
            page.wait_for_timeout(2000)
            assert_js(page, "window.__SPACE_DEBUG__.state.listing.path.endsWith('Архивы')")
            page.keyboard.press("Backspace")
            page.wait_for_timeout(2000)
            assert_js(page, f"window.__SPACE_DEBUG__.state.listing.path.endsWith('{FIXTURE_NAME}')")
            print("14. Double-click navigation & Backspace work")

            # --- recursive search "Везде" with literal brackets --------------------------------
            page.locator("#btn-search-scope").click()
            assert page.locator("#btn-search-scope").get_attribute("aria-pressed") == "true"
            page.locator("#search-input").fill("[NNMClub.to] E2E")
            page.locator("#search-input").press("Enter")
            page.wait_for_function(
                "() => { const s = window.__SPACE_DEBUG__.state.search; return s.active && s.status === 'done'; }",
                timeout=20000,
            )
            page.wait_for_timeout(2600)  # constellation intro + camera fly-in
            search_info = page.evaluate(
                "() => { const s = window.__SPACE_DEBUG__.state.search; return {status: s.status, matchKind: s.matchKind, names: s.results.map(e => e.name).sort(), parents: s.results.map(e => e.parent), scanned: s.scanned, shown: window.__SPACE_DEBUG__.state.shownEntries.length}; }"
            )
            expected_names = sorted(["[NNMClub.to] E2E Заметка.txt", "[NNMClub.to] E2E Обзор.torrent"])
            assert search_info["status"] == "done" and search_info["matchKind"] == "substring", search_info
            assert search_info["names"] == expected_names, search_info
            assert search_info["scanned"] >= 20 and search_info["shown"] == 2, search_info
            assert any(p.endswith("Документы") for p in search_info["parents"]), search_info["parents"]
            assert_js(page, "window.__SPACE_DEBUG__.state.mode === 'folder' && window.__SPACE_DEBUG__.state.search.active")
            crumb_text = page.locator("#crumbs").inner_text()
            assert "Поиск" in crumb_text and "[NNMClub.to] E2E" in crumb_text, crumb_text
            page.screenshot(path=str(SHOTS / "13_global_search.png"))
            print("14b. Whole-storage search with [brackets] works:", search_info["names"])

            # open the nested result and jump to its containing folder
            x, y = star_center(page, "[NNMClub.to] E2E Заметка.txt")
            page.mouse.click(x, y)
            page.wait_for_timeout(1500)
            assert page.locator(".d-name").inner_text() == "[NNMClub.to] E2E Заметка.txt"
            assert "найдено в глубине" in page.locator("#d-preview pre").inner_text()
            page.locator("#details-panel button", has_text="Перейти к папке").click()
            page.wait_for_timeout(2200)
            assert_js(page, "!window.__SPACE_DEBUG__.state.search.active")
            assert_js(page, "window.__SPACE_DEBUG__.state.listing.path.endsWith('Документы')")
            assert_js(page, "window.__SPACE_DEBUG__.state.selectedPath?.endsWith('[NNMClub.to] E2E Заметка.txt')")
            page.wait_for_timeout(600)
            page.screenshot(path=str(SHOTS / "14_search_result_in_folder.png"))
            # back to the fixture root, turn the scope off
            page.keyboard.press("Escape")
            page.wait_for_timeout(450)
            page.keyboard.press("Backspace")
            page.wait_for_timeout(2000)
            assert_js(page, f"window.__SPACE_DEBUG__.state.listing.path.endsWith('{FIXTURE_NAME}')")
            page.locator("#btn-search-scope").click()
            assert page.locator("#btn-search-scope").get_attribute("aria-pressed") == "false"
            print("14c. 'Перейти к папке' exits search and selects the result in its folder")

            # --- galaxy + add-storage modal error path ------------------------------------------
            page.locator("#brand").click()
            page.wait_for_timeout(2200)
            assert_js(page, "window.__SPACE_DEBUG__.state.mode === 'galaxy'")
            page.screenshot(path=str(SHOTS / "10_galaxy_after_return.png"))
            page.locator("#btn-add-storage").click()
            page.wait_for_selector(".modal .kind-card")
            page.locator(".modal input[type=url]").fill("http://127.0.0.1:9/dav/")
            page.locator(".modal input[placeholder*='Имя пользователя']").fill("tester")
            page.locator(".modal .btn-accent").click()
            page.wait_for_selector(".modal .modal-error:not([hidden])", timeout=20000)
            error_text = page.locator(".modal .modal-error").inner_text()
            assert len(error_text) > 5, error_text
            page.screenshot(path=str(SHOTS / "11_add_storage_error.png"))
            # switch to SFTP and verify fields
            page.locator('.modal .kind-card[data-kind="sftp"]').click()
            assert page.locator(".modal input[placeholder*='sftp.example.com']").is_visible()
            assert not page.locator(".modal input[type=url]").is_visible()
            page.screenshot(path=str(SHOTS / "12_add_storage_sftp.png"))
            page.keyboard.press("Escape")
            page.wait_for_timeout(300)
            assert page.locator(".modal").count() == 0
            print("15. Galaxy return + add-storage modal (WebDAV error, SFTP switch) work")

            browser.close()
    finally:
        server.shutdown()
        # Remove only the temporary fixture folder created by this test.
        shutil.rmtree(FIXTURE, ignore_errors=True)

    if pageerrors:
        print("PAGE ERRORS:")
        for e in pageerrors:
            print(e)
        raise SystemExit(1)
    if console_errors:
        print("CONSOLE ERRORS:")
        for e in console_errors:
            print(e)
        raise SystemExit(1)
    print("ALL E2E UI TESTS PASSED. Screenshots:", SHOTS)


if __name__ == "__main__":
    main()
