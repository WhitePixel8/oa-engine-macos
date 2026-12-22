// Smart cleaning of DJ track file names: "Artist - Title (Remixer Remix) [Label] - 9A - 125.wav".
// The Mixed In Key ending " - 9A - 125" is data and always stays as it is. Names written with underscores are taken apart into artists,
// title, mix (with its remixer) and label; a dictionary of names collected from the tidy names of the same library tells where the
// artists end. Pure functions: no DOM, no files.

const AUDIO_EXTENSION = "aiff?|wave?|mp3|flac|m4a|aac|ogg|opus|wma|alac";
const MIK_SUFFIX = /\s*[-–—]\s*((?:1[0-2]|[1-9])\s?[AB])\s*[-–—]\s*(\d{2,3}(?:[.,]\d{1,2})?)\s*$/i;
// mix descriptions, longest first; the first group is the remix kind that names a remixer before it
const MIX_PHRASES = [
  ["extended", "remix"], ["extended", "edit"], ["extended", "mix"], ["extended", "version"], ["extended", "rework"], ["extended", "bootleg"],
  ["original", "mix"], ["radio", "edit"], ["club", "mix"], ["dub", "mix"], ["vip", "mix"], ["afro", "house", "remix"], ["re", "edit"],
  ["remix"], ["edit"], ["original"], ["instrumental"], ["acapella"], ["bootleg"], ["rework"], ["mashup"], ["retake"], ["refix"], ["flip"], ["rmx"], ["version"], ["extended"], ["remake"]
];
const REMIXER_KINDS = new Set(["remix", "edit", "bootleg", "rework", "mashup", "retake", "refix", "flip", "rmx", "remake"]);
const NOT_REMIXER_KINDS = new Set(["original mix", "original", "extended mix", "extended", "radio edit", "club mix", "dub mix", "vip mix", "extended version", "version", "instrumental", "acapella"]);
const PLAIN_KINDS = new Set(["extended mix", "extended", "original mix", "original"]);
const JOINERS = new Set([",", "&", "x", "feat", "feat.", "ft", "ft.", "vs", "vs.", "and", "with"]);
const JUNK_WORD = /^(?:master(?:ed)?\d*|mstr[\w-]*|mst|premaster|pre-master|final|wav|wave|aiff?|mp3|flac|alac|promo|free|dl|exte|ext|www|lmtr|dsf|phr|copy|\d{5,}|(?:16|24|32))$/i;
// Technical codes are recognised by their shape, not from a list: letters and digits mixed in one word ("S02", "252V1", "V3", "24B",
// "master4", "MSmstr01-2026-03-24", "48kHz"). Only used where such words are leftovers: the end of a name and after the mix.
const isTechnicalCode = (token) => /\d/.test(token) && /\p{L}/u.test(token) && /^[\p{L}\d.-]+$/u.test(token) && !/^(?:1[0-2]|[1-9])[AB]$/i.test(token);
const isJunkWord = (token) => JUNK_WORD.test(token) || isTechnicalCode(token);
const ROMAN_PART = /^(?:I{1,3}|IV|VI{0,3}|IX|Pt\.?\d|Part)$/;
const SITE = /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9][a-z0-9-]*\.(?:com|net|org|ru|ua|info|biz|me|to|io|cc|fm|pro|club|xyz|online|site|top|live|music)\b(?:\/\S*)?/gi;

// Letters a DJ cannot type in a CDJ / controller search are written with the plain Latin letters: "VØGUE" -> "VOGUE",
// "Jesús Fernández" -> "Jesus Fernandez". Accents fall off by decomposition; letters that do not decompose come from this table.
const PLAIN_LETTERS = {
  Ø: "O", ø: "o", Æ: "AE", æ: "ae", Œ: "OE", œ: "oe", ß: "ss", ẞ: "SS", Ł: "L", ł: "l", Đ: "D", đ: "d", Ð: "D", ð: "d",
  Þ: "Th", þ: "th", ı: "i", Ħ: "H", ħ: "h", Ŧ: "T", ŧ: "t", Ŋ: "N", ŋ: "n", "¡": "", "¿": "", "™": "", "®": "", "©": ""
};
export function toPlainLatin(text) {
  return String(text ?? "")
    .replace(/[ØøÆæŒœßẞŁłĐđÐðÞþıĦħŦŧŊŋ¡¿™®©]/g, (letter) => PLAIN_LETTERS[letter])
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .normalize("NFC");
}

const tokenKey = (token) => toPlainLatin(token).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// " - 9A - 125" at the end: Mixed In Key's key and tempo
export function splitMikSuffix(stem) {
  const match = String(stem).match(MIK_SUFFIX);
  if (!match || !match.index) return { body: String(stem), suffix: "", bpm: null };
  return { body: stem.slice(0, match.index), suffix: " - " + match[1].replace(/\s/g, "").toUpperCase() + " - " + match[2], bpm: Number(match[2].replace(",", ".")) };
}

export function splitAudioExtension(name) {
  const match = String(name ?? "").match(new RegExp(`^(.*?)(\\.(?:${AUDIO_EXTENSION}))$`, "i"));
  return match ? { stem: match[1], extension: match[2] } : { stem: String(name ?? ""), extension: "" };
}

function isJunkBracket(content) {
  const text = String(content).trim();
  if (!text) return true;
  if (/^\d{1,2}$/.test(text)) return true; // (1), (2): copy markers
  if (/^(?:1[0-2]|[1-9])[AB]\s*,\s*\d{2,3}$/i.test(text)) return true; // [12B, 130]
  SITE.lastIndex = 0;
  if (SITE.test(text) || /djs?online|promodj|zippyshare/i.test(text)) return true;
  const rest = text.toLowerCase()
    .replace(/\b\d{2,4}\s?(?:kbps|kb\/s)\b/g, " ")
    .replace(/\b(?:16|24|32)\s?-?\s?bit\b/g, " ")
    .replace(/\b(?:44[.,]1|48|88[.,]2|96|192)?\s?k?hz\b/g, " ")
    .replace(/\b(?:mp3|flac|wav|wave|aiff?|m4a)\b/g, " ")
    .replace(/\b(?:master(?:ed)?|mstr\w*|mst\w*|pre-?master|final|free\s*(?:dl|download)|promo(?:tional)?|djm\s*v?\d+|dj\s+mstr|v\d+|\d+)\b/g, " ")
    .replace(/[\s._,+;|/-]+/g, "");
  return !rest;
}

// The names a library already spells out: artists left of " - " and remixers in "(Name Remix)".
export function buildNameDictionary(names, extraArtists = []) {
  const dictionary = new Map();
  const add = (name) => {
    const tokens = String(name).trim().split(/\s+/).map(tokenKey).filter(Boolean);
    if (tokens.length && tokens.length <= 5 && !(tokens.length === 1 && tokens[0].length < 3)) dictionary.set(tokens.join(" "), tokens.length);
  };
  const addList = (text) => String(text).split(/\s*(?:,|&|\bx\b|\bX\b|\bfeat\.?|\bft\.?|\bvs\.?|\band\b)\s*/i).forEach(add);
  for (const raw of names) {
    const { stem } = splitAudioExtension(raw);
    if (/_/.test(stem)) continue; // underscore names are what the dictionary is for, not where it comes from
    const body = splitMikSuffix(stem).body;
    const separator = body.match(/\s+[-–—]\s+/);
    if (separator) addList(body.slice(0, separator.index).replace(/^\s*\d{1,3}[.\s_-]+/, ""));
    for (const match of body.matchAll(/\(([^()]+?)\s+(?:extended\s+)?(?:remix|edit|bootleg|rework|refix|retake|flip|rmx)\)/gi)) addList(match[1]);
  }
  extraArtists.filter(Boolean).forEach(addList);
  return dictionary;
}

// The longest dictionary name that starts at tokens[start]: its length in tokens, or 0.
function knownNameAt(tokens, start, dictionary) {
  for (let length = Math.min(5, tokens.length - start); length > 0; length -= 1) {
    if (dictionary?.has(tokens.slice(start, start + length).map(tokenKey).join(" "))) return length;
  }
  return 0;
}

// The longest dictionary name that ends right before tokens[end].
function knownNameBefore(tokens, end, dictionary) {
  for (let length = Math.min(5, end); length > 0; length -= 1) {
    if (dictionary?.has(tokens.slice(end - length, end).map(tokenKey).join(" "))) return length;
  }
  return 0;
}

const isJoiner = (token) => JOINERS.has(String(token).toLowerCase());
const isAllCaps = (token) => /\p{Lu}/u.test(token) && token === token.toUpperCase();

function mixPhraseAt(tokens, index) {
  for (const phrase of MIX_PHRASES) {
    if (index + phrase.length > tokens.length) continue;
    if (phrase.every((word, offset) => tokenKey(tokens[index + offset]) === word.replace(/-/g, ""))) return phrase;
  }
  return null;
}

function phraseText(words, original) {
  // the mix words keep ALL CAPS when the name was written in capitals, otherwise they get capital initials
  return original.every(isAllCaps) ? original.join(" ") : words.map((word) => word[0].toUpperCase() + word.slice(1)).join(" ").replace(/^Re Edit$/, "Re-Edit");
}

const NAME_PARTICLES = new Set(["de", "la", "le", "van", "von", "der", "den", "da", "di", "del", "el", "y"]);
// a span of words that can be a name: every word starts with a capital or a digit (or is a particle like "de", "van")
const looksLikeName = (words) => words.length > 0 && words.every((word) => /^[\p{Lu}\p{N}&'.+-]/u.test(word) || NAME_PARTICLES.has(word.toLowerCase()));

// Artists at the start of an underscore name: known names joined by "," "&" "x" "feat"; an unknown last artist is as long as the
// artist before it (DJ names are mostly one or two words).
function splitArtists(tokens, dictionary) {
  let position = 0;
  const lengths = [];
  while (position < tokens.length) {
    let length = knownNameAt(tokens, position, dictionary);
    if (!length) {
      const nextJoiner = tokens.findIndex((token, index) => index > position && isJoiner(token));
      if (nextJoiner > position && nextJoiner - position <= 4 && looksLikeName(tokens.slice(position, nextJoiner))) length = nextJoiner - position;
      else if (lengths.length) length = Math.min(lengths.at(-1), 3, tokens.length - position - 1);
    }
    if (length <= 0) break;
    lengths.push(length);
    position += length;
    if (position < tokens.length - 1 && isJoiner(tokens[position])) {
      position += 1;
      continue;
    }
    break;
  }
  return lengths.length && position < tokens.length ? position : 0;
}

function fromUnderscores(stem, dictionary) {
  const text = stem
    .replace(/_+[-–—]_+|\s+[-–—]_+|_+[-–—]\s+/g, " - ")
    .replace(/_*,_*/g, " , ")
    .replace(/_+&_+/g, " & ")
    .replace(/[_\s]+/g, " ")
    .trim();
  const separator = text.indexOf(" - ");
  const head = separator > 0 ? text.slice(0, separator) : "";
  const tail = separator > 0 ? text.slice(separator + 3) : text;
  let tokens = tail.split(" ").filter(Boolean);

  // the mix: the last mix phrase; what follows it is the label (with junk words taken out)
  let mix = "";
  let label = "";
  for (let index = tokens.length - 1; index > 0; index -= 1) {
    let phrase = mixPhraseAt(tokens, index);
    if (!phrase) continue;
    // the longest description ending here: "Extended Remix", not just "Remix"
    for (let back = 2; back >= 1; back -= 1) {
      const longer = index - back > 0 ? mixPhraseAt(tokens, index - back) : null;
      if (longer && longer.length === phrase.length + back) {
        index -= back;
        phrase = longer;
        break;
      }
    }
    let after = tokens.slice(index + phrase.length);
    // "Rivo_Remix_V13_Extended_Mix": a remix named just before a plain "Extended Mix" is the real mix -> "(Rivo Extended Remix)"
    if (PLAIN_KINDS.has(phrase.join(" "))) {
      let end = index;
      while (end > 1 && isTechnicalCode(tokens[end - 1])) end -= 1; // "V13" between the two
      for (let back = 3; back >= 1; back -= 1) {
        const earlier = end - back > 0 ? mixPhraseAt(tokens, end - back) : null;
        if (earlier?.length === back && REMIXER_KINDS.has(earlier.at(-1))) {
          phrase = phrase[0] === "extended" && earlier[0] !== "extended" ? ["extended", ...earlier] : earlier;
          index = end - back; // the codes between and the plain description are dropped; "after" (the label) stays
          break;
        }
      }
    }
    const original = tokens.slice(index, index + phrase.length);
    const part = after.length && ROMAN_PART.test(after[0]) ? " " + after.shift() : ""; // "Remake II"
    const labelTokens = after.filter((token) => !isJunkWord(token) && token !== ",");
    let remixerStart = index;
    const kind = phrase.join(" ");
    if (!NOT_REMIXER_KINDS.has(kind) && (REMIXER_KINDS.has(phrase.at(-1)) || kind === "extended remix")) {
      const known = knownNameBefore(tokens, index, dictionary);
      if (known) remixerStart = index - known;
      else {
        const titleHasLower = tokens.slice(0, index).some((token) => !isAllCaps(token));
        let start = index;
        if (titleHasLower) while (start > 1 && isAllCaps(tokens[start - 1]) && !isJoiner(tokens[start - 1])) start -= 1;
        const guess = !titleHasLower && index >= 4 ? 2 : 1; // in an ALL CAPS name the case tells nothing: take two words
        remixerStart = start < index ? start : Math.max(1, index - guess);
        if (index - remixerStart === 1 && tokens[remixerStart].length === 1 && remixerStart > 1) remixerStart -= 1; // "Cour T"
        while (remixerStart > 1 && isJoiner(tokens[remixerStart - 1])) remixerStart -= 2; // "Eve & Berko Remix"
      }
    }
    const remixer = tokens.slice(remixerStart, index).join(" ").replace(/\s+,/g, ",");
    mix = (remixer ? remixer + " " : "") + phraseText(phrase, original) + part;
    label = labelTokens.join(" ");
    tokens = tokens.slice(0, remixerStart);
    break;
  }
  if (!mix) {
    while (tokens.length > 1 && isJunkWord(tokens.at(-1))) tokens.pop();
    tokens = tokens.filter((token, index) => index === 0 || !JUNK_WORD.test(token));
  }

  let artist = head.replace(/\s+,/g, ",");
  let title = tokens.join(" ");
  if (!artist) {
    const cut = splitArtists(tokens, dictionary);
    if (cut) {
      artist = tokens.slice(0, cut).join(" ");
      title = tokens.slice(cut).join(" ");
    }
  }
  artist = artist.replace(/\s+,/g, ",").replace(/\b(?:ft|feat)\b\.?/gi, "feat.");
  title = title.replace(/\s+,/g, ",").replace(/\b(?:ft|feat)\b\.?/gi, "feat.");
  return (artist ? artist + " - " : "") + title + (mix ? " (" + mix + ")" : "") + (label ? " [" + label + "]" : "");
}

// The leftovers of exports and downloads at the end: "MASTER V2", "Final", "LMTR 122", "MSTR", a date stamp, the tempo once more.
function stripTail(text, bpm) {
  let tokens = text.split(" ");
  let renderWord = false;
  for (;;) {
    const last = tokens.at(-1) ?? "";
    const bare = last.replace(/^[([_.-]+|[)\]_.,-]+$/g, "");
    const previous = (tokens.at(-2) ?? "").toLowerCase();
    // the tempo repeated at the end goes, but not when it is the whole title: "TOMENZ - 123"
    const isTempo = /^\d{2,3}(?:\.\d)?$/.test(bare) && bpm && Math.abs(Number(bare) - bpm) < 1 && previous !== "-";
    const isAfterRender = /^\d{1,6}$/.test(bare) && /^(?:master|mstr|lmtr|mst|v\d+)$/i.test(previous);
    if (tokens.length > 1 && !/[)\]]$/.test(last) && (last === "-" || isJunkWord(bare) || isTempo || isAfterRender)) {
      if (/^(?:master|mstr|mst|lmtr|premaster)/i.test(bare)) renderWord = true;
      tokens = tokens.slice(0, -1); // never cuts into a bracket: "(Master)" is judged as a whole elsewhere
      continue;
    }
    break;
  }
  // the mastering engineer's initials before "MASTER": "Song LY MASTER 2448" -> "Song"
  if (renderWord && tokens.length > 2 && /^[A-Z]{1,3}$/.test(tokens.at(-1))) tokens = tokens.slice(0, -1);
  return tokens.join(" ");
}

function tidy(text, bpm) {
  let value = String(text)
    .replace(/[`´‘’]/g, "'")
    // a stray symbol standing where " - " belongs: "TOMENZ~123" -> "TOMENZ - 123"; anywhere else it is just a space
    .replace(/\s*[~|¦•·]+\s*/, (symbol) => (/ [-–—] /.test(text) ? " " : " - "))
    .replace(/\s*[~|¦•·]+\s*/g, " ")
    .replace(/\s+_\s+/g, ", ")
    .replace(/_/g, " ")
    .replace(new RegExp(`\\.(?:${AUDIO_EXTENSION})(?=[\\s)\\]]|$)`, "gi"), " ");
  SITE.lastIndex = 0;
  value = value.replace(SITE, " ");
  value = value
    .replace(/\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\}/g, (whole, square, round, curly) => (isJunkBracket(square ?? round ?? curly) ? " " : whole))
    .replace(/\s*[–—]\s*/g, " - ")
    .replace(/(\p{L}|\))-\s+/gu, "$1 - ") // "Provoke- The Last Signal"
    .replace(/\s+-(?=\p{Lu})/gu, " - ")
    .replace(/(?:\s+-){2,}\s+/g, " - ")
    .replace(/\s+-\s+(?=[([])/g, " ") // "Apaga la luz - (Jesus Fernandez)"
    .replace(/\s+,/g, ",")
    .replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/\[\s+/g, "[").replace(/\s+\]/g, "]")
    .replace(/\s+/g, " ")
    .trim();

  // the start: copy markers, track numbers, "[12B, 130]", release codes, stray symbols
  for (let before = ""; before !== value;) {
    before = value;
    value = value
      .replace(/^[+*#~=._\s-]+(?=\S)/, "")
      .replace(/^\(\d{1,2}\)\s*/, "")
      .replace(/^\[?\s*(?:1[0-2]|[1-9])[AB]\s*,\s*\d{2,3}\s*\]?[\s,]*/i, "")
      .replace(/^\d{1,2}-\d{1,2}\.\s*/, "")
      .replace(/^\d{1,2}(?:\.\d{1,2})?\s*[.)]\s*(?=\S)/, "")
      .replace(/^\d{1,3}\s*[-_]\s*(?=\p{L})/u, "")
      .replace(/^0\d\s+(?=\S)/, "")
      .replace(/^[A-Z]{3,}\d{2,5}\s+(?:\d{1,2}\s+)?(?=\S.* - )/, "");
  }

  // a mix written after the title without brackets: "Come On (Dance) Extended mix" -> "(Extended Mix)"
  value = value.replace(/\s+((?:extended|original|club|radio|dub|vip)\s+(?:mix|edit|version|remix)|extended)\s*$/i, (whole, mix) => (
    / - |\)$/.test(value.slice(0, value.length - whole.length)) ? " (" + mix.split(/\s+/).map((word) => (isAllCaps(word) ? word : word[0].toUpperCase() + word.slice(1).toLowerCase())).join(" ") + ")" : whole));

  // capitals for mix words inside brackets that are not written in capitals: "(Original mix)" -> "(Original Mix)"
  value = value.replace(/\(([^()]*)\)/g, (whole, inner) => (isAllCaps(inner) ? whole
    : "(" + inner.replace(/\b(original|extended|remix|edit|mix|bootleg|rework|version|radio|club|mashup|flip|refix|retake)\b/gi, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase()) + ")"));
  value = value.replace(/\b(?:ft|feat|featuring)\b\.?\s+/gi, "feat. ");

  value = stripTail(value, bpm);
  value = value.replace(/(?:\s*\(\d{1,2}\))+\s*$/, ""); // "(2)" at the end: a copy marker, renaming adds its own when needed
  value = stripTail(value, bpm);

  // "Artist - Title - Name Remix": the last part is the mix
  if ((value.match(/ - /g) ?? []).length >= 2) value = value.replace(/ - ([^()[\]-]{2,40}?\s(?:remix|edit|bootleg|rework|mix|dub))$/i, " ($1)");
  // brackets left open by a cut name: "(Extended Mix" -> "(Extended Mix)"; one ")" too many is dropped
  const open = (value.match(/\(/g) ?? []).length - (value.match(/\)/g) ?? []).length;
  if (open > 0) value += ")".repeat(open);
  for (let extra = -open; extra > 0; extra -= 1) value = value.replace(/\)(?=[^)]*$)/, "");
  return value
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[\s,;:._-]+$/g, "")
    .trim();
}

// The clean file name, extension and the Mixed In Key ending kept. Returns the input when there is nothing to clean.
export function cleanTrackFileName(fileName, dictionary = null) {
  const { stem: rawStem, extension } = splitAudioExtension(fileName);
  let stem = rawStem.replace(new RegExp(`(?:[\\s._]*\\.(?:${AUDIO_EXTENSION}))+\\s*$`, "i"), ""); // "Track.aiff.aiff", "Song.aiff - 8A"
  const { body, suffix, bpm } = splitMikSuffix(stem);
  stem = body.replace(new RegExp(`(?:[\\s._]*\\.(?:${AUDIO_EXTENSION}))+\\s*$`, "i"), "");
  stem = stem
    .replace(/\s*\(\d{1,2}\)\s*$/, "") // "Name.aiff (2)": a copy marker
    .replace(new RegExp(`\\.(?:${AUDIO_EXTENSION})\\s*$`, "i"), "")
    .replace(/(\p{L})_s(?=[_\s-])/gu, "$1's") // "Murphy_s Law"
    .replace(/^[A-Z]{3,}\d{2,5}_+(?:\d{1,2}_+)?/, "") // "SIAMESE073_02_": release code and track number
    .replace(/^(?:(?:1[0-2]|[1-9])[AB],_*\d{2,3}_+|\d{1,3}_+(?=\D))/i, ""); // "2B,_128_", "14_"
  const underscores = (stem.match(/_/g) ?? []).length;
  if (underscores >= 2 && underscores >= (stem.match(/ /g) ?? []).length) stem = fromUnderscores(stem.replace(new RegExp(`\\.(?:${AUDIO_EXTENSION})(?=_|$)`, "gi"), ""), dictionary);
  const cleaned = toPlainLatin(tidy(stem, bpm));
  if (!cleaned) return String(fileName);
  const safe = cleaned.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/[. ]+$/g, "").trim();
  return safe + suffix + extension;
}
