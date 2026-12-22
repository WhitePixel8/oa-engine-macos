const DATABASE_NAME = "the-roll-soundcheck";
const DATABASE_VERSION = 3;
const STORE_NAMES = ["tracks", "media", "playlists", "settings", "analysisCache"];

const desktopStores = new WeakSet();
const nativeStore = (db, store) => desktopStores.has(db) && ["media", "tracks", "playlists"].includes(store);
const writes = new Map();
async function request(store, op, id, record) {
  const response = await fetch("/api/mac/library", {
    method: "POST", headers: {"Content-Type":"application/json"},
    body: JSON.stringify({store, op, id, record})
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Library unavailable");
  return result;
}
async function media(op, id, file) {
  const response = await fetch("/api/mac/library?media=" + encodeURIComponent(id) + "&op=" + op,
    {method:"POST", body:file || ""});
  if (!response.ok) throw new Error("Audio storage failed: " + response.status);
  if (op === "read") return response.blob();
}
// One commit per burst of track changes. Same-track updates stay ordered with deletion.
const pending = [];
let batchTimer;
let flushing = false;
async function flushTracks() {
  if (flushing) return;
  flushing = true;
  try {
    while (pending.length) {
      const batch = pending.splice(0,64);
      try {
        await request("tracks","batch",null,batch.map(job => job.row));
        for (const job of batch) job.resolve();
      } catch (error) {
        // Isolate an oversized record without losing the other tracks.
        for (const job of batch) {
          try { await request("tracks","put",job.row.id,job.row); job.resolve(); }
          catch (failure) { job.reject(failure); }
        }
      }
    }
  } finally { flushing = false; }
}
function enqueueTrack(row) {
  return new Promise((resolve,reject) => {
    pending.push({row,resolve,reject});
    if (!flushing && pending.length === 1) batchTimer = setTimeout(flushTracks,4);
    if (!flushing && pending.length === 64) {
      clearTimeout(batchTimer);
      void flushTracks();
    }
  });
}
function ordered(store, id, operation) {
  const key = store + ":" + id;
  const next = (writes.get(key) || Promise.resolve()).catch(() => {}).then(operation);
  writes.set(key, next);
  return next.finally(() => { if (writes.get(key) === next) writes.delete(key); });
}

export function openLibraryStore(desktop = false) {
  if (!globalThis.indexedDB) return Promise.reject(new Error("IndexedDB недоступна в этом браузере."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      for (const name of STORE_NAMES) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: "id" });
      }
    };
    request.onsuccess = () => {
      if (desktop) desktopStores.add(request.result);
      resolve(request.result);
    };
    request.onerror = () => reject(request.error ?? new Error("Не удалось открыть локальную библиотеку."));
    request.onblocked = () => reject(new Error("База библиотеки занята другой вкладкой."));
  });
}

export function readRecords(database, storeName) {
  if (nativeStore(database, storeName)) return request(storeName, "all");
  return new Promise((resolve, reject) => {
    const request = database.transaction(storeName, "readonly").objectStore(storeName).getAll();
    request.onsuccess = () => resolve(request.result ?? []);
    request.onerror = () => reject(request.error ?? new Error("Не удалось прочитать библиотеку."));
  });
}

export function readRecordKeys(database, storeName) {
  if (nativeStore(database, storeName)) return request(storeName, "keys");
  return new Promise((resolve, reject) => {
    const request = database.transaction(storeName, "readonly").objectStore(storeName).getAllKeys();
    request.onsuccess = () => resolve(request.result ?? []);
    request.onerror = () => reject(request.error ?? new Error("Не удалось прочитать список файлов."));
  });
}

export function writeRecord(database, storeName, record) {
  if (nativeStore(database, storeName)) {
    const row = storeName === "media"
      ? {id:record.id, name:record.file.name, type:record.file.type, lastModified:record.file.lastModified}
      : structuredClone(record);
    return ordered(storeName,record.id,async () => {
      if (storeName === "media") await media("put",record.id,record.file);
      if (storeName === "tracks") await enqueueTrack(row);
      else await request(storeName,"put",record.id,row);
      return record;
    });
  }
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).put(record);
    transaction.oncomplete = () => resolve(record);
    transaction.onerror = () => reject(transaction.error ?? new Error("Не удалось сохранить локальную правку."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Сохранение было отменено."));
  });
}

export function removeRecord(database, storeName, id) {
  if (nativeStore(database, storeName)) return ordered(storeName,id,async () => {
    await request(storeName,"delete",id);
    if (storeName === "media") await media("delete",id);
  });
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Не удалось удалить запись."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Удаление было отменено."));
  });
}

export function readRecord(database, storeName, id) {
  if (nativeStore(database, storeName)) return request(storeName,"read",id).then(async row => {
    if (!row || storeName !== "media") return row;
    const blob = await media("read",id);
    return {id,file:new File([blob],row.name,{type:row.type,lastModified:row.lastModified})};
  });
  return new Promise((resolve, reject) => {
    const request = database.transaction(storeName, "readonly").objectStore(storeName).get(id);
    request.onsuccess = () => resolve(request.result ?? null);
    request.onerror = () => reject(request.error ?? new Error("Не удалось открыть запись."));
  });
}
