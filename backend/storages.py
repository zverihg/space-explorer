"""Storage backends for Space Explorer.

Every drive, home folder or remote server is exposed as a "star system" with a
single unified interface: list_dir, mkdir, rename, delete, upload, open_stream.
"""
from __future__ import annotations

import json
import mimetypes
import os
import posixpath
import re
import shutil
import socket
import stat as stat_mod
import tempfile
import threading
import time
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any, BinaryIO, Iterator, Optional
from urllib.parse import quote, unquote, urlparse

import paramiko
import requests

from .winops import IS_WINDOWS, list_windows_drives, send_to_recycle_bin


class StorageError(Exception):
    """User-facing error raised by storage operations."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


# ---------------------------------------------------------------------------
# File categories
# ---------------------------------------------------------------------------

_EXT_CATEGORIES: dict[str, set[str]] = {
    "image": {
        "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "tif", "tiff",
        "heic", "heif", "avif", "psd", "raw", "cr2", "nef", "dds", "tga",
    },
    "video": {
        "mp4", "mkv", "avi", "mov", "wmv", "webm", "m4v", "flv", "mpg", "mpeg",
        "ts", "m2ts", "3gp", "ogv", "vob", "rmvb",
    },
    "audio": {
        "mp3", "wav", "flac", "ogg", "oga", "opus", "m4a", "aac", "wma", "aiff",
        "aif", "mid", "midi", "amr", "mka",
    },
    "document": {
        "pdf", "doc", "docx", "rtf", "odt", "xls", "xlsx", "ods", "ppt", "pptx",
        "odp", "txt", "md", "markdown", "csv", "tsv", "epub", "fb2", "djvu",
        "log", "tex", "pages", "numbers", "key", "one", "chm",
    },
    "code": {
        "py", "pyw", "js", "mjs", "cjs", "jsx", "ts", "tsx", "html", "htm",
        "css", "scss", "sass", "less", "json", "jsonc", "xml", "yaml", "yml",
        "toml", "ini", "cfg", "conf", "env", "c", "h", "cpp", "cc", "cxx", "hpp",
        "cs", "java", "kt", "kts", "go", "rs", "rb", "php", "swift", "lua", "r",
        "sql", "sh", "bash", "zsh", "bat", "cmd", "ps1", "psm1", "vue", "svelte",
        "gradle", "cmake", "dockerfile", "gitignore", "editorconfig",
    },
    "archive": {
        "zip", "rar", "7z", "tar", "gz", "gzip", "bz2", "xz", "zst", "tgz", "tbz2",
        "cab", "arj", "lz", "lzma", "jar", "war", "apk", "ipa", "nupkg", "pak",
        "xapk", "bundle", "torrent",
    },
    "executable": {
        "exe", "msi", "com", "dll", "sys", "drv", "scr", "pif", "cpl", "ocx",
        "appx", "msix", "appimage", "dmg", "deb", "rpm",
    },
    "model": {
        "obj", "fbx", "stl", "glb", "gltf", "blend", "3ds", "dae", "ply", "usdz",
        "max", "ma", "mb", "c4d", "unitypackage", "asset",
    },
    "disk": {"iso", "img", "vhd", "vhdx", "vmdk", "vdi", "qcow2", "bin", "cue", "nrg"},
}

EXT_TO_CATEGORY: dict[str, str] = {}
for _cat, _exts in _EXT_CATEGORIES.items():
    for _e in _exts:
        EXT_TO_CATEGORY[_e] = _cat

TEXT_EXTENSIONS = {
    "txt", "md", "markdown", "log", "csv", "tsv", "json", "jsonc", "xml", "yaml",
    "yml", "toml", "ini", "cfg", "conf", "env", "py", "pyw", "js", "mjs", "cjs",
    "jsx", "ts", "tsx", "html", "htm", "css", "scss", "sass", "less", "c", "h",
    "cpp", "cc", "cxx", "hpp", "cs", "java", "kt", "kts", "go", "rs", "rb", "php",
    "swift", "lua", "r", "sql", "sh", "bash", "zsh", "bat", "cmd", "ps1", "psm1",
    "vue", "svelte", "gradle", "cmake", "gitignore", "editorconfig", "dockerfile",
    "tex", "srt", "vtt", "properties", "reg", "diff", "patch", "rst", "adoc",
}
VIDEO_PREVIEW_EXTENSIONS = {"mp4", "webm", "ogv", "m4v", "mov"}
AUDIO_PREVIEW_EXTENSIONS = {
    "mp3", "wav", "ogg", "oga", "opus", "m4a", "aac", "flac", "weba",
}
IMAGE_PREVIEW_EXTENSIONS = {
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "avif",
}

INVALID_NAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def file_ext(name: str) -> str:
    """Lowercase extension without dot. Dotfiles such as .gitignore keep their name."""
    base = os.path.basename(name)
    if base.startswith(".") and base.count(".") == 1:
        return base[1:].lower()
    if "." not in base:
        return ""
    return base.rsplit(".", 1)[1].lower()


def category_for(name: str, is_dir: bool) -> str:
    if is_dir:
        return "folder"
    ext = file_ext(name)
    if ext in EXT_TO_CATEGORY:
        return EXT_TO_CATEGORY[ext]
    if name.lower() in ("makefile", "dockerfile", "license", "readme"):
        return "document"
    return "other"


def validate_name(name: str) -> str:
    name = (name or "").strip()
    if not name:
        raise StorageError("Имя не может быть пустым.")
    if name in (".", ".."):
        raise StorageError("Недопустимое имя.")
    if len(name) > 255:
        raise StorageError("Имя слишком длинное (максимум 255 символов).")
    if INVALID_NAME_CHARS.search(name):
        raise StorageError('Имя не должно содержать символы < > : " / \\ | ? *')
    if name.endswith("."):
        raise StorageError("Имя не может заканчиваться точкой.")
    stem = name.split(".", 1)[0].upper()
    if stem in RESERVED_NAMES:
        raise StorageError("Это имя зарезервировано системой.")
    return name


def iso_time(ts: Optional[float]) -> Optional[str]:
    if ts is None:
        return None
    try:
        return (
            datetime.fromtimestamp(float(ts), tz=timezone.utc)
            .isoformat()
            .replace("+00:00", "Z")
        )
    except (OverflowError, OSError, ValueError):
        return None


def parse_http_date(value: Optional[str]) -> Optional[str]:
    if not value:
        return None
    try:
        dt = parsedate_to_datetime(value)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    except Exception:
        return None


def make_entry(
    name: str,
    path: str,
    is_dir: bool,
    *,
    size: Optional[int] = None,
    modified: Optional[str] = None,
    created: Optional[str] = None,
    hidden: bool = False,
    children: Optional[int] = None,
    children_more: bool = False,
    mime: Optional[str] = None,
) -> dict[str, Any]:
    ext = "" if is_dir else file_ext(name)
    if mime is None and not is_dir:
        mime = mimetypes.guess_type(name)[0] or ""
    return {
        "name": name,
        "path": path,
        "is_dir": is_dir,
        "size": None if is_dir else int(size or 0),
        "modified": modified,
        "created": created,
        "ext": ext,
        "category": category_for(name, is_dir),
        "hidden": bool(hidden),
        "children": None if not is_dir else children,
        "children_more": bool(children_more),
        "mime": mime or "",
    }


def _sort_key(entry: dict[str, Any]):
    return (0 if entry["is_dir"] else 1, entry["name"].casefold())


def _build_listing(storage: Any, path: str, entries: list[dict[str, Any]]) -> dict[str, Any]:
    entries.sort(key=_sort_key)
    folders = sum(1 for e in entries if e["is_dir"])
    files = len(entries) - folders
    total_size = sum(e["size"] or 0 for e in entries if not e["is_dir"])
    return {
        "storage": storage.id,
        "path": path,
        "parent": storage.parent_path(path),
        "crumbs": storage.crumbs(path),
        "entries": entries,
        "stats": {
            "folders": folders,
            "files": files,
            "size": total_size,
            "total": len(entries),
        },
    }


# ---------------------------------------------------------------------------
# Local storage (drives, home folder)
# ---------------------------------------------------------------------------


class LocalStorage:
    """A folder tree on a local / mounted Windows drive."""

    remote = False

    def __init__(
        self,
        *,
        id: str,
        root: str,
        name: str,
        short: str,
        kind: str,
        badge: str,
        detail: str,
        accent: str,
        drive_type: str = "fixed",
        recycle: bool = True,
        count_children: bool = True,
        remote: bool = False,
    ):
        self.id = id
        self.root = os.path.abspath(root)
        if self.root.endswith(":") :
            self.root += "\\"
        self.name = name
        self.short = short
        self.kind = kind
        self.badge = badge
        self.detail = detail
        self.accent = accent
        self.drive_type = drive_type
        self.recycle = recycle
        self.count_children = count_children
        self.remote = remote

    # -- info -------------------------------------------------------------
    def info(self) -> dict[str, Any]:
        capacity = None
        try:
            usage = shutil.disk_usage(self.root)
            capacity = {
                "total": int(usage.total),
                "free": int(usage.free),
                "used": int(usage.total - usage.free),
            }
        except OSError:
            pass
        return {
            "id": self.id,
            "kind": self.kind,
            "name": self.name,
            "short": self.short,
            "badge": self.badge,
            "detail": self.detail,
            "accent": self.accent,
            "capacity": capacity,
            "remote": self.remote,
            "recycle": self.recycle,
        }

    # -- path helpers -----------------------------------------------------
    @staticmethod
    def _normcase(p: str) -> str:
        return os.path.normcase(os.path.abspath(p))

    def _resolve(self, path: Optional[str]) -> str:
        if not path:
            return self.root
        if not os.path.isabs(path):
            raise StorageError("Путь должен быть абсолютным.", 400)
        p = os.path.abspath(path)
        root_n = self._normcase(self.root)
        p_n = self._normcase(p)
        try:
            inside = os.path.commonpath([root_n, p_n]) == root_n
        except ValueError:
            inside = False
        if not inside:
            raise StorageError("Путь находится вне этого хранилища.", 403)
        return p

    def crumbs(self, path: str) -> list[dict[str, str]]:
        p = self._resolve(path)
        root_n = self._normcase(self.root)
        if root_n == self._normcase(p):
            return [{"name": self.short, "path": self.root}]
        rel = os.path.relpath(p, self.root)
        crumbs = [{"name": self.short, "path": self.root}]
        cur = self.root
        for part in rel.split(os.sep):
            if not part:
                continue
            cur = os.path.join(cur, part)
            crumbs.append({"name": part, "path": cur})
        return crumbs

    def parent_path(self, path: str) -> Optional[str]:
        p = self._resolve(path)
        if self._normcase(p) == self._normcase(self.root):
            return None
        return os.path.dirname(p)

    # -- listing ----------------------------------------------------------
    def _quick_count(self, folder: str, limit: int = 80) -> tuple[Optional[int], bool]:
        count = 0
        try:
            with os.scandir(folder) as it:
                for e in it:
                    try:
                        st = e.stat(follow_symlinks=False)
                        attrs = getattr(st, "st_file_attributes", 0)
                        if attrs & 0x2 or attrs & 0x4:
                            continue
                    except OSError:
                        pass
                    if e.name.startswith("."):
                        continue
                    count += 1
                    if count >= limit:
                        return count, True
        except OSError:
            return None, False
        return count, False

    def _entry_for(self, path: str, *, with_children: bool = False) -> dict[str, Any]:
        try:
            st = os.stat(path)
        except FileNotFoundError:
            raise StorageError("Объект не найден.", 404)
        except PermissionError:
            raise StorageError("Доступ запрещён.", 403)
        except OSError as exc:
            raise StorageError(_friendly_os_error(exc), 502)
        is_dir = stat_mod.S_ISDIR(st.st_mode)
        name = os.path.basename(path.rstrip("\\/")) or path
        attrs = getattr(st, "st_file_attributes", 0)
        hidden = bool(attrs & 0x2) or bool(attrs & 0x4) or name.startswith(".")
        children = None
        children_more = False
        if is_dir and with_children and self.count_children and not hidden:
            children, children_more = self._quick_count(path)
        return make_entry(
            name,
            path,
            is_dir,
            size=None if is_dir else st.st_size,
            modified=iso_time(st.st_mtime),
            created=iso_time(getattr(st, "st_birthtime", None) or st.st_ctime),
            hidden=hidden,
            children=children,
            children_more=children_more,
        )

    def list_dir(self, path: Optional[str] = None, *, show_hidden: bool = False) -> dict[str, Any]:
        p = self._resolve(path)
        if not os.path.exists(p):
            raise StorageError("Папка не найдена. Возможно, диск был отключён.", 404)
        if not os.path.isdir(p):
            raise StorageError("Указанный путь не является папкой.", 400)
        entries: list[dict[str, Any]] = []
        try:
            with os.scandir(p) as it:
                for de in it:
                    name = de.name
                    if not show_hidden and name.startswith("."):
                        continue
                    try:
                        st = de.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    attrs = getattr(st, "st_file_attributes", 0)
                    hidden = bool(attrs & 0x2) or bool(attrs & 0x4) or name.startswith(".")
                    if hidden and not show_hidden:
                        continue
                    is_dir = stat_mod.S_ISDIR(st.st_mode)
                    # Directory symlinks / junctions are browsable.
                    if not is_dir and stat_mod.S_ISLNK(st.st_mode):
                        try:
                            is_dir = de.is_dir(follow_symlinks=True)
                        except OSError:
                            is_dir = False
                    child_path = os.path.join(p, name)
                    children = None
                    children_more = False
                    if is_dir and self.count_children and not hidden:
                        children, children_more = self._quick_count(child_path)
                    try:
                        entries.append(
                            make_entry(
                                name,
                                child_path,
                                is_dir,
                                size=None if is_dir else st.st_size,
                                modified=iso_time(st.st_mtime),
                                created=iso_time(
                                    getattr(st, "st_birthtime", None) or st.st_ctime
                                ),
                                hidden=hidden,
                                children=children,
                                children_more=children_more,
                            )
                        )
                    except (ValueError, OverflowError):
                        continue
        except PermissionError:
            raise StorageError("Нет доступа к этой папке.", 403)
        except FileNotFoundError:
            raise StorageError("Папка не найдена.", 404)
        except OSError as exc:
            raise StorageError(_friendly_os_error(exc), 502)
        return _build_listing(self, p, entries)

    def stat(self, path: str) -> dict[str, Any]:
        p = self._resolve(path)
        return self._entry_for(p)

    # -- mutations --------------------------------------------------------
    def mkdir(self, parent: str, name: str) -> str:
        name = validate_name(name)
        p = self._resolve(parent)
        if not os.path.isdir(p):
            raise StorageError("Родительская папка не найдена.", 404)
        target = os.path.join(p, name)
        if os.path.exists(target):
            raise StorageError("Папка или файл с таким именем уже существует.", 409)
        try:
            os.mkdir(target)
        except PermissionError:
            raise StorageError("Нет прав на создание папки в этом месте.", 403)
        except FileExistsError:
            raise StorageError("Папка или файл с таким именем уже существует.", 409)
        except OSError as exc:
            raise StorageError(_friendly_os_error(exc), 502)
        return target

    def rename(self, path: str, new_name: str) -> str:
        new_name = validate_name(new_name)
        p = self._resolve(path)
        if self._normcase(p) == self._normcase(self.root):
            raise StorageError("Нельзя переименовать корень хранилища.", 400)
        if not os.path.exists(p):
            raise StorageError("Объект не найден.", 404)
        target = os.path.join(os.path.dirname(p), new_name)
        same = self._normcase(target) == self._normcase(p)
        if not same and os.path.exists(target):
            raise StorageError("Объект с таким именем уже существует.", 409)
        if os.path.basename(p) == new_name:
            return p
        try:
            os.rename(p, target)
        except PermissionError:
            raise StorageError("Нет прав на переименование объекта.", 403)
        except FileExistsError:
            raise StorageError("Объект с таким именем уже существует.", 409)
        except OSError as exc:
            raise StorageError(_friendly_os_error(exc), 502)
        return target

    def delete(self, path: str) -> str:
        """Delete file/folder. Returns 'recycle' or 'deleted'."""
        p = self._resolve(path)
        if self._normcase(p) == self._normcase(self.root):
            raise StorageError("Нельзя удалить корень хранилища.", 400)
        if not os.path.lexists(p):
            raise StorageError("Объект не найден.", 404)
        if self.recycle and (self.drive_type in ("fixed", "removable", "ramdisk") or self.kind == "home"):
            if send_to_recycle_bin(p):
                if not os.path.lexists(p):
                    return "recycle"
            # Recycle Bin unavailable (e.g. some network/removable setups): fall through.
        try:
            if os.path.isdir(p) and not os.path.islink(p):
                shutil.rmtree(p, onerror=_force_remove)
            else:
                try:
                    os.remove(p)
                except PermissionError:
                    os.chmod(p, stat_mod.S_IWRITE)
                    os.remove(p)
        except FileNotFoundError:
            raise StorageError("Объект не найден.", 404)
        except PermissionError:
            raise StorageError("Нет прав на удаление объекта.", 403)
        except OSError as exc:
            raise StorageError(_friendly_os_error(exc), 502)
        return "deleted"

    def unique_name(self, parent: str, filename: str) -> str:
        """Return filename or 'name (2).ext' that does not exist in parent."""
        base = _sanitize_upload_name(filename)
        p = self._resolve(parent)
        stem, dot, ext = base.rpartition(".")
        if not dot or not stem:
            stem, ext = base, ""
        else:
            ext = "." + ext
        candidate = base
        n = 2
        while os.path.exists(os.path.join(p, candidate)):
            candidate = f"{stem} ({n}){ext}"
            n += 1
        return candidate

    def save_upload(self, parent: str, filename: str, stream: BinaryIO) -> dict[str, Any]:
        p = self._resolve(parent)
        if not os.path.isdir(p):
            raise StorageError("Папка для загрузки не найдена.", 404)
        name = self.unique_name(p, filename)
        target = os.path.join(p, name)
        try:
            with open(target, "wb") as out:
                shutil.copyfileobj(stream, out, length=1024 * 1024)
        except PermissionError:
            raise StorageError("Нет прав на запись в эту папку.", 403)
        except OSError as exc:
            try:
                if os.path.exists(target):
                    os.remove(target)
            except OSError:
                pass
            raise StorageError(_friendly_os_error(exc), 502)
        return self._entry_for(target)

    def open_stream(self, path: str) -> "LocalStream":
        p = self._resolve(path)
        if not os.path.isfile(p):
            raise StorageError("Файл не найден.", 404)
        try:
            return LocalStream(p)
        except PermissionError:
            raise StorageError("Нет прав на чтение файла.", 403)
        except OSError as exc:
            raise StorageError(_friendly_os_error(exc), 502)

    def local_path(self, path: str) -> str:
        return self._resolve(path)


class LocalStream:
    def __init__(self, path: str):
        self.path = path
        self.size = os.path.getsize(path)
        self._fh = open(path, "rb")

    def read(self, limit: int = -1) -> bytes:
        return self._fh.read(limit)

    def iter_chunks(self, size: int = 256 * 1024) -> Iterator[bytes]:
        try:
            while True:
                chunk = self._fh.read(size)
                if not chunk:
                    break
                yield chunk
        finally:
            self.close()

    def close(self) -> None:
        try:
            self._fh.close()
        except Exception:
            pass


def _force_remove(func, path, exc_info):
    try:
        os.chmod(path, stat_mod.S_IWRITE | stat_mod.S_IREAD)
        func(path)
    except OSError:
        raise


def _sanitize_upload_name(filename: str) -> str:
    name = (filename or "").replace("\\", "/").split("/")[-1]
    # Remove control characters and characters invalid on Windows.
    name = re.sub(r'[\x00-\x1f<>:"|?*]', "_", name).strip().rstrip(".")
    if not name:
        name = "file"
    return name[:200]


def _friendly_os_error(exc: OSError) -> str:
    winerror = getattr(exc, "winerror", None)
    errno = getattr(exc, "errno", None)
    if winerror in (2, 3):
        return "Путь не найден."
    if winerror in (5,):
        return "Доступ запрещён."
    if winerror in (15, 21, 53, 64, 67, 123, 1117):
        return "Диск или сетевой ресурс недоступен."
    if winerror in (32, 33):
        return "Файл занят другой программой."
    if winerror == 112:
        return "На диске недостаточно места."
    if winerror == 206:
        return "Слишком длинный путь или имя файла."
    if errno in (28,):
        return "На диске недостаточно места."
    if errno in (13,):
        return "Доступ запрещён."
    if errno in (30,):
        return "Файл доступен только для чтения."
    text = getattr(exc, "strerror", None) or str(exc)
    return f"Ошибка файловой системы: {text}"


# ---------------------------------------------------------------------------
# Remote storage base
# ---------------------------------------------------------------------------


class RemoteStream:
    """Common interface for streaming a remote file."""

    size: Optional[int] = None

    def read(self, limit: int = -1) -> bytes:  # pragma: no cover - interface
        raise NotImplementedError

    def iter_chunks(self, size: int = 256 * 1024) -> Iterator[bytes]:  # pragma: no cover
        raise NotImplementedError

    def close(self) -> None:  # pragma: no cover
        raise NotImplementedError


class RemoteStorage:
    kind = "remote"
    badge = "Remote"
    remote = True
    recycle = False

    def __init__(self, sid: str, name: str, accent: str, config: dict[str, Any], quota: Optional[dict] = None):
        self.id = sid
        self.name = name
        self.short = name
        self.accent = accent
        self.config = dict(config)
        self.quota = quota if isinstance(quota, dict) else None

    def info(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "name": self.name,
            "short": self.short,
            "badge": self.badge,
            "detail": self.detail,
            "accent": self.accent,
            "capacity": self.quota,
            "remote": True,
            "recycle": False,
        }

    @property
    def detail(self) -> str:
        return self.badge

    @staticmethod
    def _norm_path(path: Optional[str]) -> str:
        raw = (path or "/").replace("\\", "/")
        if "\x00" in raw:
            raise StorageError("Некорректный путь.", 400)
        raw = "/" + raw.lstrip("/")
        p = posixpath.normpath(raw)
        if not p.startswith("/"):
            p = "/" + p
        return "/" + p.lstrip("/") if p != "/" else "/"

    def _join(self, parent: str, name: str) -> str:
        parent = self._norm_path(parent)
        return posixpath.join(parent, name) if parent != "/" else "/" + name

    def crumbs(self, path: str) -> list[dict[str, str]]:
        p = self._norm_path(path)
        crumbs = [{"name": self.short, "path": "/"}]
        if p != "/":
            cur = ""
            for part in p.strip("/").split("/"):
                cur = f"{cur}/{part}"
                crumbs.append({"name": part, "path": cur})
        return crumbs

    def parent_path(self, path: str) -> Optional[str]:
        p = self._norm_path(path)
        if p == "/":
            return None
        parent = posixpath.dirname(p)
        return parent if parent.startswith("/") else "/"


# ---------------------------------------------------------------------------
# WebDAV
# ---------------------------------------------------------------------------

_DAV_PROPFIND_BODY = (
    '<?xml version="1.0" encoding="utf-8"?>'
    '<d:propfind xmlns:d="DAV:"><d:prop>'
    "<d:resourcetype/><d:getcontentlength/><d:getlastmodified/>"
    "<d:getcreated/><d:getetag/>"
    "</d:prop></d:propfind>"
)
_DAV_QUOTA_BODY = (
    '<?xml version="1.0" encoding="utf-8"?>'
    '<d:propfind xmlns:d="DAV:"><d:prop>'
    "<d:quota-used-bytes/><d:quota-available-bytes/>"
    "</d:prop></d:propfind>"
)


def _local_tag(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


class WebDAVStream(RemoteStream):
    def __init__(self, response: requests.Response):
        self.response = response
        self.size = None
        cl = response.headers.get("Content-Length")
        if cl and cl.isdigit():
            self.size = int(cl)
        self._iter = response.iter_content(chunk_size=128 * 1024)
        self._buffer = bytearray()
        self._closed = False

    def read(self, limit: int = -1) -> bytes:
        if limit is None or limit < 0:
            data = bytes(self._buffer)
            self._buffer.clear()
            for chunk in self._iter:
                data += chunk
            self.close()
            return data
        while len(self._buffer) < limit:
            try:
                chunk = next(self._iter)
            except StopIteration:
                break
            if chunk:
                self._buffer.extend(chunk)
        data = bytes(self._buffer[:limit])
        del self._buffer[:limit]
        return data

    def iter_chunks(self, size: int = 256 * 1024) -> Iterator[bytes]:
        try:
            if self._buffer:
                buf = bytes(self._buffer)
                self._buffer.clear()
                yield buf
            for chunk in self._iter:
                if chunk:
                    yield chunk
        finally:
            self.close()

    def close(self) -> None:
        if not self._closed:
            self._closed = True
            try:
                self.response.close()
            except Exception:
                pass


class WebDAVStorage(RemoteStorage):
    kind = "webdav"
    badge = "WebDAV"

    def __init__(self, sid, name, accent, config, quota=None):
        super().__init__(sid, name, accent, config, quota)
        url = str(config.get("url", "")).strip()
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise StorageError("Укажите корректный URL WebDAV (http:// или https://).", 400)
        if not url.endswith("/"):
            url += "/"
        self.base_url = url
        self.username = str(config.get("username", "") or "")
        self.password = str(config.get("password", "") or "")
        self.verify_tls = bool(config.get("verify_tls", True))
        self._auth = (self.username, self.password) if self.username or self.password else None
        self._base_path = unquote(parsed.path or "/")
        if not self._base_path.endswith("/"):
            self._base_path += "/"

    @property
    def detail(self) -> str:
        parsed = urlparse(self.base_url)
        host = parsed.netloc
        if parsed.scheme == "http":
            host += " · HTTP"
        return host

    def _url(self, logical_path: Optional[str] = None) -> str:
        p = self._norm_path(logical_path)
        if p == "/":
            return self.base_url
        encoded = "/".join(quote(seg, safe="") for seg in p.strip("/").split("/"))
        return self.base_url + encoded

    def _request(self, method: str, logical_path: Optional[str], **kwargs) -> requests.Response:
        timeout = kwargs.pop("timeout", (8, 45))
        headers = kwargs.pop("headers", None) or {}
        try:
            return requests.request(
                method,
                self._url(logical_path),
                auth=self._auth,
                headers=headers,
                timeout=timeout,
                verify=self.verify_tls,
                **kwargs,
            )
        except requests.exceptions.SSLError:
            raise StorageError(
                "Ошибка SSL-сертификата сервера. Проверьте адрес или отключите строгую проверку TLS.",
                502,
            )
        except requests.exceptions.Timeout:
            raise StorageError("Сервер WebDAV не отвечает (превышено время ожидания).", 504)
        except (requests.exceptions.ConnectionError, requests.exceptions.ChunkedEncodingError):
            raise StorageError(
                "Не удалось подключиться к WebDAV-серверу. Проверьте адрес и доступность сети.",
                502,
            )
        except (requests.exceptions.InvalidURL, requests.exceptions.MissingSchema):
            raise StorageError("Некорректный URL WebDAV-хранилища.", 400)
        except requests.exceptions.RequestException as exc:
            raise StorageError(f"Ошибка сети: {exc}", 502)

    @staticmethod
    def _http_error(resp: requests.Response) -> StorageError:
        code = resp.status_code
        if code in (401,):
            return StorageError("Неверный логин или пароль WebDAV.", 401)
        if code == 403:
            return StorageError("Доступ к WebDAV-хранилищу запрещён.", 403)
        if code == 404:
            return StorageError("Объект не найден на WebDAV-сервере.", 404)
        if code == 409:
            return StorageError("Конфликт путей на WebDAV-сервере (возможно, нет родительской папки).", 409)
        if code == 412:
            return StorageError("Объект с таким именем уже существует.", 409)
        if code == 423:
            return StorageError("Ресурс заблокирован другим пользователем.", 423)
        if code == 507:
            return StorageError("На WebDAV-сервере недостаточно места.", 507)
        if code >= 500:
            return StorageError(f"Ошибка WebDAV-сервера (код {code}).", 502)
        return StorageError(f"WebDAV-сервер отклонил запрос (код {code}).", code if 400 <= code < 500 else 400)

    # -- XML --------------------------------------------------------------
    @staticmethod
    def _parse_multistatus(xml_bytes: bytes) -> list[dict[str, Any]]:
        try:
            root = ET.fromstring(xml_bytes)
        except ET.ParseError:
            raise StorageError("Сервер вернул некорректный ответ WebDAV (не XML).", 502)
        results: list[dict[str, Any]] = []
        for resp in root.iter():
            if _local_tag(resp.tag) != "response":
                continue
            item: dict[str, Any] = {
                "href": "",
                "is_dir": False,
                "size": None,
                "modified": None,
                "created": None,
                "quota_used": None,
                "quota_available": None,
            }
            found_props = False
            for child in resp:
                tag = _local_tag(child.tag)
                if tag == "href" and child.text:
                    item["href"] = child.text.strip()
                elif tag == "propstat":
                    status_el = next((c for c in child if _local_tag(c.tag) == "status"), None)
                    status_txt = (status_el.text or "") if status_el is not None else ""
                    if status_txt and " 200 " not in status_txt:
                        continue
                    for prop_container in child:
                        if _local_tag(prop_container.tag) != "prop":
                            continue
                        found_props = True
                        WebDAVStorage._read_props(prop_container, item)
            if not found_props:
                prop = next((c for c in resp if _local_tag(c.tag) == "prop"), None)
                if prop is not None:
                    WebDAVStorage._read_props(prop, item)
            if item["href"]:
                results.append(item)
        return results

    @staticmethod
    def _read_props(prop_container, item: dict[str, Any]) -> None:
        for p in prop_container:
            tag = _local_tag(p.tag)
            if tag == "resourcetype":
                if any(_local_tag(c.tag) == "collection" for c in p):
                    item["is_dir"] = True
            elif tag == "getcontentlength":
                try:
                    item["size"] = int((p.text or "0").strip())
                except ValueError:
                    item["size"] = 0
            elif tag == "getlastmodified":
                item["modified"] = parse_http_date((p.text or "").strip())
            elif tag == "getcreated":
                try:
                    dt = datetime.fromisoformat((p.text or "").strip().replace("Z", "+00:00"))
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)
                    item["created"] = dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
                except ValueError:
                    pass
            elif tag == "quota-used-bytes":
                try:
                    item["quota_used"] = int((p.text or "").strip())
                except ValueError:
                    pass
            elif tag == "quota-available-bytes":
                try:
                    item["quota_available"] = int((p.text or "").strip())
                except ValueError:
                    pass

    def _self_paths(self, logical_path: str) -> set[str]:
        url = self._url(logical_path)
        parsed = urlparse(url)
        raw = parsed.path or "/"
        return {raw.rstrip("/") or "/", unquote(raw).rstrip("/") or "/"}

    # -- operations -------------------------------------------------------
    def test_connection(self) -> Optional[dict]:
        resp = self._request(
            "PROPFIND",
            "/",
            headers={"Depth": "0", "Content-Type": "application/xml; charset=utf-8"},
            data=_DAV_PROPFIND_BODY.encode("utf-8"),
        )
        if resp.status_code not in (200, 207):
            raise self._http_error(resp)
        # Probe quota (RFC 4331), ignoring failures.
        quota = None
        try:
            q = self._request(
                "PROPFIND",
                "/",
                headers={"Depth": "0", "Content-Type": "application/xml; charset=utf-8"},
                data=_DAV_QUOTA_BODY.encode("utf-8"),
            )
            if q.status_code in (200, 207):
                items = self._parse_multistatus(q.content)
                if items:
                    used = items[0]["quota_used"]
                    avail = items[0]["quota_available"]
                    if used is not None and avail is not None and used + avail > 0:
                        quota = {
                            "total": used + avail,
                            "free": avail,
                            "used": used,
                        }
        except StorageError:
            quota = None
        return quota

    def list_dir(self, path: Optional[str] = None, *, show_hidden: bool = False) -> dict[str, Any]:
        p = self._norm_path(path)
        resp = self._request(
            "PROPFIND",
            p,
            headers={"Depth": "1", "Content-Type": "application/xml; charset=utf-8"},
            data=_DAV_PROPFIND_BODY.encode("utf-8"),
        )
        if resp.status_code not in (200, 207):
            raise self._http_error(resp)
        items = self._parse_multistatus(resp.content)
        self_paths = self._self_paths(p)
        entries: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in items:
            href = item["href"]
            parsed = urlparse(href)
            raw_path = parsed.path or href
            decoded = unquote(raw_path)
            key = decoded.rstrip("/") or "/"
            if key in self_paths or (raw_path.rstrip("/") or "/") in self_paths:
                continue
            seg = decoded.rstrip("/").split("/")[-1]
            if not seg or seg in (".", ".."):
                continue
            hidden = seg.startswith(".")
            if hidden and not show_hidden:
                continue
            child_path = self._join(p, seg)
            if child_path in seen:
                continue
            seen.add(child_path)
            entries.append(
                make_entry(
                    seg,
                    child_path,
                    bool(item["is_dir"]),
                    size=None if item["is_dir"] else item["size"],
                    modified=item["modified"],
                    created=item["created"] or item["modified"],
                    hidden=hidden,
                )
            )
        listing = _build_listing(self, p, entries)
        # If we did not find the requested folder itself in the response, it may not exist.
        exists_in_response = any(
            unquote(urlparse(it["href"]).path).rstrip("/") in self_paths or
            (urlparse(it["href"]).path.rstrip("/") or "/") in self_paths
            for it in items
        )
        if not exists_in_response:
            raise StorageError("Папка не найдена на WebDAV-сервере.", 404)
        return listing

    def mkdir(self, parent: str, name: str) -> str:
        name = validate_name(name)
        target = self._join(parent, name)
        resp = self._request("MKCOL", target)
        if resp.status_code in (200, 201):
            return target
        if resp.status_code == 405:
            raise StorageError("Папка или файл с таким именем уже существует.", 409)
        raise self._http_error(resp)

    def rename(self, path: str, new_name: str) -> str:
        new_name = validate_name(new_name)
        p = self._norm_path(path)
        if p == "/":
            raise StorageError("Нельзя переименовать корень хранилища.", 400)
        target = self._join(posixpath.dirname(p) or "/", new_name)
        if target == p:
            return p
        resp = self._request(
            "MOVE",
            p,
            headers={"Destination": self._url(target), "Overwrite": "F"},
        )
        if resp.status_code in (200, 201, 204):
            return target
        if resp.status_code == 412:
            raise StorageError("Объект с таким именем уже существует.", 409)
        if resp.status_code == 409:
            raise StorageError("Объект с таким именем уже существует или перемещение недоступно.", 409)
        raise self._http_error(resp)

    def delete(self, path: str) -> str:
        p = self._norm_path(path)
        if p == "/":
            raise StorageError("Нельзя удалить корень хранилища.", 400)
        resp = self._request("DELETE", p)
        if resp.status_code in (200, 202, 204, 207):
            return "deleted"
        raise self._http_error(resp)

    def unique_name(self, parent: str, filename: str) -> str:
        base = _sanitize_upload_name(filename)
        listing = self.list_dir(parent, show_hidden=True)
        existing = {e["name"].casefold() for e in listing["entries"]}
        stem, dot, ext = base.rpartition(".")
        if not dot or not stem:
            stem, ext = base, ""
        else:
            ext = "." + ext
        candidate = base
        n = 2
        while candidate.casefold() in existing:
            candidate = f"{stem} ({n}){ext}"
            n += 1
        return candidate

    def save_upload(self, parent: str, filename: str, stream: BinaryIO) -> dict[str, Any]:
        parent_p = self._norm_path(parent)
        name = self.unique_name(parent_p, filename)
        target = self._join(parent_p, name)
        fd, tmp = tempfile.mkstemp(prefix="se_upload_")
        os.close(fd)
        size = 0
        try:
            with open(tmp, "wb") as out:
                shutil.copyfileobj(stream, out, length=1024 * 1024)
            size = os.path.getsize(tmp)
            with open(tmp, "rb") as fh:
                resp = self._request(
                    "PUT",
                    target,
                    data=fh,
                    headers={"Content-Length": str(size)},
                    timeout=(8, 600),
                )
            if resp.status_code not in (200, 201, 204):
                raise self._http_error(resp)
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass
        now = iso_time(time.time())
        return make_entry(name, target, False, size=size, modified=now, created=now)

    def open_stream(self, path: str) -> RemoteStream:
        p = self._norm_path(path)
        resp = self._request("GET", p, stream=True, timeout=(8, 120))
        if resp.status_code not in (200, 206):
            try:
                resp.close()
            except Exception:
                pass
            raise self._http_error(resp)
        return WebDAVStream(resp)


# ---------------------------------------------------------------------------
# SFTP
# ---------------------------------------------------------------------------


class SFTPStream(RemoteStream):
    def __init__(self, client: paramiko.SSHClient, sftp: paramiko.SFTPClient, fh, size: Optional[int]):
        self._client = client
        self._sftp = sftp
        self._fh: Optional[Any] = fh
        self.size = size
        self._closed = False

    def read(self, limit: int = -1) -> bytes:
        if self._fh is None:
            return b""
        if limit is None or limit < 0:
            return self._fh.read()
        return self._fh.read(limit)

    def iter_chunks(self, size: int = 256 * 1024) -> Iterator[bytes]:
        try:
            while self._fh is not None:
                chunk = self._fh.read(size)
                if not chunk:
                    break
                yield chunk
        finally:
            self.close()

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        for closer in (
            lambda: self._fh.close() if self._fh is not None else None,
            lambda: self._sftp.close(),
            lambda: self._client.close(),
        ):
            try:
                closer()
            except Exception:
                pass
        self._fh = None


class SFTPStorage(RemoteStorage):
    kind = "sftp"
    badge = "SFTP"

    def __init__(self, sid, name, accent, config, quota=None):
        super().__init__(sid, name, accent, config, quota)
        self.host = str(config.get("host", "")).strip()
        if not self.host:
            raise StorageError("Укажите адрес SFTP-сервера.", 400)
        try:
            self.port = int(config.get("port") or 22)
        except (TypeError, ValueError):
            raise StorageError("Некорректный порт SFTP.", 400)
        if not (1 <= self.port <= 65535):
            raise StorageError("Порт должен быть в диапазоне 1–65535.", 400)
        self.username = str(config.get("username", "") or "").strip()
        if not self.username:
            raise StorageError("Укажите имя пользователя SFTP.", 400)
        self.password = str(config.get("password", "") or "")
        root = str(config.get("root", "/") or "/").replace("\\", "/")
        if not root.startswith("/"):
            root = "/" + root
        self.root = posixpath.normpath(root)
        if not self.root.startswith("/"):
            self.root = "/" + self.root

    @property
    def detail(self) -> str:
        host = self.host + (f":{self.port}" if self.port != 22 else "")
        return f"{self.username}@{host}"

    def _connect(self) -> tuple[paramiko.SSHClient, paramiko.SFTPClient]:
        client = paramiko.SSHClient()
        client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        try:
            client.connect(
                hostname=self.host,
                port=self.port,
                username=self.username,
                password=self.password,
                timeout=10,
                banner_timeout=20,
                auth_timeout=20,
                look_for_keys=False,
                allow_agent=False,
            )
            sftp = client.open_sftp()
            return client, sftp
        except paramiko.AuthenticationException:
            client.close()
            raise StorageError("Неверный логин или пароль SFTP.", 401)
        except (socket.gaierror, socket.timeout, TimeoutError):
            client.close()
            raise StorageError("SFTP-сервер не отвечает. Проверьте адрес и порт.", 504)
        except paramiko.SSHException as exc:
            client.close()
            raise StorageError(f"Ошибка SSH-подключения: {exc}", 502)
        except OSError as exc:
            client.close()
            raise StorageError(
                f"Не удалось подключиться к SFTP-серверу: {getattr(exc, 'strerror', None) or exc}",
                502,
            )
        except Exception:
            client.close()
            raise

    def _remote_path(self, logical: Optional[str]) -> str:
        p = self._norm_path(logical)
        rel = p.lstrip("/")
        if not rel:
            return self.root
        rp = posixpath.join(self.root, rel)
        rp = posixpath.normpath(rp)
        if self.root != "/" and not (rp == self.root or rp.startswith(self.root + "/")):
            raise StorageError("Путь находится вне корня хранилища.", 403)
        return rp

    @staticmethod
    def _io_error(exc: Exception) -> StorageError:
        if isinstance(exc, FileNotFoundError):
            return StorageError("Объект не найден на SFTP-сервере.", 404)
        if isinstance(exc, PermissionError):
            return StorageError("Доступ запрещён на SFTP-сервере.", 403)
        if isinstance(exc, IOError) or isinstance(exc, OSError):
            errno = getattr(exc, "errno", None)
            if errno == 2:
                return StorageError("Объект не найден на SFTP-сервере.", 404)
            if errno == 13:
                return StorageError("Доступ запрещён на SFTP-сервере.", 403)
            if errno in (4, 11, 31):
                return StorageError("Объект с таким именем уже существует.", 409)
            return StorageError(f"Ошибка SFTP: {getattr(exc, 'strerror', None) or exc}", 502)
        return StorageError(f"Ошибка SFTP: {exc}", 502)

    @staticmethod
    def _entry_from_attr(logical_path: str, name: str, attr) -> dict[str, Any]:
        is_dir = stat_mod.S_ISDIR(attr.st_mode)
        hidden = name.startswith(".")
        return make_entry(
            name,
            logical_path,
            is_dir,
            size=None if is_dir else (attr.st_size or 0),
            modified=iso_time(attr.st_mtime),
            created=None,
            hidden=hidden,
        )

    def test_connection(self) -> Optional[dict]:
        try:
            client, sftp = self._connect()
            try:
                attr = sftp.stat(self.root)
                if not stat_mod.S_ISDIR(attr.st_mode):
                    raise StorageError("Корневой путь SFTP не является папкой.", 400)
            finally:
                sftp.close()
                client.close()
        except StorageError:
            raise
        except Exception as exc:
            raise self._io_error(exc)
        return None

    def list_dir(self, path: Optional[str] = None, *, show_hidden: bool = False) -> dict[str, Any]:
        p = self._norm_path(path)
        rp = self._remote_path(p)
        try:
            client, sftp = self._connect()
            try:
                entries: list[dict[str, Any]] = []
                for attr in sftp.listdir_attr(rp):
                    name = attr.filename
                    if name in (".", ".."):
                        continue
                    hidden = name.startswith(".")
                    if hidden and not show_hidden:
                        continue
                    child = self._join(p, name)
                    entries.append(self._entry_from_attr(child, name, attr))
            finally:
                sftp.close()
                client.close()
        except StorageError:
            raise
        except Exception as exc:
            raise self._io_error(exc)
        return _build_listing(self, p, entries)

    def mkdir(self, parent: str, name: str) -> str:
        name = validate_name(name)
        logical = self._join(parent, name)
        rp = self._remote_path(logical)
        try:
            client, sftp = self._connect()
            try:
                try:
                    sftp.stat(rp)
                    raise StorageError("Папка или файл с таким именем уже существует.", 409)
                except IOError:
                    pass
                sftp.mkdir(rp)
            finally:
                sftp.close()
                client.close()
        except StorageError:
            raise
        except Exception as exc:
            raise self._io_error(exc)
        return logical

    def rename(self, path: str, new_name: str) -> str:
        new_name = validate_name(new_name)
        p = self._norm_path(path)
        if p == "/":
            raise StorageError("Нельзя переименовать корень хранилища.", 400)
        target_logical = self._join(posixpath.dirname(p) or "/", new_name)
        if target_logical == p:
            return p
        rp = self._remote_path(p)
        target = self._remote_path(target_logical)
        try:
            client, sftp = self._connect()
            try:
                try:
                    sftp.stat(target)
                    raise StorageError("Объект с таким именем уже существует.", 409)
                except IOError:
                    pass
                sftp.rename(rp, target)
            finally:
                sftp.close()
                client.close()
        except StorageError:
            raise
        except Exception as exc:
            raise self._io_error(exc)
        return target_logical

    @staticmethod
    def _remove_tree(sftp: paramiko.SFTPClient, rp: str) -> None:
        try:
            attr = sftp.lstat(rp)
        except IOError:
            raise
        if stat_mod.S_ISDIR(attr.st_mode):
            for child in sftp.listdir_attr(rp):
                SFTPStorage._remove_tree(sftp, posixpath.join(rp, child.filename))
            sftp.rmdir(rp)
        else:
            sftp.remove(rp)

    def delete(self, path: str) -> str:
        p = self._norm_path(path)
        if p == "/":
            raise StorageError("Нельзя удалить корень хранилища.", 400)
        rp = self._remote_path(p)
        try:
            client, sftp = self._connect()
            try:
                self._remove_tree(sftp, rp)
            finally:
                sftp.close()
                client.close()
        except StorageError:
            raise
        except Exception as exc:
            raise self._io_error(exc)
        return "deleted"

    def unique_name(self, parent: str, filename: str) -> str:
        base = _sanitize_upload_name(filename)
        listing = self.list_dir(parent, show_hidden=True)
        existing = {e["name"].casefold() for e in listing["entries"]}
        stem, dot, ext = base.rpartition(".")
        if not dot or not stem:
            stem, ext = base, ""
        else:
            ext = "." + ext
        candidate = base
        n = 2
        while candidate.casefold() in existing:
            candidate = f"{stem} ({n}){ext}"
            n += 1
        return candidate

    def save_upload(self, parent: str, filename: str, stream: BinaryIO) -> dict[str, Any]:
        parent_p = self._norm_path(parent)
        name = self.unique_name(parent_p, filename)
        logical = self._join(parent_p, name)
        rp = self._remote_path(logical)
        fd, tmp = tempfile.mkstemp(prefix="se_upload_")
        os.close(fd)
        size = 0
        try:
            with open(tmp, "wb") as out:
                shutil.copyfileobj(stream, out, length=1024 * 1024)
            size = os.path.getsize(tmp)
            try:
                client, sftp = self._connect()
                try:
                    sftp.put(tmp, rp)
                finally:
                    sftp.close()
                    client.close()
            except StorageError:
                raise
            except Exception as exc:
                raise self._io_error(exc)
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass
        return make_entry(
            name,
            logical,
            False,
            size=size,
            modified=iso_time(time.time()),
            created=iso_time(time.time()),
        )

    def open_stream(self, path: str) -> RemoteStream:
        p = self._norm_path(path)
        rp = self._remote_path(p)
        client = None
        try:
            client, sftp = self._connect()
            attr = sftp.stat(rp)
            if stat_mod.S_ISDIR(attr.st_mode):
                sftp.close()
                client.close()
                raise StorageError("Нельзя открыть папку как файл.", 400)
            fh = sftp.open(rp, "rb")
            fh.set_pipelined(True)
            return SFTPStream(client, sftp, fh, attr.st_size)
        except StorageError:
            raise
        except Exception as exc:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass
            raise self._io_error(exc)


# ---------------------------------------------------------------------------
# Registry
# ---------------------------------------------------------------------------

ACCENTS = [
    "#ffb454", "#4fc3ff", "#a78bfa", "#f472d0",
    "#34e3b0", "#ff7a8a", "#7dd3fc", "#facc15",
]
DEFAULT_REMOTE_ACCENT = {"webdav": "#f472d0", "sftp": "#34e3b0"}


def default_config_path() -> Path:
    env = os.environ.get("SPACE_EXPLORER_CONFIG")
    if env:
        return Path(env)
    if IS_WINDOWS:
        base = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
        return Path(base) / "SpaceExplorer" / "config.json"
    return Path.home() / ".config" / "space-explorer" / "config.json"


def build_remote(record: dict[str, Any]) -> RemoteStorage:
    kind = record.get("kind")
    sid = record.get("id") or f"remote:{uuid.uuid4().hex[:8]}"
    name = record.get("name") or kind
    accent = record.get("accent") or DEFAULT_REMOTE_ACCENT.get(kind, "#7dd3fc")
    config = record.get("config") or {}
    quota = record.get("quota") if isinstance(record.get("quota"), dict) else None
    if kind == "webdav":
        return WebDAVStorage(sid, name, accent, config, quota)
    if kind == "sftp":
        return SFTPStorage(sid, name, accent, config, quota)
    raise StorageError("Неизвестный тип удалённого хранилища.", 400)


class StorageRegistry:
    def __init__(self, config_path: Optional[Path] = None):
        self.config_path = Path(config_path) if config_path else default_config_path()
        self._lock = threading.RLock()
        self._data: dict[str, Any] = {"version": 1, "remotes": []}
        self._load()
        self.home = Path.home()
        self._local_objects: dict[str, LocalStorage] = {}

    # -- persistence ------------------------------------------------------
    def _load(self) -> None:
        with self._lock:
            try:
                if self.config_path.exists():
                    data = json.loads(self.config_path.read_text(encoding="utf-8"))
                    if isinstance(data, dict) and isinstance(data.get("remotes"), list):
                        self._data = {"version": 1, "remotes": data["remotes"]}
            except Exception:
                # Keep a backup of a corrupt config so the app still starts.
                try:
                    if self.config_path.exists():
                        backup = self.config_path.with_suffix(".corrupt.json")
                        shutil.copyfile(self.config_path, backup)
                except OSError:
                    pass
                self._data = {"version": 1, "remotes": []}

    def _save(self) -> None:
        with self._lock:
            self.config_path.parent.mkdir(parents=True, exist_ok=True)
            fd, tmp = tempfile.mkstemp(prefix="se_cfg_", dir=str(self.config_path.parent))
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as fh:
                    json.dump(self._data, fh, ensure_ascii=False, indent=2)
                os.replace(tmp, self.config_path)
                try:
                    os.chmod(self.config_path, 0o600)
                except OSError:
                    pass
            finally:
                if os.path.exists(tmp):
                    try:
                        os.remove(tmp)
                    except OSError:
                        pass

    # -- local systems ----------------------------------------------------
    def _home_storage(self) -> LocalStorage:
        home = str(self.home)
        return LocalStorage(
            id="home",
            root=home,
            name="Домашняя",
            short="Домашняя",
            kind="home",
            badge="Личное пространство",
            detail=home,
            accent="#ffb454",
            drive_type="fixed",
            recycle=True,
            count_children=True,
        )

    def _drive_storage(self, drive: dict[str, Any], index: int) -> LocalStorage:
        letter = drive["letter"]
        dtype = drive["drive_type"]
        label = (drive.get("label") or "").strip()
        fs = (drive.get("filesystem") or "").strip()
        provider = drive.get("provider")
        if dtype == "network":
            badge = "Сетевой диск"
            accent = "#a78bfa"
            name = f"{label} ({letter}:)" if label else f"Сетевой диск ({letter}:)"
            detail = f"SMB · {provider}" if provider else (f"{fs} · сетевое расположение" if fs else "Сетевое расположение")
            recycle = False
            count = False
        elif dtype == "removable":
            badge = "Съёмный носитель"
            accent = "#34e3b0"
            name = f"{label} ({letter}:)" if label else f"Съёмный диск ({letter}:)"
            detail = fs or "Сменный носитель"
            recycle = True
            count = False
        elif dtype == "ramdisk":
            badge = "ОЗУ-диск"
            accent = "#7dd3fc"
            name = f"{label} ({letter}:)" if label else f"ОЗУ-диск ({letter}:)"
            detail = fs or "Виртуальный диск"
            recycle = False
            count = False
        elif dtype == "cdrom":
            badge = "Оптический диск"
            accent = "#c4b5fd"
            name = f"{label} ({letter}:)" if label else f"Диск ({letter}:)"
            detail = fs or "Оптический диск"
            recycle = False
            count = False
        else:
            badge = "Локальный диск"
            palette = ["#4fc3ff", "#38bdf8", "#60a5fa", "#22d3ee", "#818cf8"]
            accent = palette[index % len(palette)]
            name = f"{label} ({letter}:)" if label else f"Локальный диск ({letter}:)"
            detail = f"{fs} · локальный" if fs else "Локальный диск"
            recycle = True
            count = True
        storage = LocalStorage(
            id=f"local:{letter}",
            root=drive["root"],
            name=name,
            short=f"{letter}:",
            kind="drive",
            badge=badge,
            detail=detail,
            accent=accent,
            drive_type=dtype,
            recycle=recycle,
            count_children=count,
            remote=False,
        )
        return storage

    def _local_systems(self) -> list[LocalStorage]:
        systems: list[LocalStorage] = []
        self._local_objects = {}
        if self.home.is_dir():
            home = self._home_storage()
            systems.append(home)
            self._local_objects[home.id] = home
        drives = list_windows_drives()
        # Order: fixed, removable, network, optical — stable and predictable.
        order = {"fixed": 0, "removable": 1, "ramdisk": 2, "network": 3, "cdrom": 4}
        drives.sort(key=lambda d: (order.get(d["drive_type"], 9), d["letter"]))
        fixed_idx = 0
        for d in drives:
            st = self._drive_storage(d, fixed_idx)
            if d["drive_type"] == "fixed":
                fixed_idx += 1
            systems.append(st)
            self._local_objects[st.id] = st
        return systems

    # -- public API -------------------------------------------------------
    def list_infos(self) -> list[dict[str, Any]]:
        systems = self._local_systems()
        infos = [s.info() for s in systems]
        with self._lock:
            records = list(self._data["remotes"])
        for rec in records:
            try:
                infos.append(build_remote(rec).info())
            except StorageError:
                continue
        return infos

    def get(self, storage_id: str) -> Any:
        if not storage_id:
            raise StorageError("Не указано хранилище.", 400)
        if storage_id == "home":
            return self._home_storage()
        if storage_id.startswith("local:"):
            self._local_systems()
            st = self._local_objects.get(storage_id)
            if st is None:
                letter = storage_id.split(":", 1)[1]
                raise StorageError(f"Диск {letter}: сейчас недоступен.", 404)
            return st
        if storage_id.startswith("remote:"):
            with self._lock:
                rec = next((r for r in self._data["remotes"] if r.get("id") == storage_id), None)
            if rec is None:
                raise StorageError("Удалённое хранилище не найдено.", 404)
            return build_remote(rec)
        raise StorageError("Неизвестное хранилище.", 404)

    def add_remote(self, kind: str, name: str, accent: Optional[str], config: dict[str, Any]) -> dict[str, Any]:
        kind = (kind or "").strip().lower()
        if kind not in ("webdav", "sftp"):
            raise StorageError("Поддерживаются хранилища WebDAV и SFTP.", 400)
        if not isinstance(config, dict):
            raise StorageError("Некорректные параметры хранилища.", 400)
        name = (name or "").strip() or ("WebDAV" if kind == "webdav" else "SFTP")
        if len(name) > 60:
            raise StorageError("Название хранилища слишком длинное (максимум 60 символов).", 400)
        accent = (accent or DEFAULT_REMOTE_ACCENT.get(kind, "#7dd3fc")).strip()
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", accent):
            accent = DEFAULT_REMOTE_ACCENT.get(kind, "#7dd3fc")

        if kind == "webdav":
            url = str(config.get("url") or "").strip()
            if not url:
                raise StorageError("Укажите URL WebDAV-сервера.", 400)
            parsed = urlparse(url)
            if parsed.scheme not in ("http", "https") or not parsed.netloc:
                raise StorageError("URL должен начинаться с http:// или https://.", 400)
            clean_config = {
                "url": url,
                "username": str(config.get("username") or "").strip(),
                "password": str(config.get("password") or ""),
                "verify_tls": bool(config.get("verify_tls", True)),
            }
        else:
            host = str(config.get("host") or "").strip()
            if not host:
                raise StorageError("Укажите адрес SFTP-сервера.", 400)
            try:
                port = int(config.get("port") or 22)
            except (TypeError, ValueError):
                raise StorageError("Порт должен быть числом.", 400)
            if not (1 <= port <= 65535):
                raise StorageError("Порт должен быть в диапазоне 1–65535.", 400)
            username = str(config.get("username") or "").strip()
            if not username:
                raise StorageError("Укажите имя пользователя SFTP.", 400)
            root = str(config.get("root") or "/").strip() or "/"
            clean_config = {
                "host": host,
                "port": port,
                "username": username,
                "password": str(config.get("password") or ""),
                "root": root,
            }

        sid = "remote:" + uuid.uuid4().hex[:8]
        probe = build_remote(
            {"id": sid, "kind": kind, "name": name, "accent": accent, "config": clean_config}
        )
        quota = probe.test_connection()
        record = {
            "id": sid,
            "kind": kind,
            "name": name,
            "accent": accent,
            "config": clean_config,
            "quota": quota,
            "created_at": iso_time(time.time()),
        }
        with self._lock:
            self._data["remotes"].append(record)
            self._save()
        return build_remote(record).info()

    def remove_remote(self, storage_id: str) -> None:
        with self._lock:
            before = len(self._data["remotes"])
            self._data["remotes"] = [
                r for r in self._data["remotes"] if r.get("id") != storage_id
            ]
            if len(self._data["remotes"]) == before:
                raise StorageError("Удалённое хранилище не найдено.", 404)
            self._save()


# ---------------------------------------------------------------------------
# File opening / raw helpers
# ---------------------------------------------------------------------------


def open_external(storage: Any, path: str) -> None:
    """Open a file or folder with the default OS application."""
    if isinstance(storage, LocalStorage):
        p = storage.local_path(path)
        if not os.path.exists(p):
            raise StorageError("Объект не найден.", 404)
        try:
            os.startfile(p)  # type: ignore[attr-defined]
        except OSError as exc:
            raise StorageError(f"Не удалось открыть объект: {exc}", 500)
        return
    # Remote: download into cache, then open with the default application.
    stream = storage.open_stream(path)
    name = _sanitize_upload_name(posixpath.basename(storage._norm_path(path)))
    cache_dir = Path(tempfile.gettempdir()) / "SpaceExplorer" / "cache" / storage.id.replace(":", "_")
    cache_dir.mkdir(parents=True, exist_ok=True)
    target = cache_dir / name
    # Avoid collisions for different remote folders by prefixing short hash when needed.
    try:
        with open(target, "wb") as fh:
            for chunk in stream.iter_chunks():
                fh.write(chunk)
    finally:
        stream.close()
    try:
        os.startfile(str(target))  # type: ignore[attr-defined]
    except OSError as exc:
        raise StorageError(f"Не удалось открыть объект: {exc}", 500)


def reveal_in_explorer(path: str) -> None:
    if not IS_WINDOWS:
        raise StorageError("Показ в проводнике доступен только в Windows.", 400)
    import subprocess

    p = os.path.abspath(path)
    if not os.path.exists(p):
        raise StorageError("Объект не найден.", 404)
    # Single argument: explorer.exe /select,"C:\path with spaces\file.ext"
    subprocess.Popen(f'explorer.exe /select,"{p}"')
