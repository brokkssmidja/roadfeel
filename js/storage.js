/** Local IndexedDB. The backup file is the only way data leaves the phone. */

const DB_NAME = 'roadfeel';
const DB_VERSION = 1;
const STORES = ['profiles', 'segments', 'bumps', 'trips', 'meta'];

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (!db.objectStoreNames.contains(name)) {
          const keyPath = name === 'meta' ? 'key' : 'id';
          db.createObjectStore(name, { keyPath });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function getAll(storeName) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      }),
  );
}

export function putRecords(storeName, records) {
  if (!records || !records.length) return Promise.resolve();
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        for (const rec of records) store.put(rec);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('aborted'));
      }),
  );
}

export async function loadState() {
  const [profiles, segments, bumps, trips, metaRows] = await Promise.all([
    getAll('profiles'),
    getAll('segments'),
    getAll('bumps'),
    getAll('trips'),
    getAll('meta'),
  ]);
  const meta = Object.fromEntries(metaRows.map((row) => [row.key, row.value]));
  return {
    profiles,
    segments,
    bumps,
    trips,
    activeProfileId: meta.activeProfileId || null,
  };
}

export function saveActiveProfile(id) {
  return putRecords('meta', [{ key: 'activeProfileId', value: id }]);
}

export async function clearAll() {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORES, 'readwrite');
    for (const name of STORES) tx.objectStore(name).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('aborted'));
  });
}
