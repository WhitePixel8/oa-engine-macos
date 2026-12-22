import { bestFirst } from "./audio-quality.js";

function normalize(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/\s*(?:\(\s*(?:copy|duplicate|\d+)\s*\)|\[\s*\d+\s*\]|-\s*copy)$/i, "")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function trackIdentity(track) {
  const artist = normalize(track.artist);
  const title = normalize(track.title);
  return title ? [artist, title].filter(Boolean).join(" ") : normalize(track.fileName);
}

function tokenSimilarity(first, second) {
  const firstTokens = new Set(first.split(/\s+/).filter(Boolean));
  const secondTokens = new Set(second.split(/\s+/).filter(Boolean));
  if (!firstTokens.size || !secondTokens.size) return 0;
  let intersection = 0;
  for (const token of firstTokens) if (secondTokens.has(token)) intersection += 1;
  return (2 * intersection) / (firstTokens.size + secondTokens.size);
}

export function findDuplicateGroups(tracks) {
  const candidates = tracks.filter((track) => track?.id && Number.isFinite(track.fileSize) && track.fileSize > 0);
  const parent = new Map(candidates.map((track) => [track.id, track.id]));
  const reasons = new Map();
  const find = (id) => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    let current = id;
    while (parent.get(current) !== root) {
      const next = parent.get(current);
      parent.set(current, root);
      current = next;
    }
    return root;
  };
  const connect = (first, second, reason) => {
    const firstRoot = find(first.id);
    const secondRoot = find(second.id);
    if (firstRoot !== secondRoot) parent.set(secondRoot, firstRoot);
    const root = find(first.id);
    reasons.set(root, new Set([...(reasons.get(root) ?? []), reason]));
  };
  const byIdentity = new Map();
  const bySize = new Map();
  for (const track of candidates) {
    const identity = trackIdentity(track);
    if (identity.length >= 8) {
      const group = byIdentity.get(identity) ?? [];
      group.push(track);
      byIdentity.set(identity, group);
    }
    const sizeGroup = bySize.get(track.fileSize) ?? [];
    sizeGroup.push(track);
    bySize.set(track.fileSize, sizeGroup);
  }
  for (const group of byIdentity.values()) {
    for (let index = 1; index < group.length; index += 1) connect(group[0], group[index], "Название и артист совпадают");
  }
  for (const group of bySize.values()) {
    for (let firstIndex = 0; firstIndex < group.length; firstIndex += 1) {
      for (let secondIndex = firstIndex + 1; secondIndex < group.length; secondIndex += 1) {
        const firstName = trackIdentity(group[firstIndex]);
        const secondName = trackIdentity(group[secondIndex]);
        if (tokenSimilarity(firstName, secondName) >= 0.82) connect(group[firstIndex], group[secondIndex], "Размер файла совпадает, названия похожи");
      }
    }
  }
  const grouped = new Map();
  for (const track of candidates) {
    const root = find(track.id);
    const group = grouped.get(root) ?? [];
    group.push(track);
    grouped.set(root, group);
  }
  return Array.from(grouped.entries())
    .filter(([, group]) => group.length > 1)
    .map(([id, group]) => ({ tracks: bestFirst(group, (track) => ({ name: track.fileName, size: track.fileSize })), reasons: Array.from(reasons.get(id) ?? []) }))
    .sort((first, second) => first.tracks[0].fileName.localeCompare(second.tracks[0].fileName));
}
