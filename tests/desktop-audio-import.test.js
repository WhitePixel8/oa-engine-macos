import test from "node:test";
import assert from "node:assert/strict";
import { fetchDesktopAudioFile } from "../src/desktop-audio-import.js";

test("desktop audio import keeps small files in one response", async () => {
  const body = { size: 128 };
  class MockFile {
    constructor(parts, name) {
      this.parts = parts;
      this.name = name;
      this.size = parts.reduce((total, part) => total + part.size, 0);
    }
  }
  const file = await fetchDesktopAudioFile({ token: "secure-token", name: "track.mp3", size: body.size }, {
    FileConstructor: MockFile,
    fetchImpl: async (_url, options) => {
      assert.deepEqual(JSON.parse(options.body), { token: "secure-token" });
      return { ok: true, status: 200, blob: async () => body };
    }
  });
  assert.deepEqual(file.parts, [body]);
});

test("desktop audio import transfers large files in bounded ranges and retries only the failed range", async () => {
  const fileSize = 20 * 1024 * 1024;
  const chunkSize = 4 * 1024 * 1024;
  const requests = [];
  let failedRangeOnce = false;
  class MockFile {
    constructor(parts, name, options) {
      this.parts = parts;
      this.name = name;
      this.options = options;
      this.size = parts.reduce((total, part) => total + part.size, 0);
    }
  }

  const result = await fetchDesktopAudioFile({
    token: "secure-token",
    name: "set.wav",
    size: fileSize,
    type: "audio/wav",
    lastModified: 123
  }, {
    FileConstructor: MockFile,
    wait: async () => {},
    fetchImpl: async (_url, options) => {
      const payload = JSON.parse(options.body);
      requests.push(payload);
      assert.equal(payload.token, "secure-token");
      if (payload.start === chunkSize && !failedRangeOnce) {
        failedRangeOnce = true;
        throw new TypeError("Failed to fetch");
      }
      const length = payload.end - payload.start + 1;
      return {
        ok: true,
        status: 206,
        headers: { get: (name) => name === "Content-Range" ? "bytes " + payload.start + "-" + payload.end + "/" + fileSize : null },
        blob: async () => ({ size: length, rangeStart: payload.start })
      };
    }
  });

  assert.deepEqual(requests.map(({ start }) => start), [0, chunkSize, chunkSize, chunkSize * 2, chunkSize * 3, chunkSize * 4]);
  assert.deepEqual(result.parts.map(({ size }) => size), [chunkSize, chunkSize, chunkSize, chunkSize, chunkSize]);
  assert.equal(result.name, "set.wav");
  assert.equal(result.options.type, "audio/wav");
});

test("desktop audio import stops retrying definitive HTTP errors", async () => {
  let calls = 0;
  await assert.rejects(
    fetchDesktopAudioFile({ token: "secure-token", name: "set.wav", size: 8 }, {
      FileConstructor: class {},
      wait: async () => {},
      fetchImpl: async () => {
        calls += 1;
        return { ok: false, status: 404, json: async () => ({ error: "Import token expired" }) };
      }
    }),
    /Import token expired/
  );
  assert.equal(calls, 1);
});
