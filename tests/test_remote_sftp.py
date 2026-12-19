"""Tests for the SFTP backend against a local in-process mock SFTP server."""
from __future__ import annotations

import errno
import io
import logging
import os
import posixpath
import shutil
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
logging.getLogger("paramiko").setLevel(logging.CRITICAL)
logging.getLogger("paramiko.transport").setLevel(logging.CRITICAL)

import paramiko  # noqa: E402

from backend.api import create_app  # noqa: E402

USER, PASSWORD = "tester", "s3cret"
HOST_KEY = paramiko.RSAKey.generate(2048)


class StubHandle(paramiko.SFTPHandle):
    def stat(self):
        try:
            f = self.readfile or self.writefile
            return paramiko.SFTPAttributes.from_stat(os.fstat(f.fileno()))
        except OSError as exc:
            return paramiko.SFTPServer.convert_errno(exc.errno)


class StubSFTPServer(paramiko.SFTPServerInterface):
    def __init__(self, server, root, *args, **kwargs):
        super().__init__(server, *args, **kwargs)
        self.base = Path(root).resolve()

    def _full(self, path: str) -> str:
        norm = posixpath.normpath("/" + str(path).replace("\\", "/").lstrip("/"))
        local = (self.base / norm.lstrip("/")).resolve()
        if self.base != local and self.base not in local.parents:
            raise OSError(errno.EACCES, "outside root")
        return str(local)

    def canonicalize(self, path):
        return posixpath.normpath("/" + str(path).replace("\\", "/").lstrip("/"))

    def list_folder(self, path):
        try:
            full = self._full(path)
            out = []
            for name in os.listdir(full):
                attr = paramiko.SFTPAttributes.from_stat(os.lstat(os.path.join(full, name)), filename=name)
                out.append(attr)
            return out
        except OSError as exc:
            return paramiko.SFTPServer.convert_errno(exc.errno)

    def stat(self, path):
        try:
            return paramiko.SFTPAttributes.from_stat(os.stat(self._full(path)))
        except OSError as exc:
            return paramiko.SFTPServer.convert_errno(exc.errno)

    def lstat(self, path):
        try:
            return paramiko.SFTPAttributes.from_stat(os.lstat(self._full(path)))
        except OSError as exc:
            return paramiko.SFTPServer.convert_errno(exc.errno)

    def open(self, path, flags, attr):
        try:
            full = self._full(path)
            fd = os.open(full, flags | getattr(os, "O_BINARY", 0), 0o666)
            if flags & os.O_RDWR:
                mode = "r+b"
            elif flags & os.O_WRONLY:
                mode = "wb"
            else:
                mode = "rb"
            fobj = os.fdopen(fd, mode)
            handle = StubHandle(flags)
            handle.filename = full
            if not (flags & os.O_WRONLY):
                handle.readfile = fobj
            if flags & (os.O_WRONLY | os.O_RDWR):
                handle.writefile = fobj
            return handle
        except OSError as exc:
            return paramiko.SFTPServer.convert_errno(exc.errno)

    def remove(self, path):
        try:
            os.remove(self._full(path))
            return paramiko.SFTP_OK
        except OSError as exc:
            return paramiko.SFTPServer.convert_errno(exc.errno)

    def rename(self, oldpath, newpath):
        try:
            os.rename(self._full(oldpath), self._full(newpath))
            return paramiko.SFTP_OK
        except OSError as exc:
            return paramiko.SFTPServer.convert_errno(exc.errno)

    def mkdir(self, path, attr):
        try:
            os.mkdir(self._full(path), 0o755)
            return paramiko.SFTP_OK
        except OSError as exc:
            return paramiko.SFTPServer.convert_errno(exc.errno)

    def rmdir(self, path):
        try:
            os.rmdir(self._full(path))
            return paramiko.SFTP_OK
        except OSError as exc:
            return paramiko.SFTPServer.convert_errno(exc.errno)


class StubServer(paramiko.ServerInterface):
    def check_channel_request(self, kind, chanid):
        if kind == "session":
            return paramiko.OPEN_SUCCEEDED
        return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED

    def check_auth_password(self, username, password):
        if username == USER and password == PASSWORD:
            return paramiko.AUTH_SUCCESSFUL
        return paramiko.AUTH_FAILED

    def get_allowed_auths(self, username):
        return "password"


class MockSFTPServer:
    def __init__(self, fake_root: Path):
        self.fake_root = fake_root
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(16)
        self.port = self.sock.getsockname()[1]
        self._stop = False
        self._thread = threading.Thread(target=self._accept_loop, daemon=True)
        self._thread.start()

    def _accept_loop(self):
        while not self._stop:
            try:
                client, _ = self.sock.accept()
            except OSError:
                break
            threading.Thread(target=self._handle_client, args=(client,), daemon=True).start()

    def _handle_client(self, client: socket.socket):
        transport = None
        try:
            transport = paramiko.Transport(client)
            transport.add_server_key(HOST_KEY)
            transport.set_subsystem_handler("sftp", paramiko.SFTPServer, StubSFTPServer, root=str(self.fake_root))
            transport.start_server(server=StubServer())
            chan = transport.accept(15)
            if chan is None:
                return
            while transport.is_active() and not chan.closed:
                time.sleep(0.05)
        except Exception:
            pass
        finally:
            if transport is not None:
                try:
                    transport.close()
                except Exception:
                    pass

    def stop(self):
        self._stop = True
        try:
            self.sock.close()
        except OSError:
            pass


def main():
    fake_root = Path(tempfile.mkdtemp(prefix="se_sftp_root_"))
    cfg_dir = Path(tempfile.mkdtemp(prefix="se_sftp_cfg_"))
    cfg = cfg_dir / "config.json"
    home = fake_root / "home" / "tester"
    (home / "Документы").mkdir(parents=True)
    (home / "Документы" / "привет.txt").write_text("Привет с SFTP!", encoding="utf-8")
    (home / "notes.md").write_text("# Mock SFTP server\n", encoding="utf-8")
    (home / "photo.png").write_bytes(b"\x89PNG\r\n\x1a\n" + b"0" * 64)
    outside = fake_root / "secret.txt"
    outside.write_text("must stay outside root", encoding="utf-8")

    sftp_server = MockSFTPServer(fake_root)
    app = create_app(config_path=cfg, token="tok")
    c = app.test_client()
    H = {"X-Space-Token": "tok"}

    try:
        # wrong password
        r = c.post(
            "/api/storages",
            json={"kind": "sftp", "name": "Bad", "config": {"host": "127.0.0.1", "port": sftp_server.port, "username": USER, "password": "wrong", "root": "/home/tester"}},
            headers=H,
        )
        assert r.status_code == 401, (r.status_code, r.get_json())
        assert "пароль" in r.get_json()["error"].lower(), r.get_json()

        # root is a file
        r = c.post(
            "/api/storages",
            json={"kind": "sftp", "name": "Bad", "config": {"host": "127.0.0.1", "port": sftp_server.port, "username": USER, "password": PASSWORD, "root": "/secret.txt"}},
            headers=H,
        )
        assert r.status_code == 400, (r.status_code, r.get_json())

        # add
        r = c.post(
            "/api/storages",
            json={"kind": "sftp", "name": "Домашний сервер", "accent": "#34e3b0", "config": {"host": "127.0.0.1", "port": sftp_server.port, "username": USER, "password": PASSWORD, "root": "/home/tester"}},
            headers=H,
        )
        assert r.status_code == 201, r.get_json()
        created = r.get_json()["storage"]
        sid = created["id"]
        assert sid.startswith("remote:") and created["remote"] and created["badge"] == "SFTP"
        assert created["capacity"] is None and created["detail"] == f"{USER}@127.0.0.1:{sftp_server.port}"
        listed = c.get("/api/storages", headers=H).get_json()["storages"]
        assert PASSWORD not in str(listed)
        assert "Домашний сервер" in str(listed) or "\\u0414\\u043e\\u043c" in str(listed) or any(s["id"] == sid for s in listed)

        # list root
        r = c.get("/api/list", query_string={"storage": sid}, headers=H)
        d = r.get_json()
        assert r.status_code == 200, d
        assert [e["name"] for e in d["entries"]] == ["Документы", "notes.md", "photo.png"], [e["name"] for e in d["entries"]]
        assert d["crumbs"] == [{"name": "Домашний сервер", "path": "/"}]

        # nested listing
        r = c.get("/api/list", query_string={"storage": sid, "path": "/Документы"}, headers=H)
        d = r.get_json()
        assert r.status_code == 200 and [e["name"] for e in d["entries"]] == ["привет.txt"], d
        assert d["parent"] == "/"

        # mkdir + duplicate
        r = c.post("/api/mkdir", json={"storage": sid, "path": "/", "name": "Новая папка"}, headers=H)
        assert r.status_code == 201 and (home / "Новая папка").is_dir(), r.get_json()
        r = c.post("/api/mkdir", json={"storage": sid, "path": "/", "name": "Новая папка"}, headers=H)
        assert r.status_code == 409, r.get_json()

        # upload + dedupe
        data = {"storage": sid, "path": "/Новая папка", "files": (io.BytesIO("данные".encode("utf-8")), "звёздный файл.txt")}
        r = c.post("/api/upload", data=data, content_type="multipart/form-data", headers=H)
        assert r.status_code == 201, r.get_json()
        up = r.get_json()["uploaded"][0]
        assert up["name"] == "звёздный файл.txt" and up["size"] == len("данные".encode("utf-8")), up
        assert (home / "Новая папка" / "звёздный файл.txt").exists()
        data["files"] = (io.BytesIO(b"again"), "звёздный файл.txt")
        r = c.post("/api/upload", data=data, content_type="multipart/form-data", headers=H)
        up2 = r.get_json()["uploaded"][0]
        assert up2["name"] == "звёздный файл (2).txt", up2

        # preview
        r = c.get("/api/preview", query_string={"storage": sid, "path": up["path"]}, headers=H)
        d = r.get_json()
        assert d["kind"] == "text" and "данные" in d["text"], d
        r = c.get("/api/preview", query_string={"storage": sid, "path": "/photo.png"}, headers=H)
        assert r.get_json()["kind"] == "image"

        # raw inline + download
        r = c.get("/api/raw", query_string={"storage": sid, "path": up["path"], "token": "tok"})
        assert r.status_code == 200 and "данные".encode("utf-8") in r.data
        r = c.get("/api/raw", query_string={"storage": sid, "path": up["path"], "download": "1", "token": "tok"})
        assert r.status_code == 200 and "attachment" in r.headers["Content-Disposition"] and "UTF-8''" in r.headers["Content-Disposition"]
        assert "данные".encode("utf-8") in r.data

        # rename + conflict
        r = c.post("/api/rename", json={"storage": sid, "path": up["path"], "new_name": "новое имя.txt"}, headers=H)
        assert r.status_code == 200, r.get_json()
        new_path = r.get_json()["path"]
        assert new_path == "/Новая папка/новое имя.txt" and (home / "Новая папка" / "новое имя.txt").exists()
        r = c.post("/api/rename", json={"storage": sid, "path": new_path, "new_name": "звёздный файл (2).txt"}, headers=H)
        assert r.status_code == 409, (r.status_code, r.get_json())

        # delete folder recursively
        r = c.post("/api/delete", json={"storage": sid, "path": "/Новая папка"}, headers=H)
        assert r.status_code == 200 and r.get_json()["how"] == "deleted", r.get_json()
        assert not (home / "Новая папка").exists()

        # missing folder
        r = c.get("/api/list", query_string={"storage": sid, "path": "/нет-такой"}, headers=H)
        assert r.status_code == 404, (r.status_code, r.get_json())

        # remove storage
        r = c.delete(f"/api/storages/{sid}", headers=H)
        assert r.status_code == 200
        assert not any(s["id"] == sid for s in c.get("/api/storages", headers=H).get_json()["storages"])

        print("SFTP TESTS PASSED")
    finally:
        sftp_server.stop()
        shutil.rmtree(fake_root, ignore_errors=True)
        shutil.rmtree(cfg_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
