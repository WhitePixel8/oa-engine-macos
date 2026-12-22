import { fileKbps, scannedSortValue } from "./quality-scan.js";
export function scoreTransition(current, candidate) {
  if (!Number.isFinite(current?.bpm) || !Number.isFinite(candidate?.bpm)) {
    return { tempoDelta: null, keyCompatible: null, rankScore: Infinity };
  }
  const candidateTempos = [candidate.bpm, candidate.bpm * 2, candidate.bpm / 2];
  const tempoDelta = Math.min(...candidateTempos.map((tempo) => Math.abs(current.bpm - tempo)));
  const currentKey = String(current.camelot ?? "").match(/^(1[0-2]|[1-9])([AB])$/i);
  const candidateKey = String(candidate.camelot ?? "").match(/^(1[0-2]|[1-9])([AB])$/i);
  let keyCompatible = null;
  if (currentKey && candidateKey) {
    const currentNumber = Number(currentKey[1]);
    const candidateNumber = Number(candidateKey[1]);
    const clockwiseDistance = (candidateNumber - currentNumber + 12) % 12;
    const adjacentSameMode = [0, 1, 11].includes(clockwiseDistance)
      && currentKey[2].toUpperCase() === candidateKey[2].toUpperCase();
    const relativeMode = currentNumber === candidateNumber
      && currentKey[2].toUpperCase() !== candidateKey[2].toUpperCase();
    keyCompatible = adjacentSameMode || relativeMode;
  }
  return {
    tempoDelta: Number(tempoDelta.toFixed(1)),
    keyCompatible,
    rankScore: tempoDelta + (keyCompatible === false ? 18 : 0) - (keyCompatible === true ? 4 : 0)
  };
}

export function sortTracks(tracks, sort = "title") {
  const sorted = [...tracks];
  const comparators = {
    title: (first, second) => `${first.artist} ${first.title}`.localeCompare(`${second.artist} ${second.title}`),
    bpm: (first, second) => (first.bpm ?? Infinity) - (second.bpm ?? Infinity),
    energy: (first, second) => (first.energy ?? -1) - (second.energy ?? -1),
    bitrate: (first, second) => (fileKbps(second) ?? -1) - (fileKbps(first) ?? -1),
    scanned: (first, second) => scannedSortValue(second) - scannedSortValue(first),
    genre: (first, second) => `${first.genre ?? ""}`.localeCompare(`${second.genre ?? ""}`)
  };
  return sorted.sort(comparators[sort] ?? comparators.title);
}

export function buildM3u8(tracks, pathForTrack = (track) => track.cleanFileName || track.fileName) {
  const lines = ["#EXTM3U"];
  for (const track of tracks) {
    const duration = Number.isFinite(track.duration) ? Math.round(track.duration) : -1;
    const title = [track.artist, track.title].filter(Boolean).join(" - ") || track.fileName;
    lines.push(`#EXTINF:${duration},${title}`, pathForTrack(track));
  }
  return `${lines.join("\r\n")}\r\n`;
}

export function makeCleanFolderName(value) {
  return String(value ?? "Unsorted")
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/[. ]+$/g, "")
    .replace(/\s+/g, " ")
    .trim() || "Unsorted";
}
