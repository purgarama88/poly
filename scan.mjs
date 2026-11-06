import { getConfig } from './config.mjs';
import { fetchCandidates, fetchBook, fetchMarket, resolvedOutcome } from './polymarket.mjs';
import { analyzeMarket } from './analyze.mjs';
import { adjustedProbability, computeSignal, riskScore } from './risk.mjs';
import { getJSON, setJSON, listJSON, marketKey } from './store.mjs';

// 1) Zabilježi ishode tržišta koja su se zatvorila (za mjerenje točnosti i P&L).
export async function resolveClosed() {
  const markets = await listJSON('market/');
  let n = 0;
  for (const rec of markets) {
    if (rec.resolved || new Date(rec.endDate).getTime() > Date.now()) continue;
    try {
      const raw = await fetchMarket(rec.id);
      const out = resolvedOutcome(raw);
      if (!out) continue;
      rec.resolved = { outcome: out, at: new Date().toISOString() };
      if (rec.status === 'open') rec.status = 'expired';
      await setJSON(marketKey(rec.id), rec);
      n++;
    } catch (e) { console.warn('resolve', rec.id, e.message); }
  }
  return n;
}

// 2) Analiziraj jedno tržište i spremi rezultat.
export async function analyzeAndStore(m, cfg, opts = {}) {
  const prev = await getJSON(marketKey(m.id));
  const [bookYes, bookNo] = await Promise.all([fetchBook(m.tokenYes), fetchBook(m.tokenNo)]);
  const analysis = await analyzeMarket(m, cfg, opts);
  const mid = bookYes.bestBid && bookYes.bestAsk ? (bookYes.bestBid + bookYes.bestAsk) / 2 : m.mid;
  const pAdj = adjustedProbability(analysis.probabilityYes, mid, analysis.confidence);
  const signal = computeSignal({ pAdj, yesAsk: bookYes.bestAsk, noAsk: bookNo.bestAsk, minOrderSize: bookYes.minOrderSize }, cfg);
  const risk = riskScore({ ...m, spread: bookYes.bestAsk && bookYes.bestBid ? bookYes.bestAsk - bookYes.bestBid : m.spread }, analysis, signal);
  const now = new Date().toISOString();

  const history = [...(prev?.history || []), { at: now, mid, pModel: analysis.probabilityYes, pAdj }].slice(-10);
  const keepStatus = prev && ['bought', 'dismissed'].includes(prev.status) ? prev.status : 'open';
  const rec = {
    ...m,
    analyzedAt: now,
    mid,
    yesAsk: bookYes.bestAsk,
    noAsk: bookNo.bestAsk,
    analysis,
    pAdj,
    signal,
    risk,
    history,
    status: keepStatus,
    resolved: prev?.resolved || null,
  };
  await setJSON(marketKey(m.id), rec);
  return rec;
}

function needsAnalysis(m, prev, cfg) {
  if (!prev) return true;
  if (['bought', 'dismissed'].includes(prev.status)) return false;
  const ageH = (Date.now() - new Date(prev.analyzedAt).getTime()) / 36e5;
  if (ageH >= cfg.reanalyzeHours) return true;
  return Math.abs((m.mid ?? 0) - (prev.mid ?? 0)) >= cfg.reanalyzeOnMove;
}

// Glavni posao skeniranja. deadlineMs štiti od prekoračenja vremena funkcije.
export async function runScan({ maxAnalyses, deadlineMs = 14 * 60 * 1000, analysisTimeoutMs = 120000 } = {}) {
  const cfg = getConfig();
  const started = Date.now();
  const log = { startedAt: new Date(started).toISOString(), resolved: 0, candidates: 0, analyzed: [], errors: [] };
  const timeLeft = () => deadlineMs - (Date.now() - started);

  try { log.resolved = await resolveClosed(); } catch (e) { log.errors.push('resolve: ' + e.message); }

  const candidates = await fetchCandidates(cfg);
  log.candidates = candidates.length;
  const limit = maxAnalyses ?? cfg.maxAnalysesPerRun;

  for (const m of candidates) {
    if (log.analyzed.length >= limit) break;
    if (timeLeft() < analysisTimeoutMs + 5000) { log.errors.push('Prekinuto: isteklo vrijeme funkcije'); break; }
    const prev = await getJSON(marketKey(m.id));
    if (!needsAnalysis(m, prev, cfg)) continue;
    try {
      const rec = await analyzeAndStore(m, cfg, { timeoutMs: analysisTimeoutMs });
      log.analyzed.push({ id: m.id, q: m.question, signal: Boolean(rec.signal && !rec.signal.blocked) });
    } catch (e) {
      log.errors.push(`${m.id}: ${e.message}`);
    }
  }
  log.finishedAt = new Date().toISOString();
  await setJSON('meta/lastScan', log);
  const all = (await getJSON('meta/scanLog')) || [];
  await setJSON('meta/scanLog', [log, ...all].slice(0, 30));
  return log;
}
