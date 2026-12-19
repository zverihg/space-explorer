"""Tests for recursive search (literal substrings, masks, hidden files, limits, cancel)."""
from __future__ import annotations

import shutil
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.api import create_app  # noqa: E402

TOKEN = "tok"
H = {"X-Space-Token": TOKEN}


def start_and_collect(c, storage, pattern, *, path=None, hidden=False, timeout=20):
    body = {"storage": storage, "pattern": pattern, "hidden": hidden}
    if path is not None:
        body["path"] = path
    r = c.post("/api/search/start", json=body, headers=H)
    assert r.status_code == 202, (r.status_code, r.get_json())
    payload = r.get_json()
    task = payload["task"]
    tid = task["id"]
    results = list(payload.get("results") or [])
    offset = len(results)
    deadline = time.time() + timeout
    while task["status"] == "running":
        assert time.time() < deadline, "search timed out"
        time.sleep(0.03)
        r = c.get("/api/search/status", query_string={"id": tid, "offset": offset}, headers=H)
        assert r.status_code == 200, r.get_json()
        payload = r.get_json()
        task = payload["task"]
        batch = payload.get("results") or []
        results.extend(batch)
        offset += len(batch)
    return task, results


def main():
    fixture = Path(tempfile.mkdtemp(prefix="se_search_"))
    cfg_dir = Path(tempfile.mkdtemp(prefix="se_search_cfg_"))
    cfg = cfg_dir / "config.json"
    app = create_app(config_path=cfg, token=TOKEN)
    c = app.test_client()
    try:
        (fixture / "Коллекция" / "вложенная").mkdir(parents=True)
        (fixture / "bulk").mkdir()
        (fixture / "[NNMClub.to] Фильм 2024.torrent").write_bytes(b"d8:announce4:teste")
        (fixture / "Коллекция" / "[NNMClub.to] Сериал.torrent").write_bytes(b"d4:infod4:name3:seriee")
        (fixture / "Коллекция" / "вложенная" / "[NNMClub.to] Бонус.txt").write_text("bonus", encoding="utf-8")
        (fixture / "Коллекция" / "обычный.txt").write_text("plain", encoding="utf-8")
        (fixture / "Коллекция" / "другой torrent.txt").write_text("not a torrent extension", encoding="utf-8")
        (fixture / ".скрытый [NNMClub.to].txt").write_text("hidden", encoding="utf-8")
        (fixture / "пустая папка").mkdir()
        for i in range(520):
            (fixture / "bulk" / f"bulk_{i:04d}.bin").write_bytes(b"")

        # 1. Literal substring with brackets; hidden files are skipped by default
        task, results = start_and_collect(c, "local:C", "[NNMClub.to]", path=str(fixture))
        names = sorted(e["name"] for e in results)
        assert names == sorted([
            "[NNMClub.to] Фильм 2024.torrent",
            "[NNMClub.to] Сериал.torrent",
            "[NNMClub.to] Бонус.txt",
        ]), names
        assert task["status"] == "done" and task["matchKind"] == "substring", task
        assert task["truncated"] is False and task["resultsCount"] == 3
        assert task["scanned"] >= 526 and task["dirsScanned"] >= 4, task
        by_name = {e["name"]: e for e in results}
        nested = by_name["[NNMClub.to] Бонус.txt"]
        assert nested["parent"] == str(fixture / "Коллекция" / "вложенная"), nested
        assert nested["category"] == "document" and nested["is_dir"] is False
        torrent = by_name["[NNMClub.to] Фильм 2024.torrent"]
        assert torrent["parent"] == str(fixture) and torrent["category"] == "archive", torrent

        # 2. Hidden files included when requested
        task, results = start_and_collect(c, "local:C", "[NNMClub.to]", path=str(fixture), hidden=True)
        names = sorted(e["name"] for e in results)
        assert names == sorted([
            "[NNMClub.to] Фильм 2024.torrent",
            "[NNMClub.to] Сериал.torrent",
            "[NNMClub.to] Бонус.txt",
            ".скрытый [NNMClub.to].txt",
        ]), names

        # 3. Mask with * and ?; brackets remain literal
        task, results = start_and_collect(c, "local:C", "*.torrent", path=str(fixture))
        assert task["matchKind"] == "mask", task
        assert sorted(e["name"] for e in results) == ["[NNMClub.to] Сериал.torrent", "[NNMClub.to] Фильм 2024.torrent"]
        task, results = start_and_collect(c, "local:C", "*[NNMClub.to]*", path=str(fixture))
        assert task["matchKind"] == "mask" and len(results) == 3, (task, len(results))
        task, results = start_and_collect(c, "local:C", "обычн?й.txt", path=str(fixture))
        assert [e["name"] for e in results] == ["обычный.txt"], results
        task, results = start_and_collect(c, "local:C", "[nnmclub.TO]", path=str(fixture))
        assert len(results) == 3, "search must be case-insensitive"

        # 4. Result limit + offset pagination
        r = c.post("/api/search/start", json={"storage": "local:C", "pattern": "bulk_*", "path": str(fixture)}, headers=H)
        tid = r.get_json()["task"]["id"]
        deadline = time.time() + 15
        while True:
            d = c.get("/api/search/status", query_string={"id": tid, "offset": 0}, headers=H).get_json()
            if d["task"]["status"] != "running":
                break
            assert time.time() < deadline
            time.sleep(0.03)
        assert d["task"]["resultsCount"] == 500 and d["task"]["truncated"] is True, d["task"]
        assert len(d["results"]) == 500
        page = c.get("/api/search/status", query_string={"id": tid, "offset": 497}, headers=H).get_json()
        assert len(page["results"]) == 3 and page["task"]["resultsCount"] == 500
        # second poll with the same offset returns the same tail
        page2 = c.get("/api/search/status", query_string={"id": tid, "offset": 497}, headers=H).get_json()
        assert [e["path"] for e in page2["results"]] == [e["path"] for e in page["results"]]

        # 5. Validation & missing task
        r = c.post("/api/search/start", json={"storage": "local:C", "pattern": "   ", "path": str(fixture)}, headers=H)
        assert r.status_code == 400, r.get_json()
        r = c.post("/api/search/start", json={"storage": "local:C", "pattern": "x", "path": str(fixture / "нет-такой")}, headers=H)
        assert r.status_code == 404, r.get_json()
        r = c.post("/api/search/start", json={"storage": "nope", "pattern": "x"}, headers=H)
        assert r.status_code == 404, r.get_json()
        r = c.get("/api/search/status", query_string={"id": "missing"}, headers=H)
        assert r.status_code == 404, r.get_json()

        # 6. Cancellation of a real whole-drive scan
        r = c.post("/api/search/start", json={"storage": "local:C", "pattern": "zzzz_unlikely_pattern_9876"}, headers=H)
        assert r.status_code == 202
        tid = r.get_json()["task"]["id"]
        r = c.post("/api/search/cancel", json={"id": tid}, headers=H)
        assert r.status_code == 200
        assert r.get_json()["task"]["cancelRequested"] is True
        deadline = time.time() + 15
        while True:
            d = c.get("/api/search/status", query_string={"id": tid}, headers=H).get_json()
            if d["task"]["status"] != "running":
                break
            assert time.time() < deadline, "cancelled search did not stop in time"
            time.sleep(0.05)
        assert d["task"]["status"] == "cancelled", d["task"]

        print("SEARCH TESTS PASSED")
    finally:
        shutil.rmtree(fixture, ignore_errors=True)
        shutil.rmtree(cfg_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
