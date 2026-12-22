import tempfile
import unittest
from pathlib import Path

from analysis.dj_base import DjBase, read_mp3_tags, split_folder_genres


def id3_frame(frame_id, text):
    payload = b"\x03" + text.encode("utf-8")
    return frame_id.encode() + len(payload).to_bytes(4, "big") + b"\x00\x00" + payload


def mp3_with_tags(**tags):
    frames = b"".join(id3_frame(key, value) for key, value in tags.items())
    size = len(frames)
    synchsafe = bytes([(size >> 21) & 0x7F, (size >> 14) & 0x7F, (size >> 7) & 0x7F, size & 0x7F])
    return b"ID3\x03\x00\x00" + synchsafe + frames + b"\xff\xfb" + b"\x00" * 200


class DjBaseTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        root = Path(self.directory.name)
        self.base = root / "base"
        (self.base / "Tech House - Deep House").mkdir(parents=True)
        (self.base / "3-Step").mkdir()
        (self.base / "Empty Genre").mkdir()
        (self.base / "Tech House - Deep House" / "a.mp3").write_bytes(mp3_with_tags(TIT2="Song", TPE1="Artist", TBPM="124", TKEY="8A"))
        (self.base / "Tech House - Deep House" / "b.wav").write_bytes(b"RIFF" + b"\x00" * 100)
        (self.base / "3-Step" / "c.flac").write_bytes(b"fLaC" + b"\x00" * 100)
        (self.base / "3-Step" / "notes.txt").write_text("not audio")
        self.store = DjBase(root / "data")
        self.store.set_path(str(self.base))

    def tearDown(self):
        self.directory.cleanup()

    def test_export_goes_only_into_folders_of_the_base(self):
        entries = {entry["name"]: entry for entry in self.store.list_folder("Tech House - Deep House")}
        self.assertEqual(entries["a.mp3"]["kind"], "file")
        self.assertGreater(entries["a.mp3"]["size"], 0)
        self.assertIn({"name": "3-Step", "kind": "directory", "size": 0}, self.store.list_folder(""))
        self.assertEqual(self.store.folder("Afro House/Deep", create=True), (self.base / "Afro House" / "Deep").resolve())
        self.store.folder("Playlists", create=True)
        self.assertEqual(self.store.export_file("Playlists", "set.m3u8").name, "set.m3u8")
        with self.assertRaises(FileNotFoundError):
            self.store.list_folder("No Such Genre")
        for folder in ("..", "../outside", "C:/Windows", "a/../../x"):
            with self.assertRaises(ValueError, msg=folder):
                self.store.folder(folder, create=True)
        for name in ("../x.mp3", "x.exe", "a/b.mp3", ""):
            with self.assertRaises(ValueError, msg=name):
                self.store.export_file("3-Step", name)
        self.assertFalse((Path(self.directory.name) / "outside").exists())

    def test_tags_and_folder_genre_are_read_and_nothing_is_invented(self):
        result = self.store.scan()
        files = {item["path"]: item for item in result["files"]}
        self.assertEqual(set(files), {"Tech House - Deep House/a.mp3", "Tech House - Deep House/b.wav", "3-Step/c.flac"})
        tagged = files["Tech House - Deep House/a.mp3"]
        self.assertEqual((tagged["genre"], tagged["genreSecondary"]), ("Tech House", "Deep House"))
        self.assertEqual((tagged["artist"], tagged["title"], tagged["bpm"], tagged["camelot"]), ("Artist", "Song", 124.0, "8A"))
        bare = files["3-Step/c.flac"]
        self.assertEqual(bare["genre"], "3-Step")
        self.assertIsNone(bare["bpm"])
        self.assertEqual((bare["camelot"], bare["key"]), ("", ""))
        self.assertIsNone(bare["energy"])
        self.assertEqual({item["path"]: item["fileCount"] for item in result["directories"]}["Empty Genre"], 0)

    def test_second_scan_reads_only_what_changed(self):
        first = self.store.scan()
        self.assertEqual((first["added"], first["updated"], first["removed"]), (3, 0, 0))
        second = self.store.scan()
        self.assertEqual((second["added"], second["updated"], second["removed"]), (0, 0, 0))
        changed = self.base / "3-Step" / "c.flac"
        changed.write_bytes(b"fLaC" + b"\x00" * 500)
        (self.base / "3-Step" / "new.wav").write_bytes(b"RIFF" + b"\x00" * 50)
        (self.base / "Tech House - Deep House" / "b.wav").unlink()
        third = self.store.scan()
        self.assertEqual((third["added"], third["updated"], third["removed"]), (1, 1, 1))
        self.assertTrue(self.store.index_path.exists())

    def test_incremental_results_add_to_what_is_known(self):
        self.store.scan()
        path = "3-Step/c.flac"
        self.store.merge_result(path, {"bpm": 126, "tasks": {"bpm": "done"}})
        entry = self.store.merge_result(path, {"key": "9A", "camelot": "9A", "energy": 71, "tasks": {"key": "done", "energy": "done"}})
        self.assertEqual((entry["bpm"], entry["camelot"], entry["energy"]), (126, "9A", 71))
        self.assertEqual(entry["tasks"], {"bpm": "done", "key": "done", "energy": "done"})
        again = {item["path"]: item for item in self.store.scan()["files"]}[path]
        self.assertEqual((again["bpm"], again["energy"]), (126, 71))
        self.assertEqual(self.store.merge_result(path, {"bpm": "nonsense", "energy": 500})["bpm"], 126)

    def test_paths_outside_the_base_are_refused(self):
        self.store.scan()
        self.assertTrue(self.store.resolve("3-Step/c.flac").is_file())
        for bad in ("../outside.mp3", "/etc/passwd.mp3", "C:/Windows/x.mp3", "3-Step/notes.txt", ""):
            with self.assertRaises((ValueError, FileNotFoundError)):
                self.store.resolve(bad)

    def test_other_path_resets_the_index_and_missing_folder_is_rejected(self):
        self.store.scan()
        other = Path(self.directory.name) / "other"
        other.mkdir()
        self.store.set_path(str(other))
        self.assertEqual(self.store.state()["fileCount"], 0)
        with self.assertRaises(ValueError):
            self.store.set_path(str(Path(self.directory.name) / "missing"))

    def test_folder_name_gives_main_and_second_genre(self):
        self.assertEqual(split_folder_genres("House - Afro House"), ("House", "Afro House"))
        self.assertEqual(split_folder_genres("3-Step"), ("3-Step", ""))

    def test_damaged_tags_do_not_break_reading(self):
        broken = self.base / "broken.mp3"
        broken.write_bytes(b"ID3\x03\x00\x00\x00\x00\x00\x7f" + b"\x01" * 20)
        self.assertEqual(read_mp3_tags(broken), {})
        self.assertEqual(read_mp3_tags(self.base / "missing.mp3"), {})

    def test_comment_without_description_is_read_described_ones_are_skipped(self):
        def comm(description, text):
            payload = b"\x01eng" + "﻿".encode("utf-16-le") + description.encode("utf-16-le") + b"\x00\x00" + "﻿".encode("utf-16-le") + text.encode("utf-16-le")
            return b"COMM" + len(payload).to_bytes(4, "big") + b"\x00\x00" + payload
        frames = comm("iTunNORM", " 0000") + comm("", "8A - Energy 7")
        size = len(frames)
        path = self.base / "commented.mp3"
        path.write_bytes(b"ID3\x03\x00\x00" + bytes([(size >> 21) & 0x7F, (size >> 14) & 0x7F, (size >> 7) & 0x7F, size & 0x7F]) + frames + b"\xff\xfb")
        self.assertEqual(read_mp3_tags(path), {"comment": "8A - Energy 7"})

    def test_backup_is_written_next_to_the_genre_database(self):
        store = DjBase(Path(self.directory.name) / "data")
        saved = store.save_backup({"tracks": [], "playlists": [], "genreLearningExamples": []})
        self.assertTrue(Path(saved["path"]).is_file())
        with self.assertRaises(ValueError):
            store.save_backup({"tracks": 1})



class RenameKeepsResults(unittest.TestCase):
    def test_measured_values_follow_a_renamed_file(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory) / "base"
            (base / "House").mkdir(parents=True)
            (base / "House" / "01 old name.wav").write_bytes(b"RIFF" + b"\x00" * 64)
            store = DjBase(Path(directory) / "data")
            store.set_path(str(base))
            store.scan()
            store.merge_result("House/01 old name.wav", {"bpm": 124, "tasks": {"bpm": "done"}})
            (base / "House" / "01 old name.wav").rename(base / "House" / "new name.wav")
            files = {item["path"]: item for item in store.scan()["files"]}
            self.assertEqual(files["House/new name.wav"]["bpm"], 124)
            self.assertEqual(files["House/new name.wav"]["tasks"], {"bpm": "done"})


if __name__ == "__main__":
    unittest.main()
