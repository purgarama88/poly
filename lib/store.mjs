import { getStore } from '@netlify/blobs';

// Na Netlifyju podaci idu u Netlify Blobs.
// Lokalno (testovi, LOCAL_MEMORY_STORE=1) koristi se memorija.
const mem = new Map();
const memoryStore = {
  async get(key) { return mem.has(key) ? structuredClone(mem.get(key)) : null; },
  async setJSON(key, val) { mem.set(key, structuredClone(val)); },
  async delete(key) { mem.delete(key); },
  async list({ prefix = '' } = {}) {
    return { blobs: [...mem.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) };
  },
};

let store;
function s() {
  if (store) return store;
  store = process.env.LOCAL_MEMORY_STORE === '1'
    ? memoryStore
    : getStore({ name: 'polypredict', consistency: 'strong' });
  return store;
}

export async function getJSON(key) {
  const st = s();
  if (st === memoryStore) return st.get(key);
  return st.get(key, { type: 'json' });
}
export const setJSON = (key, val) => s().setJSON(key, val);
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
