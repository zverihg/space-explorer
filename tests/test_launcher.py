"""Smoke test for the desktop launcher (Edge app window + heartbeat shutdown)."""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def run_ps(cmd: str) -> str:
    res = subprocess.run(["powershell", "-NoProfile", "-Command", cmd], capture_output=True, text=True, encoding="utf-8", errors="replace")
    return (res.stdout or "").strip()


def main():
    log_path = Path(os.environ.get("LOCALAPPDATA", tempfile.gettempdir())) / "SpaceExplorer" / "space-explorer.log"
    start_size = log_path.stat().st_size if log_path.exists() else 0
    cfg = Path(tempfile.mkdtemp(prefix="se_launcher_")) / "config.json"
    env = dict(os.environ, PYTHONUTF8="1")
    exe = os.environ.get("SE_APP_EXE")
    cmd = [exe, "--config", str(cfg)] if exe else [sys.executable, str(ROOT / "app.py"), "--config", str(cfg)]
    proc = subprocess.Popen(
        cmd,
        cwd=str(Path(exe).parent) if exe else str(ROOT),
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    url = None
    try:
        deadline = time.time() + 25
        while time.time() < deadline:
            if log_path.exists():
                # Slice bytes (not characters): the log contains Cyrillic text.
                new_part = log_path.read_bytes()[start_size:].decode("utf-8", errors="replace")
                m = re.search(r"listening on (http://127\.0\.0\.1:\d+/)", new_part)
                if m:
                    url = m.group(1)
                    break
            time.sleep(0.3)
        assert url, "server URL not found in log"
        print("Server:", url)
        # wait for window and page load
        found_title = ""
        for _ in range(30):
            time.sleep(1.0)
            title = run_ps("Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*Space Explorer*' } | Select-Object -First 1 -ExpandProperty MainWindowTitle")
            if title:
                found_title = title
                break
        print("Window title:", found_title or "(not found)")
        edge_pids = run_ps(
            "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -like '*SpaceExplorer*AppWindow*' } | Select-Object -ExpandProperty ProcessId"
        )
        print("Edge app PIDs:", edge_pids.replace("\n", ",") or "(none)")
        assert found_title, "Edge app window not found"
        # the page really loaded inside the app window
        html = urllib.request.urlopen(url, timeout=5).read().decode("utf-8")
        assert "Space Explorer" in html
        # Close the app window like a user would; pagehide sends /api/bye and the
        # launcher watchdog should stop the local server a few seconds later.
        win_pid = run_ps(
            "Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*Space Explorer*' } | Select-Object -First 1 -ExpandProperty Id"
        )
        print("Window PID:", win_pid)
        run_ps(f"(Get-Process -Id {win_pid}).CloseMainWindow() | Out-Null")
        exited = False
        for _ in range(25):
            if proc.poll() is not None:
                exited = True
                break
            time.sleep(1)
        print("Python exited after closing window:", exited, "code", proc.poll())
        assert exited, "launcher did not shut down after the app window was closed"
        print("LAUNCHER TEST PASSED")
    finally:
        if proc.poll() is None:
            proc.terminate()
        # close only the app-window Edge processes we launched
        run_ps(
            "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -like '*SpaceExplorer*AppWindow*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
        )


if __name__ == "__main__":
    main()
