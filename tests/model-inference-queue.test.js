import assert from "node:assert/strict";
import test from "node:test";
import { runExclusiveModelInference } from "../src/model-inference-queue.js";

test("heavy model inference runs one job at a time", async () => {
  const order = [];
  const run = (name, delay) => runExclusiveModelInference(async () => {
    order.push(name + "-start");
    await new Promise((resolve) => setTimeout(resolve, delay));
    order.push(name + "-end");
  });
  await Promise.all([run("first", 10), run("second", 1)]);
  assert.deepEqual(order, ["first-start", "first-end", "second-start", "second-end"]);
});
