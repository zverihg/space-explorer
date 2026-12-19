"""Flask application: REST API + static frontend for Space Explorer."""
from __future__ import annotations

import hmac
import logging
import mimetypes
import os
import secrets
import sys
import time
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote

from flask import Flask, Response, jsonify, request, send_file, stream_with_context
from werkzeug.exceptions import HTTPException

from .search import SearchManager
from .storages import (
    IMAGE_PREVIEW_EXTENSIONS,
    AUDIO_PREVIEW_EXTENSIONS,
    TEXT_EXTENSIONS,
    VIDEO_PREVIEW_EXTENSIONS,
    LocalStorage,
    StorageError,
    StorageRegistry,
    file_ext,
    open_external,
    reveal_in_explorer,
)

log = logging.getLogger("space_explorer")


def _web_dir() -> Path:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS) / "web"  # type: ignore[attr-defined]
    return Path(__file__).resolve().parent.parent / "web"


def _decode_text(data: bytes) -> str:
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        try:
            return data.decode("utf-16")
        except UnicodeDecodeError:
            pass
    for enc in ("utf-8-sig", "cp1251", "latin-1"):
        try:
            return data.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", errors="replace")


def _content_disposition(name: str, as_attachment: bool) -> str:
    ascii_name = name.encode("ascii", "ignore").decode("ascii").replace('"', "")
    ascii_name = "".join(ch for ch in ascii_name if ch.isprintable() and ch not in "\\/").strip() or "file"
    kind = "attachment" if as_attachment else "inline"
    return f"{kind}; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name, safe='')}"


def create_app(
    config_path: Optional[Path] = None,
    token: Optional[str] = None,
) -> Flask:
    web_dir = _web_dir()
    app = Flask(
        __name__,
        static_folder=str(web_dir),
        static_url_path="",
    )
    app.config["JSON_AS_ASCII"] = False
    app.json.ensure_ascii = False
    app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
    app.config["SPACE_TOKEN"] = token or secrets.token_urlsafe(24)
    app.config["PRESENCE"] = {
        "last_seen": 0.0,
        "bye_at": 0.0,
        "ever_seen": False,
    }
    registry = StorageRegistry(config_path)
    app.config["REGISTRY"] = registry
    search_manager = SearchManager(registry)
    app.config["SEARCH"] = search_manager

    # ------------------------------------------------------------------
    # Auth: every API call needs the per-process token
    # ------------------------------------------------------------------
    @app.before_request
    def _check_token():
        if not request.path.startswith("/api/"):
            return None
        if request.path == "/api/health":
            return None
        supplied = request.headers.get("X-Space-Token") or request.args.get("token") or ""
        if not hmac.compare_digest(str(supplied), app.config["SPACE_TOKEN"]):
            return jsonify(ok=False, error="Неавторизованный запрос. Перезапустите приложение."), 401
        return None

    # ------------------------------------------------------------------
    # Errors
    # ------------------------------------------------------------------
    @app.errorhandler(StorageError)
    def _handle_storage_error(err: StorageError):
        if request.path == "/api/raw":
            return Response(err.message, status=err.status, mimetype="text/plain; charset=utf-8")
        return jsonify(ok=False, error=err.message), err.status

    @app.errorhandler(HTTPException)
    def _handle_http_error(err: HTTPException):
        if request.path.startswith("/api/"):
            return jsonify(ok=False, error=err.description or err.name), err.code or 500
        return err

    @app.errorhandler(Exception)
    def _handle_unexpected(err: Exception):
        log.exception("Unhandled error on %s", request.path)
        if request.path.startswith("/api/"):
            return jsonify(ok=False, error=f"Внутренняя ошибка: {err}"), 500
        return "Internal Server Error", 500

    # ------------------------------------------------------------------
    # Pages
    # ------------------------------------------------------------------
    @app.route("/")
    def index():
        html = (web_dir / "index.html").read_text(encoding="utf-8")
        html = html.replace("__SPACE_TOKEN__", app.config["SPACE_TOKEN"])
        resp = Response(html, mimetype="text/html; charset=utf-8")
        resp.headers["Cache-Control"] = "no-store"
        return resp

    @app.route("/favicon.ico")
    def favicon():
        ico = web_dir / "assets" / "icon.ico"
        if ico.exists():
            return send_file(str(ico), mimetype="image/x-icon", max_age=3600)
        return Response(status=404)

    # ------------------------------------------------------------------
    # Presence / heartbeat
    # ------------------------------------------------------------------
    @app.route("/api/health")
    def health():
        return jsonify(ok=True, app="Space Explorer", version="1.1.0")

    @app.route("/api/ping", methods=["POST", "GET"])
    def ping():
        presence = app.config["PRESENCE"]
        presence["last_seen"] = time.time()
        presence["bye_at"] = 0.0
        presence["ever_seen"] = True
        return jsonify(ok=True)

    @app.route("/api/bye", methods=["POST"])
    def bye():
        presence = app.config["PRESENCE"]
        presence["bye_at"] = time.time()
        return jsonify(ok=True)

    # ------------------------------------------------------------------
    # Storages
    # ------------------------------------------------------------------
    @app.route("/api/storages", methods=["GET"])
    def list_storages():
        return jsonify(ok=True, storages=registry.list_infos())

    @app.route("/api/storages", methods=["POST"])
    def add_storage():
        body = request.get_json(silent=True) or {}
        info = registry.add_remote(
            kind=body.get("kind", ""),
            name=body.get("name", ""),
            accent=body.get("accent"),
            config=body.get("config") if isinstance(body.get("config"), dict) else {},
        )
        return jsonify(ok=True, storage=info), 201

    @app.route("/api/storages/<storage_id>", methods=["DELETE"])
    def delete_storage(storage_id: str):
        registry.remove_remote(storage_id)
        return jsonify(ok=True)

    # ------------------------------------------------------------------
    # Browsing
    # ------------------------------------------------------------------
    @app.route("/api/list", methods=["GET"])
    def list_dir():
        storage_id = request.args.get("storage", "")
        path = request.args.get("path") or None
        show_hidden = request.args.get("hidden", "0") in ("1", "true", "yes")
        storage = registry.get(storage_id)
        result = storage.list_dir(path, show_hidden=show_hidden)
        result["ok"] = True
        return jsonify(result)

    @app.route("/api/mkdir", methods=["POST"])
    def make_dir():
        body = request.get_json(silent=True) or {}
        storage = registry.get(str(body.get("storage", "")))
        target = storage.mkdir(str(body.get("path") or "/"), str(body.get("name") or ""))
        return jsonify(ok=True, path=target), 201

    @app.route("/api/rename", methods=["POST"])
    def rename():
        body = request.get_json(silent=True) or {}
        storage = registry.get(str(body.get("storage", "")))
        target = storage.rename(str(body.get("path") or ""), str(body.get("new_name") or ""))
        return jsonify(ok=True, path=target)

    @app.route("/api/delete", methods=["POST"])
    def delete():
        body = request.get_json(silent=True) or {}
        storage = registry.get(str(body.get("storage", "")))
        how = storage.delete(str(body.get("path") or ""))
        return jsonify(ok=True, how=how)

    @app.route("/api/open", methods=["POST"])
    def open_item():
        body = request.get_json(silent=True) or {}
        storage = registry.get(str(body.get("storage", "")))
        open_external(storage, str(body.get("path") or ""))
        return jsonify(ok=True)

    @app.route("/api/reveal", methods=["POST"])
    def reveal():
        body = request.get_json(silent=True) or {}
        storage = registry.get(str(body.get("storage", "")))
        if not isinstance(storage, LocalStorage):
            raise StorageError("Показ в проводнике доступен только для локальных дисков.", 400)
        reveal_in_explorer(storage.local_path(str(body.get("path") or "")))
        return jsonify(ok=True)

    # ------------------------------------------------------------------
    # Recursive search (background task + polling)
    # ------------------------------------------------------------------
    @app.route("/api/search/start", methods=["POST"])
    def search_start():
        body = request.get_json(silent=True) or {}
        payload = search_manager.start(
            storage_id=str(body.get("storage") or ""),
            pattern=str(body.get("pattern") or ""),
            hidden=bool(body.get("hidden", False)),
            path=body.get("path") or None,
        )
        return jsonify(ok=True, **payload), 202

    @app.route("/api/search/status", methods=["GET"])
    def search_status():
        task_id = request.args.get("id", "")
        try:
            offset = int(request.args.get("offset", "0"))
        except (TypeError, ValueError):
            offset = 0
        payload = search_manager.status(task_id, offset)
        return jsonify(ok=True, **payload)

    @app.route("/api/search/cancel", methods=["POST"])
    def search_cancel():
        body = request.get_json(silent=True) or {}
        payload = search_manager.cancel(str(body.get("id") or ""))
        return jsonify(ok=True, **payload)

    @app.route("/api/upload", methods=["POST"])
    def upload():
        storage_id = request.form.get("storage", "")
        parent = request.form.get("path") or "/"
        storage = registry.get(storage_id)
        files = [f for f in request.files.getlist("files") if f and f.filename]
        if not files:
            raise StorageError("Не выбрано ни одного файла для загрузки.", 400)
        uploaded = []
        for f in files:
            uploaded.append(storage.save_upload(parent, f.filename, f.stream))
        return jsonify(ok=True, uploaded=uploaded), 201

    # ------------------------------------------------------------------
    # Preview & raw files
    # ------------------------------------------------------------------
    @app.route("/api/preview", methods=["GET"])
    def preview():
        storage_id = request.args.get("storage", "")
        path = request.args.get("path", "")
        storage = registry.get(storage_id)
        name = os.path.basename(path.rstrip("/\\"))
        ext = file_ext(name)
        raw_url = f"/api/raw?storage={quote(storage_id, safe='')}&path={quote(path, safe='')}&inline=1&token={quote(app.config['SPACE_TOKEN'], safe='')}"
        if ext in IMAGE_PREVIEW_EXTENSIONS:
            return jsonify(ok=True, kind="image", url=raw_url, ext=ext)
        if ext in VIDEO_PREVIEW_EXTENSIONS:
            return jsonify(ok=True, kind="video", url=raw_url, ext=ext)
        if ext in AUDIO_PREVIEW_EXTENSIONS:
            return jsonify(ok=True, kind="audio", url=raw_url, ext=ext)
        if ext == "pdf":
            return jsonify(ok=True, kind="pdf", url=raw_url + "#toolbar=0&navpanes=0&view=FitH", ext=ext)
        if ext in TEXT_EXTENSIONS:
            limit = 48 * 1024
            stream = storage.open_stream(path)
            try:
                data = stream.read(limit + 1)
            finally:
                stream.close()
            raw = bytes(data)
            truncated = len(raw) > limit
            if truncated:
                raw = raw[:limit]
            return jsonify(
                ok=True,
                kind="text",
                text=_decode_text(raw),
                truncated=truncated,
                ext=ext,
            )
        return jsonify(ok=True, kind="none", ext=ext, reason="Для этого типа файлов предпросмотр недоступен.")

    @app.route("/api/raw", methods=["GET"])
    def raw():
        storage_id = request.args.get("storage", "")
        path = request.args.get("path", "")
        download = request.args.get("download", "0") in ("1", "true", "yes")
        storage = registry.get(storage_id)
        if isinstance(storage, LocalStorage):
            local = storage.local_path(path)
            if not os.path.isfile(local):
                raise StorageError("Файл не найден.", 404)
            name = os.path.basename(local)
            mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
            resp = send_file(
                local,
                mimetype=mime,
                as_attachment=download,
                download_name=name,
                conditional=True,
                max_age=0,
            )
            resp.headers["Cache-Control"] = "no-store"
            return resp

        name = os.path.basename(storage._norm_path(path))
        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
        stream = storage.open_stream(path)
        headers = {
            "Content-Disposition": _content_disposition(name, download),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        }
        if stream.size is not None:
            headers["Content-Length"] = str(stream.size)

        def generate():
            try:
                for chunk in stream.iter_chunks():
                    yield chunk
            finally:
                stream.close()

        resp = Response(stream_with_context(generate()), mimetype=mime, headers=headers)
        resp.call_on_close(stream.close)
        return resp

    return app
