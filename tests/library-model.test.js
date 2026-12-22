import test from "node:test";
import assert from "node:assert/strict";
import { buildM3u8, makeCleanFolderName, scoreTransition } from "../src/library-model.js";
import { cleanTrackName, mergeTrackMetadata, parseFilename, readMp3Tags, writeMp3Tags } from "../src/metadata.js";
import { GENRE_ANALYSIS_TAXONOMY, GENRE_TAXONOMY, getGenreSearchPath, searchGenres } from "../src/genre-taxonomy.js";

test("filename parsing removes a track number and reads tempo and Camelot key", () => {
  const result = parseFilename("03 - Kaskade - Deep Dive (Extended Mix) 124 BPM 8A.mp3");
  assert.equal(result.artist, "Kaskade");
  assert.equal(result.title, "Deep Dive (Extended Mix)");
  assert.equal(result.bpm, 124);
  assert.equal(result.camelot, "8A");
  assert.equal(result.key, null);
});

test("filename cleanup removes technical tags while preserving DJ mix information", () => {
  const result = parseFilename("C:\\Music\\001 - Ape Drums - 4ME (Extended Mix) [320 kbps, 24bit, 44.1 kHz] {PROMO} 124 BPM 8A.wav");
  assert.equal(result.artist, "Ape Drums");
  assert.equal(result.title, "4ME (Extended Mix)");
  assert.equal(result.bpm, 124);
  assert.equal(result.camelot, "8A");
  assert.equal(cleanTrackName({ artist: "Ape Drums [FLAC]", title: "4ME (Original Mix) 124 BPM 8A [MASTER V2]" }), "Ape Drums - 4ME (Original Mix)");
});

test("filename cleanup keeps leading digits in artist and track names", () => {
  assert.equal(parseFilename("4ME - 2 Unlimited - No Limit.mp3").artist, "4ME");
  assert.equal(parseFilename("2 Unlimited - No Limit.mp3").artist, "2 Unlimited");
});

test("clean file labels preserve remix information and remove unsafe path characters", () => {
  assert.equal(cleanTrackName({ artist: "Artist", title: "Song (Club Mix)" }), "Artist - Song (Club Mix)");
  assert.equal(makeCleanFolderName("UK Garage: UKG"), "UK Garage- UKG");
});

test("transition ranking recognizes adjacent Camelot keys and half-time tempo", () => {
  const result = scoreTransition({ bpm: 128, camelot: "8A" }, { bpm: 64, camelot: "9A" });
  assert.equal(result.tempoDelta, 0);
  assert.equal(result.keyCompatible, true);
  assert.equal(result.rankScore, -4);
});

test("playlist export uses relative track paths and M3U8 header", () => {
  const text = buildM3u8([
    { artist: "Artist", title: "Track", duration: 190, fileName: "track.mp3", cleanFileName: "House/Artist - Track.mp3" }
  ]);
  assert.equal(text, "#EXTM3U\r\n#EXTINF:190,Artist - Track\r\nHouse/Artist - Track.mp3\r\n");
});

test("genre taxonomy labels are unique and grouped", () => {
  const names = GENRE_TAXONOMY.map((genre) => genre.name.toLowerCase());
  assert.equal(new Set(names).size, names.length);
  assert.ok(GENRE_TAXONOMY.some((genre) => genre.family === "House" && genre.name === "Deep house"));
  assert.ok(GENRE_TAXONOMY.some((genre) => genre.name === "Afro Dark" && genre.parent === "Afro house"));
  assert.ok(GENRE_TAXONOMY.some((genre) => genre.name === "Afro Tech" && genre.parent === "Afro house"));
  assert.ok(GENRE_TAXONOMY.some((genre) => genre.name === "Indie Tech"));
  assert.ok(GENRE_TAXONOMY.some((genre) => genre.name === "Tribal House"));
  assert.ok(GENRE_TAXONOMY.some((genre) => genre.name === "Eurodance"));
  assert.ok(GENRE_TAXONOMY.some((genre) => genre.name === "Classic Eurodance" && genre.parent === "Eurodance"));
  const known = new Set(names);
  assert.ok(GENRE_TAXONOMY.every((genre) => !genre.parent || known.has(genre.parent.toLowerCase())));
  assert.ok(GENRE_TAXONOMY.length > GENRE_ANALYSIS_TAXONOMY.length);
});

test("genre search finds deep subgenres, aliases, and shows their hierarchy", () => {
  const eurodance = searchGenres("eurodance");
  assert.ok(eurodance.some((genre) => genre.name === "Eurodance"));
  assert.ok(eurodance.some((genre) => genre.name === "Classic Eurodance"));
  assert.ok(searchGenres("ukg").some((genre) => genre.name === "UK garage"));
  assert.ok(searchGenres("euro dance").some((genre) => genre.name === "Eurodance"));
  assert.equal(getGenreSearchPath(GENRE_TAXONOMY.find((genre) => genre.name === "Classic Eurodance")), "Euro, 90s Club & Disco / Eurodance");
});

test("ID3v2.4 text tags are read without parsing the audio payload", async () => {
  const writeSynchsafe = (size) => Uint8Array.from([(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]);
  const writeFrame = (id, value) => {
    const payload = new TextEncoder().encode(`\u0003${value}`);
    const header = new Uint8Array(10);
    header.set(new TextEncoder().encode(id), 0);
    header.set(writeSynchsafe(payload.length), 4);
    return new Uint8Array([...header, ...payload]);
  };
  const frames = [writeFrame("TIT2", "Signals"), writeFrame("TPE1", "DJ North")];
  const size = frames.reduce((sum, frame) => sum + frame.length, 0);
  const header = new Uint8Array(10);
  header.set(new TextEncoder().encode("ID3"), 0);
  header[3] = 4;
  header.set(writeSynchsafe(size), 6);
  const content = new Blob([header, ...frames, new Uint8Array([1, 2, 3])]);
  const slices = [];
  const file = {
    name: "signals.mp3",
    size: content.size,
    slice(start, end) {
      slices.push(end - start);
      return content.slice(start, end);
    }
  };
  const tags = await readMp3Tags(file);
  assert.deepEqual(tags, { title: "Signals", artist: "DJ North" });
  assert.deepEqual(slices, [10, content.size - 3]);
});

test("ID3 reader skips non-MP3 audio without reading file data", async () => {
  let readAttempted = false;
  const file = {
    name: "long-mix.flac",
    size: 2_000_000_000,
    slice() {
      readAttempted = true;
      throw new Error("A non-MP3 file should not be read for ID3 tags.");
    }
  };

  assert.deepEqual(await readMp3Tags(file), {});
  assert.equal(readAttempted, false);
});

test("ID3 writer adds readable tags and keeps the original audio payload", async () => {
  const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x17, 0x28]);
  const file = new Blob([audio], { type: "audio/mpeg" });
  Object.defineProperty(file, "name", { value: "untagged.mp3" });
  const result = await writeMp3Tags(file, { title: "Signals", artist: "DJ North", bpm: 124 });
  assert.equal(result.updated, true);
  assert.deepEqual(await readMp3Tags(result.file), { title: "Signals", artist: "DJ North", bpm: "124" });
  const bytes = new Uint8Array(await result.file.arrayBuffer());
  assert.deepEqual(Array.from(bytes.slice(-audio.length)), Array.from(audio));
});

test("ID3 writer preserves v2.3 frame sizing and refuses unsafe compressed tags", async () => {
  const framePayload = new Uint8Array([3, ...new TextEncoder().encode("Old title")]);
  const frameHeader = new Uint8Array(10);
  frameHeader.set(new TextEncoder().encode("TIT2"));
  new DataView(frameHeader.buffer).setUint32(4, framePayload.length, false);
  const tagSize = frameHeader.length + framePayload.length;
  const tagHeader = new Uint8Array(10);
  tagHeader.set(new TextEncoder().encode("ID3"));
  tagHeader[3] = 3;
  tagHeader.set(Uint8Array.from([(tagSize >> 21) & 0x7f, (tagSize >> 14) & 0x7f, (tagSize >> 7) & 0x7f, tagSize & 0x7f]), 6);
  const file = new Blob([tagHeader, frameHeader, framePayload, new Uint8Array([0xff, 0xfb])]);
  Object.defineProperty(file, "name", { value: "legacy.mp3" });
  const result = await writeMp3Tags(file, { artist: "New Artist" });
  assert.equal(result.updated, true);
  assert.equal(new DataView(await result.file.slice(0, 10).arrayBuffer()).getUint8(3), 3);
  assert.deepEqual(await readMp3Tags(result.file), { title: "Old title", artist: "New Artist" });

  const unsafe = new Blob([tagHeader, frameHeader, framePayload]);
  Object.defineProperty(unsafe, "name", { value: "unsafe.mp3" });
  const unsafeHeader = new Uint8Array(await unsafe.arrayBuffer());
  unsafeHeader[5] = 0x80;
  const unsafeFile = new Blob([unsafeHeader]);
  Object.defineProperty(unsafeFile, "name", { value: "unsafe.mp3" });
  const skipped = await writeMp3Tags(unsafeFile, { title: "Do not rewrite" });
  assert.equal(skipped.updated, false);
});

test("ID3 writer handles comment and year, and removes tags on request (v2.3 and v2.4)", async () => {
  for (const version of [3, 4]) {
    const tagHeader = new Uint8Array(10);
    tagHeader.set(new TextEncoder().encode("ID3"));
    tagHeader[3] = version;
    const file = new Blob([tagHeader, new Uint8Array([0xff, 0xfb])]);
    Object.defineProperty(file, "name", { value: "v" + version + ".mp3" });
    const written = await writeMp3Tags(file, { title: "Song", comment: "8A - Energy 7", year: "2024", album: "EP" });
    Object.defineProperty(written.file, "name", { value: "v" + version + ".mp3" });
    assert.deepEqual(await readMp3Tags(written.file), { title: "Song", comment: "8A - Energy 7", year: "2024", album: "EP" });
    const cleared = await writeMp3Tags(written.file, { title: "Song 2" }, { remove: ["comment", "album"] });
    assert.equal(cleared.updated, true);
    assert.deepEqual(await readMp3Tags(cleared.file), { title: "Song 2", year: "2024" });
  }
});

test("embedded tags override filename parsing", () => {
  const result = mergeTrackMetadata("01 - Unknown - File.mp3", { title: "Known title", artist: "Known artist", bpm: "128" });
  assert.equal(result.title, "Known title");
  assert.equal(result.artist, "Known artist");
  assert.equal(result.bpm, 128);
});

test("a title tag that repeats the artist and a zero-padded track number are cleaned", () => {
  const tagged = mergeTrackMetadata("Jerome Price - Dum Dilla (Extended Mix) - 5A - 128.mp3", { title: "Jerome Price - Dum Dilla (Extended Mix)" });
  assert.equal(tagged.title, "Dum Dilla (Extended Mix)");
  assert.equal(tagged.artist, "Jerome Price");
  assert.equal(parseFilename("02 Ivory ft. Barbara Nicole - All This Love - 12A - 126.wav").artist, "Ivory ft Barbara Nicole");
  assert.equal(parseFilename("50 Cent - In Da Club.mp3").artist, "50 Cent");
});

test("filename parsing handles the exported 'Artist - Title - 8A - 124' suffix", () => {
  const full = parseFilename("Adam Ten, Leo Sagrado - Nu Dance v3 - 8A - 124.wav");
  assert.equal(full.artist, "Adam Ten, Leo Sagrado");
  assert.equal(full.title, "Nu Dance v3");
  assert.equal(full.camelot, "8A");
  assert.equal(full.bpm, 124);
  const titleOnly = parseFilename("(A.)ACTIVE (SOMMA & YUMA RMX) - 4A - 124.wav");
  assert.equal(titleOnly.title, "(A )ACTIVE (SOMMA & YUMA RMX)");
  assert.equal(titleOnly.bpm, 124);
});

test("export notes and a leftover extension are not shown as part of the title", () => {
  assert.equal(parseFilename("Baron, Mballa - WLD [MSTR03_EXT_48k_24bit] - 6A - 125.wav").title, "WLD");
  assert.equal(parseFilename("Liva K - Didnt Miss You [Master Correct] - 4A - 122.wav").title, "Didnt Miss You");
  assert.equal(parseFilename("Gorgon City - Motorola (Eve & Berko Remix).aiff - 6A - 127.aif").title, "Motorola (Eve & Berko Remix)");
  // a label or a version in brackets stays
  assert.equal(parseFilename("Ivory - Keep Movin On [Spectrum] - 6A - 123.wav").title, "Keep Movin On [Spectrum]");
  assert.equal(parseFilename("Lola Young - Messy (Chris Lake Extended) - 11B - 128.wav").title, "Messy (Chris Lake Extended)");
});
