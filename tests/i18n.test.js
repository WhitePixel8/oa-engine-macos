import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";

const codes = readdirSync(new URL("../src/i18n/", import.meta.url)).filter((name) => name.endsWith(".js")).map((name) => name.slice(0, -3));
const bundles = Object.fromEntries(await Promise.all(codes.map(async (code) => [code, (await import("../src/i18n/" + code + ".js")).default])));
const placeholders = (text) => (text.match(/\{\d+\}/g) ?? []).sort().join();

test("all ten interface languages are present, Russian being the source text", () => {
  assert.deepEqual(codes.sort(), ["de", "en", "es", "fr", "it", "ja", "ko", "pt", "zh"]);
});

test("every language translates exactly the same texts and keeps their {0} placeholders", () => {
  const keys = Object.keys(bundles.en);
  for (const [code, bundle] of Object.entries(bundles)) {
    assert.deepEqual(Object.keys(bundle), keys, code + " has different keys than en");
    for (const key of keys) {
      assert.equal(placeholders(bundle[key]), placeholders(key), code + ": placeholders differ for «" + key + "»");
      assert.ok(bundle[key].trim().length > 0, code + ": empty translation for «" + key + "»");
    }
  }
});

test("translations are really translated: no Russian letters left outside Russian itself", () => {
  for (const [code, bundle] of Object.entries(bundles)) {
    for (const [key, value] of Object.entries(bundle)) {
      assert.ok(!/[А-Яа-яЁё]/.test(value), code + ": «" + key + "» still contains Russian: " + value);
    }
  }
});
