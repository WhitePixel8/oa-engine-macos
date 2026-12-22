// Builds the colour themes (src/themes/<name>.css) from src/styles.css.
// The program is drawn with a handful of dark blue-violet colours written all over styles.css. For each theme every colour of the stylesheet
// is mapped to the theme's palette (the structural dark-blue family by lightness onto the theme's own ramp, the violet accent onto the theme's
// accent, the cyan accent onto its second accent), and only the declarations that contain a colour are written out under
// `html[data-theme="<name>"]`. So a theme is a real palette, not a filter, and every screen follows it.
//   node tools/themes/build.mjs            (run after changing colours in styles.css)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// ---- palettes ------------------------------------------------------------------------------------------------------------------------
// ramp: [source lightness of the original dark-blue family, target colour]; tape = the violet accent, signal = the cyan accent
const SOURCE_TAPE = { h: 255, l: 0.77 };
const SOURCE_SIGNAL = { h: 190, l: 0.67 };
const THEMES = {
  vinyl: {
    ramp: [[0, "#000000"], [0.04, "#0f1012"], [0.07, "#141517"], [0.13, "#1e2023"], [0.17, "#282a2e"], [0.22, "#34373b"], [0.38, "#4a4d52"], [0.62, "#8d8f93"], [0.84, "#d6d5d0"], [0.97, "#f0efea"], [1, "#ffffff"]],
    tape: { h: 5, s: 1, l: 0.62 }, signal: { h: 40, s: 0.86, l: 0.62 }
  },
  concrete: {
    ramp: [[0, "#000000"], [0.04, "#1e2022"], [0.07, "#242628"], [0.13, "#323538"], [0.17, "#3e4246"], [0.22, "#4d5155"], [0.38, "#6d7176"], [0.62, "#a0a4a8"], [0.84, "#e2e2de"], [0.97, "#f4f4f1"], [1, "#ffffff"]],
    tape: { h: 25, s: 1, l: 0.5 }, signal: { h: 47, s: 1, l: 0.62 }
  },
  pine: {
    ramp: [[0, "#000000"], [0.04, "#0a0e0c"], [0.07, "#0e1310"], [0.13, "#18201b"], [0.17, "#202b24"], [0.22, "#2b3a31"], [0.38, "#475a4d"], [0.62, "#8a9a8e"], [0.84, "#cdd6c4"], [0.97, "#e8ece0"], [1, "#ffffff"]],
    tape: { h: 94, s: 0.37, l: 0.65 }, signal: { h: 37, s: 0.62, l: 0.65 }
  }
};

// ---- colour maths --------------------------------------------------------------------------------------------------------------------
const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
function hexToRgb(hex) {
  const text = hex.replace("#", "");
  const full = text.length <= 4 ? [...text].map((c) => c + c).join("") : text;
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16), full.length >= 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1];
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return { h, s, l };
}
function hslToRgb({ h, s, l }) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
function rampColor(ramp, lightness) {
  for (let i = 1; i < ramp.length; i += 1) {
    if (lightness <= ramp[i][0]) {
      const [l0, c0] = ramp[i - 1];
      const [l1, c1] = ramp[i];
      const t = (lightness - l0) / (l1 - l0 || 1);
      const a = hexToRgb(c0);
      const b = hexToRgb(c1);
      return [0, 1, 2].map((k) => Math.round(a[k] + (b[k] - a[k]) * t));
    }
  }
  return hexToRgb(ramp[ramp.length - 1][1]).slice(0, 3);
}

function mapColor([r, g, b, alpha], theme) {
  const hsl = rgbToHsl(r, g, b);
  const chroma = hsl.s * (1 - Math.abs(2 * hsl.l - 1));
  const hue = hsl.h;
  let out;
  if (chroma < 0.08 || hsl.l > 0.93 || hsl.l < 0.02 || (hue >= 200 && hue <= 275 && hsl.s < 0.5)) {
    out = rampColor(theme.ramp, hsl.l); // structural grays and the navy family
  } else if (hue >= 235 && hue <= 285 && hsl.s >= 0.5) {
    out = hslToRgb({ h: theme.tape.h, s: clamp(theme.tape.s * hsl.s), l: clamp(hsl.l + (theme.tape.l - SOURCE_TAPE.l), 0.06, 0.96) }); // the violet accent
  } else if (hue >= 170 && hue <= 215 && hsl.s >= 0.4) {
    out = hslToRgb({ h: theme.signal.h, s: clamp(theme.signal.s * hsl.s), l: clamp(hsl.l + (theme.signal.l - SOURCE_SIGNAL.l), 0.06, 0.96) }); // the cyan accent
  } else {
    return null; // pinks, greens, oranges: status and genre colours stay as they are
  }
  return [...out, alpha];
}

const HEX = /#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3,4}\b/g;

function formatColor(mapped) {
  const alpha = Math.round(mapped[3] * 1000) / 1000;
  return alpha < 1 ? `rgb(${mapped[0]} ${mapped[1]} ${mapped[2]} / ${Math.round(alpha * 1000) / 10}%)` : "#" + mapped.slice(0, 3).map((n) => n.toString(16).padStart(2, "0")).join("");
}

/** Replaces the colours of one declaration value; rgb() calls are read up to their matching bracket, and ones that hold var() or calc() are left alone. */
function rewriteValue(value, theme) {
  let changed = false;
  let result = "";
  let i = 0;
  while (i < value.length) {
    const rest = value.slice(i);
    const rgb = /^rgba?\(/.exec(rest);
    if (rgb) {
      let depth = 0;
      let j = i + rgb[0].length - 1;
      for (; j < value.length; j += 1) {
        if (value[j] === "(") depth += 1;
        else if (value[j] === ")" && --depth === 0) break;
      }
      const token = value.slice(i, j + 1);
      i = j + 1;
      if (/var\(|calc\(/.test(token)) { result += token; continue; }
      const numbers = (token.match(/[\d.]+%?/g) ?? []).map((part) => (part.endsWith("%") ? parseFloat(part) / 100 : parseFloat(part)));
      const mapped = numbers.length >= 3 ? mapColor([numbers[0], numbers[1], numbers[2], numbers.length > 3 ? numbers[3] : 1], theme) : null;
      if (mapped) { changed = true; result += formatColor(mapped); } else result += token;
      continue;
    }
    const hex = /^#[0-9a-fA-F]{3,8}\b/.exec(rest);
    if (hex && [3, 4, 6, 8].includes(hex[0].length - 1)) {
      i += hex[0].length;
      const mapped = mapColor(hexToRgb(hex[0]), theme);
      if (mapped) { changed = true; result += formatColor(mapped); } else result += hex[0];
      continue;
    }
    result += value[i];
    i += 1;
  }
  return changed ? result : null;
}

// ---- a small CSS walker --------------------------------------------------------------------------------------------------------------
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Splits a block body at top-level `;` (not inside parentheses or strings). */
function splitDeclarations(body) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quote) { if (c === quote && body[i - 1] !== "\\") quote = ""; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth += 1;
    else if (c === ")") depth -= 1;
    else if (c === ";" && depth === 0) { parts.push(body.slice(start, i)); start = i + 1; }
  }
  parts.push(body.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function walk(css, visit, context = []) {
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    const semicolon = css.indexOf(";", i);
    if (open === -1) break;
    if (semicolon !== -1 && semicolon < open && css.slice(i, semicolon).trim().startsWith("@")) { i = semicolon + 1; continue; }
    const prelude = css.slice(i, open).trim();
    let depth = 1;
    let j = open + 1;
    while (j < css.length && depth) {
      if (css[j] === "{") depth += 1;
      else if (css[j] === "}") depth -= 1;
      j += 1;
    }
    const body = css.slice(open + 1, j - 1);
    if (prelude.startsWith("@")) {
      if (/^@(media|supports|layer)/.test(prelude)) walk(body, visit, [...context, prelude]);
    } else {
      visit(prelude, body, context);
    }
    i = j;
  }
}

function scopeSelector(selector, name) {
  const scope = `html[data-theme="${name}"]`;
  const parts = selector.split(/,(?![^(]*\))/).map((part) => part.trim()).filter(Boolean);
  const scoped = [];
  for (const part of parts) {
    if (part.includes("[data-theme")) continue; // rules of the older filter themes
    if (/^html\.[\w-]/.test(part)) scoped.push(scope + part.slice(4)); // html.glass-btn .x -> html[data-theme="t"].glass-btn .x
    else if (part === ":root" || part === "html") scoped.push(scope);
    else if (part.startsWith(":root ") || part.startsWith("html ")) scoped.push(scope + part.slice(part.indexOf(" ")));
    else scoped.push(scope + " " + part);
  }
  return scoped.join(",\n");
}

function build(name, theme, css) {
  const blocks = new Map(); // media context -> rules
  walk(css, (selector, body, context) => {
    const kept = [];
    for (const declaration of splitDeclarations(body)) {
      const colon = declaration.indexOf(":");
      if (colon < 0) continue;
      const property = declaration.slice(0, colon).trim();
      const value = declaration.slice(colon + 1).trim();
      if (property === "color-scheme") continue;
      const rewritten = rewriteValue(value, theme);
      if (rewritten !== null) kept.push(`  ${property}: ${rewritten};`);
    }
    if (!kept.length) return;
    const scoped = scopeSelector(selector, name);
    if (!scoped) return;
    const key = context.join("\u0000");
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push(`${scoped} {\n${kept.join("\n")}\n}`);
  });
  let out = `/* Generated by tools/themes/build.mjs from styles.css: the "${name}" colour theme. Do not edit by hand. */\n`;
  for (const [key, rules] of blocks) {
    const wrappers = key ? key.split("\u0000") : [];
    out += wrappers.map((wrapper) => wrapper + " {\n").join("") + rules.join("\n") + "\n" + wrappers.map(() => "}\n").join("");
  }
  return out;
}

// The few decorative spots that use warm colours outside the violet / cyan families (the pink-orange pill, the shelf banners) follow the accent too
function extras(name, theme) {
  const hex = (rgba) => "#" + rgba.slice(0, 3).map((n) => n.toString(16).padStart(2, "0")).join("");
  const tape = mapColor(hexToRgb("#a58bff"), theme);
  const signal = mapColor(hexToRgb("#67d8f4"), theme);
  const soft = rampColor(theme.ramp, 0.62);
  const scope = `html[data-theme="${name}"]`;
  return `${scope} .genre-heading { --banner: ${hex(tape)}; }
${scope} .set-heading { --banner: ${hex([...soft, 1])}; }
${scope} .shelf-heading:not(.genre-heading):not(.set-heading) { --banner: ${hex(signal)}; }
${scope} .edit-track-button { background: linear-gradient(135deg, ${hex(tape)} 0%, ${hex(signal)} 100%); box-shadow: 0 6px 18px rgb(${tape[0]} ${tape[1]} ${tape[2]} / 35%), inset 0 1px 0 rgb(255 255 255 / 45%); }
${scope} .edit-track-button:hover:not(:disabled) { box-shadow: 0 10px 24px rgb(${tape[0]} ${tape[1]} ${tape[2]} / 45%), inset 0 1px 0 rgb(255 255 255 / 55%); }
${scope} .edit-track-button:disabled { background: ${hex([...rampColor(theme.ramp, 0.17), 1])}; box-shadow: none; }
`;
}

const css = stripComments(readFileSync(join(root, "src", "styles.css"), "utf8"));
mkdirSync(join(root, "src", "themes"), { recursive: true });
for (const [name, theme] of Object.entries(THEMES)) {
  const text = build(name, theme, css) + extras(name, theme);
  writeFileSync(join(root, "src", "themes", name + ".css"), text);
  console.log(name, text.length, "bytes");
}
