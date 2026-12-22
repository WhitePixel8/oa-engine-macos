// Which of several copies of the same track is the better one: a lossless file (WAV, AIFF, FLAC) beats a compressed one (MP3, AAC, OGG...),
// and between two files of the same kind the bigger one (more megabytes = higher quality) wins. Used by both duplicate finders.
const LOSSLESS = new Set(["wav", "wave", "aif", "aiff", "aifc", "flac", "alac", "ape", "wv"]);

export function extensionOf(name) {
  const match = String(name ?? "").toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return match ? match[1] : "";
}

export function isLossless(name) {
  return LOSSLESS.has(extensionOf(name));
}

// > 0 when `first` is the better copy, < 0 when `second` is, 0 when they cannot be told apart.
export function compareQuality(first, second) {
  const kind = Number(isLossless(second.name)) - Number(isLossless(first.name));
  if (kind) return -kind;
  return (Number(first.size) || 0) - (Number(second.size) || 0);
}

// Best copy first; copies that tie keep their original order (the first one stays).
export function bestFirst(items, describe = (item) => item) {
  return items.map((item, index) => ({ item, index })).sort((first, second) => {
    const better = compareQuality(describe(second.item), describe(first.item));
    return better || first.index - second.index;
  }).map(({ item }) => item);
}

// Short human reason, shown next to a copy that is going to be removed.
export function whyWorse(worse, better) {
  if (isLossless(better.name) && !isLossless(worse.name)) return "со сжатием";
  return (Number(worse.size) || 0) < (Number(better.size) || 0) ? "меньше размер" : "";
}
