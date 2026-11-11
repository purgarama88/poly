import test from 'node:test';
import assert from 'node:assert/strict';
process.env.LOCAL_MEMORY_STORE = '1';

const { acquireLease, releaseLease, withLease } = await import('../lib/lease.mjs');
const { getVersionedJSON, setJSONIfNew, setJSONIfMatch } = await import('../lib/store.mjs');

test('uvjetni upis: create-once i ispravan ETag', async () => {
  assert.equal(await setJSONIfNew('lock/test-create', { n: 1 }), true);
  assert.equal(await setJSONIfNew('lock/test-create', { n: 2 }), false);
  const first = await getVersionedJSON('lock/test-create');
  assert.equal(first.value.n, 1);
  assert.equal(await setJSONIfMatch('lock/test-create', { n: 3 }, 'outdated'), false);
  assert.equal(await setJSONIfMatch('lock/test-create', { n: 4 }, first.etag), true);
  assert.equal((await getVersionedJSON('lock/test-create')).value.n, 4);
});

test('samo jedan paralelni proces može dobiti lease', async () => {
  const attempts = await Promise.all([
    acquireLease('lock/test-race', 30_000),
    acquireLease('lock/test-race', 30_000),
    acquireLease('lock/test-race', 30_000),
  ]);
  assert.equal(attempts.filter(Boolean).length, 1);
  await releaseLease(attempts.find(Boolean));
});

test('lease se oslobađa i nakon greške', async () => {
  await assert.rejects(
    () => withLease('lock/test-finally', 30_000, async () => { throw new Error('mock failure'); }),
    /mock failure/,
  );
  const lease = await acquireLease('lock/test-finally', 30_000);
  assert.ok(lease);
  assert.equal(await releaseLease(lease), true);
});

test('stari vlasnik ne može osloboditi tuđi lease', async () => {
  const first = await acquireLease('lock/test-owner', 10_000, 1000);
  assert.ok(first);
  const second = await acquireLease('lock/test-owner', 30_000, 12000);
  assert.ok(second);
  assert.equal(await releaseLease(first), false);
  assert.equal((await getVersionedJSON('lock/test-owner')).value.owner, second.owner);
  assert.equal(await releaseLease(second), true);
});

test('preview deploy ne smije pokrenuti pravo trgovanje', async () => {
  const previous = process.env.CONTEXT;
  process.env.CONTEXT = 'deploy-preview';
  try {
    const { executeApproved } = await import('../lib/trade.mjs');
    await assert.rejects(
      () => executeApproved('missing-market', 5, { tradingEnabled: true }),
      /samo u production kontekstu/,
    );
  } finally {
    if (previous === undefined) delete process.env.CONTEXT;
    else process.env.CONTEXT = previous;
  }
});
