export const AUDIO_EXTENSIONS = Object.freeze(["mp3", "ogg", "flac", "wav", "aiff", "aif", "m4a", "aac", "opus", "wma"]);

const EXTENSION_SET = new Set(AUDIO_EXTENSIONS);

function getAudioExtension(filename) {
  return String(filename ?? "").match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase() ?? "";
}

export function isSupportedAudioFilename(filename) {
  return EXTENSION_SET.has(getAudioExtension(filename));
}

export function isSupportedAudioFile(file) {
  return Boolean(file && ((String(file.type ?? "").startsWith("audio/")) || isSupportedAudioFilename(file.name)));
}
