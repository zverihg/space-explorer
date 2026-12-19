"""Smoke tests for the Space Explorer backend (run: python tests/test_backend.py)."""
import io
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend.api import create_app  # noqa: E402

TOKEN = "test-token"
HEADERS = {"X-Space-Token": TOKEN}


def main():
    fixture = Path(tempfile.mkdtemp(prefix="se_fixture_"))
    folder = fixture / "Папка с файлами"
    folder.mkdir()
    (fixture / "hello.txt").write_text("Привет, звёзды!\n" * 100, encoding="utf-8")
    (fixture / "image.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 100)

    cfg = Path(tempfile.gettempdir()) / "se_test_cfg2.json"
    if cfg.exists():
        cfg.unlink()
    app = create_app(config_path=cfg, token=TOKEN)
    c = app.test_client()

    # list
    r = c.get("/api/list", query_string={"storage": "local:C", "path": str(fixture)}, headers=HEADERS)
    d = r.get_json()
    assert r.status_code == 200 and len(d["entries"]) == 3, d
    names = {e["name"] for e in d["entries"]}
    assert "hello.txt" in names and "Папка с файлами" in names

    # mkdir
    r = c.post("/api/mkdir", json={"storage": "local:C", "path": str(fixture), "name": "Новая папка"}, headers=HEADERS)
    assert r.status_code == 201, r.get_json()
    new_dir = Path(r.get_json()["path"])
    assert new_dir.is_dir()

    # duplicate / invalid names
    r = c.post("/api/mkdir", json={"storage": "local:C", "path": str(fixture), "name": "Новая папка"}, headers=HEADERS)
    assert r.status_code == 409, r.get_json()
    r = c.post("/api/mkdir", json={"storage": "local:C", "path": str(fixture), "name": "a/b"}, headers=HEADERS)
    assert r.status_code == 400

    # upload (and dedupe)
    data = {
        "storage": "local:C",
        "path": str(new_dir),
        "files": (io.BytesIO("данные звёзд".encode("utf-8")), "звёздный файл.txt"),
    }
    r = c.post("/api/upload", data=data, content_type="multipart/form-data", headers=HEADERS)
    assert r.status_code == 201, r.get_json()
    up = r.get_json()["uploaded"][0]
    assert up["name"] == "звёздный файл.txt" and up["size"] > 0, up
    data["files"] = (io.BytesIO("данные звёзд".encode("utf-8")), "звёздный файл.txt")
    r = c.post("/api/upload", data=data, content_type="multipart/form-data", headers=HEADERS)
    assert r.status_code == 201, r.get_json()
    up2 = r.get_json()["uploaded"][0]
    assert up2["name"] == "звёздный файл (2).txt", up2

    # preview text
    r = c.get("/api/preview", query_string={"storage": "local:C", "path": up["path"]}, headers=HEADERS)
    d = r.get_json()
    assert d["kind"] == "text" and "данные звёзд" in d["text"], d

    # raw inline & download
    r = c.get("/api/raw", query_string={"storage": "local:C", "path": str(fixture / "hello.txt"), "token": TOKEN})
    assert r.status_code == 200 and "Привет".encode("utf-8") in r.data
    r = c.get(
        "/api/raw",
        query_string={"storage": "local:C", "path": str(fixture / "hello.txt"), "download": "1", "token": TOKEN},
    )
    assert "attachment" in r.headers["Content-Disposition"]

    # preview image
    r = c.get("/api/preview", query_string={"storage": "local:C", "path": str(fixture / "image.png")}, headers=HEADERS)
    d = r.get_json()
    assert d["kind"] == "image" and "/api/raw" in d["url"], d

    # rename
    r = c.post(
        "/api/rename",
        json={"storage": "local:C", "path": up["path"], "new_name": "переименованный.txt"},
        headers=HEADERS,
    )
    assert r.status_code == 200, r.get_json()
    new_path = Path(r.get_json()["path"])
    assert new_path.exists() and new_path.name == "переименованный.txt"

    # delete file (recycle or permanent)
    r = c.post("/api/delete", json={"storage": "local:C", "path": str(new_path)}, headers=HEADERS)
    d = r.get_json()
    print("delete result:", d)
    assert r.status_code == 200 and d["how"] in ("recycle", "deleted") and not new_path.exists()

    # delete folder
    r = c.post("/api/delete", json={"storage": "local:C", "path": str(new_dir)}, headers=HEADERS)
    assert r.status_code == 200 and not new_dir.exists()

    # confinement of home storage
    r = c.get("/api/list", query_string={"storage": "home", "path": "C:\\Windows"}, headers=HEADERS)
    assert r.status_code == 403, (r.status_code, r.get_json())

    # auth required
    assert c.get("/api/storages").status_code == 401

    # index injects token
    r = c.get("/")
    assert r.status_code == 200 and TOKEN.encode() in r.data

    shutil.rmtree(fixture, ignore_errors=True)
    print("ALL BACKEND CRUD TESTS PASSED")


if __name__ == "__main__":
    main()
