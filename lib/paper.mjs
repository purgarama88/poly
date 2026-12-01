// Neovisna, isključivo virtualna paper evidencija. Nema walleta ni Polymarket order API-ja.
import { randomUUID } from 'node:crypto';
import { getJSON, setJSON, listJSON, marketKey } from './store.mjs';
import { fetchBook, costToFill } from './polymarket.mjs';
import { withLease } from './lease.mjs';
import { demoRequested, demoBook } from './demo.mjs';

async function getPaperBook(token) {
  if (demoRequested()) {
    return demoBook(token);
  }
  return fetchBook(token);
}

export const PAPER_RULES = Object.freeze({
  startingCash: 1000,
  maxStakeUsd: 10,
  minEdge: 0.08,
  maxDailyUsd: 100,
  acceptedRisk: ['low', 'medium'],
  mode: 'semi-auto',
});

const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const day = (at) => at.slice(0, 10);
const openOrderKey = (id) => 'paper/order/' + id;

export function paperSummary(orders, markets, marks, snapshots = [], rules = PAPER_RULES) {
  const byMarket = new Map(markets.map((m) => [String(m.id), m]));
  let cash = rules.startingCash, realizedPnl = 0, unrealizedPnl = 0;
  let openCount = 0, settled = 0, wins = 0, investedOpen = 0, currentValueOpen = 0;
  const rows = orders.map((order) => {
    const market = byMarket.get(String(order.marketId));
    const resolution = market?.resolved?.outcome;
    const result = resolution === 'yes' || resolution === 'no'
      ? (order.side === resolution.toUpperCase() ? 'won' : 'lost')
      : 'open';
    const payout = result === 'won' ? order.shares : 0;
    const quote = marks[order.token];
    // Without a confirmed current bid, use entry as a *cost-basis* estimate.
    // Expose missing/stale status, rather than pretending the market was quoted.
    const bid = Number.isFinite(quote?.bid) && quote.bid >= 0 && quote.bid <= 1 ? quote.bid : null;
    const currentValue = result === 'open' ? order.shares * (bid ?? order.entryPrice) : payout;
    const pnl = round(currentValue - order.usd);
    cash -= order.usd;
    if (result === 'open') {
      openCount++;
      investedOpen += order.usd;
      currentValueOpen += currentValue;
      unrealizedPnl += pnl;
    } else {
      settled++;
      if (result === 'won') wins++;
      cash += payout;
      realizedPnl += pnl;
    }
    return {
      ...order, result, payout: round(payout),
      currentValue: round(currentValue), pnl,
      markBid: result === 'open' ? bid : null,
      markedAt: result === 'open' ? quote?.at ?? null : null,
      valuation: result !== 'open' ? 'settled' : bid == null ? 'cost-basis' : 'bid',
    };
  }).sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  const balance = round(cash);
  const equity = round(cash + currentValueOpen);
  return {
    config: rules,
    kpis: {
      balance, equity, openCount, settledCount: settled, wins,
      winRate: settled ? round(100 * wins / settled) : null,
      investedOpen: round(investedOpen), currentValueOpen: round(currentValueOpen),
      realizedPnl: round(realizedPnl), unrealizedPnl: round(unrealizedPnl),
      totalPnl: round(realizedPnl + unrealizedPnl),
      dailySpent: round(orders.filter((o) => day(o.openedAt) === day(new Date().toISOString())).reduce((sum, o) => sum + o.usd, 0)),
      unpricedCount: rows.filter((o) => o.valuation === 'cost-basis').length,
    },
    positions: rows.filter((o) => o.result === 'open'),
    history: rows.filter((o) => o.result !== 'open'),
    equityHistory: snapshots.map((s) => ({ at: s.at, equity: s.equity })).slice(-60),
  };
}

export async function getPaperPortfolio() {
  const [orders, markets, snapshots] = await Promise.all([
    listJSON('paper/order/'), listJSON('market/'), listJSON('paper/snapshot/'),
  ]);
  const marks = {};
  for (const token of new Set(orders.map((o) => o.token))) {
    marks[token] = await getJSON('paper/quote/' + token);
  }
  const sorted = snapshots.sort((a, b) => a.at.localeCompare(b.at));
  return paperSummary(orders, markets, marks, sorted);
}

async function recordSnapshot(portfolio) {
  await setJSON('paper/snapshot/' + new Date().toISOString() + '-' + randomUUID(), {
    at: new Date().toISOString(), equity: portfolio.kpis.equity,
  });
}

export async function placePaperOrder(marketId, amount, cfg) {
  // Paper orders never construct an exchange client or access wallet secrets.
  return withLease('lock/paper-global', 60_000, async () => {
    const market = await getJSON(marketKey(String(marketId)));
    if (!market || market.status !== 'open' || market.resolved) throw new Error('Nema otvorene analizirane prilike.');
    if (new Date(market.endDate).getTime() <= Date.now()) throw new Error('Tržište je zatvoreno.');
    if (await getJSON(openOrderKey(market.id))) throw new Error('Za ovo tržište već postoji simulirani nalog.');
    const signal = market.signal;
    if (!signal || signal.blocked || !signal.stakeUsd) throw new Error('Nema valjanog prijedloga za simulaciju.');
    const acceptedRisk = cfg.paperAllowHighRisk
      ? [...PAPER_RULES.acceptedRisk, 'high']
      : PAPER_RULES.acceptedRisk;
    if (!acceptedRisk.includes(market.risk?.level)) throw new Error('Rizik prelazi dopuštenu razinu za Paper Trading.');
    if (!Number.isFinite(signal.edge) || signal.edge < PAPER_RULES.minEdge) throw new Error('Prednost je manja od minimuma za Paper Trading.');
    const ageH = (Date.now() - new Date(market.analyzedAt).getTime()) / 36e5;
    if (!Number.isFinite(ageH) || ageH < 0 || ageH > cfg.oppMaxAgeHours) throw new Error('AI analiza je zastarjela. Pokreni novo skeniranje.');

    const requested = amount == null ? signal.stakeUsd : Number(amount);
    if (!Number.isFinite(requested) || requested <= 0) throw new Error('Iznos mora biti pozitivan broj.');
    const cap = Math.min(PAPER_RULES.maxStakeUsd, signal.stakeUsd);
    if (requested > cap + 1e-9) throw new Error('Iznos prelazi dopušteni ili predloženi ulog.');

    const portfolio = await getPaperPortfolio();
    const amountUsd = round(requested);
    if (amountUsd > portfolio.kpis.balance + 1e-9) throw new Error('Nedovoljno virtualnog novca.');
    if (portfolio.kpis.dailySpent + amountUsd > PAPER_RULES.maxDailyUsd + 1e-9) throw new Error('Prekoračen dnevni paper limit.');

    const token = signal.side === 'YES' ? market.tokenYes : market.tokenNo;
    if (!token) throw new Error('Nedostaje identifikator Polymarket tokena.');
    const book = await getPaperBook(token);
    if (!Number.isFinite(book.bestAsk) || book.bestAsk <= 0 || book.bestAsk >= 1) throw new Error('Nema valjane cijene za simulaciju.');
    if (book.bestAsk > signal.ask + cfg.maxSlippage) throw new Error('Cijena se previše promijenila od analize.');
    const maxPrice = Math.min(0.99, signal.ask + cfg.maxSlippage);
    const fill = costToFill(book.asks, amountUsd, maxPrice);
    if (!fill.filled || !fill.avgPrice || fill.shares < book.minOrderSize) {
      throw new Error('Nema dovoljno likvidnosti za simulirani nalog.');
    }
    if (signal.prob - fill.avgPrice < PAPER_RULES.minEdge) {
      throw new Error('Prednost je nestala po trenutnoj cijeni.');
    }
    const order = {
      id: randomUUID(), marketId: String(market.id), question: market.question,
      url: market.url, category: market.category, side: signal.side, token,
      usd: amountUsd, shares: fill.shares, entryPrice: fill.avgPrice,
      openedAt: new Date().toISOString(), analysisAt: market.analyzedAt,
      edgeAtEntry: round(signal.prob - fill.avgPrice), probability: signal.prob,
      riskLevel: market.risk.level, riskScore: market.risk.score, mode: 'paper', ok: true,
    };
    await setJSON(openOrderKey(order.marketId), order);
    const updated = await getPaperPortfolio();
    await recordSnapshot(updated);
    return { order, portfolio: updated };
  });
}

export async function refreshPaperQuotes() {
  return withLease('lock/paper-refresh', 55_000, async () => {
    const portfolio = await getPaperPortfolio();
    const open = portfolio.positions.slice(0, 15);
    const results = await Promise.all(open.map(async (order) => {
      try {
        const book = await getPaperBook(order.token);
        if (Number.isFinite(book.bestBid) && book.bestBid >= 0 && book.bestBid <= 1) {
          await setJSON('paper/quote/' + order.token, { bid: book.bestBid, at: new Date().toISOString() });
          return { ok: true };
        }
        return { error: order.marketId + ': nema ponude za prodaju' };
      } catch (err) {
        return { error: order.marketId + ': ' + String(err.message).slice(0, 90) };
      }
    }));
    const refreshed = results.filter((x) => x.ok).length;
    const errors = results.filter((x) => x.error).map((x) => x.error);
    const updated = await getPaperPortfolio();
    // Include settlement changes in the time series even after all positions close.
    const latest = updated.equityHistory.at(-1);
    if ((open.length && refreshed) || (updated.history.length && latest?.equity !== updated.kpis.equity)) {
      await recordSnapshot(updated);
      return { portfolio: await getPaperPortfolio(), refreshed, errors };
    }
    return { portfolio: updated, refreshed, errors };
  });
}
