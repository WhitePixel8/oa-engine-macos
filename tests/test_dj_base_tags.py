import tempfile
import unittest
from pathlib import Path

from analysis.dj_base import _synchsafe, read_mp3_tags, write_mp3_tags

AUDIO = b"\xff\xfb\x90\x00" + bytes(range(256)) * 8
V1 = b"TAG" + b"Old Title".ljust(30, b"\x00") + b"Old Artist".ljust(30, b"\x00") + bytes(65)


def frame3(frame_id: str, data: bytes) -> bytes:
    return frame_id.encode() + len(data).to_bytes(4, "big") + b"\x00\x00" + data


def tag(version: int, frames: bytes, flags: int = 0) -> bytes:
    return b"ID3" + bytes((version, 0, flags)) + _synchsafe(len(frames)) + frames


class WriteMp3TagsTest(unittest.TestCase):
    def write(self, content: bytes) -> Path:
        folder = Path(tempfile.mkdtemp())
        path = folder / "track.mp3"
        path.write_bytes(content)
        return path

    def test_remove_and_set_keep_cover_drop_v1(self):
        picture = b"\x00image/jpeg\x00\x03\x00" + b"JPEGDATA"
        frames = (frame3("TIT2", b"\x00Title") + frame3("TCON", b"\x00Techno") + frame3("COMM", b"\x00eng\x00old comment")
                  + frame3("APIC", picture) + frame3("TBPM", b"\x00128"))
        path = self.write(tag(3, frames) + bytes(64) + AUDIO + V1)
        write_mp3_tags(path, {"artist": "Новый Артист"}, ["genre", "comment", "bpm"])
        data = path.read_bytes()
        self.assertEqual(read_mp3_tags(path), {"title": "Title", "artist": "Новый Артист"})
        self.assertIn(b"JPEGDATA", data)  # the cover stays
        self.assertTrue(data.endswith(AUDIO))  # the audio is untouched and the ID3v1 block is gone

    def test_v22_tag_is_upgraded(self):
        def frame2(frame_id: str, payload: bytes) -> bytes:
            return frame_id.encode() + len(payload).to_bytes(3, "big") + payload
        path = self.write(tag(2, frame2("TT2", b"\x00Old") + frame2("TCO", b"\x00House") + frame2("PIC", b"\x00PNG\x03\x00PNGDATA")) + AUDIO)
        write_mp3_tags(path, {"title": "New"}, ["genre"])
        self.assertEqual(read_mp3_tags(path), {"title": "New"})
        self.assertIn(b"image/png\x00\x03\x00PNGDATA", path.read_bytes())

    def test_unsynchronised_v23_tag(self):
        frames = frame3("TIT2", b"\x00A\xffB") + frame3("TCON", b"\x00Techno")
        # unsynchronisation puts a zero after every 0xFF of the tag; frame sizes count the bytes before it
        path = self.write(tag(3, frames.replace(b"\xff", b"\xff\x00"), flags=0x80) + AUDIO)
        write_mp3_tags(path, {}, ["genre"])
        self.assertEqual(read_mp3_tags(path), {"title": "A\xffB"})
        self.assertTrue(path.read_bytes().endswith(AUDIO))

    def test_file_without_tag_gets_one(self):
        path = self.write(AUDIO)
        write_mp3_tags(path, {"genre": "Tech House", "comment": "8A"}, [])
        self.assertEqual(read_mp3_tags(path), {"genre": "Tech House", "comment": "8A"})


class RenameIntoFolderTest(unittest.TestCase):
    def test_a_file_moves_into_its_new_genre_folder_and_never_outside_the_base(self):
        from analysis.dj_base import DjBase
        with tempfile.TemporaryDirectory() as data, tempfile.TemporaryDirectory() as base:
            (Path(base) / "House").mkdir()
            (Path(base) / "House" / "01 a_b - 8A - 120.mp3").write_bytes(AUDIO)
            db = DjBase(Path(data))
            db.set_path(base)
            db.scan()
            entry = db.rename("House/01 a_b - 8A - 120.mp3", "A - B - 8A - 120.mp3", "Tech House")
            self.assertEqual(entry["path"], "Tech House/A - B - 8A - 120.mp3")
            self.assertTrue((Path(base) / "Tech House" / "A - B - 8A - 120.mp3").is_file())
            for bad in ("../outside", "C:/outside", "Tech/.."):
                with self.assertRaises(ValueError):
                    db.rename(entry["path"], "C - D - 8A - 120.mp3", bad)


class ReplaceFileTest(unittest.TestCase):
    def test_a_converted_file_takes_the_place_of_the_original(self):
        from analysis.dj_base import DjBase
        with tempfile.TemporaryDirectory() as data, tempfile.TemporaryDirectory() as base, tempfile.TemporaryDirectory() as out:
            (Path(base) / "House").mkdir()
            (Path(base) / "House" / "a.mp3").write_bytes(AUDIO)
            db = DjBase(Path(data))
            db.set_path(base)
            db.scan()
            produced = Path(out) / "converted.wav"
            produced.write_bytes(b"RIFF")
            entry = db.replace_file("House/a.mp3", produced)
            self.assertEqual(entry["path"], "House/a.wav")
            self.assertFalse((Path(base) / "House" / "a.mp3").exists())  # a changed format removes the original
            self.assertEqual((Path(base) / "House" / "a.wav").read_bytes(), b"RIFF")
            same = Path(out) / "again.wav"
            same.write_bytes(b"RIFF2")
            db.replace_file("House/a.wav", same)  # the same format is replaced in place
            self.assertEqual((Path(base) / "House" / "a.wav").read_bytes(), b"RIFF2")


if __name__ == "__main__":
    unittest.main()
