// REST API za dashboard. Sve rute traže lozinku (Authorization: Bearer <DASHBOARD_PASSWORD>).
import { getConfig, publicConfig } from '../../lib/config.mjs';
import { isAuthorized, scanSecret } from '../../lib/auth.mjs';
import { getJSON, setJSON, listJSON, marketKey } from '../../lib/store.mjs';
import { executeApproved, spentToday } from '../../lib/trade.mjs';
import { brier } from '../../lib/risk.mjs';
import { geoblockStatus } from '../../lib/polymarket.mjs';

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

function slim(rec) {
  const { description, history, ...rest } = rec;
  return { ...rest, history: (history || []).slice(-6) };
}

function tradePnl(t, marketsById) {
  const m = marketsById.get(t.marketId);
  const out = m?.resolved?.outcome;
  if (!out) return { ...t, result: 'open', pnl: null };
  const won = (out === 'yes' && t.side === 'YES') || (out === 'no' && t.side === 'NO');
  const payout = won ? t.expectedShares : 0;
  return { ...t, result: won ? 'won' : 'lost', pnl: Math.round((payout - t.usd) * 100) / 100 };
}

async function stats(cfg) {
  const [markets, trades, lastScan] = await Promise.all([listJSON('market/'), listJSON('trade/'), getJSON('meta/lastScan')]);
  const byId = new Map(markets.map((m) => [m.id, m]));

  const resolvedRows = markets
    .filter((m) => m.resolved && m.history?.length)
    .map((m) => {
      const h = m.history[m.history.length - 1];
      return { id: m.id, question: m.question, outcome: m.resolved.outcome === 'yes' ? 1 : 0, pModel: h.pModel, pAdj: h.pAdj, market: h.mid };
    });

  const tradeRows = trades.filter((t) => t.ok).map((t) => tradePnl(t, byId)).sort((a, b) => b.at.localeCompare(a.at));
  const sum = (mode, key) => tradeRows.filter((t) => t.mode === mode && t.pnl != null).reduce((s, t) => s + t[key], 0);

  return {
    config: publicConfig(cfg),
    lastScan,
    counts: {
      tracked: markets.length,
      open: markets.filter((m) => m.status === 'open').length,
      signals: markets.filter((m) => m.status === 'open' && m.signal && !m.signal.blocked).length,
      resolved: resolvedRows.length,
    },
    accuracy: {
      n: resolvedRows.length,
      brierModel: brier(resolvedRows, 'pModel'),
      brierAdjusted: brier(resolvedRows, 'pAdj'),
      brierMarket: brier(resolvedRows, 'market'),
      rows: resolvedRows.slice(-50).reverse(),
    },
    money: {
      spentTodayPaper: await spentToday('paper'),
      spentTodayLive: await spentToday('live'),
      pnlPaper: Math.round(sum('paper', 'pnl') * 100) / 100,
      pnlLive: Math.round(sum('live', 'pnl') * 100) / 100,
      investedResolvedPaper: Math.round(sum('paper', 'usd') * 100) / 100,
      investedResolvedLive: Math.round(sum('live', 'usd') * 100) / 100,
    },
    trades: tradeRows.slice(0, 100),
  };
}

export default async (req) => {
  const cfg = getConfig();
  const url = new URL(req.url);
  const route = url.pathname.replace(/^\/api\/?/, '');

  if (!cfg.dashboardPassword) return json({ error: 'DASHBOARD_PASSWORD nije postavljen u Netlify postavkama.' }, 503);
  if (!isAuthorized(req, cfg)) return json({ error: 'Neispravna lozinka' }, 401);

  try {
    if (req.method === 'GET' && route === 'markets') {
      const markets = await listJSON('market/');
      return json(markets.map(slim).sort((a, b) => (b.analyzedAt || '').localeCompare(a.analyzedAt || '')));
    }

    if (req.method === 'GET' && route === 'stats') return json(await stats(cfg));

    if (req.method === 'GET' && route === 'status') {
      return json({ config: publicConfig(cfg), geoblock: await geoblockStatus(), scanLog: (await getJSON('meta/scanLog')) || [] });
    }

    if (req.method === 'POST' && route === 'scan') {
      const lock = await getJSON('meta/scanLock');
      if (lock && Date.now() - lock.at < 15 * 60_000) return json({ ok: false, message: 'Skeniranje već radi.' }, 409);
      if (cfg.scanMode === 'inline') return json({ ok: false, message: 'U inline načinu skeniranje radi automatski svakih 20 min.' }, 400);
      const res = await fetch(`${url.origin}/.netlify/functions/scan-background`, {
        method: 'POST', headers: { 'x-scan-secret': scanSecret(cfg) },
      });
      return json({ ok: res.status === 202 || res.ok, message: 'Skeniranje pokrenuto. Rezultati za nekoliko minuta.' });
    }

    if (req.method === 'POST' && route === 'dismiss') {
      const { id } = await req.json();
      const rec = await getJSON(marketKey(id));
      if (!rec) return json({ error: 'Nije pronađeno' }, 404);
      rec.status = rec.status === 'dismissed' ? 'open' : 'dismissed';
      await setJSON(marketKey(id), rec);
      return json({ ok: true, status: rec.status });
    }

    if (req.method === 'POST' && route === 'execute') {
      const { id, usd, confirm } = await req.json();
      if (confirm !== true) return json({ error: 'Potrebna je potvrda.' }, 400);
      const trade = await executeApproved(String(id), usd, cfg);
      return json({ ok: true, trade });
    }

    return json({ error: 'Nepoznata ruta' }, 404);
  } catch (e) {
    console.error(route, e);
    return json({ error: e.message || String(e) }, 400);
  }
};

export const config = { path: '/api/*' };
