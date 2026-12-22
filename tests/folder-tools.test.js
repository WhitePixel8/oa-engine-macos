import test from "node:test";
import assert from "node:assert/strict";
import { planRenames, suggestCleanName } from "../src/folder-tools.js";

test("file names are cleaned without touching the extension", () => {
  assert.equal(suggestCleanName("01 - Raul Vidal - Oh Boy (Extended Mix) [320 kbps].mp3"), "Raul Vidal - Oh Boy (Extended Mix).mp3");
  assert.equal(suggestCleanName("Cheri Cheri Lady (A M R Remix) LY MASTER 2448.wav"), "Cheri Cheri Lady (A M R Remix).wav");
  assert.equal(suggestCleanName("Track.mp3"), "Track.mp3");
});

test("rename plans never collide with existing names", () => {
  const plan = planRenames([{ name: "01 Artist - Song [320kbps].mp3" }, { name: "01 Artist - Song.mp3" }, { name: "Artist - Song.mp3" }]);
  const names = plan.map((item) => item.newName.toLowerCase());
  assert.equal(new Set(names).size, names.length);
  assert.ok(!names.includes("artist - song.mp3"));
});

test("a leading track number is dropped from names and parsed artists", async () => {
  const { parseCleanName } = await import("../src/folder-tools.js");
  assert.equal(suggestCleanName("01 Artist A - Song One [320kbps].mp3"), "Artist A - Song One.mp3");
  assert.equal(parseCleanName("07 Artist B - Tune.mp3").artist, "Artist B");
});

