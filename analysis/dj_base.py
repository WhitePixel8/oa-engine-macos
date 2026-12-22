"""The DJ database: the folder tree the program exports tracks into.

The folder path is a setting. The folder is walked once; after that only files whose size or modification time changed are read again
(an index file next to the genre database keeps what was found), so a big base opens at once. For every file the index knows what the
file itself says (name, folder = genre, MP3 tags) and what the program measured later (BPM / key / energy from an incremental scan).
Nothing is invented: a value the track has never been scanned for stays empty.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

from .genre_learning import default_genre_learning_path

AUDIO_EXTENSIONS = {".mp3", ".ogg", ".flac", ".wav", ".aiff", ".aif", ".m4a", ".aac", ".opus", ".wma"}
RESULT_FIELDS = ("bpm", "key", "camelot", "energy", "energyLabel")
RESULT_TASKS = ("bpm", "key", "energy", "genre")
INDEX_VERSION = 1
TAGS_READ = 2  # raise when read_mp3_tags learns a new field: the cached tags are read again on the next scan
_CAMELOT = re.compile(r"^(1[0-2]|[1-9])\s?([ABab])$")


def default_data_directory() -> Path:
    return default_genre_learning_path().parent


# ---- MP3 tags (ID3v2) -------------------------------------------------------------------------------------------------------------------

_TEXT_FRAMES = {
    "TIT2": "title", "TPE1": "artist", "TALB": "album", "TCON": "genre", "TBPM": "bpm", "TKEY": "key", "TDRC": "year", "TYER": "year",
}


def _decode_text(encoding: int, raw: bytes) -> str:
    try:
        if encoding == 1:
            return raw.decode("utf-16", errors="replace")
        if encoding == 2:
            return raw.decode("utf-16-be", errors="replace")
        if encoding == 3:
            return raw.decode("utf-8", errors="replace")
        return raw.decode("latin-1", errors="replace")
    except (UnicodeDecodeError, LookupError):
        return ""


def _read_comment(data: bytes) -> str:
    """The text of a COMM frame with an empty description (described comments are other programs' data)."""
    encoding, rest = data[0], data[4:]
    terminator = b"\x00\x00" if encoding in (1, 2) else b"\x00"
    end = 0
    while True:
        end = rest.find(terminator, end)
        if end < 0 or encoding not in (1, 2) or end % 2 == 0:
            break
        end += 1
    if end < 0:
        return ""
    description = _decode_text(encoding, rest[:end]).strip("\ufeff \x00")
    if description:
        return ""
    return _decode_text(encoding, rest[end + len(terminator):]).split("\x00")[0].strip("\ufeff ")


def read_mp3_tags(path: Path) -> dict[str, str]:
    """Title / artist / album / genre / year / bpm / key / comment written in the file. Missing or damaged tags give an empty result."""
    try:
        with path.open("rb") as source:
            header = source.read(10)
            if len(header) < 10 or header[:3] != b"ID3":
                return {}
            version = header[3]
            size = ((header[6] & 0x7F) << 21) | ((header[7] & 0x7F) << 14) | ((header[8] & 0x7F) << 7) | (header[9] & 0x7F)
            body = source.read(min(size, 4 * 1024 * 1024))
    except OSError:
        return {}
    if version not in (3, 4):
        return {}
    tags: dict[str, str] = {}
    position = 0
    while position + 10 <= len(body):
        frame_id = body[position:position + 4].decode("latin-1", errors="replace")
        if not frame_id.strip("\x00"):
            break
        raw_size = body[position + 4:position + 8]
        if version == 4:
            frame_size = ((raw_size[0] & 0x7F) << 21) | ((raw_size[1] & 0x7F) << 14) | ((raw_size[2] & 0x7F) << 7) | (raw_size[3] & 0x7F)
        else:
            frame_size = int.from_bytes(raw_size, "big")
        data = body[position + 10:position + 10 + frame_size]
        position += 10 + frame_size
        if frame_id == "COMM" and len(data) > 4 and "comment" not in tags:
            comment = _read_comment(data)
            if comment:
                tags["comment"] = comment
            continue
        field = _TEXT_FRAMES.get(frame_id)
        if not field or not data or field in tags:
            continue
        text = _decode_text(data[0], data[1:]).replace("\x00", " ").strip()
        if text:
            tags[field] = text
    return tags


_WRITE_FIELDS = ("title", "artist", "album", "genre", "bpm", "key", "year", "comment")
_FIELD_FRAME = {"title": "TIT2", "artist": "TPE1", "album": "TALB", "genre": "TCON", "bpm": "TBPM", "key": "TKEY"}
# ID3v2.2 frames (three letters) that are carried over when an old v2.2 tag is upgraded; the rest of v2.2 is dropped
_V22_FRAMES = {
    "TT2": "TIT2", "TP1": "TPE1", "TP2": "TPE2", "TAL": "TALB", "TCO": "TCON", "TBP": "TBPM", "TKE": "TKEY", "TYE": "TYER",
    "TRK": "TRCK", "TPA": "TPOS", "TCM": "TCOM", "TPB": "TPUB", "COM": "COMM", "PIC": "APIC", "ULT": "USLT",
}
_MAX_TAG = 64 * 1024 * 1024


def _synchsafe(value: int) -> bytes:
    return bytes(((value >> 21) & 0x7F, (value >> 14) & 0x7F, (value >> 7) & 0x7F, value & 0x7F))


def _unsynchsafe(raw: bytes) -> int:
    return ((raw[0] & 0x7F) << 21) | ((raw[1] & 0x7F) << 14) | ((raw[2] & 0x7F) << 7) | (raw[3] & 0x7F)


def _frame(frame_id: str, data: bytes, version: int) -> bytes:
    size = _synchsafe(len(data)) if version == 4 else len(data).to_bytes(4, "big")
    return frame_id.encode("latin-1") + size + b"\x00\x00" + data


def _encode_text(text: str, version: int) -> bytes:
    # v2.4 takes UTF-8; v2.3 knows only Latin-1 and UTF-16 with a BOM
    return b"\x03" + text.encode("utf-8") if version == 4 else b"\x01" + text.encode("utf-16")


def _frame_field(frame_id: str, data: bytes) -> str | None:
    if frame_id == "COMM":
        if len(data) < 4:
            return None
        encoding, rest = data[0], data[4:]
        terminator = b"\x00\x00" if encoding in (1, 2) else b"\x00"
        end = rest.find(terminator)
        while encoding in (1, 2) and end > 0 and end % 2:
            end = rest.find(terminator, end + 1)
        description = _decode_text(encoding, rest[:end]).strip("﻿ \x00") if end >= 0 else ""
        return None if description else "comment"  # described comments are other programs' data
    return "year" if frame_id in ("TYER", "TDRC") else _TEXT_FRAMES.get(frame_id)


def write_mp3_tags(path: Path, values: dict[str, Any], remove: list[str]) -> None:
    """Rewrite the ID3v2 tag of an MP3: the given fields are set, the removed ones taken out, every other frame (covers, cues) kept.

    Old v2.2 tags are upgraded to v2.3, unsynchronised tags and extended headers are undone, an ID3v1 block at the end is dropped
    so other players cannot bring a changed or removed tag back. The file is replaced atomically.
    """
    updates = {field: str(values[field]).strip() for field in _WRITE_FIELDS if str(values.get(field) or "").strip()}
    touched = set(updates) | {field for field in remove if field in _WRITE_FIELDS}
    if not touched:
        return
    with path.open("rb") as source:
        header = source.read(10)
        version, frames_raw, tag_end = 3, b"", 0
        if len(header) == 10 and header[:3] == b"ID3":
            version, flags = header[3], header[5]
            size = _unsynchsafe(header[6:10])
            if size > _MAX_TAG:
                raise ValueError("Тег файла слишком большой.")
            body = source.read(size)
            tag_end = 10 + size + (10 if version == 4 and flags & 0x10 else 0)
            if flags & 0x80 and version < 4:
                body = body.replace(b"\xff\x00", b"\xff")
            if flags & 0x40 and version == 3 and len(body) >= 4:
                body = body[4 + int.from_bytes(body[:4], "big"):]
            elif flags & 0x40 and version == 4 and len(body) >= 4:
                body = body[_unsynchsafe(body[:4]):]
            frames_raw = body
        source.seek(0, os.SEEK_END)
        file_size = source.tell()
        audio_end = file_size
        if file_size - tag_end >= 128:
            source.seek(file_size - 128)
            if source.read(3) == b"TAG":
                audio_end = file_size - 128

    out_version = 4 if version == 4 else 3
    kept: list[bytes] = []
    position, header_size = 0, 6 if version == 2 else 10
    while position + header_size <= len(frames_raw):
        if version == 2:
            frame_id = frames_raw[position:position + 3].decode("latin-1", errors="replace")
            frame_size = int.from_bytes(frames_raw[position + 3:position + 6], "big")
        else:
            frame_id = frames_raw[position:position + 4].decode("latin-1", errors="replace")
            raw = frames_raw[position + 4:position + 8]
            frame_size = _unsynchsafe(raw) if version == 4 else int.from_bytes(raw, "big")
        if not re.fullmatch(r"[A-Z0-9]{3,4}", frame_id) or frame_size <= 0 or position + header_size + frame_size > len(frames_raw):
            break  # padding or the end of the frames
        data = frames_raw[position + header_size:position + header_size + frame_size]
        whole = frames_raw[position:position + header_size + frame_size]
        position += header_size + frame_size
        if version == 2:
            frame_id = _V22_FRAMES.get(frame_id, "")
            if not frame_id:
                continue
            if frame_id == "APIC" and len(data) > 4:
                image = {"PNG": b"image/png"}.get(data[1:4].decode("latin-1").upper(), b"image/jpeg")
                data = data[:1] + image + b"\x00" + data[4:]
            whole = _frame(frame_id, data, out_version)
        if _frame_field(frame_id, data) in touched:
            continue
        kept.append(whole)

    year_frame = "TDRC" if out_version == 4 else "TYER"
    for field, text in updates.items():
        if field == "comment":
            encoded = _encode_text(text, out_version)
            terminator = b"\x00" if out_version == 4 else b"\xff\xfe\x00\x00"
            kept.append(_frame("COMM", encoded[:1] + b"eng" + terminator + encoded[1:], out_version))
        else:
            kept.append(_frame(_FIELD_FRAME.get(field, year_frame), _encode_text(text, out_version), out_version))

    frames = b"".join(kept)
    new_header = b"ID3" + bytes((out_version, 0, 0)) + _synchsafe(len(frames))
    handle, temporary = tempfile.mkstemp(prefix=".tags-", suffix=".mp3", dir=path.parent)
    try:
        with os.fdopen(handle, "wb") as target, path.open("rb") as source:
            target.write(new_header)
            target.write(frames)
            source.seek(tag_end)
            remaining = audio_end - tag_end
            while remaining > 0:
                chunk = source.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                target.write(chunk)
                remaining -= len(chunk)
        if not os.access(path, os.W_OK):
            os.chmod(path, 0o666)  # a read-only file in the base: its tags were asked to be changed
        os.replace(temporary, path)
    except BaseException:
        try:
            os.remove(temporary)
        except OSError:
            pass
        raise


def _to_number(value: Any) -> float | None:
    try:
        number = float(str(value).strip().replace(",", "."))
    except (TypeError, ValueError):
        return None
    return number if 40 <= number <= 240 else None


# ---- genre from the folder name --------------------------------------------------------------------------------------------------------

def split_folder_genres(folder_name: str) -> tuple[str, str]:
    """"Tech House - Deep House" -> ("Tech House", "Deep House"): the program writes the main genre first, the second one after " - "."""
    parts = [part.strip() for part in str(folder_name).split(" - ") if part.strip()]
    return (parts[0] if parts else "", parts[1] if len(parts) > 1 else "")


class DjBase:
    def __init__(self, data_directory: Path | None = None) -> None:
        self.directory = Path(data_directory) if data_directory else default_data_directory()
        self.settings_path = self.directory / "dj-base.json"
        self.index_path = self.directory / "dj-base-index.json"
        self._lock = threading.RLock()
        self._index: dict[str, Any] | None = None

    # -- settings --
    def get_path(self) -> str:
        try:
            value = json.loads(self.settings_path.read_text(encoding="utf-8")).get("path", "")
        except (OSError, ValueError, AttributeError):
            return ""
        return value if isinstance(value, str) else ""

    def set_path(self, path: str) -> dict[str, Any]:
        text = str(path or "").strip().strip('"')
        with self._lock:
            if text:
                folder = Path(text).expanduser()
                if not folder.is_dir():
                    raise ValueError("Папка не найдена: " + text)
                text = str(folder.resolve())
            self._write_json(self.settings_path, {"path": text})
            self._index = None  # an index that belongs to another folder is rebuilt by the next scan
        return self.state()

    def save_backup(self, backup: dict[str, Any]) -> dict[str, Any]:
        """The whole library backup (genre memory, sets, track data) next to the genre database, so one folder carries everything."""
        if not isinstance(backup.get("tracks"), list) or not isinstance(backup.get("playlists"), list):
            raise ValueError("Это не резервная копия библиотеки.")
        target = self.directory / "oa-engine-backup.json"
        with self._lock:
            from payment.genre_database import save
            save(target, backup, 100*1024**2)
        return {"path": str(target)}

    def state(self) -> dict[str, Any]:
        path = self.get_path()
        index = self._load_index() if path else {}
        return {
            "path": path, "exists": bool(path) and Path(path).is_dir(),
            "indexedAt": index.get("indexedAt", 0) if index.get("root") == path else 0,
            "fileCount": len(index.get("files", {})) if index.get("root") == path else 0,
        }

    # -- index --
    def _load_index(self) -> dict[str, Any]:
        with self._lock:
            if self._index is None:
                try:
                    loaded = json.loads(self.index_path.read_text(encoding="utf-8"))
                    self._index = loaded if loaded.get("version") == INDEX_VERSION and isinstance(loaded.get("files"), dict) else {}
                except (OSError, ValueError, AttributeError):
                    self._index = {}
            return self._index

    def _save_index(self) -> None:
        self._write_json(self.index_path, self._index or {})

    def _write_json(self, path: Path, payload: Any) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        handle, temporary = tempfile.mkstemp(prefix=path.stem + "-", suffix=".tmp", dir=str(path.parent))
        try:
            with os.fdopen(handle, "w", encoding="utf-8") as target:
                json.dump(payload, target, ensure_ascii=False)
            os.replace(temporary, path)
        except OSError:
            try:
                os.unlink(temporary)
            except OSError:
                pass
            raise

    def scan(self, force: bool = False) -> dict[str, Any]:
        """Walk the base and bring the index up to date. Only new or changed files are read; the rest comes from the index."""
        started = time.monotonic()
        root_text = self.get_path()
        if not root_text:
            raise ValueError("Папка диджейской базы не указана.")
        root = Path(root_text)
        if not root.is_dir():
            raise ValueError("Папка диджейской базы недоступна: " + root_text)
        with self._lock:
            index = self._load_index()
            if index.get("root") != root_text or force:
                index = {"version": INDEX_VERSION, "root": root_text, "files": {}, "results": index.get("results", {}) if index.get("root") == root_text else {}, "indexedAt": 0}
                self._index = index
            cached: dict[str, Any] = index["files"]
            results: dict[str, Any] = index.setdefault("results", {})
            files: dict[str, Any] = {}
            directories: dict[str, int] = {}
            added = updated = 0
            for current, subdirectories, names in os.walk(root, followlinks=False):
                subdirectories.sort(key=str.casefold)
                relative_directory = Path(current).relative_to(root).as_posix()
                relative_directory = "" if relative_directory == "." else relative_directory
                if relative_directory:
                    directories.setdefault(relative_directory, 0)
                for name in sorted(names, key=str.casefold):
                    if Path(name).suffix.lower() not in AUDIO_EXTENSIONS:
                        continue
                    full = Path(current) / name
                    try:
                        details = full.stat()
                    except OSError:
                        continue
                    if details.st_size <= 0:
                        continue
                    relative = (relative_directory + "/" + name) if relative_directory else name
                    stamp = details.st_mtime_ns // 1_000_000
                    previous = cached.get(relative)
                    is_mp3 = name.lower().endswith(".mp3")
                    # TAGS_READ: entries indexed before the comment was read get their tags read once more
                    if previous and previous.get("size") == details.st_size and previous.get("mtime") == stamp and (not is_mp3 or previous.get("tagsRead") == TAGS_READ):
                        entry = previous
                    else:
                        entry = {"size": details.st_size, "mtime": stamp, "tags": read_mp3_tags(full) if is_mp3 else {}, "tagsRead": TAGS_READ}
                        if previous:
                            updated += 1
                        else:
                            added += 1
                    files[relative] = entry
                    if relative_directory:
                        directories[relative_directory] = directories.get(relative_directory, 0) + 1
            removed = len(set(cached) - set(files))
            # a renamed file (same folder, same size) keeps what was measured for it; results of vanished files are dropped
            fresh = [path for path in files if path not in cached]
            for orphan in sorted(set(results) - set(files)):
                size = cached.get(orphan, {}).get("size")
                folder = orphan.rpartition("/")[0]
                match = next((path for path in fresh if files[path]["size"] == size and path.rpartition("/")[0] == folder and path not in results), None)
                if match and size:
                    results[match] = results[orphan]
                    fresh.remove(match)
                results.pop(orphan, None)
            index["files"] = files
            index["indexedAt"] = int(time.time() * 1000)
            self._save_index()
            return {
                "path": root_text, "indexedAt": index["indexedAt"], "added": added, "updated": updated, "removed": removed,
                "tookMs": int((time.monotonic() - started) * 1000),
                "directories": [{"path": path, "name": path.rsplit("/", 1)[-1], "fileCount": count} for path, count in sorted(directories.items())],
                "files": [self._public_entry(relative, entry, results.get(relative)) for relative, entry in files.items()],
            }

    @staticmethod
    def _public_entry(relative: str, entry: dict[str, Any], result: dict[str, Any] | None) -> dict[str, Any]:
        folder, _, name = relative.rpartition("/")
        tags = entry.get("tags") or {}
        genre, secondary = split_folder_genres(folder.rsplit("/", 1)[-1]) if folder else ("", "")
        measured = result or {}
        bpm = measured.get("bpm") if measured.get("bpm") is not None else _to_number(tags.get("bpm"))
        key_text = str(measured.get("key") or tags.get("key") or "").strip()
        camelot = str(measured.get("camelot") or "").strip()
        if not camelot:
            match = _CAMELOT.match(key_text)
            camelot = (match.group(1) + match.group(2).upper()) if match else ""
        return {
            "path": relative, "folder": folder, "name": name, "size": entry.get("size", 0), "mtime": entry.get("mtime", 0),
            "genre": genre, "genreSecondary": secondary,
            "artist": tags.get("artist", ""), "title": tags.get("title", ""), "album": tags.get("album", ""), "year": tags.get("year", ""),
            "comment": tags.get("comment", ""), "tagGenre": tags.get("genre", ""), "tagBpm": tags.get("bpm", ""), "tagKey": tags.get("key", ""),
            "bpm": bpm, "key": "" if camelot and key_text == camelot else key_text, "camelot": camelot,
            "energy": measured.get("energy"), "energyLabel": measured.get("energyLabel", ""),
            "tasks": measured.get("tasks") or {},
        }

    # -- files --
    def resolve(self, relative: str) -> Path:
        """The real path of a file inside the base. Anything that points outside it (.., absolute paths, links) is refused."""
        root_text = self.get_path()
        if not root_text:
            raise ValueError("Папка диджейской базы не указана.")
        root = Path(root_text).resolve()
        text = str(relative or "").replace("\\", "/")
        if not text or text.startswith("/") or ".." in text.split("/") or re.match(r"^[A-Za-z]:", text):
            raise ValueError("Недопустимый путь внутри базы.")
        candidate = (root / text).resolve()
        try:
            candidate.relative_to(root)
        except ValueError as error:
            raise ValueError("Недопустимый путь внутри базы.") from error
        if not candidate.is_file() or candidate.suffix.lower() not in AUDIO_EXTENSIONS:
            raise FileNotFoundError("Файл не найден в базе: " + text)
        return candidate

    # -- export into the base: the client writes its copies here when no folder was picked in the browser --
    def folder(self, relative: str, create: bool = False) -> Path:
        """A folder inside the base ("" = the base itself); anything pointing outside it is refused."""
        root_text = self.get_path()
        if not root_text:
            raise ValueError("Папка диджейской базы не указана.")
        root = Path(root_text).resolve()
        text = str(relative or "").replace("\\", "/").strip("/")
        parts = [part for part in text.split("/") if part]
        if re.match(r"^[A-Za-z]:", text) or any(part in (".", "..") or re.search(r'[<>:"|?*\x00-\x1f]', part) or part.endswith((" ", ".")) for part in parts):
            raise ValueError("Недопустимая папка внутри базы: " + text)
        directory = (root / "/".join(parts)).resolve() if parts else root
        try:
            directory.relative_to(root)
        except ValueError as error:
            raise ValueError("Недопустимая папка внутри базы: " + text) from error
        if create:
            directory.mkdir(parents=True, exist_ok=True)
        if not directory.is_dir():
            raise FileNotFoundError("Папка не найдена в базе: " + text)
        return directory

    def export_file(self, relative: str, name: str) -> Path:
        """Where an exported copy (audio or an .m3u8 set) of the base goes: a plain file name inside a folder of the base."""
        name = str(name or "").strip()
        if not name or name != Path(name).name or re.search(r'[<>:"/\\|?*\x00-\x1f]', name) or name.endswith((" ", ".")):
            raise ValueError("Недопустимое имя файла: " + name)
        if Path(name).suffix.lower() not in AUDIO_EXTENSIONS | {".m3u8"}:
            raise ValueError("В базу записываются только аудиофайлы и плейлисты: " + name)
        return self.folder(relative) / name

    def list_folder(self, relative: str) -> list[dict[str, Any]]:
        entries = []
        for item in self.folder(relative).iterdir():
            try:
                kind = "directory" if item.is_dir() else "file" if item.is_file() else ""
                if kind:
                    entries.append({"name": item.name, "kind": kind, "size": item.stat().st_size if kind == "file" else 0})
            except OSError:
                continue
        return entries

    def write_tags(self, relative: str, values: dict[str, Any], remove: list[str]) -> dict[str, Any]:
        """Write tags into one MP3 of the base and bring its index entry up to date; returns the entry as the client sees it."""
        path = self.resolve(relative)
        if path.suffix.lower() != ".mp3":
            raise ValueError("Теги можно менять только в MP3.")
        try:
            write_mp3_tags(path, values, [str(field) for field in remove])
        except PermissionError as error:
            raise PermissionError("Файл занят другой программой (плеер, Rekordbox) или защищён от записи: " + path.name) from error
        details = path.stat()
        entry = {"size": details.st_size, "mtime": details.st_mtime_ns // 1_000_000, "tags": read_mp3_tags(path), "tagsRead": TAGS_READ}
        with self._lock:
            index = self._load_index()
            index.setdefault("files", {})[relative] = entry
            self._save_index()
            return self._public_entry(relative, entry, index.get("results", {}).get(relative))

    def rename(self, relative: str, new_name: str, folder: str | None = None) -> dict[str, Any]:
        """Rename one file of the base and, with `folder`, move it into that folder of the base (a genre folder, created when missing);
        what the index knows about it (tags, measured results) moves along."""
        path = self.resolve(relative)
        name = str(new_name or "").strip()
        if not name or name != Path(name).name or re.search(r'[<>:"/\\|?*\x00-\x1f]', name) or name.endswith((" ", ".")):
            raise ValueError("Недопустимое имя файла: " + name)
        if Path(name).suffix.lower() != path.suffix.lower():
            raise ValueError("Расширение файла менять нельзя.")
        target = path.with_name(name)
        if folder:
            text = str(folder).replace("\\", "/").strip("/")
            parts = [part for part in text.split("/") if part]
            bad = [part for part in parts if part in (".", "..") or re.search(r'[<>:"|?*\x00-\x1f]', part) or part.endswith((" ", "."))]
            if not parts or bad or re.match(r"^[A-Za-z]:", text):
                raise ValueError("Недопустимая папка внутри базы: " + text)
            root = Path(self.get_path()).resolve()
            directory = (root / "/".join(parts)).resolve()
            directory.relative_to(root)  # never outside the base
            directory.mkdir(parents=True, exist_ok=True)
            target = directory / name
        if target.exists() and target.resolve() != path.resolve():
            raise FileExistsError("Файл с таким именем уже есть: " + name)
        try:
            path.rename(target)
        except PermissionError as error:
            raise PermissionError("Файл занят другой программой (плеер, Rekordbox) или защищён от записи: " + path.name) from error
        new_relative = target.resolve().relative_to(Path(self.get_path()).resolve()).as_posix()
        with self._lock:
            index = self._load_index()
            files, results = index.setdefault("files", {}), index.setdefault("results", {})
            details = target.stat()
            entry = files.pop(relative, None) or {"tags": read_mp3_tags(target) if target.suffix.lower() == ".mp3" else {}, "tagsRead": TAGS_READ}
            entry.update({"size": details.st_size, "mtime": details.st_mtime_ns // 1_000_000})
            files[new_relative] = entry
            if relative in results:
                results[new_relative] = results.pop(relative)
            self._save_index()
            return self._public_entry(new_relative, entry, results.get(new_relative))

    def replace_file(self, relative: str, produced: Path) -> dict[str, Any]:
        """Put a converted file in place of a file of the base: same name, the extension of the new format. A changed format removes the
        original (the converted file takes its place); the measured results move along."""
        path = self.resolve(relative)
        target = path.with_suffix(Path(produced).suffix.lower())
        same = target.resolve() == path.resolve()
        if not same and target.exists():
            raise FileExistsError("Рядом уже есть файл " + target.name + ": удали или переименуй его.")
        try:
            shutil.move(str(produced), str(target))
            if not same:
                path.unlink()
        except PermissionError as error:
            raise PermissionError("Файл занят другой программой (плеер, Rekordbox) или защищён от записи: " + path.name) from error
        new_relative = target.resolve().relative_to(Path(self.get_path()).resolve()).as_posix()
        with self._lock:
            index = self._load_index()
            files, results = index.setdefault("files", {}), index.setdefault("results", {})
            files.pop(relative, None)
            details = target.stat()
            entry = {"tags": read_mp3_tags(target) if target.suffix.lower() == ".mp3" else {}, "tagsRead": TAGS_READ,
                     "size": details.st_size, "mtime": details.st_mtime_ns // 1_000_000}
            files[new_relative] = entry
            if relative in results:
                results[new_relative] = results.pop(relative)
            self._save_index()
            return self._public_entry(new_relative, entry, results.get(new_relative))

    def copy_of(self, size: int, suffix: str) -> str | None:
        """The one file of the base with exactly this size and extension (an exported copy of a track), or None when there is none or several."""
        with self._lock:
            files = self._load_index().get("files", {})
        found = [path for path, entry in files.items() if entry.get("size") == size and path.lower().endswith(suffix.lower())]
        return found[0] if len(found) == 1 else None

    def merge_result(self, relative: str, values: dict[str, Any]) -> dict[str, Any]:
        """Add what a scan found to what the index already knows. Only values that were really measured are written; nothing is erased."""
        with self._lock:
            index = self._load_index()
            if relative not in index.get("files", {}):
                raise FileNotFoundError("Файл не найден в индексе: " + str(relative))
            result = index.setdefault("results", {}).setdefault(relative, {})
            bpm = _to_number(values.get("bpm"))
            if bpm is not None:
                result["bpm"] = round(bpm, 2)
            if isinstance(values.get("key"), str) and values["key"].strip():
                result["key"] = values["key"].strip()[:40]
            camelot = str(values.get("camelot") or "").strip()
            if _CAMELOT.match(camelot):
                result["camelot"] = camelot.upper().replace(" ", "")
            energy = values.get("energy")
            if isinstance(energy, (int, float)) and not isinstance(energy, bool) and 0 <= energy <= 100:
                result["energy"] = round(float(energy), 1)
                if isinstance(values.get("energyLabel"), str):
                    result["energyLabel"] = values["energyLabel"][:20]
            tasks = values.get("tasks")
            if isinstance(tasks, dict):
                known = result.setdefault("tasks", {})
                for task in RESULT_TASKS:
                    if tasks.get(task) == "done":
                        known[task] = "done"
            result["updatedAt"] = int(time.time() * 1000)
            self._save_index()
            entry = index["files"][relative]
            return self._public_entry(relative, entry, result)
