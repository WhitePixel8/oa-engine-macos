import test from "node:test";
import assert from "node:assert/strict";
import { barCount, bindPhraseLoop, phraseBounds, phrasePosition } from "../src/phrase-strip.js";

test("phrase lengths always include units", () => {
  assert.deepEqual([1, 4, 12, 16, 21, 22].map(n => barCount(n, true)),
    ["1 такт", "4 такта", "12 тактов", "16 тактов", "21 такт", "22 такта"]);
  assert.equal(barCount(8, false), "8 bars");
});

test("phrase loop follows a seek and resets on track change", () => {
  const player = new EventTarget(), button = new EventTarget();
  button.setAttribute = (_, value) => { button.pressed = value; };
  const phrases = [{start: 2, end: 10}, {start: 10, end: 18}];
  const loop = bindPhraseLoop(button, player, () => phrases);
  player.currentTime = 3;
  button.dispatchEvent(new Event("click"));
  player.currentTime = 10.01;
  loop.check();
  assert.equal(player.currentTime, 2);
  player.currentTime = 15;
  player.dispatchEvent(new Event("seeking"));
  player.currentTime = 18;
  player.dispatchEvent(new Event("timeupdate"));
  assert.equal(player.currentTime, 10);
  player.dispatchEvent(new Event("emptied"));
  assert.equal(button.pressed, "false");
  player.currentTime = 19;
  loop.check();
  assert.equal(player.currentTime, 19);
});

test("phrase blocks clip to the zoom window, including space before the first beat", () => {
  const p = { start: 2, end: 10 };
  assert.deepEqual(phraseBounds(p, { start: -2, span: 8 }), { left: .5, width: .5 });
  assert.deepEqual(phraseBounds(p, { start: 6, span: 8 }), { left: 0, width: .5 });
  assert.equal(phraseBounds(p, { start: 10, span: 8 }), null);
  assert.deepEqual(phraseBounds(p, { start: 4, span: 2 }), { left: 0, width: 1 });
});

test("the bar counter respects meter and section start", () => {
  const p = { start: 80.15, bars: 8 };
  assert.equal(phrasePosition(p, 80.15, { bpm: 120, beatsPerBar: 4 }), 1);
  assert.equal(phrasePosition(p, 83.16, { bpm: 120, beatsPerBar: 3 }), 3);
  assert.equal(phrasePosition(p, 97, { bpm: 120, beatsPerBar: 4 }), 8);
});
