let inferenceTail = Promise.resolve();

export async function runExclusiveModelInference(operation) {
  let release;
  const previous = inferenceTail;
  inferenceTail = new Promise((resolve) => { release = resolve; });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
}
