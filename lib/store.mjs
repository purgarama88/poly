import { getStore, getDeployStore } from '@netlify/blobs';

// Na Netlifyju podaci idu u Netlify Blobs.
// Lokalno (testovi, LOCAL_MEMORY_STORE=1) koristi se memorija.
const mem = new Map();
let memoryRevision = 0;
const memVersions = new Map();
const saveMemory = (key, value) => {
  mem.set(key, structuredClone(value));
  const etag = `local-${++memoryRevision}`;
  memVersions.set(key, etag);
  return { modified: true, etag };
};
const memoryStore = {
  async get(key) { return mem.has(key) ? structuredClone(mem.get(key)) : null; },
  async setJSON(key, val, options = {}) {
    if (options.onlyIfNew && mem.has(key)) return { modified: false };
    if (options.onlyIfMatch && memVersions.get(key) !== options.onlyIfMatch) return { modified: false };
    return saveMemory(key, val);
  },
  async getWithMetadata(key) {
    if (!mem.has(key)) return null;
    return { data: structuredClone(mem.get(key)), etag: memVersions.get(key), metadata: {} };
  },
  async delete(key) { mem.delete(key); memVersions.delete(key); },
  async list({ prefix = '' } = {}) {
    return { blobs: [...mem.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) };
  },
};

let store;
function s() {
  if (store) return store;
  store = process.env.LOCAL_MEMORY_STORE === '1'
    ? memoryStore
    : (process.env.CONTEXT && process.env.CONTEXT !== 'production'
      ? getDeployStore({ name: 'polypredict', consistency: 'strong' })
      : getStore({ name: 'polypredict', consistency: 'strong' }));
  return store;
}

export async function getJSON(key) {
  const st = s();
  if (st === memoryStore) return st.get(key);
  return st.get(key, { type: 'json' });
}
export const setJSON = (key, val) => s().setJSON(key, val);

// Netlify Blobs conditional writes are atomic per key, not multi-key transactions.
// Treat a missing ETag as a failed claim (fail closed on ambiguous provider response).
const confirmed = (result) => result?.modified === true && Boolean(result.etag);
export async function setJSONIfNew(key, value) {
  return confirmed(await s().setJSON(key, value, { onlyIfNew: true }));
}
export async function setJSONIfMatch(key, value, etag) {
  if (!etag) return false;
  return confirmed(await s().setJSON(key, value, { onlyIfMatch: etag }));
}
export async function getVersionedJSON(key) {
  const result = await s().getWithMetadata(key, { type: 'json' });
  return result ? { value: result.data, etag: result.etag } : null;
}
export const del = (key) => s().delete(key);

export async function listKeys(prefix) {
  const { blobs } = await s().list({ prefix });
  return blobs.map((b) => b.key);
}

export async function listJSON(prefix) {
  const keys = await listKeys(prefix);
  const out = [];
  // u manjim serijama da ne preopteretimo Blobs
  for (let i = 0; i < keys.length; i += 20) {
    const part = await Promise.all(keys.slice(i, i + 20).map((k) => getJSON(k)));
    out.push(...part.filter(Boolean));
  }
  return out;
}

export const marketKey = (id) => `market/${id}`;
export const tradeKey = (id, ts = Date.now()) => `trade/${new Date(ts).toISOString().replace(/[:.]/g, '-')}-${id}`;
