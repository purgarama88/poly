import { getStore, getDeployStore } from '@netlify/blobs';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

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

const localDir = join(process.cwd(), '.local-data');
const fileName = (key) => join(localDir, encodeURIComponent(key) + '.json');
const fileStore = {
  async get(key) {
    try {
      const wrapper = JSON.parse(await readFile(fileName(key), 'utf8'));
      return structuredClone(wrapper.data);
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  },
  async setJSON(key, val, options = {}) {
    await mkdir(localDir, { recursive: true });
    let current = null;
    try { current = JSON.parse(await readFile(fileName(key), 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (options.onlyIfNew && current) return { modified: false };
    if (options.onlyIfMatch && current?.etag !== options.onlyIfMatch) return { modified: false };
    const result = { data: structuredClone(val), etag: `local-file-${randomUUID()}` };
    await writeFile(fileName(key), JSON.stringify(result), 'utf8');
    return { modified: true, etag: result.etag };
  },
  async getWithMetadata(key) {
    try {
      const wrapper = JSON.parse(await readFile(fileName(key), 'utf8'));
      return { data: structuredClone(wrapper.data), etag: wrapper.etag, metadata: {} };
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  },
  async delete(key) { try { await unlink(fileName(key)); } catch (e) { if (e.code !== 'ENOENT') throw e; } },
  async list({ prefix = '' } = {}) {
    let names = [];
    try { names = await readdir(localDir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return { blobs: names.filter((name) => name.endsWith('.json')).map((name) => {
      const key = decodeURIComponent(name.slice(0, -5));
      return { key };
    }).filter(({ key }) => key.startsWith(prefix)) };
  },
};

let store;
export function configuredStoreName() {
  return process.env.DEMO_MODE === 'true'
    ? (process.env.DEMO_STORE_NAME || 'polypredict-demo')
    : 'polypredict';
}

function s() {
  if (store) return store;
  const deployed = ['production', 'deploy-preview', 'branch-deploy'].includes(process.env.CONTEXT)
    || Boolean(process.env.DEPLOY_ID && process.env.DEPLOY_ID !== '0');
  const localFile = process.env.LOCAL_FILE_STORE === '1' && !deployed;
  const localMemory = process.env.LOCAL_MEMORY_STORE === '1' && !deployed;
  const blobName = configuredStoreName();
  store = localFile
    ? fileStore
    : localMemory
      ? memoryStore
    : (process.env.CONTEXT && process.env.CONTEXT !== 'production'
      ? getDeployStore({ name: blobName, consistency: 'strong' })
      : getStore({ name: blobName, consistency: 'strong' }));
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
