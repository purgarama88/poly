import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const start = html.indexOf('  function estimateScanRemaining(');
const end = html.indexOf('\n  function renderScan()', start);
assert.ok(start > 0 && end > start, 'ETA helper must exist in the dashboard');
const estimate = runInNewContext(html.slice(start, end) + '\nestimateScanRemaining', { Date, Number, Math, String });

test('dashboard prikazuje status i preostalo vrijeme', () => {
  for (const id of ['scanStatus', 'scanTimer', 'scanEta', 'scanElapsed', 'scanBar']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /● SKENIRANJE/);
});

test('dashboard zadržava postojeće rezultate kada skeniranje nema novih analiza', () => {
  assert.match(html, /nema novih analiza\. Prikazani su postojeći rezultati\./);
});

test('ETA se smanjuje za aktivno skeniranje', () => {
  const startedAt = new Date(0).toISOString();
  const p = { state: 'running', phase: 'AI analiza 1', startedAt, maxAnalyses: 6, deadlineMs: 840000, attempted: 1 };
  const a = estimate(p, 10_000);
  const b = estimate(p, 60_000);
  assert.ok(a > b && b > 0);
});

test('ETA nije prikazan za završeno ili prekoračeno skeniranje', () => {
  const p = { state: 'finished', startedAt: new Date(0).toISOString(), deadlineMs: 120000 };
  assert.equal(estimate(p, 1000), null);
  assert.equal(estimate({ ...p, state: 'running' }, 130000), null);
});
