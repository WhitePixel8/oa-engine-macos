import test from "node:test";
import assert from "node:assert/strict";
import { importedTagsView } from "../src/imported-tags.js";

test("dropped files appear without a DJ folder, with original tags and distinct selections", () => {
  const handle = { createWritable() {} };
  const tracks = [
    { id: "preview", djVirtual: true, fileName: "preview.mp3" },
    { id: "one", fileName: "A.mp3", sourcePath: "F:\\one\\A.mp3", sourceTags: { genre: "Disco" }, genre: "Pop", sourceFileHandle: handle },
    { id: "two", fileName: "A.mp3", relativePath: "two/A.mp3" },
    { id: "three", fileName: "B.wav", sourceTags: {} }
  ];
  const view = importedTagsView(tracks, new Set(["two"]));
  assert.deepEqual(view.files.map(f => f.name), ["A.mp3", "A.mp3", "B.wav"]);
  assert.deepEqual(view.files.map(f => f.folder), ["F:/one", "two", ""]);
  assert.deepEqual([...view.selected], [1]);
  assert.equal(view.files[0].tags.genre, "Disco");
  assert.equal(view.files[0].handle, handle);
  assert.equal(view.files[1].readOnly, true);
  assert.equal(view.files[1].tags, null);
});

test("indexed imports keep the DJ database writer", () => {
  const entry = { name: "A.mp3", path: "house/A.mp3" };
  const view = importedTagsView([{ id: "one", fileName: entry.name, djBasePath: entry.path }],
    new Set(), new Map([[entry.path, entry]]), djEntry => ({ djEntry, name: djEntry.name }));
  assert.equal(view.files[0].djEntry, entry);
  assert.equal(view.files[0].trackId, "one");
});

test("native MP3 links can be edited without a browser handle", () => {
  const {files} = importedTagsView([{id:"1", fileName:"sample-12s.mp3", linkedMedia:true, sourcePath:"/Music/sample-12s.mp3"}], new Set(["1"]));
  assert.equal(files[0].readOnly, false);
  assert.equal(files[0].nativePath, "/Music/sample-12s.mp3");
});
