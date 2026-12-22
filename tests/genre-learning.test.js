import test from "node:test";
import assert from "node:assert/strict";
import {
  buildApiGenreLearningExample,
  buildGenreLearningExample,
  canApplyOnlineGenre,
  canResolveGenreLocally,
  canSaveGenreLearningExample,
  createAudioFingerprint,
  findGenreLearningMatch,
  GENRE_EMBEDDING_VERSION,
  mergeGenreLearningExamples
} from "../src/genre-learning.js";

const fingerprint = (digit) => digit.repeat(64);
const profile = { House: 0.5, "Tech House": 0.32, "Indie Dance": 0.18 };
const audioEmbedding = Array.from({ length: 512 }, (_, index) => index === 0 ? 1 : 0);

test("audio fingerprints are stable and change with the decoded signal", { skip: !globalThis.crypto?.subtle }, async () => {
  const first = Float32Array.from({ length: 4096 }, (_, index) => Math.sin(index / 9));
  const same = Float32Array.from(first);
  const changed = Float32Array.from(first, (sample, index) => index === 2000 ? sample * 0.2 : sample);
  const firstFingerprint = await createAudioFingerprint(first, 11025);
  assert.equal(await createAudioFingerprint(same, 11025), firstFingerprint);
  assert.notEqual(await createAudioFingerprint(changed, 11025), firstFingerprint);
});

function example(id, primary = "Tech House", secondary = "Indie Dance") {
  return {
    fingerprint: fingerprint(id), primary, secondary, profile_version: "clap-htsat-unfused-taxonomy-v2",
    profile: { ...profile }, kind: "accepted"
  };
}

function embeddedExample(id, primary = "Tech House", secondary = "Indie Dance", embedding = audioEmbedding) {
  return {
    ...example(id, primary, secondary),
    embedding_version: GENRE_EMBEDDING_VERSION,
    embedding
  };
}

test("builds a feedback record only from a fingerprinted analyzed genre", () => {
  assert.equal(buildGenreLearningExample({ genre: "Tech House" }, "corrected"), null);
  const result = buildGenreLearningExample({
    audioFingerprint: fingerprint("a"), genre: "Tech House", genreSecondary: "Indie Dance",
    genreResult: { profile, embedding: Float32Array.from(audioEmbedding) }
  }, "corrected");
  assert.equal(result.primary, "Tech House");
  assert.equal(result.secondary, "Indie Dance");
  assert.equal(result.embedding_version, GENRE_EMBEDDING_VERSION);
  assert.equal(result.embedding.length, 512);
  assert.equal(result.kind, "corrected");
});

test("caches only confident API genre labels that agree with the consensus", () => {
  const track = {
    audioFingerprint: fingerprint("a"),
    genreResult: { profile, embedding: audioEmbedding }
  };
  const beatportResult = {
    final_genre: "Tech House", genre_confidence: "high",
    source_results: [{ source: "beatport", genre: "Tech House", match_score: .9 }]
  };
  const savedBeatport = buildApiGenreLearningExample(track, beatportResult);
  assert.equal(savedBeatport.kind, "source");
  assert.equal(savedBeatport.source, "beatport");
  assert.equal(buildApiGenreLearningExample(track, { ...beatportResult, genre_confidence: "low" }), null);
  assert.equal(buildApiGenreLearningExample(track, {
    ...beatportResult, final_genre: "Indie Dance"
  }), null);
});

test("uses a specific strong Spotify tag only when Beatport does not confirm the consensus", () => {
  const track = { audioFingerprint: fingerprint("b"), genreResult: { profile, embedding: audioEmbedding } };
  const result = buildApiGenreLearningExample(track, {
    final_genre: "Indie Dance", genre_confidence: "medium",
    source_results: [
      { source: "beatport", genre: "Tech House", match_score: .9 },
      { source: "spotify", genre: "indie dance", genres: ["Indie Dance"], match_score: .95 }
    ]
  });
  assert.equal(result.source, "spotify");
  assert.equal(result.primary, "Indie Dance");
  assert.equal(buildApiGenreLearningExample(track, {
    final_genre: "dance", genre_confidence: "high",
    source_results: [{ source: "spotify", genre: "Dance", genres: ["Dance"], match_score: .99 }]
  }), null);
});

test("only unsaved manual corrections with an analyzed profile can enter learning memory", () => {
  const track = {
    audioFingerprint: fingerprint("a"), genre: "Indie Dance", genreSecondary: "Tech House", genreOrigin: "manual",
    genreResult: { profile, embedding: audioEmbedding }
  };
  assert.equal(canSaveGenreLearningExample(track), true);
  assert.equal(canSaveGenreLearningExample({ ...track, genreOrigin: "model" }), false);
  assert.equal(canSaveGenreLearningExample({ ...track, genreResult: null }), false);
  assert.equal(canSaveGenreLearningExample(track, [{ ...example("a", "Indie Dance", "Tech House"), kind: "corrected" }]), false);
  assert.equal(canSaveGenreLearningExample(track, [{ ...example("a", "House", "Tech House"), kind: "corrected" }]), true);
});

test("an exact audio fingerprint restores its saved user label", () => {
  const manual = { ...example("a", "Indie Dance", "Tech House"), kind: "corrected" };
  const match = findGenreLearningMatch(profile, fingerprint("a"), [manual]);
  assert.equal(match.type, "exact");
  assert.equal(match.primary, "Indie Dance");
  assert.equal(match.secondary, "Tech House");
});

test("an exact trusted API result can be reused locally for the identical audio", () => {
  const sourced = { ...example("a", "Tech House", "Indie Dance"), kind: "source", source: "beatport" };
  const match = findGenreLearningMatch(profile, fingerprint("a"), [sourced]);
  assert.equal(match.type, "source-exact");
  assert.equal(match.source, "beatport");
  assert.equal(match.primary, "Tech House");
});

test("an exact user-confirmed genre can be reused locally for the identical audio", () => {
  const accepted = example("a", "Afro House", "Organic House");
  const match = findGenreLearningMatch(profile, fingerprint("a"), [accepted]);
  assert.equal(match.type, "accepted-exact");
  assert.equal(match.primary, "Afro House");
  assert.equal(match.secondary, "Organic House");
});

test("manual and confident personal-memory results suppress another online genre lookup", () => {
  assert.equal(canResolveGenreLocally({ genreOrigin: "manual" }), true);
  assert.equal(canResolveGenreLocally({ genreOrigin: "accepted" }), true);
  assert.equal(canResolveGenreLocally({ genreOrigin: "learning", genreVerified: true }), true);
  assert.equal(canResolveGenreLocally({
    genreOrigin: "learning", genreResult: { learningMatch: { type: "automatic" } }
  }), true);
  assert.equal(canResolveGenreLocally({ genreOrigin: "model", genreResult: { learningMatch: { type: "suggestion" } } }), false);
});

test("online consensus cannot replace verified, manual, accepted, or low-confidence genres", () => {
  assert.equal(canApplyOnlineGenre({ genreOrigin: "model" }, "high"), true);
  assert.equal(canApplyOnlineGenre({ genreOrigin: "manual" }, "high"), false);
  assert.equal(canApplyOnlineGenre({ genreOrigin: "accepted" }, "high"), false);
  assert.equal(canApplyOnlineGenre({ genreOrigin: "model", genreVerified: true }, "high"), false);
  assert.equal(canApplyOnlineGenre({ genreOrigin: "model" }, "low"), false);
  // Pistolero: the artists' Beatport style replaces the zero-shot "Baile funk", but never a learned or confirmed genre
  assert.equal(canApplyOnlineGenre({ genreOrigin: "model" }, "low", true), true);
  assert.equal(canApplyOnlineGenre({ genreOrigin: "learning" }, "low", true), false);
  assert.equal(canApplyOnlineGenre({ genreOrigin: "model", genreVerified: true }, "low", true), false);
  assert.equal(canApplyOnlineGenre({ genreOrigin: "model", metadataEdited: true }, "high"), false);
});

test("one similar example suggests a label without auto-applying it", () => {
  const match = findGenreLearningMatch(profile, fingerprint("f"), [example("a")]);
  assert.equal(match.type, "suggestion");
  assert.equal(match.primary, "Tech House");
});

test("similar examples with different subgenres remain separate learning targets", () => {
  const match = findGenreLearningMatch(profile, fingerprint("f"), [
    example("a", "House", "Afro house"),
    example("b", "House", "Indie Dance")
  ]);
  assert.equal(match.type, "suggestion");
  assert.equal(match.count, 1);
  assert.equal(match.primary, "House");
});

test("similarity profiles remain suggestions even after repeated corrections", () => {
  const match = findGenreLearningMatch(profile, fingerprint("f"), [example("a"), example("b"), example("c")]);
  assert.equal(match.type, "suggestion");
  assert.equal(match.count, 3);
});

test("true audio embeddings drive personal genre suggestions ahead of CLAP text profiles", () => {
  const match = findGenreLearningMatch(
    { House: 1 }, fingerprint("f"),
    [embeddedExample("a"), embeddedExample("b", "House", "Afro house", Array.from({ length: 512 }, (_, index) => index === 0 ? .9 : Math.sqrt(1 - .9 ** 2)))],
    audioEmbedding, { neighbourVoteOnly: true }
  );
  assert.equal(match.type, "suggestion");
  assert.equal(match.primary, "Tech House");
  assert.equal(match.count, 1);
  assert.equal(match.similarity, 1);
});

test("several close manual examples allow a cautious automatic genre match", () => {
  const examples = [
    embeddedExample("a", "Tech House", "Indie Dance", audioEmbedding),
    embeddedExample("b", "Tech House", "Indie Dance", Array.from({ length: 512 }, (_, index) => index === 0 ? .99 : index === 1 ? Math.sqrt(1 - .99 ** 2) : 0)),
    embeddedExample("c", "Tech House", "Indie Dance", Array.from({ length: 512 }, (_, index) => index === 0 ? .98 : index === 1 ? Math.sqrt(1 - .98 ** 2) : 0)),
    embeddedExample("d", "Tech House", "Indie Dance", Array.from({ length: 512 }, (_, index) => index === 0 ? .97 : index === 1 ? Math.sqrt(1 - .97 ** 2) : 0))
  ].map((item) => ({ ...item, kind: "corrected" }));
  const match = findGenreLearningMatch({ House: 1 }, fingerprint("f"), examples, audioEmbedding, { neighbourVoteOnly: true });
  assert.equal(match.type, "automatic");
  assert.equal(match.primary, "Tech House");
  assert.equal(match.secondary, "Indie Dance");
  assert.equal(match.correctedCount, 4);
  assert.equal(match.confidence, "medium");
});

test("conflicting neighboring corrections block automatic application", () => {
  const examples = ["a", "b", "c", "d"].map((id) => ({
    ...embeddedExample(id),
    kind: "corrected"
  }));
  examples.push({
    ...embeddedExample("e", "House", "Afro house"),
    kind: "corrected"
  });
  const match = findGenreLearningMatch({ House: 1 }, fingerprint("f"), examples, audioEmbedding, { neighbourVoteOnly: true });
  assert.equal(match.type, "suggestion");
});

test("a legacy export keeps its previously saved audio embedding", () => {
  const merged = mergeGenreLearningExamples([embeddedExample("a")], [example("a", "Tech House", "")]);
  assert.equal(merged[0].embedding_version, GENRE_EMBEDDING_VERSION);
  assert.equal(merged[0].embedding.length, 512);
});

test("manual corrections take precedence over later accepted exports", () => {
  const corrected = { ...example("a", "Indie Dance", "Tech House"), kind: "corrected" };
  const merged = mergeGenreLearningExamples([corrected], [example("a", "House", "")]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].primary, "Indie Dance");
  assert.equal(merged[0].kind, "corrected");
});

test("manual corrections outrank sourced memory and Beatport outranks Spotify", () => {
  const spotify = { ...example("a", "House", ""), kind: "source", source: "spotify" };
  const beatport = { ...example("a", "Tech House", ""), kind: "source", source: "beatport" };
  const manual = { ...example("a", "Indie Dance", "Tech House"), kind: "corrected" };
  const afterBeatport = mergeGenreLearningExamples([spotify], [beatport]);
  assert.equal(afterBeatport[0].source, "beatport");
  const afterManual = mergeGenreLearningExamples(afterBeatport, [manual]);
  assert.equal(afterManual[0].kind, "corrected");
  assert.equal(afterManual[0].primary, "Indie Dance");
});

test("accepted labels outrank later source guesses but remain below manual corrections", () => {
  const spotify = { ...example("a", "House", ""), kind: "source", source: "spotify" };
  const accepted = example("a", "Tech House", "Indie Dance");
  const corrected = { ...example("a", "Afro House", ""), kind: "corrected" };
  const afterAccept = mergeGenreLearningExamples([spotify], [accepted]);
  assert.equal(afterAccept[0].kind, "accepted");
  assert.equal(afterAccept[0].primary, "Tech House");
  const afterCorrection = mergeGenreLearningExamples(afterAccept, [corrected]);
  assert.equal(afterCorrection[0].kind, "corrected");
  assert.equal(afterCorrection[0].primary, "Afro House");
});

test("tempo and artist nudge the neighbour vote", async () => {
  const { artistKey, findGenreLearningMatch } = await import("../src/genre-learning.js");
  assert.equal(artistKey("Adam Ten, Mita Gami"), "adamten");
  const vector = (seed) => Array.from({ length: 512 }, (_, i) => (i === seed ? 1 : 0.01));
  const example = (primary, bpm, artist, fingerprint) => ({
    fingerprint, primary, secondary: "", kind: "corrected", bpm, artist,
    embedding_version: "clap-htsat-unfused-audio-embedding-512-v1", embedding: vector(1)
  });
  const examples = [example("Afro House", 122, "adamten", "a".repeat(64)), example("Techno", 138, "other", "b".repeat(64))];
  const match = findGenreLearningMatch(null, "c".repeat(64), examples, vector(1), { bpm: 123, artist: "Adam Ten", neighbourVoteOnly: true });
  assert.equal(match.primary, "Afro House");
  assert.ok(match.agreement > 0.7);
});

test("engine-prefixed file fingerprints are stored and matched as the bare digest", async () => {
  const { learningFingerprint, buildGenreLearningExample, findGenreLearningMatch } = await import("../src/genre-learning.js");
  const digest = "a".repeat(64);
  assert.equal(learningFingerprint("engine-file-sha256-v1:" + digest), digest);
  assert.equal(learningFingerprint(digest), digest);
  const track = { audioFingerprint: "engine-file-sha256-v1:" + digest, genre: "Deep House", genreResult: { profile: { "Deep House": 0.9 } } };
  const example = buildGenreLearningExample(track, "corrected");
  assert.equal(example.fingerprint, digest);
  assert.equal(findGenreLearningMatch(null, "engine-file-sha256-v1:" + digest, [example]).type, "exact");
});

test("a confirmed track is recognised by its sound when the file hash changed (tags written into the copy)", () => {
  const confirmed = embeddedExample("a", "Afro House", "Organic House");
  const sameSound = findGenreLearningMatch(profile, fingerprint("b"), [confirmed], audioEmbedding);
  assert.equal(sameSound.type, "accepted-exact");
  assert.equal(sameSound.primary, "Afro House");
  assert.equal(sameSound.byAudio, true);
  const corrected = { ...embeddedExample("a", "Techno", ""), kind: "corrected" };
  assert.equal(findGenreLearningMatch(profile, fingerprint("b"), [corrected], audioEmbedding).type, "exact");
  const otherSound = Array.from({ length: 512 }, (_, index) => index === 1 ? 1 : 0);
  assert.notEqual(findGenreLearningMatch(profile, fingerprint("b"), [confirmed], otherSound)?.type, "accepted-exact");
});

test("neighbours spelled differently vote for one genre", () => {
  const vector = (cosine) => {
    const values = new Array(512).fill(0);
    values[0] = cosine;
    values[1] = Math.sqrt(1 - cosine * cosine);
    return values;
  };
  const query = vector(1);
  const example = (primary, cosine, index) => ({ fingerprint: String(index).repeat(64).slice(0, 64), primary, secondary: "", kind: "corrected",
    embedding_version: GENRE_EMBEDDING_VERSION, embedding: vector(cosine), profile: { House: 1 } });
  const examples = [example("Afro house", 0.95, 1), example("Afro House", 0.95, 2), example("Tech House", 0.97, 3)];
  const match = findGenreLearningMatch(null, "f".repeat(64), examples, query);
  assert.equal(match.primary, "Afro House");  // two Afro House votes together outweigh the one closer Tech House
  assert.equal(match.count, 2);
});
