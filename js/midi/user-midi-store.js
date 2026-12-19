/**
 * Browser-Native IndexedDB User MIDI Persistence Module
 * Stores user-imported `.mid` / `.midi` files (metadata + raw ArrayBuffer)
 * locally in IndexedDB with deduplication and graceful degradation in
 * private/restricted/quota-exceeded environments.
 */

export const DB_NAME = 'quyin_3d_workshop_v1';
export const DB_VERSION = 1;
export const STORE_NAME = 'user_midis';

let dbPromise = null;

function stripMidiExt(fileName) {
  return String(fileName || '').replace(/\.(?:midi?|smf)$/i, '').trim() || '未命名曲目';
}

function generateMidiId() {
  return `umid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function cloneArrayBuffer(input) {
  if (input instanceof ArrayBuffer) {
    return input.slice(0);
  }
  if (ArrayBuffer.isView(input) && input.buffer instanceof ArrayBuffer) {
    return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
  }
  return null;
}

function classifyIdbError(err) {
  const name = String(err?.name || '');
  const message = String(err?.message || '');
  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(name) ||
    /quota/i.test(message)
  ) {
    return 'quota';
  }
  return 'unavailable';
}

function toMeta(rec) {
  if (!rec || typeof rec !== 'object') return null;
  return {
    id: rec.id,
    title: rec.title,
    fileName: rec.fileName,
    savedAt: rec.savedAt,
    bpm: rec.bpm,
    beatsPerBar: rec.beatsPerBar,
    keySig: rec.keySig,
    durationMs: rec.durationMs,
    inst: rec.inst,
    sizeBytes: rec.sizeBytes
  };
}

function normalizePositiveNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function normalizeNonNegativeNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function openDb() {
  if (dbPromise) return dbPromise;

  const p = new Promise((resolve, reject) => {
    let idb;
    try {
      idb = typeof globalThis !== 'undefined' ? globalThis.indexedDB : undefined;
    } catch (err) {
      reject(err);
      return;
    }
    if (!idb || typeof idb.open !== 'function') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }

    let req;
    try {
      req = idb.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }

    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      const store = db.objectStoreNames.contains(STORE_NAME)
        ? event.target.transaction.objectStore(STORE_NAME)
        : db.createObjectStore(STORE_NAME, { keyPath: 'id' });

      if (!store.indexNames.contains('savedAt')) {
        store.createIndex('savedAt', 'savedAt', { unique: false });
      }
      if (!store.indexNames.contains('fileName')) {
        store.createIndex('fileName', 'fileName', { unique: false });
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try { db.close(); } catch {}
        if (dbPromise === p) dbPromise = null;
      };
      db.onclose = () => {
        if (dbPromise === p) dbPromise = null;
      };
      resolve(db);
    };

    req.onerror = () => {
      if (dbPromise === p) dbPromise = null;
      reject(req.error || new Error('IndexedDB open failed'));
    };

    req.onblocked = () => {
      if (dbPromise === p) dbPromise = null;
      reject(new Error('IndexedDB open blocked'));
    };
  });

  dbPromise = p;
  p.catch(() => {
    if (dbPromise === p) dbPromise = null;
  });
  return p;
}

function resetIfClosedError(err) {
  if (err?.name === 'InvalidStateError') {
    dbPromise = null;
  }
}

function runTransaction(db, mode, executor) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let resultValue;
    let tx;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      resetIfClosedError(err);
      reject(err);
    };

    try {
      tx = db.transaction(STORE_NAME, mode);
    } catch (err) {
      fail(err);
      return;
    }

    const store = tx.objectStore(STORE_NAME);

    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(resultValue);
    };
    tx.onerror = () => {
      fail(tx.error || new Error('IndexedDB transaction error'));
    };
    tx.onabort = () => {
      fail(tx.error || new Error('IndexedDB transaction aborted'));
    };

    try {
      executor(store, tx, (val) => {
        resultValue = val;
      }, fail);
    } catch (err) {
      try { tx.abort(); } catch {}
      fail(err);
    }
  });
}

/**
 * List all saved user MIDI metadata records sorted by savedAt descending.
 * Strips raw `buffer` from returned items to keep RAM lean.
 * Never rejects; resolves `{ available: false, items: [] }` if IndexedDB is unavailable.
 * @returns {Promise<{ available: boolean, items: Array<object> }>}
 */
export async function listUserMidis() {
  try {
    const db = await openDb();
    const items = await runTransaction(db, 'readonly', (store, _tx, setResult, fail) => {
      const list = [];
      const source = store.indexNames.contains('savedAt')
        ? store.index('savedAt')
        : store;
      const req = source.openCursor(null, 'prev');
      req.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          const meta = toMeta(cursor.value);
          if (meta) list.push(meta);
          cursor.continue();
        } else {
          list.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
          setResult(list);
        }
      };
      req.onerror = () => fail(req.error || new Error('Failed to read user MIDI list'));
    });
    return { available: true, items: Array.isArray(items) ? items : [] };
  } catch {
    return { available: false, items: [] };
  }
}

/**
 * Save (or deduplicate-update by fileName + identical content) a user MIDI file in IndexedDB.
 * Clones `buffer` via `slice(0)` so caller buffers are never detached.
 * Never throws; degrades gracefully on SecurityError / QuotaExceededError / InvalidStateError.
 * @param {object} payload
 * @returns {Promise<{ persisted: boolean, updated: boolean, reason?: 'quota' | 'unavailable', record: object }>}
 */
export async function saveUserMidi({
  title,
  fileName,
  bpm,
  beatsPerBar,
  keySig,
  durationMs,
  inst,
  sizeBytes,
  restore=false,
  buffer
} = {}) {
  const safeFileName = String(fileName || '').trim() || 'untitled.mid';
  const defaultTitle = stripMidiExt(safeFileName);
  const safeTitle = String(title || '').trim() || defaultTitle;
  const clonedBuffer = cloneArrayBuffer(buffer);
  const finalSizeBytes = clonedBuffer
    ? clonedBuffer.byteLength
    : normalizeNonNegativeNumber(sizeBytes, 0);
  const now = Date.now();
  const safeBpm = normalizePositiveNumber(bpm, 120);
  const safeBeatsPerBar = normalizePositiveNumber(beatsPerBar, 4);
  const safeKeySig = typeof keySig === 'string' && keySig.trim() ? keySig.trim() : 'C';
  const safeDurationMs = normalizeNonNegativeNumber(durationMs, 0);
  const safeInst = typeof inst === 'string' && inst.trim() ? inst.trim() : 'piano';

  const ephemeralMeta = {
    id: generateMidiId(),
    title: safeTitle,
    fileName: safeFileName,
    savedAt: now,
    bpm: safeBpm,
    beatsPerBar: safeBeatsPerBar,
    keySig: safeKeySig,
    durationMs: safeDurationMs,
    inst: safeInst,
    sizeBytes: finalSizeBytes
  };

  if (!clonedBuffer) {
    return {
      persisted: false,
      updated: false,
      reason: 'unavailable',
      record: ephemeralMeta
    };
  }

  try {
    const db = await openDb();
    const outcome = await runTransaction(db, 'readwrite', (store, _tx, setResult, fail) => {
      const lookupReq = store.indexNames.contains('fileName')
        ? store.index('fileName').getAll(IDBKeyRange.only(safeFileName))
        : store.getAll();

      lookupReq.onerror = () => fail(lookupReq.error || new Error('Failed to check existing user MIDIs'));
      lookupReq.onsuccess = () => {
        const candidates = Array.isArray(lookupReq.result) ? lookupReq.result : [];
        const incoming = new Uint8Array(clonedBuffer);
        const existing = candidates.find(
          (rec) => rec && rec.fileName === safeFileName && rec.sizeBytes === finalSizeBytes &&
            rec.buffer instanceof ArrayBuffer && rec.buffer.byteLength === finalSizeBytes &&
            new Uint8Array(rec.buffer).every((b, i) => b === incoming[i])
        );

        let recordToStore;
        let updated = false;

        if(existing && restore) {
          setResult({persisted:true,updated:true,record:toMeta(existing)});
          return;
        }
        if (existing) {
          updated = true;
          const existingTitle = typeof existing.title === 'string' ? existing.title.trim() : '';
          const finalTitle = (existingTitle && existingTitle !== defaultTitle)
            ? existingTitle
            : (safeTitle || existingTitle || defaultTitle);

          recordToStore = {
            id: existing.id,
            title: finalTitle,
            fileName: safeFileName,
            savedAt: now,
            bpm: safeBpm,
            beatsPerBar: safeBeatsPerBar,
            keySig: safeKeySig,
            durationMs: safeDurationMs,
            inst: safeInst,
            sizeBytes: finalSizeBytes,
            buffer: clonedBuffer
          };
        } else {
          recordToStore = {
            ...ephemeralMeta,
            buffer: clonedBuffer
          };
        }

        const putReq = store.put(recordToStore);
        putReq.onerror = () => fail(putReq.error || new Error('Failed to save user MIDI'));
        putReq.onsuccess = () => {
          setResult({
            persisted: true,
            updated,
            record: toMeta(recordToStore)
          });
        };
      };
    });

    return outcome || {
      persisted: false,
      updated: false,
      reason: 'unavailable',
      record: ephemeralMeta
    };
  } catch (err) {
    return {
      persisted: false,
      updated: false,
      reason: classifyIdbError(err),
      record: ephemeralMeta
    };
  }
}

/**
 * Retrieve a full user MIDI record by ID, including a cloned `buffer: ArrayBuffer`.
 * Never rejects; returns `null` if not found or if IndexedDB is unavailable.
 * @param {string} id
 * @returns {Promise<object | null>}
 */
export async function getUserMidi(id) {
  if (!id || typeof id !== 'string') return null;
  try {
    const db = await openDb();
    const rec = await runTransaction(db, 'readonly', (store, _tx, setResult, fail) => {
      const req = store.get(id);
      req.onsuccess = () => setResult(req.result || null);
      req.onerror = () => fail(req.error || new Error('Failed to load user MIDI'));
    });
    if (!rec) return null;
    const clonedBuffer = cloneArrayBuffer(rec.buffer);
    if (!clonedBuffer) return null;
    return {
      ...toMeta(rec),
      sizeBytes: clonedBuffer.byteLength,
      buffer: clonedBuffer
    };
  } catch {
    return null;
  }
}

/**
 * Rename a saved user MIDI track by ID. Trims `newTitle` and rejects empty names cleanly.
 * Never rejects; returns `{ ok: false, reason }` on failure.
 * @param {string} id
 * @param {string} newTitle
 * @returns {Promise<{ ok: boolean, record?: object, reason?: string }>}
 */
export async function renameUserMidi(id, newTitle) {
  if (!id || typeof id !== 'string') {
    return { ok: false, reason: 'invalid_id' };
  }
  const trimmed = typeof newTitle === 'string' ? newTitle.trim() : '';
  if (!trimmed) {
    return { ok: false, reason: 'empty_title' };
  }

  try {
    const db = await openDb();
    const result = await runTransaction(db, 'readwrite', (store, _tx, setResult, fail) => {
      const getReq = store.get(id);
      getReq.onerror = () => fail(getReq.error || new Error('Failed to read user MIDI for rename'));
      getReq.onsuccess = () => {
        const existing = getReq.result;
        if (!existing) {
          setResult({ ok: false, reason: 'not_found' });
          return;
        }
        const updated = {
          ...existing,
          title: trimmed
        };
        const putReq = store.put(updated);
        putReq.onerror = () => fail(putReq.error || new Error('Failed to update user MIDI title'));
        putReq.onsuccess = () => {
          setResult({ ok: true, record: toMeta(updated) });
        };
      };
    });
    return result || { ok: false, reason: 'unavailable' };
  } catch (err) {
    return { ok: false, reason: classifyIdbError(err) };
  }
}

/**
 * Delete a saved user MIDI track by ID.
 * Never rejects; returns `{ ok: false, reason }` on failure.
 * @param {string} id
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function deleteUserMidi(id) {
  if (!id || typeof id !== 'string') {
    return { ok: false, reason: 'invalid_id' };
  }

  try {
    const db = await openDb();
    await runTransaction(db, 'readwrite', (store, _tx, setResult, fail) => {
      const req = store.delete(id);
      req.onerror = () => fail(req.error || new Error('Failed to delete user MIDI'));
      req.onsuccess = () => setResult(true);
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: classifyIdbError(err) };
  }
}
