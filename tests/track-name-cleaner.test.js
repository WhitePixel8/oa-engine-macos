import assert from "node:assert/strict";
import test from "node:test";
import { buildNameDictionary, cleanTrackFileName, toPlainLatin } from "../src/track-name-cleaner.js";
import { planRenames } from "../src/folder-tools.js";

// tidy names of the same library: where artists end in underscore names is learned from them
const LIBRARY = [
  "Aaron Sevilla, Andres Matheus - Gypsy (Extended Mix) - 4A - 122.aiff",
  "DiMO BG, Joe Diem - Arenas Del Desierto (Extended Mix) - 10B - 123.mp3",
  "Black Coffee - Juju (KingDonna Bootleg) - 2A - 121.wav"
];
const dictionary = buildNameDictionary(LIBRARY);
const clean = (name) => cleanTrackFileName(name, dictionary);

test("the Mixed In Key ending is never touched", () => {
  assert.equal(clean("Gassan - Feeling (Extended Mix) - 8A - 120.mp3"), "Gassan - Feeling (Extended Mix) - 8A - 120.mp3");
  assert.equal(clean("GENIE IN THE BOTTLE (IBARA REMIX) - 4A - 120.mp3"), "GENIE IN THE BOTTLE (IBARA REMIX) - 4A - 120.mp3");
  assert.equal(clean("Alma X Set Fire To The Rain (Nikolas Steffen Edit) - 7A - 124.wav"), "Alma X Set Fire To The Rain (Nikolas Steffen Edit) - 7A - 124.wav");
});

test("repeated extensions, copy markers and track numbers go", () => {
  assert.equal(clean("DJ H - Rasiya [Make The Girls Dance Records].aiff - 11A - 122.aiff"), "DJ H - Rasiya [Make The Girls Dance Records] - 11A - 122.aiff");
  assert.equal(clean("CIOZ - Amazed (Extended Mix).aiff.aiff - 2A - 124.aif"), "CIOZ - Amazed (Extended Mix) - 2A - 124.aif");
  assert.equal(clean("VXSION - Burn (Original Mix) (1) - 6A - 120.wav"), "VXSION - Burn (Original Mix) - 6A - 120.wav");
  assert.equal(clean("SŌRA x GLAD - OSKURA ( Original mix ) (1) - 11A - 122.wav"), "SORA x GLAD - OSKURA (Original Mix) - 11A - 122.wav");
  assert.equal(clean("01 Trippin, DiMO (BG) - 4A - 125.wav"), "Trippin, DiMO (BG) - 4A - 125.wav");
  assert.equal(clean("[12B, 130] WELKER (BR) - Make You Sweat (Extended Mix) - 9A - 130.wav"), "WELKER (BR) - Make You Sweat (Extended Mix) - 9A - 130.wav");
  assert.equal(clean("9-15. Ivan Masa - Elettronico - 4A - 125.mp3"), "Ivan Masa - Elettronico - 4A - 125.mp3");
  // a number that is the artist's name stays
  assert.equal(clean("50 Cent - Candy Shop (Omada Remix) - 11A - 120.mp3"), "50 Cent - Candy Shop (Omada Remix) - 11A - 120.mp3");
});

test("export leftovers and technical codes are recognised by their shape", () => {
  assert.equal(clean("Buka & Itayga - Hands (MASTER V1) - 4A - 126.wav"), "Buka & Itayga - Hands - 4A - 126.wav");
  assert.equal(clean("Darco, Tom & Collins - Rude Chicago 127 - 5A - 127.wav"), "Darco, Tom & Collins - Rude Chicago - 5A - 127.wav");
  assert.equal(clean("Michael Jackson - Thriller (Citadelle Remix) 202510293 - 12A - 124.wav"), "Michael Jackson - Thriller (Citadelle Remix) - 12A - 124.wav");
  assert.equal(clean("Shiffer - Need For Speed_V3__MSmstr01-2026-03-24_24B - 1A - 123.wav"), "Shiffer - Need For Speed - 1A - 123.wav");
  assert.equal(clean("Nari & Milani - Atom (Immersed remix )_FINAL - 2A - 128.wav"), "Nari & Milani - Atom (Immersed Remix) - 2A - 128.wav");
  assert.equal(clean("Cheri Cheri Lady (A M R Remix) LY MASTER 2448 - 7A - 124.wav"), "Cheri Cheri Lady (A M R Remix) - 7A - 124.wav");
  assert.equal(clean("Yamil - Unknown Language (Adwas Remix) - www - 5A - 120.mp3"), "Yamil - Unknown Language (Adwas Remix) - 5A - 120.mp3");
  assert.equal(clean("Copyright_&_Shovell_Kama_Yeah_Samma_Marlin_Remix_www - 6A - 122.mp3"), "Copyright & Shovell - Kama Yeah Samma (Marlin Remix) - 6A - 122.mp3");
  assert.equal(clean("Hugel, Topic - I Adore You (A-Clark Extended Remix) [4DJsonline] - 10A - 126.mp3"), "Hugel, Topic - I Adore You (A-Clark Extended Remix) - 10A - 126.mp3");
});

test("underscore names are taken apart into artists, title, mix and label", () => {
  assert.equal(clean("DJ_Chus,_Amira,_NenaHalena_Prado's_Revenge_Aaron_Sevilla_Remix_REDOLENT.aiff - 3A - 123.aiff"),
    "DJ Chus, Amira, NenaHalena - Prado's Revenge (Aaron Sevilla Remix) [REDOLENT] - 3A - 123.aiff");
  assert.equal(clean("Giggs_Feat_Dave_Incredible_Sauce_Lazaros_Remake_II_Master_S02_252V1 - 5A - 120.wav"),
    "Giggs feat. Dave - Incredible Sauce (Lazaros Remake II) - 5A - 120.wav");
  assert.equal(clean("Calvin_Harris_ft_Sam_Smith_Desire_Rivo_Remix_V13_Extended_Mix - 10A - 122.wav"),
    "Calvin Harris feat. Sam Smith - Desire (Rivo Extended Remix) - 10A - 122.wav");
  assert.equal(clean("Aaron_Sevilla,_Paqui_La_Morena,_DiMO_BG_Moreriaas_Original_Mix - 5A - 120.mp3"),
    "Aaron Sevilla, Paqui La Morena, DiMO BG - Moreriaas (Original Mix) - 5A - 120.mp3");
  assert.equal(clean("DESTINY`S_CHILD_X_STEFANO_RANIERI_AL_TELUM_BILLS_TWINS_EDIT - 9A - 125.wav"),
    "DESTINY'S CHILD X STEFANO RANIERI - AL TELUM (BILLS TWINS EDIT) - 9A - 125.wav");
  assert.equal(clean("Antho_Decks_Mas_Que_Nada_2025_Original_Mix_LEVANTATE_RECORDS - 4A - 124.mp3"),
    "Antho Decks Mas Que Nada 2025 (Original Mix) [LEVANTATE RECORDS] - 4A - 124.mp3");
  assert.equal(clean("SIAMESE073_02_OSFUR,_UVITA,_Lampetee_I_try,_I_Try_Again_Original - 3A - 122.wav"),
    "OSFUR, UVITA, Lampetee - I try, I Try Again (Original) - 3A - 122.wav");
});

test("spacing, dashes and brackets are put right", () => {
  assert.equal(clean("Provoke- The Last Signal - 11A - 122.wav"), "Provoke - The Last Signal - 11A - 122.wav");
  assert.equal(clean("Yet More – Overdue (Original Mix) - 9A - 124.wav"), "Yet More - Overdue (Original Mix) - 9A - 124.wav");
  assert.equal(clean("NAAK, Bun Xapa _ Rowlene - Intoxicated (Original Mix)  - 12A - 120.wav"), "NAAK, Bun Xapa, Rowlene - Intoxicated (Original Mix) - 12A - 120.wav");
  assert.equal(clean("Blume & Sheyman (Come on & Dance) Extended mix - 11A - 126.wav"), "Blume & Sheyman (Come on & Dance) (Extended Mix) - 11A - 126.wav");
  assert.equal(clean("Ed Sheeran - Azizam - Merchant & Jordan Grace Remix - 2A - 124.mp3"), "Ed Sheeran - Azizam (Merchant & Jordan Grace Remix) - 2A - 124.mp3");
  assert.equal(clean("TOMENZ~123 - 2A - 123.aiff"), "TOMENZ - 123 - 2A - 123.aiff");
  assert.equal(clean("08-DaDa Sound Project - Like Dat (Rameen edit)) - 9A - 120.wav"), "DaDa Sound Project - Like Dat (Rameen Edit) - 9A - 120.wav");
});

test("letters a DJ cannot type on a player become plain Latin letters", () => {
  assert.equal(clean("VØGUE - Can You Hear Me (Ape Drums DUB) [WERE HERE].aiff - 4A - 120.aiff"), "VOGUE - Can You Hear Me (Ape Drums DUB) [WERE HERE] - 4A - 120.aiff");
  assert.equal(clean("Tony Touch - Apaga la luz - (Jesús Fernández) - 4A - 125.mp3"), "Tony Touch - Apaga la luz (Jesus Fernandez) - 4A - 125.mp3");
  assert.equal(toPlainLatin("Andor Gabriel, RBØR & Paakman - Clūb Jäger Søren ß"), "Andor Gabriel, RBOR & Paakman - Club Jager Soren ss");
});

test("a second copy is numbered before the Mixed In Key ending", () => {
  const plan = planRenames([{ name: "Song (1) - 8A - 122.wav" }, { name: "Song - 8A - 122.wav" }]);
  assert.deepEqual(plan.map((item) => item.newName), ["Song (2) - 8A - 122.wav"]);
});
