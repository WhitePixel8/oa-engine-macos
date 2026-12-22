import test from "node:test";
import assert from "node:assert/strict";
import { readRecordKeys } from "../src/library-store.js";

test("record key listing reads media IDs without fetching stored audio blobs", async () => {
  const keys = ["track-1", "track-2"];
  const store = {
    getAllKeys() {
      const request = {};
      queueMicrotask(() => {
        request.result = keys;
        request.onsuccess();
      });
      return request;
    },
    getAll() {
      throw new Error("Audio records must not be fetched when listing keys.");
    }
  };
  const database = {
    transaction(storeName, mode) {
      assert.equal(storeName, "media");
      assert.equal(mode, "readonly");
      return { objectStore: () => store };
    }
  };

  assert.deepEqual(await readRecordKeys(database, "media"), keys);
});

test("desktop batches preserve same-id edits, deletion and error fallback", async () => {
  const {openLibraryStore,writeRecord,removeRecord} = await import("../src/library-store.js");
  const oldFetch = globalThis.fetch;
  const oldDb = globalThis.indexedDB;
  const data = new Map();
  const batches = [];
  globalThis.indexedDB = {open(){const req={result:{}};queueMicrotask(()=>req.onsuccess());return req;}};
  globalThis.fetch = async (_,opts) => {
    const {op,id,record} = JSON.parse(opts.body);
    if(op==="batch"){
      batches.push(record.length);
      if(batches.length===2) throw Error("retry");
      for(const row of record)data.set(row.id,row.value);
    }else if(op==="put")data.set(id,record.value);
    else if(op==="delete")data.delete(id);
    return {ok:true,json:async()=>true};
  };
  try {
    const db=await openLibraryStore(true);
    const jobs=Array.from({length:130},(_,i)=>writeRecord(db,"tracks",{id:String(i),value:i}));
    jobs.push(writeRecord(db,"tracks",{id:"2",value:500}),removeRecord(db,"tracks","1"));
    await Promise.all(jobs);
    assert.equal(data.size,129);
    assert.equal(data.get("2"),500);
    assert.equal(data.has("1"),false);
    assert.equal(data.get("84"),84);
    assert.equal(Math.max(...batches),64);
  } finally {globalThis.fetch=oldFetch; globalThis.indexedDB=oldDb;}
});
