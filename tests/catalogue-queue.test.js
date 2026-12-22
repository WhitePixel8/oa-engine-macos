import test from "node:test";
import assert from "node:assert/strict";
import { createCatalogueQueue } from "../src/catalogue-queue.js";

const tick = () => new Promise(resolve => setImmediate(resolve));
function setup() {
  const pending = [], answers = [], errors = [];
  const queue = createCatalogueQueue({
    limit: 2,
    valid: item => !item.deleted && !item.manual,
    lookup: (item, signal) => new Promise((resolve, reject) => pending.push({item, signal, resolve, reject})),
    changed() {},
    accept: (item, answer) => answers.push([item.id, answer]),
    failed: (item, error) => errors.push(error.message)
  });
  return { queue, answers, errors, pending };
}
test("late catalogue answers follow tracks, not positions, and failures free a slot", async () => {
  const { queue, answers, pending, errors } = setup();
  for (const id of [1,2,3,4]) queue.enqueue(id, {id});
  assert.equal(queue.enqueue(1, {id:1}), false);
  assert.equal(pending.length, 2);
  pending[1].resolve("Disco");
  await tick();
  pending[2].reject(Error("timeout"));
  await tick();
  pending[3].resolve("Latin");
  pending[0].resolve("Funk");
  await tick();
  assert.deepEqual(answers, [[2,"Disco"],[4,"Latin"],[1,"Funk"]]);
  assert.deepEqual(errors, ["timeout"]);
  assert.equal(queue.size, 0);
});
test("edits, removal and superseded jobs reject late answers", async () => {
  const {queue,pending,answers} = setup();
  for (const id of [1,2,3]) queue.enqueue(id,{id});
  pending[0].item.manual = true;
  pending[1].item.deleted = true;
  pending[0].resolve("late");
  pending[1].resolve("late");
  await tick();
  queue.cancel(3);
  queue.enqueue(3,{id:3});
  pending[2].resolve("stale");
  pending[3].resolve("fresh");
  await tick();
  assert.deepEqual(answers, [[3,"fresh"]]);
});
test("stop discards queued and in-flight work", async () => {
  const {queue,pending,answers} = setup();
  for (const id of [1,2,3]) queue.enqueue(id,{id});
  queue.stop();
  pending.forEach(job => { assert.ok(job.signal.aborted); job.resolve("late"); });
  await tick();
  assert.equal(pending.length,2);
  assert.equal(queue.size,0);
  assert.deepEqual(answers,[]);
});

test("local passes defer all online sources and recheck edits before lookup", async () => {
  const { queue, pending, answers } = setup();
  const release = queue.hold(), finish = queue.hold();
  const edited = {id:1};
  queue.enqueue(1, edited);
  queue.enqueue(2, {id:2});
  edited.manual = true;
  release();
  release();
  await tick();
  assert.equal(pending.length, 0);
  finish();
  await tick();
  assert.deepEqual(pending.map(p => p.item.id), [2]);
  pending[0].resolve("House");
  await tick();
  assert.deepEqual(answers, [[2, "House"]]);
  assert.equal(queue.size, 0);
});

test("stop discards deferred searches without disabling future batches", () => {
  const { queue, pending } = setup();
  const release = queue.hold();
  queue.enqueue(1, {id:1});
  queue.stop();
  release();
  assert.equal(pending.length, 0);
  queue.enqueue(2, {id:2});
  assert.equal(pending.length, 1);
  queue.stop();
});
