// The key filter of the set builder as a circle of fifths: majors on the outer ring, their relative minors on the inner ring, the number
// of sharps or flats in the middle ring, C major on top. Every cell is a Camelot code (8B = C major, 8A = A minor), so the set builder
// still reads checked inputs with Camelot values.
const MAJORS = [["C", "8B"], ["G", "9B"], ["D", "10B"], ["A", "11B"], ["E", "12B"], ["B", "1B"], ["F♯", "2B"], ["D♭", "3B"], ["A♭", "4B"], ["E♭", "5B"], ["B♭", "6B"], ["F", "7B"]];
const MINORS = [["Am", "8A"], ["Em", "9A"], ["Bm", "10A"], ["F♯m", "11A"], ["C♯m", "12A"], ["G♯m", "1A"], ["E♭m", "2A"], ["B♭m", "3A"], ["Fm", "4A"], ["Cm", "5A"], ["Gm", "6A"], ["Dm", "7A"]];
const SIGNS = ["0", "1♯", "2♯", "3♯", "4♯", "5♯", "6♯ 6♭", "5♭", "4♭", "3♭", "2♭", "1♭"];
const RINGS = { major: [104, 146], minor: [66, 104], signs: [46, 66] };
// the other spelling of the keys at the bottom of the circle, shown when "Enharmonic" is on
const ENHARMONIC = { "1B": "C♭", "2B": "G♭", "3B": "C♯", "12A": "D♭m", "1A": "A♭m", "2A": "D♯m", "3A": "A♯m" };
// the keys written with sharps (G ... F♯ and their minors) and with flats (F ... G♭ and theirs); F♯ / G♭ and D♯m / E♭m are both
const SHARPS = ["9B", "10B", "11B", "12B", "1B", "2B", "9A", "10A", "11A", "12A", "1A", "2A"];
const FLATS = ["7B", "6B", "5B", "4B", "3B", "2B", "7A", "6A", "5A", "4A", "3A", "2A"];
const CENTER = { sharps: [0, 120], enharmonic: [120, 240], flats: [240, 360] };  // degrees, clockwise from the top
let enharmonic = false;

const point = (radius, degrees) => {
  const angle = (degrees - 90) * Math.PI / 180;
  return [radius * Math.cos(angle), radius * Math.sin(angle)].map((value) => value.toFixed(2)).join(" ");
};
const cell = ([inner, outer], index) => {
  const from = index * 30 - 15;
  const to = from + 30;
  return "M" + point(outer, from) + " A" + outer + " " + outer + " 0 0 1 " + point(outer, to)
    + " L" + point(inner, to) + " A" + inner + " " + inner + " 0 0 0 " + point(inner, from) + "Z";
};
const label = ([inner, outer], index) => point((inner + outer) / 2, index * 30).split(" ");
const sector = ([from, to], inner, outer) => "M" + point(outer, from) + " A" + outer + " " + outer + " 0 0 1 " + point(outer, to)
  + " L" + point(inner, to) + " A" + inner + " " + inner + " 0 0 0 " + point(inner, from) + "Z";

function centerButton(name, text, inner = 15, outer = 43) {
  const [from, to] = CENTER[name];
  const [x, y] = point((inner + outer) / 2 + 2, (from + to) / 2).split(" ");
  return '<g class="key-group key-group-' + name + '" data-group="' + name + '" role="button" tabindex="0" aria-pressed="false">'
    + '<path d="' + sector([from + 2, to - 2], inner, outer) + '"/><text x="' + x + '" y="' + (Number(y) + 3) + '">' + text + "</text></g>";
}

function ring(name, keys) {
  return keys.map(([note, code], index) => {
    const [x, y] = label(RINGS[name], index);
    return '<g class="key-cell key-' + name + '" data-key="' + code + '" role="checkbox" aria-checked="false" tabindex="0" aria-label="' + note + " · " + code + '">'
      + '<path d="' + cell(RINGS[name], index) + '"/>'
      + '<text x="' + x + '" y="' + (Number(y) - 3) + '" class="key-note" data-note="' + note + '">' + note + "</text>"
      + '<text x="' + x + '" y="' + (Number(y) + 10) + '" class="key-code">' + code + "</text></g>";
  }).join("");
}

export function renderKeyWheel(host) {
  const inputs = [...MAJORS, ...MINORS].map(([, code]) => '<input type="checkbox" value="' + code + '" hidden>').join("");
  const signs = SIGNS.map((sign, index) => {
    const [x, y] = label(RINGS.signs, index);
    return '<path class="key-sign-cell" d="' + cell(RINGS.signs, index) + '"/><text class="key-sign' + (sign.includes("♭") && !sign.includes("♯") ? " is-flat" : "") + '" x="' + x + '" y="' + (Number(y) + 3) + '">' + sign + "</text>";
  }).join("");
  host.innerHTML = inputs + '<svg class="key-wheel" viewBox="-150 -150 300 300" role="group" aria-label="Тональности по кругу квинт">'
    + ring("major", MAJORS) + ring("minor", MINORS) + signs
    + '<circle class="key-center-ring" r="45"/>'
    + centerButton("sharps", "Диезы") + centerButton("flats", "Бемоли") + centerButton("enharmonic", "Энгармонизм")
    + '<g class="key-center" role="button" tabindex="0" aria-label="Сбросить выбор тональностей"><title>Сбросить выбор тональностей</title><circle r="13"/>'
    + '<text class="key-center-count" y="4"></text></g></svg>';
  const input = (code) => host.querySelector('input[value="' + code + '"]');
  const sync = () => {
    const checked = host.querySelectorAll("input:checked").length;
    host.querySelectorAll(".key-cell").forEach((group) => {
      const on = input(group.dataset.key).checked;
      group.classList.toggle("is-on", on);
      group.setAttribute("aria-checked", String(on));
      const note = group.querySelector(".key-note");
      const other = enharmonic && ENHARMONIC[group.dataset.key];
      note.textContent = other ? note.dataset.note + "/" + other : note.dataset.note;
      note.classList.toggle("is-double", Boolean(other));
    });
    for (const [name, codes] of [["sharps", SHARPS], ["flats", FLATS]]) {
      host.querySelector(".key-group-" + name).setAttribute("aria-pressed", String(codes.every((code) => input(code).checked)));
    }
    host.querySelector(".key-group-enharmonic").setAttribute("aria-pressed", String(enharmonic));
    host.querySelector(".key-center-count").textContent = checked ? String(checked) : "×";
    host.querySelector(".key-center").classList.toggle("has-keys", checked > 0);
  };
  const toggle = (group) => { input(group.dataset.key).checked = !input(group.dataset.key).checked; sync(); };
  const clear = () => { host.querySelectorAll("input").forEach((item) => { item.checked = false; }); sync(); };
  // Sharps / Flats pick every key of that side (pressed again: they are taken off); Enharmonic shows both spellings
  const press = (name) => {
    if (name === "enharmonic") enharmonic = !enharmonic;
    else {
      const codes = name === "sharps" ? SHARPS : FLATS;
      const all = codes.every((code) => input(code).checked);
      codes.forEach((code) => { input(code).checked = !all; });
    }
    sync();
  };
  const act = (target) => {
    const group = target.closest?.(".key-cell");
    const side = target.closest?.(".key-group");
    if (group) toggle(group);
    else if (side) press(side.dataset.group);
    else if (target.closest?.(".key-center")) clear();
    else return false;
    return true;
  };
  host.onclick = (event) => { act(event.target); };
  host.onkeydown = (event) => {
    if ((event.key === "Enter" || event.key === " ") && act(event.target)) event.preventDefault();
  };
  sync();
}
