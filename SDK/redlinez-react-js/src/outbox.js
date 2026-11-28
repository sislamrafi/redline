// Offline outbox. Every submission is written here first and removed only after the server has
// acknowledged it, so nothing is lost when the Redlinez server is down, unreachable or the tab is
// closed mid-send. Storage is IndexedDB (screenshots are too large for localStorage); when the
// browser offers no IndexedDB (some private modes) the outbox lives in memory for this page.
//
// Each item carries a clientId. The server ignores a second submission with the same clientId, so
// a retry after a lost acknowledgement never creates a duplicate.

const DB_NAME = 'redlinez';
const STORE = 'outbox';

export function memoryBackend() {
  const items = new Map();
  return {
    kind: 'memory',
    async put(item) { items.set(item.clientId, structuredClone(item)); },
    async get(id) { const v = items.get(id); return v ? structuredClone(v) : undefined; },
    async delete(id) { items.delete(id); },
    async all() { return [...items.values()].map((v) => structuredClone(v)); },
  };
}

function promisify(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function indexedDbBackend(idb = globalThis.indexedDB) {
  if (!idb) throw new Error('IndexedDB is not available');
  const open = idb.open(DB_NAME, 1);
  open.onupgradeneeded = () => {
    if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE, { keyPath: 'clientId' });
  };
  const db = await promisify(open);
  const tx = (mode, fn) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    return new Promise((resolve, reject) => {
      t.oncomplete = () => resolve(out?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('IndexedDB transaction aborted'));
    });
  };
  return {
    kind: 'indexeddb',
    put: (item) => tx('readwrite', (s) => s.put(item)),
    get: (id) => tx('readonly', (s) => s.get(id)),
    delete: (id) => tx('readwrite', (s) => s.delete(id)),
    all: () => tx('readonly', (s) => s.getAll()),
    close: () => db.close(),
  };
}

/** Try IndexedDB, fall back to memory. */
export async function openBackend() {
  try { return await indexedDbBackend(); } catch { return memoryBackend(); }
}

export const newClientId = () =>
  globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

/**
 * Classify a send attempt:
 *   { ok: true, result }        acknowledged → remove from the outbox
 *   { ok: false, retry: 'soon' }  network error, timeout, 5xx, 429 → retry with backoff
 *   { ok: false, retry: 'later' } the server refused it (4xx) → keep, retry rarely (config may get fixed)
 */
export function classifyResponse(status, body) {
  if (status >= 200 && status < 300) return { ok: true, result: body };
  if (status === 0 || status === 408 || status === 429 || status >= 500) return { ok: false, retry: 'soon', error: body?.error || `HTTP ${status || 'network error'}` };
  return { ok: false, retry: 'later', error: body?.error || `HTTP ${status}` };
}

export function nextDelay(attempts, retry) {
  if (retry === 'later') return 60 * 60 * 1000;
  return Math.min(5 * 60 * 1000, 5000 * 2 ** Math.max(0, attempts - 1));
}

/**
 * createOutbox({ backend, send, now, onChange })
 *   send(payload) → Promise<{ ok, result?, retry?, error? }>
 */
export function createOutbox({ backend, send, now = () => Date.now(), onChange = () => {} }) {
  let flushing = null;

  async function add(payload) {
    const item = { clientId: payload.clientId || newClientId(), payload: { ...payload }, createdAt: now(), attempts: 0, nextTry: 0, lastError: null };
    item.payload.clientId = item.clientId;
    await backend.put(item);
    onChange();
    return item;
  }

  async function list() {
    return (await backend.all()).sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Send everything due (or everything, with force). Resolves to { sent: [{clientId, result}], failed, left }. */
  function flush({ force = false } = {}) {
    if (flushing) return flushing; // one flush at a time on this page
    flushing = (async () => {
      const sent = [];
      let failed = 0;
      try {
        for (const item of await list()) {
          if (!force && item.nextTry > now()) continue;
          let outcome;
          try { outcome = await send(item.payload); } catch (e) { outcome = { ok: false, retry: 'soon', error: e?.message || String(e) }; }
          if (outcome.ok) {
            await backend.delete(item.clientId); // only now, after the acknowledgement
            sent.push({ clientId: item.clientId, result: outcome.result });
          } else {
            failed++;
            const attempts = item.attempts + 1;
            await backend.put({ ...item, attempts, lastError: outcome.error || null, nextTry: now() + nextDelay(attempts, outcome.retry) });
            if (outcome.retry === 'soon') break; // the server is unreachable: no point trying the rest now
          }
        }
      } finally {
        flushing = null;
      }
      const left = (await backend.all()).length;
      onChange();
      return { sent, failed, left };
    })();
    return flushing;
  }

  return { add, list, flush, count: async () => (await backend.all()).length, backend };
}
