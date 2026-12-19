"""Tests for the WebDAV backend against a local mock WebDAV server."""
from __future__ import annotations

import base64
import io
import logging
import os
import shutil
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, unquote, urlparse
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
logging.getLogger("werkzeug").setLevel(logging.ERROR)

from flask import Flask, Response, request, send_file  # noqa: E402
from werkzeug.serving import make_server  # noqa: E402

from backend.api import create_app  # noqa: E402

BASE = "/dav/"
USER, PASSWORD = "tester", "s3cret"


def make_dav_app(dav_root: Path) -> Flask:
    app = Flask(__name__)

    def authorized() -> bool:
        header = request.headers.get("Authorization", "")
        if not header.startswith("Basic "):
            return False
        try:
            user, pwd = base64.b64decode(header[6:]).decode("utf-8").split(":", 1)
        except Exception:
            return False
        return user == USER and pwd == PASSWORD

    def resolve() -> tuple[str, Path, bool]:
        # URL path after /dav/
        raw = unquote(request.path)
        rel = raw[len(BASE):] if raw.startswith(BASE) else raw.lstrip("/")
        clean = rel.strip("/")
        target = (dav_root / clean).resolve()
        if dav_root.resolve() not in [target, *target.parents]:
            raise PermissionError("outside root")
        is_dir_path = raw.endswith("/") or target.is_dir()
        return clean, target, is_dir_path

    def prop_xml(rel: str, target: Path, quota: bool = False) -> str:
        href = BASE + quote(rel, safe="/")
        if target.is_dir():
            if not href.endswith("/"):
                href += "/"
            rtype = "<d:resourcetype><d:collection/></d:resourcetype>"
            extra = ""
        else:
            rtype = "<d:resourcetype/>"
            stat = target.stat()
            extra = f"<d:getcontentlength>{stat.st_size}</d:getcontentlength>"
        if quota:
            used = sum(p.stat().st_size for p in dav_root.rglob("*") if p.is_file())
            props = f"<d:quota-used-bytes>{used}</d:quota-used-bytes><d:quota-available-bytes>{1024 * 1024 * 1024}</d:quota-available-bytes>"
            return f"<d:response><d:href>{escape(href)}</d:href><d:propstat><d:prop>{props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"
        if target.is_dir():
            mtime = datetime.fromtimestamp(target.stat().st_mtime, tz=timezone.utc).strftime("%a, %d %b %Y %H:%M:%S GMT")
        else:
            mtime = datetime.fromtimestamp(target.stat().st_mtime, tz=timezone.utc).strftime("%a, %d %b %Y %H:%M:%S GMT")
        return (
            f"<d:response><d:href>{escape(href)}</d:href>"
            f"<d:propstat><d:prop>{rtype}{extra}<d:getlastmodified>{mtime}</d:getlastmodified></d:prop>"
            f"<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"
        )

    def multistatus(items: list[str]) -> Response:
        xml = '<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">' + "".join(items) + "</d:multistatus>"
        return Response(xml, status=207, mimetype="application/xml")

    @app.before_request
    def auth():
        if not authorized():
            r = Response("Unauthorized", status=401)
            r.headers["WWW-Authenticate"] = 'Basic realm="mock-dav"'
            return r

    @app.route(BASE, defaults={"sub": ""}, methods=["PROPFIND"])
    @app.route(BASE + "<path:sub>", methods=["PROPFIND"])
    def propfind(sub):
        clean, target, _ = resolve()
        if not target.exists():
            return Response("Not found", status=404)
        body = request.get_data(as_text=True)
        quota_only = "quota-used-bytes" in body and "resourcetype" not in body
        items = []
        rel = "" if target == dav_root.resolve() else clean
        if quota_only:
            items.append(prop_xml(rel, target, quota=True))
            return multistatus(items)
        items.append(prop_xml(rel, target))
        depth = request.headers.get("Depth", "1")
        if depth != "0" and target.is_dir():
            for child in sorted(target.iterdir(), key=lambda p: p.name):
                child_rel = f"{rel}/{child.name}" if rel else child.name
                items.append(prop_xml(child_rel, child))
        return multistatus(items)

    def check_parent(target: Path) -> bool:
        return target.parent.exists()

    @app.route(BASE + "<path:sub>", methods=["MKCOL"])
    def mkcol(sub):
        _, target, _ = resolve()
        if target.exists():
            return Response("Method Not Allowed", status=405)
        if not check_parent(target):
            return Response("Conflict", status=409)
        target.mkdir()
        return Response(status=201)

    @app.route(BASE + "<path:sub>", methods=["PUT"])
    def put(sub):
        _, target, _ = resolve()
        if not check_parent(target):
            return Response("Conflict", status=409)
        existed = target.exists()
        target.write_bytes(request.get_data())
        return Response(status=204 if existed else 201)

    @app.route(BASE + "<path:sub>", methods=["GET"])
    def get(sub):
        _, target, _ = resolve()
        if not target.is_file():
            return Response("Not found", status=404)
        return send_file(target, conditional=True)

    @app.route(BASE + "<path:sub>", methods=["DELETE"])
    def delete(sub):
        _, target, _ = resolve()
        if not target.exists():
            return Response("Not found", status=404)
        if target == dav_root.resolve():
            return Response("Forbidden", status=403)
        if target.is_dir():
            shutil.rmtree(target)
        else:
            target.unlink()
        return Response(status=204)

    @app.route(BASE + "<path:sub>", methods=["MOVE"])
    def move(sub):
        _, target, _ = resolve()
        if not target.exists():
            return Response("Not found", status=404)
        dest = request.headers.get("Destination", "")
        parsed = urlparse(dest)
        dest_raw = unquote(parsed.path)
        rel = dest_raw[len(BASE):] if dest_raw.startswith(BASE) else dest_raw.lstrip("/")
        dest_path = (dav_root / rel.strip("/")).resolve()
        if target == dav_root.resolve() or dav_root.resolve() not in [dest_path, *dest_path.parents]:
            return Response("Forbidden", status=403)
        if dest_path.exists() and request.headers.get("Overwrite", "F").upper() == "F":
            return Response("Precondition Failed", status=412)
        if not dest_path.parent.exists():
            return Response("Conflict", status=409)
        os.replace(target, dest_path) if target.is_file() else os.rename(target, dest_path)
        return Response(status=201)

    return app


def main():
    dav_root = Path(tempfile.mkdtemp(prefix="se_dav_root_"))
    cfg_dir = Path(tempfile.mkdtemp(prefix="se_dav_cfg_"))
    cfg = cfg_dir / "config.json"
    (dav_root / "Документы").mkdir()
    (dav_root / "Документы" / "привет.txt").write_text("Привет с WebDAV!", encoding="utf-8")
    (dav_root / "readme.md").write_text("# Mock cloud\n", encoding="utf-8")
    (dav_root / "picture.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 64)

    dav_server = make_server("127.0.0.1", 0, make_dav_app(dav_root), threaded=True)
    threading.Thread(target=dav_server.serve_forever, daemon=True).start()
    dav_url = f"http://127.0.0.1:{dav_server.server_port}/dav/"

    app = create_app(config_path=cfg, token="tok")
    c = app.test_client()
    H = {"X-Space-Token": "tok"}

    try:
        # bad credentials rejected with a friendly message
        r = c.post(
            "/api/storages",
            json={"kind": "webdav", "name": "Bad", "config": {"url": dav_url, "username": USER, "password": "wrong"}},
            headers=H,
        )
        assert r.status_code == 401, (r.status_code, r.get_json())
        assert "пароль" in r.get_json()["error"].lower(), r.get_json()

        # unreachable server
        r = c.post(
            "/api/storages",
            json={"kind": "webdav", "name": "Bad", "config": {"url": "http://127.0.0.1:9/dav/", "username": "x", "password": "y"}},
            headers=H,
        )
        assert r.status_code == 502, (r.status_code, r.get_json())

        # add storage
        r = c.post(
            "/api/storages",
            json={"kind": "webdav", "name": "Тестовое облако", "accent": "#f472d0", "config": {"url": dav_url, "username": USER, "password": PASSWORD}},
            headers=H,
        )
        assert r.status_code == 201, r.get_json()
        created = r.get_json()["storage"]
        sid = created["id"]
        assert sid.startswith("remote:") and created["remote"] is True
        assert created["badge"] == "WebDAV" and created["name"] == "Тестовое облако"
        assert created["capacity"] and created["capacity"]["total"] > 0, created

        # API never leaks the password
        listed = c.get("/api/storages", headers=H).get_json()["storages"]
        assert any(s["id"] == sid for s in listed)
        assert PASSWORD not in str(listed), "password leaked via API"
        assert "password" not in str(listed).lower()

        # list root
        r = c.get("/api/list", query_string={"storage": sid}, headers=H)
        d = r.get_json()
        assert r.status_code == 200, d
        names = [e["name"] for e in d["entries"]]
        assert names == ["Документы", "picture.png", "readme.md"], names
        assert d["crumbs"] == [{"name": "Тестовое облако", "path": "/"}]
        assert d["parent"] is None

        # list nested Cyrillic folder
        r = c.get("/api/list", query_string={"storage": sid, "path": "/Документы"}, headers=H)
        d = r.get_json()
        assert r.status_code == 200, d
        assert [e["name"] for e in d["entries"]] == ["привет.txt"], d["entries"]
        assert d["parent"] == "/"

        # mkdir
        r = c.post("/api/mkdir", json={"storage": sid, "path": "/", "name": "Новая папка"}, headers=H)
        assert r.status_code == 201 and (dav_root / "Новая папка").is_dir(), r.get_json()
        r = c.post("/api/mkdir", json={"storage": sid, "path": "/", "name": "Новая папка"}, headers=H)
        assert r.status_code == 409, r.get_json()

        # upload + dedupe
        data = {"storage": sid, "path": "/Новая папка", "files": (io.BytesIO("данные".encode("utf-8")), "звёздный файл.txt")}
        r = c.post("/api/upload", data=data, content_type="multipart/form-data", headers=H)
        assert r.status_code == 201, r.get_json()
        up = r.get_json()["uploaded"][0]
        assert up["name"] == "звёздный файл.txt" and up["size"] == len("данные".encode("utf-8")), up
        data["files"] = (io.BytesIO(b"again"), "звёздный файл.txt")
        r = c.post("/api/upload", data=data, content_type="multipart/form-data", headers=H)
        up2 = r.get_json()["uploaded"][0]
        assert up2["name"] == "звёздный файл (2).txt", up2

        # preview text + image kind
        r = c.get("/api/preview", query_string={"storage": sid, "path": up["path"]}, headers=H)
        d = r.get_json()
        assert d["kind"] == "text" and "данные" in d["text"], d
        r = c.get("/api/preview", query_string={"storage": sid, "path": "/picture.png"}, headers=H)
        assert r.get_json()["kind"] == "image"

        # raw inline + download
        r = c.get("/api/raw", query_string={"storage": sid, "path": up["path"], "token": "tok"})
        assert r.status_code == 200 and "данные".encode("utf-8") in r.data
        assert "inline" in r.headers["Content-Disposition"]
        r = c.get("/api/raw", query_string={"storage": sid, "path": up["path"], "download": "1", "token": "tok"})
        assert r.status_code == 200 and "attachment" in r.headers["Content-Disposition"]
        assert "filename*=UTF-8''" in r.headers["Content-Disposition"]
        assert "данные".encode("utf-8") in r.data

        # rename
        r = c.post("/api/rename", json={"storage": sid, "path": up["path"], "new_name": "новое имя.txt"}, headers=H)
        assert r.status_code == 200, r.get_json()
        new_path = r.get_json()["path"]
        assert new_path == "/Новая папка/новое имя.txt" and (dav_root / "Новая папка" / "новое имя.txt").exists()
        # rename conflict
        r = c.post("/api/rename", json={"storage": sid, "path": new_path, "new_name": "звёздный файл (2).txt"}, headers=H)
        assert r.status_code == 409, (r.status_code, r.get_json())

        # delete folder recursively
        r = c.post("/api/delete", json={"storage": sid, "path": "/Новая папка"}, headers=H)
        assert r.status_code == 200 and r.get_json()["how"] == "deleted", r.get_json()
        assert not (dav_root / "Новая папка").exists()

        # missing path
        r = c.get("/api/list", query_string={"storage": sid, "path": "/нет-такой"}, headers=H)
        assert r.status_code == 404, (r.status_code, r.get_json())

        # reveal is not available for remote storages
        r = c.post("/api/reveal", json={"storage": sid, "path": "/readme.md"}, headers=H)
        assert r.status_code == 400

        # remove storage
        r = c.delete(f"/api/storages/{sid}", headers=H)
        assert r.status_code == 200
        listed = c.get("/api/storages", headers=H).get_json()["storages"]
        assert not any(s["id"] == sid for s in listed)
        # password removed from disk config
        raw_cfg = cfg.read_text(encoding="utf-8") if cfg.exists() else ""
        assert PASSWORD not in raw_cfg and sid not in raw_cfg

        print("WEBDAV TESTS PASSED")
    finally:
        dav_server.shutdown()
        shutil.rmtree(dav_root, ignore_errors=True)
        shutil.rmtree(cfg_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
