const ID3_TEXT_FIELDS = {
  TIT2: "title",
  TPE1: "artist",
  TALB: "album",
  TCON: "genre",
  TBPM: "bpm",
  TKEY: "key",
  TDRC: "year",
  TYER: "year"
};

function readSynchsafe(view, offset) {
  return (view.getUint8(offset) << 21) | (view.getUint8(offset + 1) << 14) | (view.getUint8(offset + 2) << 7) | view.getUint8(offset + 3);
}

function writeSynchsafe(size) {
  return new Uint8Array([(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]);
}

function utf16Payload(prefix, text) {
  const payload = new Uint8Array(prefix.length + 2 + text.length * 2);
  payload.set(prefix, 0);
  payload.set([0xff, 0xfe], prefix.length);
  for (let index = 0; index < text.length; index += 1) {
    payload[prefix.length + 2 + index * 2] = text.charCodeAt(index) & 0xff;
    payload[prefix.length + 3 + index * 2] = text.charCodeAt(index) >> 8;
  }
  return payload;
}

function frameBlob(frameId, payload, version) {
  const header = new Uint8Array(10);
  header.set(new TextEncoder().encode(frameId), 0);
  if (version === 4) header.set(writeSynchsafe(payload.length), 4);
  else {
    header[4] = (payload.length >>> 24) & 0xff;
    header[5] = (payload.length >>> 16) & 0xff;
    header[6] = (payload.length >>> 8) & 0xff;
    header[7] = payload.length & 0xff;
  }
  return new Blob([header, payload]);
}

function makeId3Frame(frameId, value, version = 4) {
  const payload = version === 3 ? utf16Payload([1], value) : new TextEncoder().encode(`\u0003${value}`);
  return frameBlob(frameId, payload, version);
}

// COMM: encoding, language, a short description, the text. Only the comment with an empty description is "the" comment
// (iTunes keeps its own data in described comments, those are left alone).
function makeCommentFrame(value, version = 4) {
  const language = [0x65, 0x6e, 0x67]; // "eng"
  const payload = version === 3
    ? utf16Payload([1, ...language, 0xff, 0xfe, 0, 0], value)
    : new Uint8Array([3, ...language, 0, ...new TextEncoder().encode(value)]);
  return frameBlob("COMM", payload, version);
}

function decodeWith(encoding, payload) {
  let decoder;
  if (encoding === 1) decoder = new TextDecoder("utf-16");
  else if (encoding === 2) decoder = new TextDecoder("utf-16be");
  else if (encoding === 3) decoder = new TextDecoder("utf-8");
  else decoder = new TextDecoder("windows-1252");
  return decoder.decode(payload).replace(/^\uFEFF/, "");
}

function readComment(bytes) {
  if (bytes.length < 5) return null;
  const encoding = bytes[0];
  const rest = bytes.subarray(4);
  const wide = encoding === 1 || encoding === 2;
  let end = 0;
  while (end < rest.length && !(rest[end] === 0 && (!wide || rest[end + 1] === 0))) end += wide ? 2 : 1;
  return {
    description: decodeWith(encoding, rest.subarray(0, end)).trim(),
    text: decodeWith(encoding, rest.subarray(Math.min(rest.length, end + (wide ? 2 : 1)))).split("\u0000")[0].trim()
  };
}

// which field of the editor a frame holds (null: a frame the editor never touches)
function frameField(frameId, bytes) {
  if (frameId === "COMM") return readComment(bytes)?.description ? null : "comment";
  return ID3_TEXT_FIELDS[frameId] ?? null;
}

function decodeId3Text(bytes) {
  if (!bytes.length) return "";
  return decodeWith(bytes[0], bytes.subarray(1)).split("\u0000")[0].trim();
}

export async function readMp3Tags(file) {
  if (!file || (file.name && !/\.mp3$/i.test(file.name)) || file.size < 10) return {};
  const header = await file.slice(0, 10).arrayBuffer();
  const headerView = new DataView(header);
  if (headerView.getUint8(0) !== 0x49 || headerView.getUint8(1) !== 0x44 || headerView.getUint8(2) !== 0x33) return {};

  const version = headerView.getUint8(3);
  if (version < 2 || version > 4) return {};
  const declaredTagEnd = 10 + readSynchsafe(headerView, 6) + (version === 4 && (headerView.getUint8(5) & 0x10) ? 10 : 0);
  const prefixLength = Math.min(file.size, 5 * 1024 * 1024, Math.max(10, declaredTagEnd));
  const prefix = prefixLength === header.byteLength ? header : await file.slice(0, prefixLength).arrayBuffer();
  const view = new DataView(prefix);
  const tagEnd = Math.min(prefix.byteLength, declaredTagEnd);
  let offset = 10;
  const tags = {};

  while (offset + 10 <= tagEnd) {
    const frameId = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
    if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
    const frameSize = version === 4 ? readSynchsafe(view, offset + 4) : view.getUint32(offset + 4, false);
    const payloadStart = offset + 10;
    const payloadEnd = payloadStart + frameSize;
    if (frameSize <= 0 || payloadEnd > tagEnd) break;
    const field = ID3_TEXT_FIELDS[frameId];
    if (field && tags[field] == null) {
      const value = decodeId3Text(new Uint8Array(prefix, payloadStart, frameSize));
      if (value) tags[field] = value;
    } else if (frameId === "COMM" && tags.comment == null) {
      const comment = readComment(new Uint8Array(prefix, payloadStart, frameSize));
      if (comment && !comment.description && comment.text) tags.comment = comment.text;
    }
    offset = payloadEnd;
  }
  return tags;
}

// values: the fields to write; remove: the fields whose frames are taken out of the file (the tag editor's "delete tag").
export async function writeMp3Tags(file, values, { remove = [] } = {}) {
  if (!file || !/\.mp3$/i.test(file.name ?? "")) {
    return { file, updated: false, reason: "Only MP3 ID3 tags are supported for embedded metadata edits." };
  }

  const fields = ["title", "artist", "album", "genre", "bpm", "key", "year", "comment"];
  const updates = Object.fromEntries(fields
    .map((field) => [field, values?.[field]])
    .filter(([, value]) => value != null && String(value).trim() !== ""));
  const touched = new Set([...Object.keys(updates), ...remove.filter((field) => fields.includes(field))]);
  if (!touched.size) return { file, updated: false, reason: "No metadata values are available." };

  const maximumTagRead = 5 * 1024 * 1024;
  const prefix = await file.slice(0, Math.min(file.size, maximumTagRead)).arrayBuffer();
  const view = new DataView(prefix);
  let version = 4;
  let tagEnd = 0;
  const retainedFrames = [];
  const existingTag = prefix.byteLength >= 10 && view.getUint8(0) === 0x49 && view.getUint8(1) === 0x44 && view.getUint8(2) === 0x33;

  if (existingTag) {
    version = view.getUint8(3);
    if (version < 3 || version > 4) {
      return { file, updated: false, reason: "This ID3 version cannot be safely updated." };
    }
    const flags = view.getUint8(5);
    if (flags & 0xe0) return { file, updated: false, reason: "Compressed, unsynchronized, or extended ID3 tags were left untouched." };
    tagEnd = 10 + readSynchsafe(view, 6) + (version === 4 && (flags & 0x10) ? 10 : 0);
    if (tagEnd > prefix.byteLength) return { file, updated: false, reason: "The embedded tag is too large to update safely." };

    let offset = 10;
    while (offset + 10 <= tagEnd) {
      const frameId = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
      if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
      const frameSize = version === 4 ? readSynchsafe(view, offset + 4) : view.getUint32(offset + 4, false);
      const frameEnd = offset + 10 + frameSize;
      if (frameSize <= 0 || frameEnd > tagEnd) break;
      if (!touched.has(frameField(frameId, new Uint8Array(prefix, offset + 10, frameSize)))) retainedFrames.push(new Uint8Array(prefix.slice(offset, frameEnd)));
      offset = frameEnd;
    }
  }

  const frameIds = { title: "TIT2", artist: "TPE1", album: "TALB", genre: "TCON", bpm: "TBPM", key: "TKEY", year: version === 3 ? "TYER" : "TDRC" };
  const appendedFrames = Object.entries(updates).map(([field, value]) => (field === "comment"
    ? makeCommentFrame(String(value).trim(), version)
    : makeId3Frame(frameIds[field], String(value).trim(), version)));
  const retainedSize = retainedFrames.reduce((sum, frame) => sum + frame.length, 0);
  const appendedSize = appendedFrames.reduce((sum, frame) => sum + frame.size, 0);
  const newTagSize = retainedSize + appendedSize;
  if (newTagSize >= 0x0fffffff) return { file, updated: false, reason: "The rewritten tag is too large." };

  const header = new Uint8Array(10);
  header.set(new TextEncoder().encode("ID3"), 0);
  header[3] = version;
  header.set(writeSynchsafe(newTagSize), 6);
  // An old ID3v1 block at the end would bring back a changed or removed tag in other players: it is dropped, the ID3v2 tag holds everything.
  let audioEnd = file.size;
  if (file.size - tagEnd >= 128 && await file.slice(file.size - 128, file.size - 125).text() === "TAG") audioEnd = file.size - 128;
  return {
    file: new Blob([header, ...retainedFrames, ...appendedFrames, file.slice(tagEnd, audioEnd)], { type: file.type || "audio/mpeg" }),
    updated: true,
    reason: null
  };
}

function stripTrackNumberPrefix(value) {
  // "02 Ivory ft. ..." too: a zero-padded number is a track number, "50 Cent" is a name
  return String(value ?? "").replace(/^\s*(?:(?:\[\d{1,3}\]|\d{1,3})\s*[.)_-]\s*|\[\d{1,3}\]\s*|0\d\s+(?=\D))/, "");
}

function isTechnicalFilenameTag(value) {
  // "[MSTR03_EXT_48k_24bit]", "[Master Correct]": underscores join the words of an export note
  const remaining = String(value ?? "").toLowerCase().replace(/_/g, " ")
    .replace(/\b\d{2,4}\s?(?:kbps|kb\/s|kbit\/s)\b/g, " ")
    .replace(/\b(?:16|24|32)\s?bit\b/g, " ")
    .replace(/\b(?:44\.1|48|88\.2|96|176\.4|192)\s?k(?:hz)?\b|\b(?:44\.1|48|88\.2|96|176\.4|192)\s?hz\b/g, " ")
    .replace(/\b(?:mp3|flac|wav|aiff?|m4a|aac|ogg|opus|wma)\b/g, " ")
    .replace(/\b(?:promo(?:tional)?|free\s+download|djm\s*v?\d+|mstr\d*|mst|ext|master(?:ed)?(?:\s*v?\d+)?|correct(?:ed)?|final\d*)\b/g, " ")
    .replace(/\bv\d+\b/g, " ")
    .replace(/[\s._,+;|/-]+/g, "")
    .trim();
  return !remaining;
}

function stripTechnicalFilenameTags(value) {
  return String(value ?? "")
    .replace(/\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\}/g, (tag, square, round, curly) => {
      return isTechnicalFilenameTag(square ?? round ?? curly) ? " " : tag;
    })
    .replace(/(?:\s+(?:\d{2,4}\s?(?:kbps|kb\/s|kbit\/s)|(?:16|24|32)\s?bit|(?:44\.1|48|88\.2|96|176\.4|192)\s?k?hz|mp3|flac|wav|aiff?|m4a|aac|ogg|opus|wma|promo|mstr|djm\s*v?\d+))+\s*$/i, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripTempoAndKeyMarkers(value) {
  return String(value ?? "")
    .replace(/\b\d{2,3}(?:\.\d)?\s?bpm\b/ig, " ")
    .replace(/\b(1[0-2]|[1-9])\s?[AB]\b/ig, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function filenameBaseName(value) {
  return String(value ?? "").split(/[\\/]/).pop() || "";
}

function removeFileExtension(value) {
  return String(value ?? "").replace(/\.[a-z0-9]{1,8}$/i, "");
}

function cleanTrackLabel(value) {
  return stripTempoAndKeyMarkers(stripTechnicalFilenameTags(stripTrackNumberPrefix(value)))
    .replace(/\s+/g, " ")
    .trim();
}

// "Acapella" is a kind of track (vocal only), not a genre: it is a flag next to the genre, never a genre label.
export function isAcapellaName(value) {
  return /\b(?:a[\s-]?cappella|acappella|acapella|acap)\b/i.test(String(value ?? ""));
}

export function parseFilename(name) {
  const baseName = filenameBaseName(name);
  // "Motorola (Eve & Berko Remix).aiff - 6A - 127.aif": the old extension left inside the name before the Mixed In Key ending
  const withoutExtension = removeFileExtension(baseName).replace(/\.(?:aiff?|wav|mp3|flac|m4a)(?=\s+[–—-]\s)/i, "");
  const cleaned = stripTechnicalFilenameTags(stripTrackNumberPrefix(withoutExtension))
    .replace(/[._]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const suffix = cleaned.match(/\s+[–—-]\s+(1[0-2]|[1-9])\s?([AB])\s+[–—-]\s+(\d{2,3}(?:\.\d)?)\s*$/i);
  const bpmMatch = suffix ? [null, suffix[3]] : cleaned.match(/\b(\d{2,3}(?:\.\d)?)\s?bpm\b/i);
  const camelotMatch = suffix ?? cleaned.match(/\b(1[0-2]|[1-9])\s?([AB])\b/i);
  const namedKey = cleaned.match(/\b([A-G])\s*(major|minor|maj|min)\b/i);
  const explicitKey = cleaned
    .replace(/\b\d{2,3}(?:\.\d)?\s?bpm\b/ig, " ")
    .replace(/\b(1[0-2]|[1-9])\s?[AB]\b/ig, " ")
    .match(/\b([A-G](?:#|b)m?|[A-G]m)\b/i);
  const titleSource = stripTempoAndKeyMarkers(suffix ? cleaned.slice(0, suffix.index) : cleaned);
  const separator = titleSource.match(/\s+[–—-]\s+/);
  const split = separator
    ? [titleSource.slice(0, separator.index), titleSource.slice(separator.index + separator[0].length)]
    : [titleSource];
  return {
    title: split.length > 1 ? split[1].trim() : suffix ? titleSource : cleaned,
    artist: split.length > 1 ? split[0].trim() : "",
    bpm: bpmMatch ? Number(bpmMatch[1]) : null,
    camelot: camelotMatch ? `${camelotMatch[1]}${camelotMatch[2].toUpperCase()}` : null,
    key: namedKey ? `${namedKey[1].toUpperCase()} ${namedKey[2].toLowerCase()}` : explicitKey ? explicitKey[1] : null,
    originalBaseName: withoutExtension.trim()
  };
}

export function cleanTrackName(track) {
  const artist = cleanTrackLabel(track.artist);
  const title = cleanTrackLabel(track.title);
  const stem = [artist, title].filter(Boolean).join(" - ") || cleanTrackLabel(parseFilename(track.fileName ?? "").title);
  const cleaned = stem
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[. ]+$/g, "")
    .trim();
  return /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(cleaned) ? "_" + cleaned : cleaned;
}

export function mergeTrackMetadata(fileName, id3Tags = {}) {
  const filenameTags = parseFilename(fileName);
  const artist = id3Tags.artist || filenameTags.artist;
  let title = id3Tags.title || filenameTags.title;
  // a title tag written as "Jerome Price - Dum Dilla (Extended Mix)": the artist is shown once
  const lead = String(title ?? "").match(/^(.+?)\s+[–—-]\s+(.+)$/);
  if (artist && lead && lead[1].trim().toLowerCase() === String(artist).trim().toLowerCase()) title = lead[2];
  return {
    title,
    artist,
    album: id3Tags.album || "",
    genre: id3Tags.genre || "",
    bpm: parseFloat(id3Tags.bpm) || filenameTags.bpm,
    key: id3Tags.key || filenameTags.key,
    camelot: filenameTags.camelot,
    year: id3Tags.year || ""
  };
}
