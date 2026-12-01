import { getConfig } from './config.mjs';
import { demoRequested } from './demo.mjs';
import { fetchCandidates, fetchBook, fetchMarket, resolvedOutcome } from './polymarket.mjs';
import { analyzeMarket } from './analyze.mjs';
import { adjustedProbability, computeSignal, riskScore } from './risk.mjs';
import { getJSON, setJSON, listJSON, marketKey } from './store.mjs';

// 1) Zabilježi ishode tržišta koja su se zatvorila (za mjerenje točnosti i P&L).
export async function resolveClosed() {
  if (demoRequested()) throw new Error('Stvarno razrješenje je onemogućeno u Demo Modeu.');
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
  const keepStatus = prev && ['bought', 'dismissed', 'pending'].includes(prev.status) ? prev.status : 'open';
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
  if (['bought', 'dismissed', 'pending'].includes(prev.status)) return false;
  const ageH = (Date.now() - new Date(prev.analyzedAt).getTime()) / 36e5;
  if (ageH >= cfg.reanalyzeHours) return true;
  return Math.abs((m.mid ?? 0) - (prev.mid ?? 0)) >= cfg.reanalyzeOnMove;
}

// Dashboard dobiva sažet i razumljiv opis; puni tehnički zapis ostaje
// dostupan u Functions logs, bez izlaganja vrlo dugog API JSON-a na ekranu.
export function scanErrorMessage(error) {
  const message = String(error?.message || error || 'Nepoznata greška');
  if (/incorrect api key|invalid_api_key|invalid api key/i.test(message)) {
    return 'OpenAI API ključ nije valjan ili je istekao. Zamijeni OPENAI_API_KEY i ponovno pokreni skeniranje.';
  }
  if (/no credits remaining|quota|billing/i.test(message)) {
    return 'OpenAI API ključ radi, ali projekt nema dostupnih kredita. Dodaj sredstva u OpenAI Billing i ponovno pokreni skeniranje.';
  }
  if (/domains are not accessible to our user agent/i.test(message)) {
    return 'Anthropic web pretraživanje: neke dopuštene domene nisu dostupne crawleru.';
  }
  if (/invalid_request_error/.test(message) && /web_search|allowed_domains/.test(message)) {
    return 'Anthropic je odbio postavke web pretraživanja. Provjeri Functions logs.';
  }
  return message.length > 250 ? message.slice(0, 247) + '…' : message;
}

// Glavni posao skeniranja. deadlineMs štiti od prekoračenja vremena funkcije.
export async function runScan({ maxAnalyses, deadlineMs = 14 * 60 * 1000, analysisTimeoutMs = 120000, resolveExisting = true } = {}) {
  if (demoRequested()) throw new Error('Stvarno skeniranje je onemogućeno u Demo Modeu.');
  const cfg = getConfig();
  const started = Date.now();
  const log = { startedAt: new Date(started).toISOString(), resolved: 0, candidates: 0, analyzed: [], errors: [] };
  const timeLeft = () => deadlineMs - (Date.now() - started);

  // Status is persisted per phase so the dashboard can display actual progress.
  const progress = { state: 'running', phase: 'Priprema skeniranja', startedAt: log.startedAt,
    updatedAt: log.startedAt, candidates: null, analyzed: 0, attempted: 0,
    maxAnalyses: maxAnalyses ?? cfg.maxAnalysesPerRun, deadlineMs, errors: [] };
  const report = async (phase) => {
    progress.phase = phase;
    progress.updatedAt = new Date().toISOString();
    progress.analyzed = log.analyzed.length;
    progress.errors = log.errors.slice(-5);
    await setJSON('meta/scanProgress', { ...progress });
  };
  await report('Provjera zatvorenih tržišta');

  try {
    if (resolveExisting) {
      try { log.resolved = await resolveClosed(); }
      catch (e) { log.errors.push('resolve: ' + e.message); }
    }

    await report('Dohvat tržišta s Polymarketa');
    const candidates = await fetchCandidates(cfg);
    log.candidates = candidates.length;
    progress.candidates = candidates.length;
    const limit = maxAnalyses ?? cfg.maxAnalysesPerRun;

    if (!candidates.length) await report('Nema tržišta koja prolaze filtre');
    for (const m of candidates) {
      if (log.analyzed.length >= limit) break;
      if (timeLeft() < analysisTimeoutMs + 5000) {
        log.errors.push('Prekinuto: isteklo vrijeme funkcije'); break;
      }
      const prev = await getJSON(marketKey(m.id));
      if (!needsAnalysis(m, prev, cfg)) continue;
      progress.attempted++;
      await report('AI analiza ' + progress.attempted + ' / najviše ' + limit);
      try {
        const rec = await analyzeAndStore(m, cfg, { timeoutMs: analysisTimeoutMs });
        log.analyzed.push({ id: m.id, q: m.question, signal: Boolean(rec.signal && !rec.signal.blocked) });
      } catch (e) {
        console.error('AI analiza nije uspjela', m.id, e);
        log.errors.push(`${m.id}: ${scanErrorMessage(e)}`);
      }
      await report('Obrađeno ' + progress.attempted + ' tržišta');
    }
  } catch (e) {
    log.errors.push('Skeniranje: ' + scanErrorMessage(e));
    console.error('scan failure', e);
  } finally {
    log.finishedAt = new Date().toISOString();
    try {
      await setJSON('meta/lastScan', log);
      const all = (await getJSON('meta/scanLog')) || [];
      await setJSON('meta/scanLog', [log, ...all].slice(0, 30));
    } finally {
      progress.state = log.errors.length ? 'error' : 'finished';
      await report(log.errors.length ? 'Završeno s greškama' : 'Skeniranje završeno');
      const latest = await getJSON('meta/scanProgress');
      await setJSON('meta/scanProgress', { ...latest, finishedAt: log.finishedAt });
    }
  }

  return log;
}
