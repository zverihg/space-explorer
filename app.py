"""Space Explorer — 3D file navigator.

Run ``python app.py`` to open the app window, or ``python app.py --no-window``
to start just the local server (useful for development).
"""
from __future__ import annotations

import argparse
import logging
import os
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

from werkzeug.serving import make_server

from backend.api import create_app
from backend.winops import IS_WINDOWS

APP_TITLE = "Space Explorer"
log = logging.getLogger("space_explorer")


def _find_browser_app() -> str | None:
    """Locate a Chromium-based browser that supports --app windows."""
    override = os.environ.get("SPACE_EXPLORER_BROWSER")
    candidates: list[str] = []
    if override:
        candidates.append(override)
    if IS_WINDOWS:
        pf = os.environ.get("ProgramFiles", r"C:\Program Files")
        pf86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
        local = os.environ.get("LOCALAPPDATA", "")
        candidates += [
            os.path.join(pf86, r"Microsoft\Edge\Application\msedge.exe"),
            os.path.join(pf, r"Microsoft\Edge\Application\msedge.exe"),
            os.path.join(local, r"Microsoft\Edge\Application\msedge.exe"),
            os.path.join(pf, r"Google\Chrome\Application\chrome.exe"),
            os.path.join(pf86, r"Google\Chrome\Application\chrome.exe"),
            os.path.join(local, r"Google\Chrome\Application\chrome.exe"),
            os.path.join(local, r"Chromium\Application\chrome.exe"),
        ]
    elif sys.platform == "darwin":
        candidates += [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
    else:
        candidates += [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/microsoft-edge",
        ]
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


def _window_profile_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or os.path.join(str(Path.home()), ".cache")
    return Path(base) / "SpaceExplorer" / "AppWindow"


def _initial_window_size() -> tuple[int, int]:
    width, height = 1500, 940
    if IS_WINDOWS:
        try:
            import ctypes

            user32 = ctypes.windll.user32
            sw, sh = user32.GetSystemMetrics(0), user32.GetSystemMetrics(1)
            if sw and sh:
                width = max(980, min(width, sw - 80))
                height = max(640, min(height, sh - 110))
        except Exception:
            pass
    return width, height


def _launch_app_window(url: str) -> bool:
    exe = _find_browser_app()
    if not exe:
        return False
    profile = _window_profile_dir()
    profile.mkdir(parents=True, exist_ok=True)
    w, h = _initial_window_size()
    args = [
        exe,
        f"--app={url}",
        f"--user-data-dir={profile}",
        f"--window-size={w},{h}",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-mode",
        "--disable-sync",
        "--no-service-autorun",
        "--disable-component-update",
        "--disable-features=msEdgeSidebarV2,msEdgeIdentityFRE,msEdgeProfileEnhancements,msEdgeAccountConsent,msEdgeWallet,msEdgeCollections,msUndersideButton,Translate,AutofillServerCommunication",
        "--disable-popup-blocking",
    ]
    creationflags = 0
    if IS_WINDOWS:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        subprocess.Popen(
            args,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
            creationflags=creationflags,
            close_fds=True,
        )
        return True
    except OSError as exc:
        log.warning("Could not launch app window: %s", exc)
        return False


def _watchdog(server, presence: dict, started: float, stop: threading.Event) -> None:
    """Shut the local server down a few seconds after the app window closes."""
    while not stop.wait(1.0):
        now = time.time()
        if not presence.get("ever_seen"):
            if now - started > 180:
                log.info("Window was never opened; shutting down.")
                server.shutdown()
                return
            continue
        bye_at = presence.get("bye_at") or 0.0
        if bye_at and now - bye_at > 4.0:
            log.info("App window closed; shutting down.")
            server.shutdown()
            return
        if not bye_at and now - (presence.get("last_seen") or 0.0) > 180.0:
            log.info("No heartbeat for 180s; shutting down.")
            server.shutdown()
            return


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Space Explorer — 3D file navigator")
    parser.add_argument("--no-window", action="store_true", help="Start only the local web server")
    parser.add_argument("--browser", action="store_true", help="Open in the default browser instead of an app window")
    parser.add_argument("--port", type=int, default=0, help="Preferred port (0 = pick a free port)")
    parser.add_argument("--config", type=str, default=None, help="Path to config.json (advanced)")
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        stream=sys.stderr,
    )
    if not args.no_window:
        try:
            log_dir = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "SpaceExplorer"
            log_dir.mkdir(parents=True, exist_ok=True)
            handler = logging.FileHandler(log_dir / "space-explorer.log", encoding="utf-8")
            handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
            logging.getLogger().addHandler(handler)
        except Exception:
            pass

    config_path = Path(args.config) if args.config else None
    app = create_app(config_path=config_path)
    try:
        server = make_server("127.0.0.1", args.port, app, threaded=True)
    except OSError as exc:
        if args.port:
            log.warning("Port %s is busy (%s); picking a free port.", args.port, exc)
            server = make_server("127.0.0.1", 0, app, threaded=True)
        else:
            raise
    port = server.server_port
    url = f"http://127.0.0.1:{port}/"
    serve_thread = threading.Thread(target=server.serve_forever, name="space-explorer-http", daemon=True)
    serve_thread.start()
    log.info("Space Explorer server listening on %s", url)

    if args.no_window:
        print(f"Space Explorer is running at {url}", flush=True)
        try:
            serve_thread.join()
        except KeyboardInterrupt:
            pass
        finally:
            server.shutdown()
        return 0

    stop = threading.Event()
    started = time.time()
    watcher = threading.Thread(
        target=_watchdog,
        args=(server, app.config["PRESENCE"], started, stop),
        name="space-explorer-watchdog",
        daemon=True,
    )
    watcher.start()

    opened = False
    if not args.browser:
        opened = _launch_app_window(url)
    if not opened:
        try:
            webbrowser.open(url)
        except Exception:
            pass
    try:
        while watcher.is_alive():
            watcher.join(timeout=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        stop.set()
        server.shutdown()
        server.server_close()
        log.info("Space Explorer stopped.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
