import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMarket, inaccessibleDomains, trustedDomains } from '../lib/analyze.mjs';
import { scanErrorMessage } from '../lib/scan.mjs';

const errorText = `400 {"type":"error","error":{"type":"invalid_request_error","message":"The following domains are not accessible to our user agent: ['reuters.com', 'bbc.com', 'ft.com']"}}`;
const cfg = { anthropicKey: 'mock-key', model: 'claude-sonnet-5-5', maxSearchesPerMarket: 2 };
const market = { category: 'economy', question: 'Will a policy pass?', eventTitle: 'Policy', endDate: '2027-01-01', description: 'Resolves YES if law passes.' };

test('prepoznaje isključivo Anthropic 400 sa službenim popisom odbijenih domena', () => {
  assert.deepEqual(inaccessibleDomains({ status: 400, message: errorText }), ['reuters.com', 'bbc.com', 'ft.com']);
  assert.deepEqual(inaccessibleDomains({ status: 401, message: errorText }), []);
  assert.deepEqual(inaccessibleDomains({ status: 400, message: '400: bad API key' }), []);
  assert.equal(scanErrorMessage({ message: errorText }).length < 120, true);
});

test('Anthropic 400: uklanja samo odbijene domene, ponavlja pretraživanje i sprema dozvoljene izvore', async () => {
  const oldFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    assert.ok(url.includes('api.anthropic.com'));
    const body = JSON.parse(init.body);
    const list = body.tools[0].allowed_domains;
    assert.ok(Array.isArray(list) && list.length, 'svaki pokušaj mora zadržati allowlistu');
    assert.ok(list.includes('federalreserve.gov'));
    calls++;
    if (calls === 1) {
      assert.ok(list.includes('reuters.com'));
      return new Response(JSON.stringify({
        type: 'error', error: { type: 'invalid_request_error',
          message: "The following domains are not accessible to our user agent: ['reuters.com', 'bbc.com', 'ft.com']" },
      }), { status: 400, headers: { 'content-type': 'application/json' } });
    }
    assert.equal(list.includes('reuters.com'), false);
    assert.equal(list.includes('bbc.com'), false);
    assert.equal(list.includes('ft.com'), false);
    assert.ok(list.includes('apnews.com'), 'ostale domene se ne smiju ukloniti');
    return new Response(JSON.stringify({
      id: 'msg-test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn',
      usage: { input_tokens: 50, output_tokens: 70 },
      content: [{ type: 'text', text: JSON.stringify({
        probability_yes: 0.58, confidence: 'medium', base_rate: 'test',
        reasoning_hr: 'Procjena s dopuštenih izvora.', resolution_risk: 'low',
        sources: [{ title: 'Fed', url: 'https://www.federalreserve.gov/monetarypolicy.htm' },
          { title: 'Reuters', url: 'https://reuters.com/test' }],
      }) }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const analysis = await analyzeMarket(market, cfg);
    assert.equal(calls, 2);
    assert.equal(analysis.probabilityYes, 0.58);
    assert.deepEqual(analysis.sources.map(s => s.title), ['Fed'], 'odbijene domene ne smiju biti citirane');
  } finally { globalThis.fetch = oldFetch; }
});

test('ne uklanja allowlistu ni kada Anthropic odbije sve dopuštene izvore', async () => {
  const oldFetch = globalThis.fetch;
  let calls = 0;
  const all = trustedDomains('economy');
  globalThis.fetch = async (input, init) => {
    calls++;
    const body = JSON.parse(init.body);
    assert.ok(body.tools[0].allowed_domains?.length);
    const rejected = all.map(d => "'" + d + "'").join(', ');
    return new Response(JSON.stringify({
      type: 'error', error: { type: 'invalid_request_error',
        message: 'The following domains are not accessible to our user agent: [' + rejected + ']' },
    }), { status: 400, headers: { 'content-type': 'application/json' } });
  };
  try {
    await assert.rejects(() => analyzeMarket(market, cfg), /nijednom dopuštenom izvoru/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = oldFetch; }
});
