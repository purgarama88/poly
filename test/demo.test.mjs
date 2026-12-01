// End-to-end lokalni DEMO: bez stvarne mreže, walleta i naplatnih API-ja.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
process.env.DEMO_MODE = 'true';
process.env.LOCAL_MEMORY_STORE = '1';
process.env.TRADING_ENABLED = 'true'; // namjerno: demo ipak ne smije stvoriti stvarne naloge
process.env.DASHBOARD_PASSWORD = 'local-demo-only';
delete process.env.DEPLOY_ID;
delete process.env.CONTEXT;

const { default: api } = await import('../netlify/functions/api.mjs');
const { getJSON, configuredStoreName } = await import('../lib/store.mjs');
const { runScan } = await import('../lib/scan.mjs');
const { executeApproved } = await import('../lib/trade.mjs');
const { analyzeMarket } = await import('../lib/analyze.mjs');
const { fetchCandidates, fetchBook } = await import('../lib/polymarket.mjs');
const { demoLocal } = await import('../lib/demo.mjs');

let external = 0;
globalThis.fetch = async () => {
  external++;
  throw new Error('TEST FAILURE: network access forbidden in local demo');
};

const request = (method, route, data, password='local-demo-only', origin='http://localhost:8888') =>
  api(new Request(origin + '/api/' + route, {
    method,
    headers: { authorization: 'Bearer ' + password, 'content-type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(data || {}) : undefined,
  }));
const get = async (route) => {
  const res = await request('GET', route);
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
};
const post = async (route, data) => {
  const res = await request('POST', route, data);
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
};

test('demo radi i na online originu bez walleta ili vanjskih poziva', async () => {
  assert.equal(demoLocal(), true);
  assert.equal((await request('GET', 'stats', null, 'wrong')).status, 401);
  assert.equal((await request('GET', 'stats', null, 'local-demo-only', 'https://example.netlify.app')).status, 200);
  const stats = await get('stats');
  assert.equal(stats.config.demoMode, true);
  assert.equal(stats.config.tradingEnabled, false, 'čak i kada je TRADING_ENABLED=true');
  assert.equal(stats.counts.tracked, 6);
  assert.equal(stats.counts.signals, 5);
  assert.equal((await get('markets')).length, 6);
  assert.equal(external, 0);
});

test('demo blokira stvarni scan, Anthropic, Polymarket i legacy trade pozive', async () => {
  assert.equal((await post('scan', {})).mode, 'demo');
  assert.equal((await request('POST', 'execute', {id:'demo-fed',usd:5,confirm:true})).status, 403);
  await assert.rejects(runScan({}), /onemogućeno/);
  await assert.rejects(executeApproved('demo-fed',5,{ tradingEnabled:true }), /onemogućeni/);
  await assert.rejects(analyzeMarket({}, {anthropicKey:'fake'}), /isključeni/);
  await assert.rejects(fetchCandidates({categories:['economy']}), /isključeni/);
  await assert.rejects(fetchBook('demo-fed-YES'), /isključeni/);
  assert.equal(external, 0);
});

test('paper kupnja, promjena cijene i ostvareni P&L nakon rješenja DA', async () => {
  const before = await get('paper');
  assert.equal(before.kpis.balance, 1000);
  assert.equal((await request('POST', 'paper/execute', {id:'demo-fed',usd:5,confirm:false})).status, 400);
  const trade = await post('paper/execute', {id:'demo-fed',usd:5,confirm:true});
  assert.equal(trade.order.mode, 'paper');
  assert.equal(trade.order.usd, 5);
  assert.equal(trade.order.shares, 12.5);
  assert.equal(trade.portfolio.kpis.balance, 995);
  assert.equal(trade.portfolio.kpis.equity, 1000);
  assert.equal((await request('POST', 'paper/execute', {id:'demo-fed',usd:5,confirm:true})).status, 400);
  await post('demo/move', {id:'demo-fed'});
  const moved = await post('paper/refresh', {});
  assert.equal(moved.refreshed, 1);
  assert.equal(moved.portfolio.kpis.unrealizedPnl, 0.75);
  assert.equal(moved.portfolio.kpis.equity, 1000.75);
  await post('demo/resolve', {id:'demo-fed',outcome:'yes'});
  const settled = await post('paper/refresh', {});
  assert.equal(settled.portfolio.kpis.balance, 1007.5);
  assert.equal(settled.portfolio.kpis.realizedPnl, 7.5);
  assert.equal(settled.portfolio.kpis.openCount, 0);
  assert.equal(settled.portfolio.kpis.winRate, 100);
  assert.equal(settled.portfolio.history[0].result, 'won');
  assert.equal((await request('POST', 'demo/resolve', {id:'demo-fed',outcome:'no'})).status, 400);
  assert.ok(settled.portfolio.equityHistory.length >= 3);
  assert.equal(external, 0);
});

test('NO virtualna pozicija i negativni ishod također se obračunavaju', async () => {
  const opened = await post('paper/execute', {id:'demo-finals',usd:5,confirm:true});
  assert.equal(opened.order.side, 'NO');
  await post('demo/resolve', {id:'demo-finals',outcome:'yes'});
  const closed = await post('paper/refresh', {});
  assert.equal(closed.portfolio.kpis.settledCount, 2);
  assert.equal(closed.portfolio.kpis.wins, 1);
  assert.equal(closed.portfolio.kpis.winRate, 50);
  assert.equal(closed.portfolio.kpis.realizedPnl, 2.5);
  assert.equal(external, 0);
});

test('reset obnavlja tržišta i briše lokalnu demo povijest', async () => {
  await post('demo/reset', {});
  const p = await get('paper');
  assert.equal(p.kpis.balance, 1000);
  assert.equal(p.kpis.realizedPnl, 0);
  assert.deepEqual(p.positions, []);
  assert.deepEqual(p.history, []);
  assert.deepEqual(p.equityHistory, []);
  const list = await get('markets');
  assert.equal(list.length, 6);
  assert.ok(list.every(m => m.resolved == null));
  assert.equal(await getJSON('paper/order/demo-fed'), null);
  assert.equal(external, 0);
});

test('online demo ostaje aktivan i izvan lokalnog runtimea', async () => {
  const old = process.env.LOCAL_MEMORY_STORE;
  const context = process.env.CONTEXT;
  process.env.LOCAL_MEMORY_STORE = '0';
  process.env.CONTEXT = 'production';
  try {
    assert.equal(demoLocal(), false);
    assert.equal((await request('GET', 'stats', null, 'local-demo-only', 'https://example.netlify.app')).status, 200);
    assert.equal(external, 0);
  } finally {
    process.env.LOCAL_MEMORY_STORE = old;
    if (context == null) delete process.env.CONTEXT;
    else process.env.CONTEXT = context;
  }
});

test('demo i produkcija imaju odvojene persistent store namespaceove', () => {
  assert.equal(configuredStoreName(), 'polypredict-demo');
  process.env.DEMO_STORE_NAME = 'custom-demo-store';
  assert.equal(configuredStoreName(), 'custom-demo-store');
  process.env.DEMO_MODE = 'false';
  assert.equal(configuredStoreName(), 'polypredict');
  process.env.DEMO_MODE = 'true';
  delete process.env.DEMO_STORE_NAME;
});

test('demo dashboard ima oznaku, kontrole, tooltipe i ispravan JavaScript', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url),'utf8');
  const js = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(js);
  assert.doesNotThrow(() => new Script(js));
  for(const s of ['id="demoPanel"','id="demoBanner"','id="demoMarkets"','id="demoReset"','data-demo-resolve','data-demo-move','class="hint"']) {
    assert.ok(html.includes(s), 'Nedostaje: '+s);
  }
});
