import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { paperSummary, getPaperPortfolio, placePaperOrder, refreshPaperQuotes } from '../lib/paper.mjs';
import { setJSON, getJSON } from '../lib/store.mjs';

process.env.LOCAL_MEMORY_STORE = '1';
process.env.TRADING_ENABLED = 'false';

const now = new Date().toISOString();
const future = new Date(Date.now() + 7 * 864e5).toISOString();
const cfg = { oppMaxAgeHours: 12, maxSlippage: 0.02, tradingEnabled: false };

function market(id, side = 'YES') {
  return {
    id, status: 'open', question: 'Test market ' + id,
    url: 'https://polymarket.com/event/test', category: 'economy',
    tokenYes: 'test-Y-' + id, tokenNo: 'test-N-' + id,
    endDate: future, analyzedAt: now,
    risk: { level: 'low', score: 23 },
    signal: { side, stakeUsd: 5, ask: side === 'YES' ? 0.4 : 0.6, edge: 0.2, prob: side === 'YES' ? 0.6 : 0.8 },
  };
}

test('prazan portfelj: stanje je 1000, sve metrike 0, nema lažne povijesti', () => {
  const p = paperSummary([], [], {});
  assert.equal(p.kpis.equity, 1000);
  assert.equal(p.kpis.balance, 1000);
  assert.equal(p.kpis.totalPnl, 0);
  assert.equal(p.kpis.winRate, null);
  assert.deepEqual(p.equityHistory, []);
});

test('paper orderbook provjera, potvrda i paralelna zaštita', async () => {
  const orig = globalThis.fetch;
  const m = market('paper-new');
  await setJSON('market/' + m.id, m);
  let books = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    assert.match(url, /clob.polymarket.com\/book/);
    books++;
    return new Response(JSON.stringify({
      asks: [{ price: '0.4', size: '100' }],
      bids: [{ price: '0.38', size: '100' }],
      tick_size: '0.01', min_order_size: '5',
    }), { status: 200 });
  };
  try {
    const result = await Promise.allSettled([
      placePaperOrder(m.id, 5, cfg),
      placePaperOrder(m.id, 5, cfg),
    ]);
    assert.equal(result.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(result.filter(r => r.status === 'rejected').length, 1);
    const o = result.find(r => r.status === 'fulfilled').value.order;
    assert.equal(o.mode, 'paper');
    assert.equal(o.usd, 5);
    assert.equal(o.entryPrice, 0.4);
    assert.equal(o.shares, 12.5);
    assert.equal(books, 1, 'samo potvrđen zahtjev provjerava orderbook');
    const p = await getPaperPortfolio();
    assert.equal(p.kpis.balance, 995);
    assert.equal(p.kpis.equity, 1000, 'bez bid cijene portfelj koristi jasno označenu osnovicu');
    assert.equal(p.kpis.unpricedCount, 1);
    assert.equal(p.positions[0].valuation, 'cost-basis');
    await assert.rejects(placePaperOrder(m.id, 5, cfg), /već postoji/);
    const update = await refreshPaperQuotes();
    assert.equal(update.refreshed, 1);
    assert.equal(update.portfolio.kpis.equity, 999.75);
    assert.equal(update.portfolio.positions[0].valuation, 'bid');
    assert.equal(update.portfolio.positions[0].pnl, -0.25);
    assert.ok(update.portfolio.equityHistory.length >= 2);
  } finally { globalThis.fetch = orig; }
});

test('portfolio obračunava isplate za YES i NO te razlikuje realizirani i nerealizirani P&L', () => {
  const orders = [
    { marketId: 'win', side: 'YES', shares: 10, usd: 4, entryPrice: 0.4, openedAt: now, token: 'x' },
    { marketId: 'lose', side: 'NO', shares: 10, usd: 6, entryPrice: 0.6, openedAt: now, token: 'y' },
    { marketId: 'open', side: 'YES', shares: 10, usd: 5, entryPrice: 0.5, openedAt: now, token: 'z' },
  ];
  const markets = [
    { id: 'win', resolved: { outcome: 'yes' } },
    { id: 'lose', resolved: { outcome: 'yes' } },
    { id: 'open', resolved: null },
  ];
  const p = paperSummary(orders, markets, { z: { bid: 0.6, at: now } });
  assert.equal(p.kpis.balance, 995);
  assert.equal(p.kpis.realizedPnl, 0);
  assert.equal(p.kpis.unrealizedPnl, 1);
  assert.equal(p.kpis.equity, 1001);
  assert.equal(p.kpis.winRate, 50);
  assert.equal(p.history.length, 2);
  assert.equal(p.positions.length, 1);
});

test('paper odbija previsok rizik, neispravan ulog i zastarjele analize', async () => {
  const hi = market('too-risky');
  hi.risk.level = 'high';
  await setJSON('market/' + hi.id, hi);
  await assert.rejects(placePaperOrder(hi.id, 5, cfg), /Rizik/);
  const valid = market('bad-amount');
  await setJSON('market/' + valid.id, valid);
  await assert.rejects(placePaperOrder(valid.id, -2, cfg), /pozitivan/);
  await assert.rejects(placePaperOrder(valid.id, 11, cfg), /prelazi/);
  const old = market('old-analysis');
  old.analyzedAt = new Date(Date.now() - 24 * 36e5).toISOString();
  await setJSON('market/' + old.id, old);
  await assert.rejects(placePaperOrder(old.id, 5, cfg), /zastarjela/);
});

test('paper API nikad ne može stvoriti pravi nalog ili obrisati stanje bez potvrde', async () => {
  process.env.DASHBOARD_PASSWORD = 'test-pw';
  const api = (await import('../netlify/functions/api.mjs')).default;
  const req = (path, body, pw = 'test-pw') => api(new Request('https://test.netlify.app/api/' + path, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + pw, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
  assert.equal((await req('paper/execute', { id: 'bad-amount', usd: 5, confirm: false })).status, 400);
  assert.equal((await req('paper/execute', { id: 'bad-amount', usd: 5, confirm: true }, 'wrong')).status, 401);
  const resp = await api(new Request('https://test.netlify.app/api/paper', {headers: {authorization:'Bearer test-pw'}}));
  assert.equal(resp.status, 200);
  const data = await resp.json();
  assert.equal(data.config.mode, 'semi-auto');
});

test('HTML parser prihvaća cijeli dashboard i novi UI ima help tooltipove', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(js, 'inline UI script postoji');
  assert.doesNotThrow(() => new Script(js), 'Javascript sintaksa mora biti valjana');
  for (const id of ['tab-paper','paperKpis','paperChart','paperSettings','paperSuggestions','paperOpenTable','paperHistoryTable','paperRefresh']) {
    assert.ok(html.includes('id="' + id + '"'), 'nedostaje ' + id);
  }
  assert.match(html, /data-tab="paper"/);
  assert.match(html, /class="hint"/);
  assert.match(html, /paper\/execute/);
});
