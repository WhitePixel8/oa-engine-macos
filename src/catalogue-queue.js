// One live request per track. A late response must belong to the current job.
export function createCatalogueQueue({ limit = 3, lookup, accept, valid, changed, failed }) {
  const waiting = new Map(), jobs = new Map();
  let running = 0, holds = 0;

  function cancel(id) {
    const job = jobs.get(id);
    if (!job) return;
    jobs.delete(id);
    waiting.delete(id);
    job.controller.abort();
    changed(job.item, "cancelled");
  }

  async function run(job) {
    const { id, item, controller } = job;
    const current = () => jobs.get(id) === job && valid(item);
    try {
      if (!current()) { await Promise.resolve(); return; }
      changed(item, "searching");
      const result = await lookup(item, controller.signal);
      if (current()) await accept(item, result);
    } catch (error) {
      if (current()) failed(item, error);
    } finally {
      running--;
      if (jobs.get(id) === job) {
        jobs.delete(id);
        changed(item, "finished");
      }
      pump();
    }
  }

  function pump() {
    while (!holds && running < limit && waiting.size) {
      const job = waiting.values().next().value;
      waiting.delete(job.id);
      running++;
      void run(job);
    }
  }

  return {
    // Let in-flight requests settle, but reserve resources for the local pass.
    hold() {
      holds++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds--;
        pump();
      };
    },
    get size() { return jobs.size; },
    has: id => jobs.has(id),
    enqueue(id, item) {
      if (jobs.has(id) || !valid(item)) return false;
      const job = { id, item, controller: new AbortController() };
      jobs.set(id, job);
      waiting.set(id, job);
      changed(item, "queued");
      pump();
      return true;
    },
    cancel,
    stop() { for (const id of [...jobs.keys()]) cancel(id); }
  };
}
