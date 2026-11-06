// Isti tok kao flow.test, ali s OpenAI ključem umjesto Anthropic.
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.LOCAL_MEMORY_STORE = '1';
process.env.DASHBOARD_PASSWORD = 'tajna123';
process.env.OPENAI_API_KEY = 'sk-openai-test';
process.env.CATEGORIES = 'economy';

const end = new Date(Date.now() + 20 * 864e5).toISOString();
const event = [{ title: 'Fed', slug: 'fed', tags: [], markets: [{
  id: '7', question: 'Will the Fed hike in December?', outcomes: '["Yes","No"]', outcomePrices: '["0.40","0.60"]',
  clobTokenIds: '["TY","TN"]', volume24hr: 50000, liquidityNum: 200000, endDate: end, orderMinSize: 5,
  acceptingOrders: true, enableOrderBook: true, description: 'Resolves Yes if FOMC hikes.' }] }];
const book = (a, b) => ({ asks: [{ price: a, size: '100' }], bids: [{ price: b, size: '100' }], tick_size: '0.01', neg_risk: false, min_order_size: '5' });
let calls = [];
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  const ok = (j, status = 200) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
  if (url.includes('gamma-api')) return ok(event);
  if (url.includes('/book')) return ok(new URL(url).searchParams.get('token_id') === 'TY' ? book('0.41', '0.39') : book('0.61', '0.59'));
  if (url.includes('api.anthropic.com')) throw new Error('Anthropic se ne smije zvati');
  if (url === 'https://api.openai.com/v1/responses') {
    const body = JSON.parse(init.body);
    calls.push(body);
    assert.equal(init.headers.authorization, 'Bearer sk-openai-test');
    assert.ok(!body.input.includes('0.40'), 'cijena tržišta ne smije ići modelu');
    if (calls.length === 1) return ok({ error: { message: 'Unknown parameter: tools[0].filters' } }, 400);
    assert.equal(body.tools[0].filters, undefined, 'drugi pokušaj bez filtera');
    return ok({ output: [
      { type: 'web_search_call', id: 'ws1' },
      { type: 'message', content: [{ type: 'output_text',
        text: '{"probability_yes":0.7,"confidence":"high","reasoning_hr":"x","resolution_risk":"low","sources":[]}',
        annotations: [{ type: 'url_citation', url: 'https://www.reuters.com/a', title: 'Reuters' }, { type: 'url_citation', url: 'https://spam.example/b', title: 'Spam' }] }] },
    ], usage: { input_tokens: 900, output_tokens: 200 } });
  }
  throw new Error('Neočekivan fetch: ' + url);
};

const { runScan } = await import('../lib/scan.mjs');
const { getJSON } = await import('../lib/store.mjs');
const { publicConfig, getConfig, activeProvider } = await import('../lib/config.mjs');

test('bira OpenAI kad je samo njegov ključ postavljen', () => {
  assert.equal(activeProvider(getConfig()), 'openai');
  assert.match(publicConfig().model, /^OpenAI/);
});

test('AI_PROVIDER poštuje izbor', () => {
  assert.equal(activeProvider({ aiProvider: 'anthropic', openaiKey: 'x' }), null);
  assert.equal(activeProvider({ aiProvider: 'auto', anthropicKey: 'a', openaiKey: 'x' }), 'anthropic');
  assert.equal(activeProvider({ aiProvider: 'openai', anthropicKey: 'a', openaiKey: 'x' }), 'openai');
});

test('skeniranje preko OpenAI-ja, s ponovnim pokušajem bez filtera i citatima kao izvorima', async () => {
  const log = await runScan({});
  assert.equal(log.analyzed.length, 1, JSON.stringify(log.errors));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].tools[0].filters.allowed_domains.includes('federalreserve.gov'), true);
  const rec = await getJSON('market/7');
  assert.equal(rec.analysis.provider, 'openai');
  assert.deepEqual(rec.analysis.sources.map((s) => s.url), ['https://www.reuters.com/a']);
  assert.equal(rec.analysis.usage.searches, 1);
  assert.equal(rec.signal.side, 'YES');
});
