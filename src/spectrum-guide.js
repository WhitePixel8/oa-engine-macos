// Teaching text of the spectrogram window: what a frequency is for, how loud a level is, and which cutoff belongs to which format.
// Numbers: the ranges are the usual audio-engineering zones; the MP3 cutoffs were measured with LAME (the encoder inside ffmpeg) on real
// tracks and agree with what DJ and audiophile forums report (128 kbps ~16 kHz, 192 ~18.6 kHz, 320 ~20 kHz). Encoders differ a little
// (AAC 128 stops near 16-17.5 kHz, Vorbis and Opus are configurable), so every hint says "usually" and the page never claims proof.

export const BANDS = [
  { from: 0, to: 20, name: "Инфразвук (ниже 20 Гц)", text: "Ниже предела слуха. В музыке это только едва заметный гул и вибрация." },
  { from: 20, to: 60, name: "Саб-бас (20–60 Гц)", text: "Самый низ: его скорее чувствуешь телом, чем слышишь. Глубокий бас клуба и «гул» бочки." },
  { from: 60, to: 250, name: "Бас (60–250 Гц)", text: "Основа бочки и бас-гитары. Даёт треку мощь и «вес»." },
  { from: 250, to: 500, name: "Низкие средние (250–500 Гц)", text: "Тело и тепло звука, низ голоса и гитар. Если здесь лишнее, звук получается «мутным»." },
  { from: 500, to: 2000, name: "Средние (0,5–2 кГц)", text: "Главная часть музыки: голос, синтезаторы и мелодия." },
  { from: 2000, to: 4000, name: "Верхние средние (2–4 кГц)", text: "Атака и чёткость: щелчок хлопка и согласные в голосе. Именно здесь ухо самое чуткое." },
  { from: 4000, to: 6000, name: "Присутствие (4–6 кГц)", text: "Делает голос и инструменты «ближе» и разборчивее." },
  { from: 6000, to: 20000, name: "Верхние частоты, «воздух» (6–20 кГц)", text: "Тарелки, хэты, шипящие «с», блеск и воздух. Именно здесь MP3 сжимает звук сильнее всего." },
  { from: 20000, to: Infinity, name: "Ультразвук (выше 20 кГц)", text: "Человек этого не слышит. Но если звук здесь есть, значит файл почти не сжимали; MP3 эту область, как правило, срезает." }
];

// Where the lowpass of each format usually sits (Hz). `hz` is the point where the spectrum falls off a cliff.
export const QUALITY_MARKS = [
  { hz: 11300, label: "MP3 64 kbps", text: "Очень низкое качество: звук глухой, как из плохого радио." },
  { hz: 15400, label: "MP3 96 kbps", text: "Низкое качество (на таком уровне обычно и FM-радио). Верхний «воздух» срезан." },
  { hz: 16100, label: "MP3 128 kbps", text: "Самый частый «лёгкий» MP3: стриминг, старые рипы. Для клуба этого мало." },
  { hz: 17400, label: "MP3 160 kbps", text: "Среднее качество." },
  { hz: 18600, label: "MP3 192 kbps", text: "Хорошее качество, но заметно слабее 320." },
  { hz: 19300, label: "MP3 256 kbps", text: "Очень хорошее качество (у AAC 256 примерно так же)." },
  { hz: 20100, label: "MP3 320 kbps", text: "Максимум для MP3. Обрыв около 20 кГц для 320 — нормально." }
];

export function bandAt(hz) {
  return BANDS.find((band) => hz >= band.from && hz < band.to) ?? BANDS[BANDS.length - 1];
}

/** The mark closest to this frequency. */
export function nearestMark(hz) {
  return QUALITY_MARKS.reduce((best, mark) => (Math.abs(mark.hz - hz) < Math.abs(best.hz - hz) ? mark : best));
}

/** The highest mark that lies below this frequency (a sound reaching `hz` is better than that format), or null. */
export function markBelow(hz) {
  let found = null;
  for (const mark of QUALITY_MARKS) if (mark.hz <= hz - 250) found = mark;
  return found;
}

/** Words for a level in dBFS (0 = loudest possible). */
export function levelWord(decibel) {
  if (decibel > -35) return "очень громкий звук";
  if (decibel > -60) return "громкий звук";
  if (decibel > -80) return "тихий звук";
  if (decibel > -100) return "едва слышный звук или шум";
  return "тишина: здесь ничего нет";
}

/** At or above this level a frequency counts as "there is sound". The 16-bit noise floor of a converted file sits near -93 dB. */
export const PRESENT_DB = -85;

const kilohertz = (hertz) => (hertz / 1000).toFixed(1).replace(".", ",").replace(/,0$/, "");
export const formatKhz = kilohertz;

/**
 * The lines of the tooltip for one point of the picture. `context`:
 *   decibel      level at the point (dB)           present   whether the whole frequency row carries sound (not only this instant)
 *   nyquist      half the sample rate (Hz)         lossless  the file is in a lossless format
 *   cutoff       Hz of the cliff found by the scan (or null)           verdict   the scan verdict (or null)
 * Returns { zone: {name, text}, level, notes: [string] }.
 */
export function explainPoint(hertz, { decibel, present, nyquist, lossless = false, cutoff = null, verdict = null, estimate = null }) {
  const band = bandAt(hertz);
  const notes = [];
  if (nyquist && hertz > nyquist * 0.97) {
    notes.push("Это край спектра файла: выше него звук записать нельзя, он определяется частотой дискретизации (" + kilohertz(nyquist * 2) + " кГц).");
  } else if (hertz >= 10000) {
    const nearest = nearestMark(hertz);
    const close = Math.abs(nearest.hz - hertz) <= 500;
    if (cutoff && Math.abs(cutoff - hertz) <= 450) {
      notes.push("Здесь звук этого файла обрывается (около " + kilohertz(cutoff) + " кГц).");
      if (verdict === "lossless_fake" || verdict === "lossless_restored") {
        notes.push("Файл без потерь, но обрыв на такой частоте — признак того, что внутри лежит сжатый звук.");
        if (estimate) notes.push("Оценка источника по спектру: ≈" + estimate + " kbit/s.");
      } else if (estimate) notes.push("Такой обрыв обычно у MP3 около " + estimate + " kbit/s: всё выше кодек выбросил навсегда.");
    } else if (present && lossless) {
      notes.push("Файл без потерь, и звук здесь есть. Если бы он обрывался на " + kilohertz(hertz) + " кГц, это был бы «" + nearest.label + "».");
    } else if (present) {
      const below = markBelow(hertz);
      if (below) notes.push("Звук доходит до " + kilohertz(hertz) + " кГц, значит это не «" + below.label + "» и не хуже: у такого файла всё выше " + kilohertz(below.hz) + " кГц обрезано.");
    } else {
      notes.push("Здесь тихо. Если спектр обрывается примерно на " + kilohertz(nearest.hz) + " кГц, это обычно признак «" + nearest.label + "».");
      if (close) notes.push(nearest.text);
    }
  } else if (!present && hertz > 2000) {
    notes.push("На этой частоте почти нет звука: так бывает в тихих местах или у очень узкополосных записей (телефон, старая плёнка).");
  }
  return { zone: band, level: { decibel, word: levelWord(decibel) }, notes };
}
