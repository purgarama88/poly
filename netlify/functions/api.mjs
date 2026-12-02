// REST API za dashboard. Sve rute traže lozinku (Authorization: Bearer <DASHBOARD_PASSWORD>).
import { getConfig, publicConfig } from '../../lib/config.mjs';
import { isAuthorized, scanSecret } from '../../lib/auth.mjs';
import { getJSON, setJSON, listJSON, marketKey } from '../../lib/store.mjs';
import { executeApproved, spentToday } from '../../lib/trade.mjs';
import { brier } from '../../lib/risk.mjs';
import { geoblockStatus } from '../../lib/polymarket.mjs';
import { runScan } from '../../lib/scan.mjs';
import { withLease } from '../../lib/lease.mjs';
import { getPaperPortfolio, placePaperOrder, refreshPaperQuotes } from '../../lib/paper.mjs';
import { demoRequested, seedDemo, resetDemo, resolveDemo, moveDemo } from '../../lib/demo.mjs';
import { liveTradingState, armLiveTrading, disarmLiveTrading, liveArmDurationMinutes } from '../../lib/live-control.mjs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
  const [markets, trades, lastScan, scanProgress, live] = await Promise.all([listJSON('market/'), listJSON('trade/'), getJSON('meta/lastScan'), getJSON('meta/scanProgress'), liveTradingState(cfg)]);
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
    config: { ...publicConfig(cfg), tradingEnabled: live.enabled, liveTradingAvailable: live.available, liveTradingExpiresAt: live.expiresAt, liveArmDurationMinutes },
    lastScan,
    scanProgress,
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
    if (demoRequested()) await seedDemo();

    if (req.method === 'POST' && route === 'demo/reset') {
      return json({ ok: true, ...(await resetDemo()), message: 'Demo podaci i virtualni nalozi resetirani.' });
    }
    if (req.method === 'POST' && route === 'demo/resolve') {
      const { id, outcome } = await req.json();
      return json({ ok: true, ...(await resolveDemo(String(id), outcome)) });
    }
    if (req.method === 'POST' && route === 'demo/move') {
      const { id } = await req.json();
      return json({ ok: true, ...(await moveDemo(String(id))) });
    }

    // Paper Trading je potpuno odvojen od stvarnih Polymarket naloga.
    if (req.method === 'GET' && route === 'paper') return json(await getPaperPortfolio());
    if (req.method === 'POST' && route === 'paper/execute') {
      const body = await req.json();
      if (body.confirm !== true) return json({ error: 'Potrebna je izričita potvrda simuliranog naloga.' }, 400);
      if (!body.id) return json({ error: 'Nedostaje tržište.' }, 400);
      return json(await placePaperOrder(String(body.id), body.usd, cfg));
    }
    if (req.method === 'POST' && route === 'paper/refresh') return json(await refreshPaperQuotes());

    if (req.method === 'GET' && route === 'markets') {
      const markets = await listJSON('market/');
      return json(markets.map(slim).sort((a, b) => (b.analyzedAt || '').localeCompare(a.analyzedAt || '')));
    }

    if (req.method === 'GET' && route === 'stats') return json(await stats(cfg));

    // Lightweight status endpoint: the dashboard polls while a scan is active.
    // Never expose secrets or raw Authorization headers.
    if (req.method === 'GET' && route === 'scan-status') {
      const [scanProgress, lastScan] = await Promise.all([
        getJSON('meta/scanProgress'), getJSON('meta/lastScan'),
      ]);
      return json({ scanProgress, lastScan, aiConfigured: Boolean(cfg.openaiKey) });
    }

    if (req.method === 'GET' && route === 'status') {
      const live = await liveTradingState(cfg);
      return json({ config: { ...publicConfig(cfg), tradingEnabled: live.enabled, liveTradingAvailable: live.available, liveTradingExpiresAt: live.expiresAt, liveArmDurationMinutes }, geoblock: demoRequested() ? { error: 'Demo Mode: nema mrežne provjere lokacije.' } : await geoblockStatus(), scanLog: (await getJSON('meta/scanLog')) || [] });
    }

    if (req.method === 'GET' && route === 'live/status') return json(await liveTradingState(cfg));
    if (req.method === 'POST' && route === 'live/arm') return json(await armLiveTrading(cfg));
    if (req.method === 'POST' && route === 'live/disarm') return json(await disarmLiveTrading());

    if (req.method === 'POST' && route === 'scan') {
      if (demoRequested()) return json({ ok: true, mode: 'demo', message: 'Demo podaci su učitani; nijedan vanjski API nije pozvan.' });
      if (!cfg.openaiKey) return json({ error: 'Nedostaje OPENAI_API_KEY. Dodaj OpenAI API ključ za AI analizu.' }, 503);

      // A signed-in user can run one bounded scan directly, avoiding a second
      // HTTP request that may be blocked by Netlify's Deploy Preview protection.
      // This uses the standard synchronous Functions time budget (under 60 s).
      const runInline = async (reason) => {
        try {
          const scan = await withLease('lock/scan-v2', 15 * 60_000, () =>
            runScan({ maxAnalyses: 1, deadlineMs: 45_000,
              analysisTimeoutMs: 35_000, resolveExisting: false }));
          if (scan.errors.length) {
            return json({ error: 'Skeniranje završilo s greškama: ' + scan.errors.slice(0, 2).join(' | '), scan, mode: 'inline' }, 502);
          }
          return json({
            ok: true, mode: 'inline', scan,
            message: reason === 'blocked'
              ? 'Netlify je odbio background pokretanje (401/403), pa je izvršena jedna ograničena analiza.'
              : scan.analyzed.length
                ? 'Ručno skeniranje završeno. Analizirano: ' + scan.analyzed.length + '.'
                : 'Nema novih analiza; prikazani su postojeći rezultati.',
          });
        } catch (e) {
          if (e.message.includes('Druga operacija')) {
            return json({ error: 'Skeniranje je već u tijeku.', running: true }, 409);
          }
          throw e;
        }
      };
      if (cfg.scanMode === 'inline') return runInline('inline');

      // Netlify Dev enforces a 30-second function timeout and does not run
      // background functions the same way as a deployed site. In local mode,
      // use a detached worker and a shared file store so the dashboard can
      // continue polling after this HTTP function returns.
      if (cfg.scanMode === 'local-background') {
        const worker = fileURLToPath(new URL('../../lib/local-scan-worker.mjs', import.meta.url));
        spawn(process.execPath, [worker], { detached: true, stdio: 'ignore', env: process.env }).unref();
        return json({ ok: true, mode: 'local-background',
          message: 'Lokalno skeniranje pokrenuto. Status i rezultati osvježavaju se automatski.' });
      }

      let res;
      try {
        res = await fetch(`${url.origin}/.netlify/functions/scan-background`, {
          method: 'POST',
          headers: { 'x-scan-secret': scanSecret(cfg) },
          signal: AbortSignal.timeout(8000),
        });
      } catch (error) {
        return json({ error: 'Pokretanje background funkcije nije dostupno: ' + error.message + '. Provjeri Netlify Functions logs.' }, 502);
      }
      if (res.status === 401 || res.status === 403) {
        console.warn('Background scan access denied:', res.status, '- using authenticated inline fallback');
        return runInline('blocked');
      }
      if (!res.ok && res.status !== 202) {
        return json({ error: 'Netlify nije prihvatio skeniranje (HTTP ' + res.status + '). Provjeri Functions logs.' }, 502);
      }
      return json({ ok: true, mode: 'background', message: 'Skeniranje pokrenuto. Status i rezultati osvježavaju se automatski.' });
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
      const live = await liveTradingState(cfg);
      if (cfg.tradingEnabled && process.env.CONTEXT === 'production' && !live.enabled) return json({ error: 'Live trading is not armed. Enable it in the app and confirm the warning.' }, 403);

      if (demoRequested()) return json({ error: 'Stvarni i stari nalozi nisu dostupni u Demo Modeu. Koristi Paper Trading.' }, 403);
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
