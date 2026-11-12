import { demoRequested } from './demo.mjs';

// Javni (read-only) podaci s Polymarketa. Ne trebaju ključeve.
const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';

async function getJSONUrl(url, { timeoutMs = 15000 } = {}) {
  if (demoRequested()) throw new Error('Polymarket API pozivi isključeni su u Demo Modeu.');
  const res = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'polypredict/1.0' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} @ ${url}`);
  return res.json();
}

const parseArr = (v) => {
  if (Array.isArray(v)) return v;
  try { return JSON.parse(v ?? '[]'); } catch { return []; }
};

// Pretvara Gamma market u naš oblik.
export function normalizeMarket(m, ev = {}, category = '') {
  const outcomes = parseArr(m.outcomes);
  const prices = parseArr(m.outcomePrices).map(Number);
  const tokens = parseArr(m.clobTokenIds);
  return {
    id: String(m.id),
    question: m.question,
    groupTitle: m.groupItemTitle || '',
    description: (m.description || '').slice(0, 2500),
    slug: m.slug,
    eventTitle: ev.title || '',
    eventSlug: ev.slug || '',
    url: ev.slug ? `https://polymarket.com/event/${ev.slug}` : `https://polymarket.com/market/${m.slug}`,
    category,
    tags: (ev.tags || []).map((t) => t.slug),
    endDate: m.endDate,
    outcomes,
    tokenYes: tokens[0],
    tokenNo: tokens[1],
    mid: Number.isFinite(prices[0]) ? prices[0] : null,
    bestBid: m.bestBid ?? null,
    bestAsk: m.bestAsk ?? null,
    spread: m.spread ?? null,
    volume24h: Number(m.volume24hr ?? 0),
    liquidity: Number(m.liquidityNum ?? m.liquidity ?? 0),
    negRisk: Boolean(m.negRisk),
    tickSize: Number(m.orderPriceMinTickSize ?? 0.01),
    minOrderSize: Number(m.orderMinSize ?? 5),
    acceptingOrders: m.acceptingOrders !== false,
    enableOrderBook: m.enableOrderBook !== false,
    closed: Boolean(m.closed),
  };
}

export function passesFilters(m, cfg, now = Date.now()) {
  if (m.closed || !m.acceptingOrders || !m.enableOrderBook) return false;
  if (!m.tokenYes || !m.tokenNo) return false;
  const o = m.outcomes.map((x) => String(x).toLowerCase());
  if (o.length !== 2 || o[0] !== 'yes' || o[1] !== 'no') return false;
  if (m.mid == null || m.mid < cfg.minPrice || m.mid > cfg.maxPrice) return false;
  if (m.volume24h < cfg.minVolume24h || m.liquidity < cfg.minLiquidity) return false;
  const hours = (new Date(m.endDate).getTime() - now) / 36e5;
  if (!Number.isFinite(hours) || hours < cfg.minHoursToEnd || hours > cfg.maxDaysToEnd * 24) return false;
  return true;
}

// Dohvati kandidate iz odabranih kategorija (Polymarket tagovi).
export async function fetchCandidates(cfg) {
  const byId = new Map();
  const failures = [];
  // Independent categories should not make the whole scan wait sequentially.
  // Each request has its own 15 s timeout; five categories complete in roughly
  // one request window rather than five.
  const responses = await Promise.all(cfg.categories.map(async (tag) => {
    try {
      const events = await getJSONUrl(`${GAMMA}/events?active=true&closed=false&archived=false&limit=40&order=volume24hr&ascending=false&tag_slug=${encodeURIComponent(tag)}`);
      return { tag, events };
    } catch (e) {
      return { tag, error: e.message };
    }
  }));
  let successfulCategories = 0;
  for (const result of responses) {
    const { tag, events, error } = result;
    if (error) {
      console.warn('Kategorija nije dohvaćena', tag, error);
      failures.push(`${tag}: ${error}`);
      continue;
    }
    successfulCategories++;
    for (const ev of events) {
      for (const raw of ev.markets || []) {
        const m = normalizeMarket(raw, ev, tag);
        if (!byId.has(m.id) && passesFilters(m, cfg)) byId.set(m.id, m);
      }
    }
  }
  if (cfg.categories.length && successfulCategories === 0) {
    throw new Error('Polymarket API nije dostupan za nijednu kategoriju: ' + failures.join(' | ').slice(0, 500));
  }
  return [...byId.values()].sort((a, b) => b.volume24h - a.volume24h);
}

export async function fetchMarket(id) {
  return getJSONUrl(`${GAMMA}/markets/${encodeURIComponent(id)}`);
}

// Knjiga naloga za jedan token. Polymarket ne garantira redoslijed, pa računamo min/max.
export async function fetchBook(tokenId) {
  const b = await getJSONUrl(`${CLOB}/book?token_id=${encodeURIComponent(tokenId)}`);
  const asks = (b.asks || []).map((x) => ({ price: Number(x.price), size: Number(x.size) }));
  const bids = (b.bids || []).map((x) => ({ price: Number(x.price), size: Number(x.size) }));
  asks.sort((a, z) => a.price - z.price);
  bids.sort((a, z) => z.price - a.price);
  return {
    bestAsk: asks[0]?.price ?? null,
    askSize: asks[0]?.size ?? 0,
    bestBid: bids[0]?.price ?? null,
    bidSize: bids[0]?.size ?? 0,
    asks,
    tickSize: Number(b.tick_size ?? 0.01),
    negRisk: Boolean(b.neg_risk),
    minOrderSize: Number(b.min_order_size ?? 5),
  };
}

// Koliko USD treba da se kupi `shares` dionica prolazom kroz knjigu (do maxPrice).
export function costToFill(asks, usd, maxPrice) {
  let spent = 0, shares = 0;
  for (const lvl of asks) {
    if (lvl.price > maxPrice) break;
    const canSpend = Math.min(usd - spent, lvl.price * lvl.size);
    if (canSpend <= 0) break;
    spent += canSpend;
    shares += canSpend / lvl.price;
  }
  return { spent, shares, avgPrice: shares ? spent / shares : null, filled: spent >= usd - 1e-9 };
}

// Rezultat zatvorenog tržišta: 'yes' | 'no' | null (još nije riješeno).
export function resolvedOutcome(raw) {
  if (!raw?.closed) return null;
  const p = parseArr(raw.outcomePrices).map(Number);
  if (p[0] >= 0.99) return 'yes';
  if (p[1] >= 0.99) return 'no';
  return null;
}

// Provjera je li regija servera blokirana za trgovanje.
export async function geoblockStatus() {
  try {
    return await getJSONUrl('https://polymarket.com/api/geoblock', { timeoutMs: 6000 });
  } catch (e) {
    return { error: e.message };
  }
}
