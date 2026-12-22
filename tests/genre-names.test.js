import assert from "node:assert/strict";
import test from "node:test";
import { canonicalGenreName, getGenreFamily } from "../src/genre-taxonomy.js";
import { getGenreFolderSegments, resolveGenreExportPath } from "../src/library-folders.js";

test("spelling variants of a genre resolve to the app's own name, case variants too", () => {
  assert.equal(canonicalGenreName("3 Step"), "3-Step");
  assert.equal(canonicalGenreName("Electronic"), "Electronica");
  assert.equal(canonicalGenreName("3 Step Afro House"), "3-Step");
  assert.equal(canonicalGenreName("Afro house"), "Afro House");
  assert.equal(canonicalGenreName("tech house"), "Tech House");
  assert.equal(canonicalGenreName("Drum and bass"), "Drum and Bass");
  assert.equal(canonicalGenreName("Something unknown"), "Something unknown");
  assert.equal(canonicalGenreName(""), "");
});

test("variants belong to the same genre family as the genre itself", () => {
  assert.equal(getGenreFamily("3 Step"), getGenreFamily("3-Step"));
  assert.equal(getGenreFamily("Electronic"), "Electronic");
  assert.equal(getGenreFamily("Afro-House"), "House");
});

test("export folders use the app's spelling and still reuse an equivalent existing folder", () => {
  assert.deepEqual(getGenreFolderSegments("3 Step"), ["3-Step"]);
  assert.deepEqual(getGenreFolderSegments("Electronic", "Afro House"), ["Electronica - Afro House"]);
  assert.equal(resolveGenreExportPath([{ name: "3 Step", path: "3 Step" }], "3-Step"), "3 Step");
  assert.equal(resolveGenreExportPath([], "3 Step"), "3-Step");
});
