import test from "node:test";
import assert from "node:assert/strict";
import { approxFileKbps, describeQuality, fileKbps, scanTracks, scannedSortValue, SCAN_VERSION } from "../src/quality-scan.js";
import { sortTracks } from "../src/library-model.js";

const scanned = (extra, track = {}) => ({ fileName: "a.mp3", fileSize: 4_000_000, duration: 100, ...track, quality: { version: SCAN_VERSION, signs: [], ...extra } });

test("file bitrate comes from the scan, else from size and duration", () => {
  assert.equal(approxFileKbps({ fileSize: 4_000_000, duration: 100 }), 320);
  assert.equal(approxFileKbps({ fileSize: 0, duration: 100 }), null);
  assert.equal(fileKbps(scanned({ file_kbps: 256 })), 256);
  assert.equal(fileKbps({ fileSize: 4_000_000, duration: 100 }), 320);
});

test("results of an older scan version are ignored", () => {
  const old = { ...scanned({ verdict: "lossy", estimated_kbps: 128 }), quality: { version: 0, verdict: "lossy", estimated_kbps: 128 } };
  assert.equal(describeQuality(old).level, "none");
  assert.equal(scannedSortValue(old), -1);
});

test("an upscaled file (says 320, spectrum says 128) is marked bad", () => {
  const view = describeQuality(scanned({ verdict: "lossy", estimated_kbps: 128, file_kbps: 320 }));
  assert.equal(view.level, "bad");
  assert.match(view.short, /128/);
  assert.equal(describeQuality(scanned({ verdict: "lossy", estimated_kbps: 320, file_kbps: 320 })).level, "ok");
});

test("lossless verdicts", () => {
  assert.equal(describeQuality(scanned({ verdict: "lossless" })).level, "ok");
  const fake = describeQuality(scanned({ verdict: "lossless_fake", estimated_kbps: 128 }));
  assert.equal(fake.short, "≈128"); // a number, not a word
  assert.equal(fake.level, "bad");
  assert.equal(describeQuality(scanned({ verdict: "lossy_restored", estimated_kbps: 128 })).short, "≈128");
  assert.equal(describeQuality(scanned({ verdict: "lossy_full", estimated_kbps: null, file_kbps: 320 })).short, "320");
});

test("sorting by scanned bitrate puts real lossless first and unscanned last", () => {
  const list = [
    { id: "none", fileName: "n.mp3" },
    scanned({ verdict: "lossy", estimated_kbps: 128 }, { id: "128" }),
    scanned({ verdict: "lossless" }, { id: "wav", fileName: "w.wav" }),
    scanned({ verdict: "lossy", estimated_kbps: 320 }, { id: "320" })
  ];
  assert.deepEqual(sortTracks(list, "scanned").map((track) => track.id), ["wav", "320", "128", "none"]);
});

test("scanTracks runs everything, counts failures and stops on abort", async () => {
  const items = Array.from({ length: 7 }, (_, index) => ({ id: index }));
  const seen = [];
  const result = await scanTracks(items, async (item) => { if (item.id === 3) throw new Error("x"); seen.push(item.id); }, { parallel: 3 });
  assert.deepEqual(result, { done: 6, failed: 1 });
  const controller = new AbortController();
  let ran = 0;
  await scanTracks(items, async () => { ran += 1; controller.abort(); }, { parallel: 1, signal: controller.signal });
  assert.equal(ran, 1);
});
