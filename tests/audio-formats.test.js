import test from "node:test";
import assert from "node:assert/strict";
import { AUDIO_EXTENSIONS, isSupportedAudioFile, isSupportedAudioFilename } from "../src/audio-formats.js";
import { discoverGenreFolders } from "../src/library-folders.js";

function directory(name, children = []) {
  return { kind: "directory", name, async *values() { yield* children; } };
}

test("recognizes the requested audio formats even without MIME metadata", () => {
  for (const extension of ["ogg", "flac", "wav", "mp3", "aiff", "aif"]) {
    assert.ok(AUDIO_EXTENSIONS.includes(extension));
    assert.equal(isSupportedAudioFilename("track." + extension), true);
    assert.equal(isSupportedAudioFile({ name: "track." + extension, type: "" }), true);
  }
  assert.equal(isSupportedAudioFilename("cover.jpg"), false);
});

test("DJ folder discovery counts OGG, FLAC, WAV, MP3, AIFF, and AIF files", async () => {
  const audio = ["ogg", "flac", "wav", "mp3", "aiff", "aif"].map((extension) => ({
    kind: "file", name: "track." + extension
  }));
  const folders = await discoverGenreFolders(directory("Library", [directory("House", audio)]));
  assert.deepEqual(folders, [{ name: "House", path: "House", fileCount: 6 }]);
});
