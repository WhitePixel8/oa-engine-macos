import test from "node:test";
import assert from "node:assert/strict";
import { CuePlayer, bindCuePad } from "../src/cue-player.js";

function fixture() {
  const media = Object.assign(new EventTarget(), {
    paused: true, volume: .45, currentTime: 0, duration: 100,
    pause() { this.paused = true; },
    async play() { this.paused = false; }
  });
  const player = new CuePlayer(media);
  const port = () => ({ gain: {}, connect() {}, disconnect() {} });
  const ctx = {
    state: "running", currentTime: 5, createGain: port, createMediaElementSource: port,
    createBufferSource() {
      return { ...port(), start(_, offset) { this.offset = offset; }, stop() { this.stopped = true; } };
    }
  };
  player.attachAudio(ctx);
  return { player, media, ctx };
}

test("hot cue responds to press once and preserves keyboard activation", () => {
  const button = new EventTarget();
  let hits = 0;
  bindCuePad(button, () => hits++);
  const press = buttonId => button.dispatchEvent(Object.assign(new Event("pointerdown"), {button: buttonId, isPrimary: true}));
  press(2);
  assert.equal(hits, 0);
  press(0);
  assert.equal(hits, 1);
  button.dispatchEvent(Object.assign(new Event("click"), { detail: 1 }));
  assert.equal(hits, 1);
  button.dispatchEvent(Object.assign(new Event("click"), { detail: 0 }));
  assert.equal(hits, 2);
});

test("rapid cue jumps stop the preceding voice and keep pause, volume, clock and end in sync", async t => {
  const {player, media, ctx} = fixture();
  t.after(() => player.resetCue());
  await player.prepare(async () => ({duration: 100}));
  await player.play();
  await player.cue(12.345);
  const first = player.node, stale = first.onended;
  assert.equal(first.offset, 12.345);
  assert.equal(media.paused, true);
  assert.equal(player.level.gain.value, .45);
  await player.cue(34);
  stale();
  assert.ok(first.stopped);
  assert.equal(player.node.offset, 34);
  ctx.currentTime += .5;
  player.pause();
  ctx.currentTime += 3;
  assert.equal(player.currentTime, 34.5);
  player.volume = .2;
  assert.equal(player.level.gain.value, .2);
  await player.play();
  assert.equal(player.node.offset, 34.5);
  player.currentTime = 77;
  assert.equal(player.node.offset, 77);
  player.node.onended();
  assert.ok(player.ended && player.paused);
  player.src = "other";
  assert.equal(player.buffer, null);
  assert.equal(player.currentTime, 0);
});

test("old decode cannot overwrite new media and failed decode falls back to native seek", async () => {
  const { player, media } = fixture();
  let release;
  const old = player.prepare(() => new Promise(resolve => { release = resolve; }));
  player.src = "other";
  release({ duration: 123 });
  await old;
  assert.equal(player.buffer, null);
  await player.prepare(async () => { throw new Error("unsupported"); });
  await player.cue(14.01);
  assert.equal(media.currentTime, 14.01);
  assert.equal(player.paused, false);
});
