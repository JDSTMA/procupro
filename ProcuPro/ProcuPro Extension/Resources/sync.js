// sync.js — ProcuPro — almacenamiento local (IndexedDB + chrome.storage).
// ProcuPro no tiene servidor: las causas nunca salen de este navegador.

const DB_NAME    = 'procupro_db';
const DB_VERSION = 1;
const STORE      = 'causas_local';

// ── IndexedDB ─────────────────────────────────────────────────────────────────
let _db = null;

function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess  = e => { _db = e.target.result; resolve(_db); };
    req.onerror    = e => reject(e.target.error);
  });
}

async function idbGetAll(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = e => resolve(e.target.result);
    req.onerror   = e => reject(e.target.error);
  });
}

async function idbPutAll(storeName, items) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    items.forEach(item => store.put(item));
    tx.oncomplete = resolve;
    tx.onerror    = e => reject(e.target.error);
  });
}

async function idbClear(storeName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = resolve;
    tx.onerror    = e => reject(e.target.error);
  });
}


async function loadCausas() {
  // 1. Leer desde IndexedDB (instantáneo)
  let items = await idbGetAll(STORE);
  return items;
}

async function loadCarpetas() {
  const r = await new Promise(resolve =>
    chrome.storage.local.get(['procupro_carpetas'], r => resolve(r))
  );
  return r.procupro_carpetas || [];
}

// ── Guardar ───────────────────────────────────────────────────────────────────
async function saveCausas(causas, carpetas) {
  // 1. Guardar en IndexedDB
  await idbClear(STORE);
  if (causas.length > 0) await idbPutAll(STORE, causas);

  // 2. Guardar carpetas en chrome.storage
  await new Promise(resolve =>
    chrome.storage.local.set({ procupro_carpetas: carpetas }, resolve)
  );

  // 3. Cache que lee el widget flotante de la OJV
  chrome.storage.local.set({
    procupro_causas_quick: causas
      .filter(c => c.estado !== 'archivada')
      .map(c => ({ id: c.id, rit: c.rit, año: c.año, caratula: c.caratula,
                   competencia: c.competencia, corte: c.corte, tribunal: c.tribunal,
                   tribunalValue: c.tribunalValue, tipoBusqueda: c.tipoBusqueda,
                   libro: c.libro, anio: c.anio, estado: c.estado,
                   updated_at: c.updated_at || null,
                   ultimaResolucion:      c.ultimaResolucion      || null,
                   resolucionesCuadernos: c.resolucionesCuadernos || null,
                   estadoProc:            c.estadoProc            || '',
                   resolucionUpdatedAt:   c.resolucionUpdatedAt   || null }))
  });
}
