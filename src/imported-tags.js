// Keep the file's ID3 fields separate from the scanner's suggested metadata.
export function importedTagsView(tracks, selectedIds, baseFiles, fromEntry) {
  const files = [];
  const selected = new Set();
  for (const track of tracks) {
    if (track.djVirtual || !track.fileName) continue;
    const entry = track.djBasePath && baseFiles?.get(track.djBasePath);
    const path = (track.sourcePath || track.relativePath || track.fileName).replaceAll("\\", "/");
    const file = entry ? fromEntry(entry) : {
      name: track.fileName, size: track.fileSize, lastModified: track.lastModified,
      folder: path.slice(0, Math.max(0, path.lastIndexOf("/"))),
      handle: track.sourceFileHandle ?? null, tags: track.sourceTags ?? null,
      nativePath: track.linkedMedia ? track.sourcePath : "",
      readOnly: !(track.linkedMedia && track.sourcePath) && !track.sourceFileHandle?.createWritable
    };
    if (selectedIds.has(track.id)) selected.add(files.length);
    files.push({ ...file, trackId: track.id });
  }
  return { imported: true, path: "Список анализа", paths: [], files, selected };
}
