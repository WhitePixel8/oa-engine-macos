import test from "node:test";
import assert from "node:assert/strict";
import { GENRE_TAXONOMY, GENRE_BY_NAME, canonicalGenreName, genreTagSuggestions, searchGenres } from "../src/genre-taxonomy.js";

test("tag suggestions include the catalogue even with an empty library and preserve custom tags", () => {
  const tags = genreTagSuggestions();
  assert.equal(tags.length, GENRE_TAXONOMY.length);
  for (const label of ["Disco", "Funk-Pop", "R&B", "Soul", "Minimal", "Deep Tech", "Deep House", "Minimal Tech House"]) {
    assert.ok(tags.includes(label), label);
  }
  const imported = genreTagSuggestions(["RnB", "Funk Pop", "My genre", ""]);
  assert.equal(imported.length, tags.length + 1);
  assert.ok(imported.includes("My genre"));
});

test("offline and store names resolve to selectable entries", () => {
  for (const term of ["Melodic House & Techno", "Afro Melodic", "Minimal / Deep Tech", "Nu Disco / Disco",
    "Latin", "Latin Tech", "Italo", "Conscious", "Breaks / Breakbeat / UK Bass", "Techno (Peak Time / Driving)",
    "Techno (Raw / Deep / Hypnotic)", "Trance (Raw / Deep / Hypnotic)", "Дип хаус", "Минимал"]) {
    const match = GENRE_BY_NAME.get(canonicalGenreName(term).toLowerCase());
    assert.ok(match, term);
    assert.equal(searchGenres(term)[0], match, term);
  }
});

test("exact genres and alternate spellings come before related styles", () => {
  for (const [term, expected] of [
    ["Disco", "Disco"], ["funk pop", "Funk-Pop"], ["funkpop", "Funk-Pop"],
    ["Pop-Funk", "Funk-Pop"], ["R&B", "R&B"], ["RnB", "R&B"], ["Soul", "Soul"],
    ["Диско", "Disco"], ["Фанк-поп", "Funk-Pop"], ["Соул", "Soul"],
  ]) {
    assert.equal(canonicalGenreName(term), expected);
    assert.equal(searchGenres(term)[0].name, expected);
  }
});

test("the picker can reach every style without recursive cycles", () => {
  for (const item of GENRE_TAXONOMY) {
    let node = item;
    const seen = new Set();
    while (node.parent) {
      assert.ok(!seen.has(node), item.name);
      seen.add(node);
      node = GENRE_BY_NAME.get(node.parent.toLowerCase());
      assert.ok(node, item.name);
    }
  }
});
