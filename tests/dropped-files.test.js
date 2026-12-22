import test from "node:test";
import assert from "node:assert/strict";
import { collectDroppedEntries } from "../src/dropped-files.js";

// A real drop keeps its items readable only until the handler first waits: after that they answer null, as in the browser.
function expiringDrop(files) {
  let expired = false;
  const items = files.map((file) => ({
    kind: "file",
    getAsFile: () => (expired ? null : file),
    getAsFileSystemHandle: () => (expired ? Promise.reject(new Error("the drop is over")) : Promise.resolve({ kind: "file", name: file.name, getFile: async () => file }))
  }));
  queueMicrotask(() => { expired = true; });  // "expired" as soon as anybody awaits once
  return { items, files };
}

const file = (name) => ({ name, size: 10 });

test("every file of a multi-file drop arrives, not just the first one", async () => {
  const drop = expiringDrop([file("a.wav"), file("b.wav"), file("c.flac"), file("d.aiff")]);
  const entries = await collectDroppedEntries(drop);
  assert.deepEqual(entries.map((entry) => entry.name), ["a.wav", "b.wav", "c.flac", "d.aiff"]);
});

test("a dropped folder is walked with its sub-folders", async () => {
  const song = file("deep.wav");
  const folder = { kind: "directory", name: "Set", async *values() { yield { kind: "directory", name: "Day 1", async *values() { yield { kind: "file", name: "deep.wav", getFile: async () => song }; } }; } };
  const entries = await collectDroppedEntries({ items: [{ kind: "file", getAsFile: () => null, getAsFileSystemHandle: () => Promise.resolve(folder) }] });
  assert.deepEqual(entries.map((entry) => [entry.name, entry.folder]), [["deep.wav", "Set/Day 1"]]);
});

test("without file-system handles the plain files are used", async () => {
  const items = [file("a.wav"), file("b.wav")].map((one) => ({ kind: "file", getAsFile: () => one }));
  assert.deepEqual((await collectDroppedEntries({ items })).map((entry) => entry.name), ["a.wav", "b.wav"]);
});

test("an empty or odd drop gives an empty list", async () => {
  assert.deepEqual(await collectDroppedEntries({ items: [] }), []);
  assert.deepEqual(await collectDroppedEntries(null), []);
  assert.deepEqual(await collectDroppedEntries({ items: [{ kind: "string", getAsFile: () => null }] }), []);
});
