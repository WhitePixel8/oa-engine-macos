// Pure helpers for the library-folder view: name cleaning and rename plans.
import { parseFilename } from "./metadata.js";
import { cleanTrackFileName, splitMikSuffix } from "./track-name-cleaner.js";

export function splitFileName(name) {
  const match = String(name ?? "").match(/^(.*?)(\.[a-z0-9]{2,5})$/i);
  return match ? { stem: match[1], extension: match[2] } : { stem: String(name ?? ""), extension: "" };
}

// Artist and title of a file name, read from its cleaned form (track numbers, underscores and junk are gone by then).
export function parseCleanName(fileName, dictionary = null) {
  return parseFilename(cleanTrackFileName(String(fileName ?? ""), dictionary));
}

// The tidy name of a file; the Mixed In Key ending " - 9A - 125" is kept. dictionary: buildNameDictionary() of the library.
export function suggestCleanName(fileName, dictionary = null) {
  return cleanTrackFileName(fileName, dictionary);
}

export function planRenames(files, dictionary = null) {
  const taken = new Set(files.map((file) => file.name.toLowerCase()));
  const plan = [];
  for (const file of files) {
    const wanted = suggestCleanName(file.name, dictionary);
    if (wanted === file.name) continue;
    const { stem, extension } = splitFileName(wanted);
    const { body, suffix } = splitMikSuffix(stem);
    let candidate = wanted;
    // a second copy is "Name (2) - 9A - 125.wav": the Mixed In Key ending stays last
    for (let copy = 2; candidate.toLowerCase() !== file.name.toLowerCase() && taken.has(candidate.toLowerCase()); copy += 1) {
      candidate = `${body} (${copy})${suffix}${extension}`;
    }
    if (candidate === file.name) continue;
    taken.delete(file.name.toLowerCase());
    taken.add(candidate.toLowerCase());
    plan.push({ file, newName: candidate });
  }
  return plan;
}
