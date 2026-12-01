// Deterministicki lokalni demonstracijski podaci. NIKAD stvarni Polymarket/AI pozivi.
// DEMO_MODE se smije ukljuciti samo na zasebnom demo deployu s odvojenim Blob storeom.
import { getJSON, setJSON, del, listKeys, marketKey } from './store.mjs';

export const demoRequested = () => process.env.DEMO_MODE === 'true';
export const demoEnabled = () => demoRequested();
export const demoLocal = () => {
  const deployId = process.env.DEPLOY_ID;
  const deployedContext = ['production', 'deploy-preview', 'branch-deploy'].includes(process.env.CONTEXT);
  const realDeploy = deployId && deployId !== '0';
  return demoRequested()
    && process.env.LOCAL_MEMORY_STORE === '1'
    && !realDeploy
    && !deployedContext;
};

export function assertDemoLocal(requestUrl) {
  if (!demoLocal()) throw new Error('Lokalni Demo Mode zahtijeva LOCAL_MEMORY_STORE=1.');
  const host = new URL(requestUrl).hostname;
  if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error('Lokalni Demo Mode odbija zahtjeve koji nisu s lokalne adrese.');
  }
}

// Šest različitih situacija, uključujući YES/NO, bez signala i visok rizik.
// Niti jedan opis nije tvrdnja o stvarnom događaju.
const EXAMPLES = [
  { id: 'demo-fed', category: 'economy', question: '[DEMO] Hoće li zamišljena središnja banka smanjiti kamatu?',
    yes: 0.40, side: 'YES', prob: 0.73, risk: 'low', score: 18 },
  { id: 'demo-finals', category: 'sports', question: '[DEMO] Hoće li izmišljeni tim Aurora pobijediti u finalu?',
    yes: 0.62, side: 'NO', prob: 0.69, risk: 'medium', score: 39 },
  { id: 'demo-crypto', category: 'crypto', question: '[DEMO] Hoće li izmišljeni token doći do ciljne cijene?',
    yes: 0.28, side: 'YES', prob: 0.61, risk: 'low', score: 22 },
  { id: 'demo-election', category: 'politics', question: '[DEMO] Hoće li kandidatica Orion pobijediti na izmišljenim izborima?',
    yes: 0.55, side: 'NO', prob: 0.65, risk: 'medium', score: 43 },
  { id: 'demo-esports', category: 'esports', question: '[DEMO] Hoće li ekipa Pixel osvojiti izmišljeni turnir?',
    yes: 0.38, side: 'YES', prob: 0.77, risk: 'high', score: 81 },
  { id: 'demo-neutral', category: 'economy', question: '[DEMO] Hoće li se izmišljeni indeks zadržati unutar raspona?',
    yes: 0.50, side: null, prob: 0.51, risk: 'low', score: 19 },
];

const range = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const trimPrice = (v) => Math.round(v * 100) / 100;
const tokenKey = (token) => 'demo/book/' + token;

function quote(ask) {
  const a = trimPrice(range(ask, 0.05, 0.95));
  return { ask: a, bid: trimPrice(a - 0.02) };
}

function makeMarket(spec, now = Date.now()) {
  const askYes = trimPrice(spec.yes);
  const askNo = trimPrice(1 - spec.yes);
  const chosen = spec.side === 'NO' ? askNo : askYes;
  const pAdj = spec.side === 'NO' ? 1 - spec.prob : spec.prob;
  const edge = trimPrice(spec.prob - chosen);
  const signal = spec.side ? {
    side: spec.side, ask: chosen, prob: spec.prob, edge,
    ev: trimPrice(edge / chosen), stakeUsd: 5,
    shares: trimPrice(5 / chosen), blocked: null,
  } : null;
  return {
    id: spec.id, category: spec.category, question: spec.question,
    eventTitle: 'Lokalni testni podaci, ne stvarni Polymarket događaj',
    groupTitle: '', description: 'DEMO: ishod se postavlja ručno u sučelju.',
    url: 'https://polymarket.com', tokenYes: spec.id + '-YES', tokenNo: spec.id + '-NO',
    mid: askYes, yesAsk: askYes, noAsk: askNo,
    endDate: new Date(now + 14 * 86400000).toISOString(),
    analyzedAt: new Date(now).toISOString(), volume24h: 50000,
    liquidity: 150000, spread: 0.02, status: 'open', resolved: null,
    pAdj, signal,
    history: [{ at: new Date(now).toISOString(), mid: askYes, pModel: pAdj, pAdj }],
    risk: { level: spec.risk, score: spec.score, parts: [{ label: 'Demo rizik', pts: spec.score }] },
    analysis: {
      probabilityYes: pAdj, confidence: 'medium', resolutionRisk: 'low',
      reasoning: 'Potpuno izmišljeni podaci za provjeru aplikacije. Ovo nije AI prognoza.',
      baseRate: 'DEMO: nema stvarnih istraživanja ni izvora.',
      keyFactors: ['Sintetičko tržište', 'Ručna simulacija ishoda'], sources: [],
    },
  };
}

export async function resetDemo() {
  if (!demoEnabled()) throw new Error('Demo Mode nije uključen.');
  // Brise samo demo namespace; production namespace ostaje netaknut.
  for (const prefix of ['market/', 'paper/', 'lock/', 'meta/', 'demo/']) {
    for (const key of await listKeys(prefix)) await del(key);
  }
  const now = Date.now();
  for (const spec of EXAMPLES) {
    const market = makeMarket(spec, now);
    await setJSON(marketKey(spec.id), market);
    await setJSON(tokenKey(market.tokenYes), quote(spec.yes));
    await setJSON(tokenKey(market.tokenNo), quote(1 - spec.yes));
  }
  await setJSON('demo/initialized', { at: new Date(now).toISOString() });
  await setJSON('meta/scanProgress', {
    state: 'finished', phase: 'Demo podaci učitani — bez API poziva',
    startedAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
    finishedAt: new Date(now).toISOString(),
    candidates: EXAMPLES.length, analyzed: EXAMPLES.length, attempted: EXAMPLES.length,
    maxAnalyses: EXAMPLES.length, errors: [],
  });
  await setJSON('meta/lastScan', {
    startedAt: new Date(now).toISOString(), finishedAt: new Date(now).toISOString(),
    candidates: EXAMPLES.length, analyzed: EXAMPLES.map(s => ({ id: s.id, q: s.question, signal: Boolean(s.side) })),
    errors: [], resolved: 0, demo: true,
  });
  return { count: EXAMPLES.length };
}

export async function seedDemo() {
  if (!demoEnabled()) throw new Error('Demo Mode nije uključen.');
  if (await getJSON('demo/initialized')) return { alreadyInitialized: true, count: EXAMPLES.length };
  return resetDemo();
}

export async function demoBook(token) {
  if (!demoEnabled() || !token?.startsWith('demo-')) throw new Error('Nedopušten demo token.');
  const q = await getJSON(tokenKey(token));
  if (!q) throw new Error('Demo tržište ne postoji.');
  return {
    bestAsk: q.ask, bestBid: q.bid, tickSize: 0.01, minOrderSize: 5, negRisk: false,
    asks: [{ price: q.ask, size: 1000 }], bids: [{ price: q.bid, size: 1000 }],
  };
}

export async function moveDemo(id) {
  if (!demoEnabled()) throw new Error('Demo Mode nije uključen.');
  const market = await getJSON(marketKey(id));
  if (!market?.id?.startsWith('demo-') || market.resolved) throw new Error('Tržište nije otvoreno.');
  const countKey = 'demo/moves/' + id;
  const move = (await getJSON(countKey) || 0) + 1;
  await setJSON(countKey, move);
  const delta = move % 2 ? 0.08 : -0.04;
  const yes = range(market.yesAsk + delta, 0.08, 0.90);
  const no = range(market.noAsk - delta, 0.08, 0.90);
  await setJSON(tokenKey(market.tokenYes), quote(yes));
  await setJSON(tokenKey(market.tokenNo), quote(no));
  return { id, step: move, simulated: true };
}

export async function resolveDemo(id, outcome) {
  if (!demoEnabled()) throw new Error('Demo Mode nije uključen.');
  if (!['yes', 'no'].includes(outcome)) throw new Error('Ishod mora biti DA ili NE.');
  const key = marketKey(id);
  const market = await getJSON(key);
  if (!market?.id?.startsWith('demo-')) throw new Error('Demo tržište ne postoji.');
  if (market.resolved) throw new Error('Tržište je već riješeno.');
  market.resolved = { outcome, at: new Date().toISOString(), simulated: true };
  market.status = 'expired';
  await setJSON(key, market);
  return { id, outcome, simulated: true };
}
