import { randomUUID } from 'node:crypto';
import { getVersionedJSON, setJSONIfMatch, setJSONIfNew } from './store.mjs';

// Best-effort bounded lease for short-running operations. A lost lease stops
// protection when its deadline expires: do not use this as a financial transaction DB.
export async function acquireLease(key, ttlMs, now = Date.now()) {
  const owner = randomUUID();
  const value = { owner, at: now, expiresAt: now + ttlMs };
  const current = await getVersionedJSON(key);
  const acquired = current
    ? Number(current.value?.expiresAt) <= now && await setJSONIfMatch(key, value, current.etag)
    : await setJSONIfNew(key, value);
  if (!acquired) return null;
  const written = await getVersionedJSON(key);
  if (!written || written.value?.owner !== owner || !written.etag) {
    throw new Error('Ne mogu potvrditi zaključavanje; operacija je prekinuta.');
  }
  return { key, owner, etag: written.etag };
}

export async function releaseLease(lease) {
  if (!lease) return false;
  // CAS ensures an old worker never unlocks a newer worker's lease.
  return setJSONIfMatch(lease.key, { owner: lease.owner, at: 0, expiresAt: 0 }, lease.etag);
}

export async function withLease(key, ttlMs, task) {
  const lease = await acquireLease(key, ttlMs);
  if (!lease) throw new Error('Druga operacija je u tijeku. Pokušaj ponovo.');
  try {
    return await task();
  } finally {
    const released = await releaseLease(lease);
    if (!released) console.warn('Lease nije oslobođen ili je istekao:', key);
  }
}
