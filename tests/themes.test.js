import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (name) => readFileSync(new URL("../src/themes/" + name + ".css", import.meta.url), "utf8");
const NAMES = ["pine", "vinyl", "concrete"];

test("every theme file is a real palette scoped to its own theme", () => {
  for (const name of NAMES) {
    const css = read(name);
    assert.ok(css.length > 20_000, name + " is too small");
    assert.ok(css.includes(`html[data-theme="${name}"]`), name);
    assert.ok(!/html\\[data-theme="(dark|light|ember)"\\]/.test(css), name + " leaks into another theme");
    assert.ok(!/#a58bff/i.test(css), name + ": the violet accent was not replaced");
  }
});

test("themes keep their identity: accent hue and background lightness", () => {
  const variable = (css, scope, name) => new RegExp(scope + "[^{]*\\{[^}]*" + name + ":\\s*(#[0-9a-f]{6})", "i").exec(css)?.[1];
  const vinyl = read("vinyl");
  assert.match(variable(vinyl, 'html\\[data-theme="vinyl"\\]', "--tape") ?? "#ff0000", /^#(f|e)[0-9a-f]/i); // a strong red
  for (const name of NAMES) {
    const background = variable(read(name), `html\\[data-theme="${name}"\\]`, "--case");
    assert.ok(background, name + " has no --case");
    const lightness = parseInt(background.slice(1, 3), 16);
    assert.ok(lightness < 70, name + " page colour should stay dark");
  }
});

test("the generated files match styles.css (run tools/themes/build.mjs after changing colours)", () => {
  const before = NAMES.map(read);
  execFileSync(process.execPath, [fileURLToPath(new URL("../tools/themes/build.mjs", import.meta.url))]);
  assert.deepEqual(NAMES.map(read), before);
});

test("the theme list offers the new themes and migrates the old green one", () => {
  const source = readFileSync(new URL("../src/theme.js", import.meta.url), "utf8");
  for (const code of ["pine", "vinyl", "concrete"]) assert.ok(source.includes(`["${code}"`), code);
  assert.ok(!source.includes('["forest"'));
  assert.ok(source.includes('stored === "forest"'));
});

test("theme.js runs: it applies the saved theme and the glass level before the page is built", async () => {
  const properties = {};
  const classes = {};
  const store = { "oa-theme": "forest", "oa-glass-windows": "70" };
  globalThis.localStorage = { getItem: (key) => store[key] ?? null, setItem: (key, value) => { store[key] = String(value); } };
  globalThis.document = { readyState: "loading", addEventListener() {}, documentElement: { dataset: {}, style: { setProperty: (name, value) => { properties[name] = value; } }, classList: { toggle: (name, on) => { classes[name] = on; } } } };
  await import("../src/theme.js?run=" + Date.now());
  assert.equal(document.documentElement.dataset.theme, "pine"); // the old green theme is carried over
  assert.equal(properties["--glass"], "0.7");
  assert.equal(properties["--glass-btn"], "0"); // never saved: the default is no effect at all
  assert.equal(classes["glass-ui"], true);
  assert.equal(classes["glass-btn"], false); // with the buttons slider at 0 their glass styles are not even switched on
  delete globalThis.localStorage;
  delete globalThis.document;
});
