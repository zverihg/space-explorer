"""Windows-specific helpers: drive enumeration, labels, recycle bin."""
from __future__ import annotations

import ctypes
import os
import sys
from ctypes import wintypes

IS_WINDOWS = sys.platform == "win32"

DRIVE_TYPES = {
    0: "unknown",
    1: "no_root",
    2: "removable",
    3: "fixed",
    4: "network",
    5: "cdrom",
    6: "ramdisk",
}


def _kernel32():
    return ctypes.WinDLL("kernel32", use_last_error=True)


def list_windows_drives() -> list[dict]:
    """Return all usable Windows logical drives with capacity and label."""
    if not IS_WINDOWS:
        return []
    k32 = _kernel32()
    mask = k32.GetLogicalDrives()
    drives: list[dict] = []
    for i in range(26):
        if not (mask & (1 << i)):
            continue
        letter = chr(ord("A") + i)
        root = f"{letter}:\\"
        dtype = k32.GetDriveTypeW(ctypes.c_wchar_p(root))
        kind = DRIVE_TYPES.get(dtype, "unknown")
        if kind in ("unknown", "no_root"):
            continue

        total = free = 0
        avail = ctypes.c_ulonglong(0)
        total_bytes = ctypes.c_ulonglong(0)
        free_bytes = ctypes.c_ulonglong(0)
        ok = k32.GetDiskFreeSpaceExW(
            ctypes.c_wchar_p(root),
            ctypes.byref(avail),
            ctypes.byref(total_bytes),
            ctypes.byref(free_bytes),
        )
        if ok:
            total = int(total_bytes.value)
            free = int(free_bytes.value)
        elif kind in ("cdrom", "removable"):
            # Empty optical drive / card reader without media: skip it.
            continue

        label_buf = ctypes.create_unicode_buffer(261)
        fs_buf = ctypes.create_unicode_buffer(261)
        serial = ctypes.c_ulong(0)
        max_len = ctypes.c_ulong(0)
        flags = ctypes.c_ulong(0)
        has_volume = bool(
            k32.GetVolumeInformationW(
                ctypes.c_wchar_p(root),
                label_buf,
                261,
                ctypes.byref(serial),
                ctypes.byref(max_len),
                ctypes.byref(flags),
                fs_buf,
                261,
            )
        )
        if not os.path.exists(root) and total == 0:
            continue

        provider = None
        if kind == "network":
            provider = _network_provider(f"{letter}:")
        elif kind == "cdrom" and total == 0:
            continue
        drives.append(
            {
                "letter": letter,
                "root": root,
                "drive_type": kind,
                "label": (label_buf.value if has_volume else "") or "",
                "filesystem": (fs_buf.value if has_volume else "") or "",
                "total": total,
                "free": free,
                "provider": provider,
            }
        )
    return drives


def _network_provider(local_name: str) -> str | None:
    try:
        mpr = ctypes.WinDLL("mpr", use_last_error=True)
        size = wintypes.DWORD(1024)
        buf = ctypes.create_unicode_buffer(size.value)
        res = mpr.WNetGetConnectionW(
            ctypes.c_wchar_p(local_name), buf, ctypes.byref(size)
        )
        if res == 0:
            return buf.value
    except Exception:
        pass
    return None


class _SHFILEOPSTRUCTW(ctypes.Structure):
    _fields_ = [
        ("hwnd", wintypes.HWND),
        ("wFunc", wintypes.UINT),
        ("pFrom", wintypes.LPCWSTR),
        ("pTo", wintypes.LPCWSTR),
        ("fFlags", ctypes.c_ushort),
        ("fAnyOperationsAborted", wintypes.BOOL),
        ("hNameMappings", ctypes.c_void_p),
        ("lpszProgressTitle", wintypes.LPCWSTR),
    ]


def send_to_recycle_bin(path: str) -> bool:
    """Send a file or directory to the Windows Recycle Bin. Returns success."""
    if not IS_WINDOWS:
        return False
    path = os.path.abspath(path)
    if len(path) >= 260 and not path.startswith("\\\\?\\"):
        path = "\\\\?\\" + path
    FO_DELETE = 3
    FOF_SILENT = 0x0004
    FOF_NOCONFIRMATION = 0x0010
    FOF_ALLOWUNDO = 0x0040
    FOF_NOERRORUI = 0x0400
    # Double-NUL terminated list of paths.
    from_buffer = ctypes.create_unicode_buffer(path + "\0\0", len(path) + 2)
    op = _SHFILEOPSTRUCTW()
    op.hwnd = None
    op.wFunc = FO_DELETE
    op.pFrom = ctypes.cast(from_buffer, wintypes.LPCWSTR)
    op.pTo = None
    op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI
    try:
        shell32 = ctypes.WinDLL("shell32", use_last_error=True)
        result = shell32.SHFileOperationW(ctypes.byref(op))
    except Exception:
        return False
    return result == 0 and not op.fAnyOperationsAborted
