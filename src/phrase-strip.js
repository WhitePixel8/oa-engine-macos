export const kinds = {
  intro: ["Intro", "#ed7382"], beatin: ["Beat", "#74b5fa"], bassin: ["Bass", "#40d4ca"],
  break: ["Break", "#e7b36a"], build: ["Build", "#ff9260"], drop: ["Drop", "#66dda3"],
  lead: ["Vox/Lead", "#c192fa"], outro: ["Outro", "#869dfd"], lift: ["Up", "#58c2f2"],
  down: ["Down", "#cb99bb"], phrase: ["Phrase", "#9faec9"]
};

// The zoomed viewport can extend beyond the audio at either end of the track.
export function phraseBounds(phrase, shown) {
  const left = Math.max(0, (phrase.start - shown.start) / shown.span);
  const right = Math.min(1, (phrase.end - shown.start) / shown.span);
  return right > left ? { left, width: right - left } : null;
}

export function phrasePosition(phrase, time, grid) {
  const bar = 60 * grid.beatsPerBar / grid.bpm;
  const current = 1 + Math.floor(Math.max(0, time - phrase.start) / bar);
  return Math.min(current, phrase.bars);
}

// Follow explicit seeks to a different block, but restart the current one
// when normal playback reaches its end. No changes to stored cues or audio.
export function bindPhraseLoop(button, player, getPhrases) {
  let section = null;
  const select = () => {
    const phrases = getPhrases();
    section = phrases?.find(p => p.end > player.currentTime) ?? null;
    button.setAttribute("aria-pressed", String(Boolean(section)));
  };
  const clear = () => {
    section = null;
    button.setAttribute("aria-pressed", "false");
  };
  button.addEventListener("click", () => section ? clear() : select());
  player.addEventListener("seeking", () => { if (section && !player.ended) select(); });
  player.addEventListener("emptied", clear);
  const check = () => {
    if (!section || player.seeking) return;
    if (!getPhrases()?.includes(section)) return clear();
    if (player.currentTime >= section.end || player.ended) {
      const restart = player.ended;
      player.currentTime = section.start;
      if (restart) void player.play().catch(clear);
    }
  };
  player.addEventListener("timeupdate", check);
  player.addEventListener("ended", check);
  return { check, clear };
}

export function barCount(bars, ru) {
  if (!ru) return bars + (bars === 1 ? " bar" : " bars");
  const last = bars % 10;
  const unit = bars % 100 >= 11 && bars % 100 <= 14 ? "тактов"
    : last === 1 ? "такт" : last >= 2 && last <= 4 ? "такта" : "тактов";
  return bars + " " + unit;
}

export function createPhraseStrip(host, play, clock, position) {
  let previous, trackId, blocks = [], start, span;
  return (track, shown, time) => {
    const phrases = track?.autoCues?.phrases;
    if (!phrases?.length || !(shown.span > 0)) {
      if (position) position.hidden = true;
      if (!host.hidden) {
        host.replaceChildren();
        host.hidden = true;
        previous = null;
        blocks = [];
      }
      return;
    }
    if (previous !== phrases || trackId !== track.id) {
      previous = phrases;
      trackId = track.id;
      start = null;
      host.hidden = false;
      blocks = phrases.map((phrase) => {
        const [name, color] = kinds[phrase.kind] ?? kinds.phrase;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "phrase-block";
        button.style.setProperty("--phrase", color);
        const caption = document.createElement("span");
        const count = document.createElement("b");
        caption.textContent = name;
        count.textContent = barCount(phrase.bars, document.documentElement.lang.startsWith("ru"));
        button.append(caption, count);
        button.title = name + " · " + count.textContent + " · " + clock(phrase.start) + " – " + clock(phrase.end);
        button.setAttribute("aria-label", button.title);
        button.addEventListener("click", () => play(track.id, phrase.start));
        return button;
      });
      host.replaceChildren(...blocks);
    }
    const moved = start !== shown.start || span !== shown.span;
    start = shown.start;
    span = shown.span;
    const active = time < phrases[0].start ? 0 : phrases.findIndex((p) => time >= p.start && time < p.end);
    if (position) {
      if (position.hidden !== (active < 0)) position.hidden = active < 0;
      if (active >= 0) {
        const p = phrases[active];
        const [label, color] = kinds[p.kind] ?? kinds.phrase;
        const current = phrasePosition(p, time, track.autoCues);
        const text = label + " · " + (document.documentElement.lang.startsWith("ru")
          ? "такт " + current + " из " + p.bars : "bar " + current + " of " + p.bars);
        if (position.textContent !== text) {
          position.style.color = color;
          position.textContent = text;
        }
      }
    }
    blocks.forEach((button, i) => {
      const phrase = phrases[i];
      if (moved) {
        const box = phraseBounds(phrase, shown);
        button.hidden = !box;
        if (box) {
          button.style.left = box.left * 100 + "%";
          button.style.width = box.width * 100 + "%";
        }
      }
      button.classList.toggle("is-current", active === i);
    });
  };
}

// Auto Cue points: a line in the cue's colour and its pad letter (A-H), as on a DJ player
export function drawCueMarkers(context, width, height, cues, duration, shown = { start: 0, span: duration }) {
  if (!cues?.length || !Number.isFinite(duration) || duration <= 0) return;
  context.font = "700 9px system-ui, sans-serif";
  context.textBaseline = "top";
  for (const cue of cues) {
    if (cue.time < shown.start || cue.time > shown.start + shown.span) continue;
    const x = Math.round((cue.time - shown.start) / shown.span * width) + .5;
    const [red, green, blue] = cue.color || [40, 226, 20];
    context.strokeStyle = `rgb(${red} ${green} ${blue})`;
    context.lineWidth = 1.5;
    context.beginPath();
    context.moveTo(x, 0);
    context.lineTo(x, height);
    context.stroke();
    context.fillStyle = `rgb(${red} ${green} ${blue})`;
    context.fillRect(x, 0, 11, 11);
    context.fillStyle = "#0b0d1a";
    context.fillText(String.fromCharCode(65 + cue.num), x + 2.5, 1.5);
  }
}

export function drawBeatGrid(context, width, height, track, duration, shown = { start: 0, span: duration }) {
  const grid = track?.autoCues;  // Auto Cue's grid (tempo with decimals, real first downbeat) when the track has one
  const bpm = Number(grid?.bpm ?? track?.bpm);
  if (!Number.isFinite(bpm) || bpm < 40 || bpm > 240 || !Number.isFinite(duration) || duration <= 0 || !(shown.span > 0)) return;
  const secondsPerBeat = 60 / bpm;
  const beatsPerBar = grid?.beatsPerBar === 3 ? 3 : 4;  // a waltz or a 3/4 ballad has 3 beats to the bar
  const barSeconds = secondsPerBeat * beatsPerBar;
  const barSpacing = width * barSeconds / shown.span;
  const drawEvery = Math.max(1, Math.ceil(4 / barSpacing));
  const offset = Number.isFinite(grid?.firstBeat) ? grid.firstBeat : Number.isFinite(track.beatOffset) ? track.beatOffset : 0;
  const toX = (time) => Math.round((time - shown.start) / shown.span * width) + .5;
  const firstBar = Math.max(0, Math.floor((shown.start - offset) / barSeconds));
  const lastBar = Math.ceil((shown.start + shown.span - offset) / barSeconds);
  for (let bar = firstBar; bar <= lastBar; bar += 1) {
    const time = offset + bar * barSeconds;
    if (time < 0 || time > duration) continue;
    if (barSpacing > 48) {  // zoomed in: every beat gets a faint tick, as in a DAW
      context.strokeStyle = "rgba(139, 151, 199, .16)";
      context.lineWidth = 1;
      for (let beat = 1; beat < beatsPerBar; beat += 1) {
        const x = toX(time + beat * secondsPerBeat);
        context.beginPath();
        context.moveTo(x, height * .72);
        context.lineTo(x, height);
        context.stroke();
      }
    }
    if (bar % drawEvery !== 0) continue;
    const x = toX(time);
    const marker = bar % 4 === 0;
    context.strokeStyle = marker ? "rgba(197, 190, 255, .34)" : "rgba(139, 151, 199, .2)";
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(x, marker ? 0 : Math.max(2, height * .18));
    context.lineTo(x, height);
    context.stroke();
    if (marker) {
      context.fillStyle = "rgba(197, 183, 255, .82)";
      context.beginPath();
      context.moveTo(x - 2, 0);
      context.lineTo(x + 2, 0);
      context.lineTo(x, 4);
      context.closePath();
      context.fill();
    }
  }
}
