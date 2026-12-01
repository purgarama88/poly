// Cijeli tok s lažnim (mock) Polymarket i Anthropic odgovorima, bez mreže.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.LOCAL_MEMORY_STORE = '1';
process.env.DASHBOARD_PASSWORD = 'tajna123';
process.env.OPENAI_API_KEY = 'sk-test';
process.env.CATEGORIES = 'economy';
process.env.TRADING_ENABLED = 'false';

const end = new Date(Date.now() + 20 * 864e5).toISOString();
const event = [{ title: 'Fed Decision in December?', slug: 'fed-dec', tags: [{ slug: 'fed' }], markets: [{
  id: '42', question: 'Will the Fed hike 25 bps in December?', outcomes: '["Yes","No"]', outcomePrices: '["0.40","0.60"]',
  clobTokenIds: '["TY","TN"]', bestBid: 0.39, bestAsk: 0.41, spread: 0.02, volume24hr: 50000, liquidityNum: 200000,
  endDate: end, negRisk: false, orderPriceMinTickSize: 0.01, orderMinSize: 5, acceptingOrders: true, enableOrderBook: true,
  description: 'Resolves Yes if the FOMC raises rates by 25 bps.' }] }];
const books = {
  TY: { asks: [{ price: '0.42', size: '50' }, { price: '0.41', size: '100' }], bids: [{ price: '0.39', size: '100' }], tick_size: '0.01', neg_risk: false, min_order_size: '5' },
  TN: { asks: [{ price: '0.61', size: '100' }], bids: [{ price: '0.58', size: '100' }], tick_size: '0.01', neg_risk: false, min_order_size: '5' },
};
let anthropicCalls = 0;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  const ok = (j, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
  if (url.includes('gamma-api.polymarket.com/events')) return ok(event);
  if (url.includes('clob.polymarket.com/book')) return ok(books[new URL(url).searchParams.get('token_id')]);
  if (url.includes('api.openai.com/v1/responses')) {
    anthropicCalls++;
    const body = JSON.parse(init.body);
    assert.ok(!JSON.stringify(body.input).includes('0.40'), 'cijena tržišta ne smije ići modelu');
    assert.ok(body.tools[0].filters.allowed_domains.includes('federalreserve.gov'));
    return ok({ id: 'resp', model: body.model, output_text: '{"probability_yes":0.70,"confidence":"high","base_rate":"x","reasoning_hr":"Fed signalizira povećanje.","key_factors":["inflacija"],"resolution_risk":"low","sources":[{"title":"Fed","url":"https://www.federalreserve.gov/x"},{"title":"Reuters","url":"https://www.reuters.com/y"}]}', output: [{ type: 'web_search_call' }], usage: { input_tokens: 1000, output_tokens: 300 } });
  }
  if (url.includes('api.anthropic.com')) {
    anthropicCalls++;
    const body = JSON.parse(init.body);
    assert.ok(!body.messages[0].content.includes('0.40'), 'cijena tržišta ne smije ići modelu');
    assert.ok(body.tools[0].allowed_domains.includes('federalreserve.gov'));
    return ok({ id: 'msg', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn',
      usage: { input_tokens: 1000, output_tokens: 300, server_tool_use: { web_search_requests: 3 } },
      content: [{ type: 'text', text: '{"probability_yes":0.70,"confidence":"high","base_rate":"x","reasoning_hr":"Fed signalizira povećanje.","key_factors":["inflacija"],"resolution_risk":"low","sources":[{"title":"Fed","url":"https://www.federalreserve.gov/x"},{"title":"Reuters","url":"https://www.reuters.com/y"}]}' }] });
  }
  if (url.includes('/.netlify/functions/scan-background')) return new Response(null, { status: 202 });
  if (url.includes('polymarket.com/api/geoblock')) return ok({ blocked: false, country: 'DE' });
  throw new Error('Neočekivan fetch: ' + url);
};

const { runScan } = await import('../lib/scan.mjs');
const api = (await import('../netlify/functions/api.mjs')).default;
const call = (method, path, body, pw = 'tajna123') => api(new Request('https://x.netlify.app/api/' + path, {
  method, headers: { authorization: `Bearer ${pw}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }));

test('skeniranje stvara signal', async () => {
  const log = await runScan({});
  assert.equal(log.candidates, 1);
  assert.equal(log.analyzed.length, 1, JSON.stringify(log.errors));
  assert.equal(anthropicCalls, 1);
  const again = await runScan({});
  assert.equal(again.analyzed.length, 0, 'ne analizira ponovo unutar REANALYZE_HOURS');
});

test('API traži lozinku', async () => {
  assert.equal((await call('GET', 'markets', null, 'kriva')).status, 401);
});

test('API vraća tržište sa signalom', async () => {
  const res = await call('GET', 'markets');
  const list = await res.json();
  assert.equal(list.length, 1);
  const m = list[0];
  assert.equal(m.pAdj, 0.61); // 0.40 + 0.7*(0.70-0.40)
  assert.equal(m.signal.side, 'YES');
  assert.equal(m.signal.ask, 0.41);
  assert.equal(m.risk.level, 'low');
});

test('kupnja traži potvrdu', async () => {
  assert.equal((await call('POST', 'execute', { id: '42' })).status, 400);
});

test('odbija ako se cijena pomaknula', async () => {
  const saved = books.TY.asks;
  books.TY.asks = [{ price: '0.50', size: '100' }];
  const r = await call('POST', 'execute', { id: '42', confirm: true });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /pomaknula/);
  books.TY.asks = saved;
});

test('odbija neispravan iznos bez izvršenja kupnje', async () => {
  for (const usd of [-5, 'not-a-number', 'Infinity', 0]) {
    const res = await call('POST', 'execute', { id: '42', usd, confirm: true });
    assert.equal(res.status, 400, `neispravan iznos: ${usd}`);
  }
});

test('papirnata kupnja prolazi i poštuje limit', async () => {
  const responses = await Promise.all([
    call('POST', 'execute', { id: '42', usd: 50, confirm: true }),
    call('POST', 'execute', { id: '42', usd: 50, confirm: true }),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 400],
    'samo jedna paralelna kupnja smije proći');
  const accepted = responses.find((r) => r.status === 200);
  const j = await accepted.json();
  assert.equal(j.trade.mode, 'paper');
  assert.equal(j.trade.usd, 5); // MAX_BET_USD
  const r2 = await call('POST', 'execute', { id: '42', confirm: true });
  assert.equal(r2.status, 400, 'ne može se kupiti dvaput');
});

test('stats', async () => {
  const s = await (await call('GET', 'stats')).json();
  assert.equal(s.money.spentTodayPaper, 5);
  assert.equal(s.trades.length, 1);
  assert.equal(s.config.tradingEnabled, false);
  assert.ok(!JSON.stringify(s).includes('sk-test'));
});

test('napredak skeniranja završava i sprema dijagnostiku', async () => {
  const { getJSON } = await import('../lib/store.mjs');
  const progress = await getJSON('meta/scanProgress');
  assert.equal(progress.state, 'finished');
  assert.ok(progress.finishedAt);
  assert.ok(Number.isInteger(progress.analyzed));
});

test('pogreška API-ja tržišta završava kao dijagnosticirano skeniranje', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('gamma-api.polymarket.com/events')) throw new Error('simulirani prekid Polymarket API-ja');
    return original(input, init);
  };
  try {
    const log = await runScan({});
    assert.match(log.errors.join(' '), /simulirani prekid/);
    const { getJSON } = await import('../lib/store.mjs');
    const progress = await getJSON('meta/scanProgress');
    assert.equal(progress.state, 'error');
    assert.match(progress.errors.join(' '), /simulirani prekid/);
    assert.ok((await getJSON('meta/lastScan')).finishedAt);
  } finally {
    globalThis.fetch = original;
  }
});

test('scan-status je zaštićen i vraća napredak bez tajni', async () => {
  assert.equal((await call('GET', 'scan-status', null, 'kriva')).status, 401);
  const response = await call('GET', 'scan-status');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.ok(data.scanProgress);
  assert.ok(data.lastScan);
  assert.equal(JSON.stringify(data).includes('tajna123'), false);
});

test('Netlify 401 pokreće siguran inline fallback (najviše jedna analiza)', async () => {
  const previous = globalThis.fetch;
  const oldId = event[0].markets[0].id;
  event[0].markets[0].id = 'preview-test-77';
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('/.netlify/functions/scan-background')) return new Response(null, { status: 401 });
    return previous(input, init);
  };
  try {
    const response = await call('POST', 'scan');
    assert.equal(response.status, 200, await response.clone().text());
    const body = await response.json();
    assert.equal(body.mode, 'inline');
    assert.equal(body.ok, true);
    assert.equal(body.scan.analyzed.length, 1, 'fallback mora spremiti jednu stvarnu mock analizu');
    assert.match(body.message, /401\/403/);
    const { getJSON } = await import('../lib/store.mjs');
    assert.equal((await getJSON('meta/scanProgress')).state, 'finished');
    assert.ok(await getJSON('market/preview-test-77'), 'nova analiza mora biti spremljena');
    assert.equal((await getJSON('lock/scan-v2')).expiresAt, 0, 'CAS lease mora biti oslobođen');
  } finally {
    event[0].markets[0].id = oldId;
    globalThis.fetch = previous;
  }
});

test('ručno skeniranje dopušteno je i kada je SCAN_MODE inline', async () => {
  const prior = process.env.SCAN_MODE;
  process.env.SCAN_MODE = 'inline';
  try {
    const res = await call('POST', 'scan');
    assert.equal(res.status, 200);
    assert.equal((await res.json()).mode, 'inline');
  } finally {
    if (prior == null) delete process.env.SCAN_MODE;
    else process.env.SCAN_MODE = prior;
  }
});

test('preview nikada ne dopušta stvarne naloge', async () => {
  const prev = process.env.CONTEXT;
  process.env.CONTEXT = 'deploy-preview';
  try {
    const { executeApproved } = await import('../lib/trade.mjs');
    await assert.rejects(
      () => executeApproved('42', 5, { tradingEnabled: true }),
      /samo u production kontekstu/,
    );
  } finally {
    if (prev == null) delete process.env.CONTEXT;
    else process.env.CONTEXT = prev;
  }
});
