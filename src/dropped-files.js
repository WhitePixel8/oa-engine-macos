// What a drop brings in. The browser lets a drag-and-drop's data (DataTransferItem) be read only until the drop handler first waits for something:
// after the first `await` the remaining items are already empty, so only the first file used to arrive. Everything is therefore asked for
// at once, in one go, and awaited afterwards.
export async function collectDroppedEntries(dataTransfer) {
  const items = Array.from(dataTransfer?.items ?? []).filter((item) => item.kind === "file");
  const asked = items.map((item) => ({
    handle: typeof item.getAsFileSystemHandle === "function" ? Promise.resolve(item.getAsFileSystemHandle()).catch(() => null) : Promise.resolve(null),
    file: item.getAsFile()
  }));
  const plain = Array.from(dataTransfer?.files ?? []); // the older list, also complete only right now
  const entries = [];
  const walk = async (handle, folder) => {
    if (handle.kind === "file") entries.push({ file: await handle.getFile(), handle, name: handle.name, folder });
    else for await (const child of handle.values()) await walk(child, (folder ? folder + "/" : "") + handle.name);
  };
  for (const entry of asked) {
    const handle = await entry.handle;
    if (handle) await walk(handle, "");
    else if (entry.file) entries.push({ file: entry.file, name: entry.file.name, folder: "" });
  }
  if (!entries.length) for (const file of plain) entries.push({ file, name: file.name, folder: "" });
  return entries;
}
