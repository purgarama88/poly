import test from 'node:test';
import assert from 'node:assert/strict';
process.env.LOCAL_MEMORY_STORE = '1';
const { adjustedProbability, computeSignal, riskScore, brier } = await import('../lib/risk.mjs');
const { normalizeMarket, passesFilters, costToFill, resolvedOutcome } = await import('../lib/polymarket.mjs');
const { extractJSON, sanitizeAnalysis, trustedDomains } = await import('../lib/analyze.mjs');
const { roundToTick } = await import('../lib/trade.mjs');
const { checkPassword } = await import('../lib/auth.mjs');

const cfg = { minEdge: 0.08, kellyFraction: 0.25, bankrollUsd: 100, maxBetUsd: 5, minPrice: 0.08, maxPrice: 0.92,
  minVolume24h: 10000, minLiquidity: 5000, minHoursToEnd: 24, maxDaysToEnd: 60 };

test('shrink prema tržištu', () => {
  assert.equal(adjustedProbability(0.8, 0.5, 'high'), 0.71);
  assert.equal(adjustedProbability(0.8, 0.5, 'low'), 0.575);
});

test('signal YES kad je procjena iznad cijene', () => {
  const s = computeSignal({ pAdj: 0.6, yesAsk: 0.45, noAsk: 0.57, minOrderSize: 5 }, cfg);
  assert.equal(s.side, 'YES');
  assert.equal(s.edge, 0.15);
  assert.ok(s.stakeUsd <= 5 && s.stakeUsd >= 5 * 0.45);
});

test('signal NO kad je procjena ispod cijene', () => {
  const s = computeSignal({ pAdj: 0.2, yesAsk: 0.36, noAsk: 0.66 }, cfg);
  assert.equal(s.side, 'NO');
  assert.equal(s.edge, 0.14);
});

test('nema signala bez dovoljne prednosti', () => {
  assert.equal(computeSignal({ pAdj: 0.5, yesAsk: 0.47, noAsk: 0.55 }, cfg), null);
});

test('blokira ako min. nalog prelazi limit', () => {
  const s = computeSignal({ pAdj: 0.99, yesAsk: 0.9, noAsk: 0.12, minOrderSize: 10 }, cfg);
  assert.ok(s.blocked);
});

test('rizik i razine', () => {
  const now = Date.now();
  const m = { category: 'economy', spread: 0.01, liquidity: 500000, endDate: new Date(now + 10 * 864e5).toISOString() };
  const r = riskScore(m, { confidence: 'high', resolutionRisk: 'low', sources: [1, 2, 3] }, { ask: 0.5 }, now);
  assert.equal(r.level, 'low');
  const r2 = riskScore({ ...m, category: 'crypto', liquidity: 8000 }, { confidence: 'low', resolutionRisk: 'high', sources: [] }, { ask: 0.1 }, now);
  assert.equal(r2.level, 'high');
});

test('brier', () => {
  assert.equal(brier([{ p: 1, outcome: 1 }, { p: 0, outcome: 1 }], 'p'), 0.5);
  assert.equal(brier([], 'p'), null);
});

test('normalizacija i filtri tržišta (stvarni oblik Gamma API-ja)', () => {
  const raw = { id: '3215005', question: 'Will the Fed decrease interest rates by 50+ bps?', outcomes: '["Yes", "No"]',
    outcomePrices: '["0.31", "0.69"]', clobTokenIds: '["111", "222"]', bestBid: 0.30, bestAsk: 0.32, spread: 0.02,
    volume24hr: 394232, liquidityNum: 508175, endDate: new Date(Date.now() + 20 * 864e5).toISOString(), negRisk: true,
    orderPriceMinTickSize: 0.001, orderMinSize: 5, acceptingOrders: true, enableOrderBook: true, closed: false };
  const m = normalizeMarket(raw, { title: 'Fed Decision', slug: 'fed-dec', tags: [{ slug: 'fed' }] }, 'economy');
  assert.equal(m.tokenYes, '111');
  assert.equal(m.mid, 0.31);
  assert.ok(passesFilters(m, cfg));
  assert.ok(!passesFilters({ ...m, mid: 0.005 }, cfg));
  assert.ok(!passesFilters({ ...m, endDate: new Date(Date.now() + 3600e3).toISOString() }, cfg));
});

test('cijena punjenja kroz knjigu', () => {
  const asks = [{ price: 0.4, size: 5 }, { price: 0.41, size: 100 }];
  const f = costToFill(asks, 5, 0.42);
  assert.ok(f.filled);
  assert.ok(f.avgPrice > 0.4 && f.avgPrice < 0.41);
  assert.ok(!costToFill(asks, 100, 0.42).filled);
});

test('ishod zatvorenog tržišta', () => {
  assert.equal(resolvedOutcome({ closed: true, outcomePrices: '["1", "0"]' }), 'yes');
  assert.equal(resolvedOutcome({ closed: true, outcomePrices: '["0", "1"]' }), 'no');
  assert.equal(resolvedOutcome({ closed: false, outcomePrices: '["1", "0"]' }), null);
});

test('parsiranje AI odgovora i filtriranje izvora', () => {
  const j = extractJSON('Evo:\n{"probability_yes":0.62,"confidence":"medium","reasoning_hr":"x","resolution_risk":"low","sources":[{"title":"R","url":"https://www.reuters.com/a"},{"title":"Blog","url":"https://randomblog.xyz/b"}]}');
  const a = sanitizeAnalysis(j, trustedDomains('economy'));
  assert.equal(a.probabilityYes, 0.62);
  assert.equal(a.sources.length, 1);
  assert.throws(() => sanitizeAnalysis({ probability_yes: 2 }, []));
});

test('zaokruživanje na tick', () => {
  assert.equal(roundToTick(0.30000000004, 0.01), 0.3);
  assert.equal(roundToTick(0.4567, 0.001), 0.456);
});

test('lozinka', () => {
  assert.ok(checkPassword('abc', 'abc'));
  assert.ok(!checkPassword('abd', 'abc'));
  assert.ok(!checkPassword('', ''));
});
