"""Recursive search across a storage system (local disks and remote storages).

A search runs in a background thread and reports progress; the client polls for
status and receives result batches. Queries without wildcards are literal,
case-insensitive substrings (so "[NNMClub.to]" works as expected). Queries with
"*" or "?" are treated as masks; all other characters, including brackets, are
literal.
"""
from __future__ import annotations

import os
import re
import stat as stat_mod
import threading
import time
import uuid
from collections import deque
from typing import Any, Callable, Optional

from .storages import LocalStorage, StorageError, iso_time, make_entry

MAX_SEARCH_RESULTS = 500
MAX_PATTERN_LENGTH = 200
SEARCH_TTL_SECONDS = 900


def build_matcher(pattern: str) -> tuple[str, Callable[[str], bool]]:
    """Return (match_kind, predicate) for a user supplied query."""
    p = (pattern or "").strip()
    if not p:
        raise StorageError("Введите запрос для поиска.", 400)
    if len(p) > MAX_PATTERN_LENGTH:
        raise StorageError(f"Слишком длинный запрос (максимум {MAX_PATTERN_LENGTH} символов).", 400)
    if "*" in p or "?" in p:
        parts = []
        for ch in p:
            if ch == "*":
                parts.append(".*")
            elif ch == "?":
                parts.append(".")
            else:
                parts.append(re.escape(ch))
        regex = re.compile("^" + "".join(parts) + "$", re.IGNORECASE | re.DOTALL)
        return "mask", lambda name: regex.match(name) is not None
    needle = p.casefold()
    return "substring", lambda name: needle in name.casefold()


class SearchTask:
    def __init__(self, storage_id: str, pattern: str, match_kind: str, hidden: bool, root: str, max_results: int):
        self.id = uuid.uuid4().hex[:12]
        self.storage_id = storage_id
        self.pattern = pattern
        self.match_kind = match_kind
        self.hidden = hidden
        self.root = root
        self.max_results = max_results
        self.lock = threading.RLock()
        self.results: list[dict[str, Any]] = []
        self.status = "running"
        self.scanned = 0
        self.dirs_scanned = 0
        self.truncated = False
        self.cancel_requested = False
        self.cancel_event = threading.Event()
        self.error: Optional[str] = None
        self.started = time.time()
        self.finished: Optional[float] = None

    def count(self) -> int:
        with self.lock:
            return len(self.results)

    def cancel(self) -> None:
        with self.lock:
            if self.status == "running":
                self.cancel_requested = True
                self.cancel_event.set()

    def public_state(self, offset: Optional[int] = None) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        with self.lock:
            end = self.finished or time.time()
            state = {
                "id": self.id,
                "storage": self.storage_id,
                "pattern": self.pattern,
                "matchKind": self.match_kind,
                "hidden": self.hidden,
                "status": self.status,
                "scanned": self.scanned,
                "dirsScanned": self.dirs_scanned,
                "resultsCount": len(self.results),
                "truncated": self.truncated,
                "cancelRequested": self.cancel_requested,
                "error": self.error,
                "elapsed": max(0.0, round(end - self.started, 2)),
            }
            batch: list[dict[str, Any]] = []
            if offset is not None and 0 <= offset < len(self.results):
                batch = self.results[offset:]
            return state, batch


class SearchManager:
    def __init__(self, registry: Any, max_results: int = MAX_SEARCH_RESULTS):
        self.registry = registry
        self.max_results = max_results
        self._lock = threading.RLock()
        self._tasks: dict[str, SearchTask] = {}

    # -- public API -------------------------------------------------------
    def start(self, storage_id: str, pattern: str, hidden: bool = False, path: Optional[str] = None) -> dict[str, Any]:
        match_kind, matcher = build_matcher(pattern)
        storage = self.registry.get(storage_id)
        clean_pattern = (pattern or "").strip()
        if isinstance(storage, LocalStorage):
            root = storage._resolve(path) if path else storage.root
            if not os.path.isdir(root):
                raise StorageError("Папка для поиска не найдена.", 404)
        else:
            root = storage._norm_path(path) if path else "/"
        now = time.time()
        with self._lock:
            self._prune(now)
            task = SearchTask(storage.id, clean_pattern, match_kind, bool(hidden), root, self.max_results)
            self._tasks[task.id] = task
        thread = threading.Thread(
            target=self._run,
            args=(task, storage, matcher),
            name=f"se-search-{task.id}",
            daemon=True,
        )
        thread.start()
        state, _ = task.public_state()
        return {"task": state, "results": []}

    def status(self, task_id: str, offset: int = 0) -> dict[str, Any]:
        with self._lock:
            task = self._tasks.get(task_id)
        if task is None:
            raise StorageError("Задача поиска не найдена или уже удалена.", 404)
        state, batch = task.public_state(max(0, int(offset or 0)))
        return {"task": state, "results": batch}

    def cancel(self, task_id: str) -> dict[str, Any]:
        with self._lock:
            task = self._tasks.get(task_id)
        if task is None:
            raise StorageError("Задача поиска не найдена.", 404)
        task.cancel()
        state, _ = task.public_state()
        return {"task": state, "results": []}

    # -- internals --------------------------------------------------------
    def _prune(self, now: float) -> None:
        for tid, t in list(self._tasks.items()):
            if t.finished and now - t.finished > SEARCH_TTL_SECONDS:
                self._tasks.pop(tid, None)
        if len(self._tasks) > 16:
            finished = sorted((t for t in self._tasks.values() if t.finished), key=lambda t: t.finished or 0)
            for t in finished[: len(self._tasks) - 16]:
                self._tasks.pop(t.id, None)

    def _finish(self, task: SearchTask, status: str) -> None:
        with task.lock:
            if task.status == "running":
                task.status = "cancelled" if task.cancel_event.is_set() else status
            task.finished = time.time()

    def _run(self, task: SearchTask, storage: Any, matcher: Callable[[str], bool]) -> None:
        status = "done"
        try:
            if isinstance(storage, LocalStorage):
                self._scan_local(task, matcher)
            else:
                self._scan_remote(task, storage, matcher)
        except StorageError as exc:
            task.error = exc.message
            status = "error"
        except Exception as exc:  # pragma: no cover - defensive
            task.error = f"Ошибка поиска: {exc}"
            status = "error"
        finally:
            self._finish(task, status)

    def _append_result(self, task: SearchTask, entry: dict[str, Any]) -> bool:
        """Append one result; return False if the limit has been reached."""
        with task.lock:
            if len(task.results) >= task.max_results:
                task.truncated = True
                return False
            task.results.append(entry)
            if len(task.results) >= task.max_results:
                task.truncated = True
                return False
            return True

    def _scan_local(self, task: SearchTask, matcher: Callable[[str], bool]) -> None:
        cancel = task.cancel_event
        stack = [task.root]
        scanned = 0
        dirs = 0
        stop = False
        while stack and not cancel.is_set() and not stop:
            folder = stack.pop()
            dirs += 1
            try:
                it = os.scandir(folder)
            except OSError:
                continue
            with it:
                for de in it:
                    if cancel.is_set():
                        break
                    scanned += 1
                    if scanned % 400 == 0:
                        task.scanned = scanned
                        task.dirs_scanned = dirs
                    try:
                        st = de.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    name = de.name
                    attrs = getattr(st, "st_file_attributes", 0)
                    hidden = bool(attrs & 0x2) or bool(attrs & 0x4) or name.startswith(".")
                    if hidden and not task.hidden:
                        continue
                    is_dir = stat_mod.S_ISDIR(st.st_mode)
                    is_reparse = bool(attrs & 0x400) or stat_mod.S_ISLNK(st.st_mode)
                    if matcher(name):
                        entry = make_entry(
                            name,
                            de.path,
                            is_dir,
                            size=None if is_dir else st.st_size,
                            modified=iso_time(st.st_mtime),
                            created=iso_time(getattr(st, "st_birthtime", None) or st.st_ctime),
                            hidden=hidden,
                        )
                        entry["parent"] = folder
                        if not self._append_result(task, entry):
                            stop = True
                            break
                    if is_dir and not is_reparse:
                        stack.append(de.path)
            task.scanned = scanned
            task.dirs_scanned = dirs
        task.scanned = scanned
        task.dirs_scanned = dirs

    def _scan_remote(self, task: SearchTask, storage: Any, matcher: Callable[[str], bool]) -> None:
        cancel = task.cancel_event
        queue = deque([task.root])
        scanned = 0
        dirs = 0
        first = True
        stop = False
        while queue and not cancel.is_set() and not stop:
            folder = queue.popleft()
            dirs += 1
            try:
                listing = storage.list_dir(folder, show_hidden=task.hidden)
            except StorageError as exc:
                if first:
                    raise exc
                continue
            first = False
            for e in listing.get("entries", []):
                if cancel.is_set():
                    break
                scanned += 1
                if matcher(e["name"]):
                    entry = dict(e)
                    entry["parent"] = folder
                    if not self._append_result(task, entry):
                        stop = True
                        break
                if e.get("is_dir"):
                    queue.append(e["path"])
            task.scanned = scanned
            task.dirs_scanned = dirs
        task.scanned = scanned
        task.dirs_scanned = dirs
