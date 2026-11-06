// Iz procjene modela i cijena u knjizi naloga računa signal, ulog i rizik.

const SHRINK = { low: 0.25, medium: 0.5, high: 0.7 };
const CATEGORY_HR = { economy: 'ekonomija', politics: 'politika', sports: 'sport', esports: 'esport', crypto: 'kripto' };
const CATEGORY_RISK = { economy: 10, politics: 20, sports: 30, esports: 35, crypto: 40 };

const round = (x, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

// Konzervativno: procjenu modela "povlačimo" prema tržištu ovisno o pouzdanosti.
export function adjustedProbability(pModel, marketMid, confidence) {
  const w = SHRINK[confidence] ?? SHRINK.low;
  return round(marketMid + w * (pModel - marketMid));
}

// Odabir strane (YES/NO) i veličine uloga.
export function computeSignal({ pAdj, yesAsk, noAsk, minOrderSize = 5 }, cfg) {
  const options = [];
  if (yesAsk) options.push({ side: 'YES', p: pAdj, ask: yesAsk });
  if (noAsk) options.push({ side: 'NO', p: 1 - pAdj, ask: noAsk });
  let best = null;
  for (const o of options) {
    const edge = o.p - o.ask;
    if (edge >= cfg.minEdge && (!best || edge > best.edge)) best = { ...o, edge };
  }
  if (!best) return null;

  const ev = best.p / best.ask - 1; // očekivani povrat po uloženom dolaru
  const kelly = Math.max(0, (best.p - best.ask) / (1 - best.ask)) * cfg.kellyFraction;
  let stake = Math.min(cfg.maxBetUsd, kelly * cfg.bankrollUsd);
  const minStake = minOrderSize * best.ask;
  if (stake < minStake) {
    if (minStake > cfg.maxBetUsd) return { ...pack(best, ev, 0, 0), blocked: `Min. nalog (${minOrderSize} dionica ≈ $${minStake.toFixed(2)}) veći je od MAX_BET_USD` };
    stake = minStake;
  }
  stake = Math.floor(stake * 100) / 100;
  return pack(best, ev, stake, Math.floor((stake / best.ask) * 100) / 100);
}
function pack(b, ev, stake, shares) {
  return { side: b.side, prob: round(b.p), ask: b.ask, edge: round(b.edge), ev: round(ev), stakeUsd: stake, shares };
}

// Ocjena rizika 0-100 (niže = sigurnije) s objašnjenjem po dijelovima.
export function riskScore(m, analysis, signal, now = Date.now()) {
  const parts = [];
  const add = (label, pts) => { if (pts > 0) parts.push({ label, pts: Math.round(pts) }); };

  add(`Kategorija: ${CATEGORY_HR[m.category] || m.category}`, CATEGORY_RISK[m.category] ?? 25);
  const spread = m.spread ?? (m.bestAsk && m.bestBid ? m.bestAsk - m.bestBid : 0.05);
  add('Raspon kupnja/prodaja', Math.min(15, spread * 200));
  if (m.liquidity < 20000) add('Niska likvidnost', 15);
  else if (m.liquidity < 100000) add('Srednja likvidnost', 7);
  const days = (new Date(m.endDate).getTime() - now) / 864e5;
  if (days > 30) add('Dugo do rješavanja (>30 dana)', 10);
  else if (days < 2) add('Rješava se uskoro (<48 h)', 5);
  add('Pouzdanost procjene', { low: 20, medium: 8, high: 0 }[analysis.confidence] ?? 20);
  add('Nejasna pravila rješavanja', { low: 0, medium: 6, high: 15 }[analysis.resolutionRisk] ?? 6);
  if (analysis.sources.length < 2) add('Malo provjerenih izvora', 8);
  if (signal && signal.ask < 0.2) add('Oklada na malo vjerojatan ishod', 10);

  const score = Math.min(100, parts.reduce((s, p) => s + p.pts, 0));
  const level = score <= 30 ? 'low' : score <= 55 ? 'medium' : 'high';
  return { score, level, parts };
}

// Brier score: prosjek (prognoza - ishod)^2. Niže je bolje; 0.25 = bacanje novčića.
export function brier(rows, key) {
  const valid = rows.filter((r) => Number.isFinite(r[key]) && (r.outcome === 0 || r.outcome === 1));
  if (!valid.length) return null;
  return round(valid.reduce((s, r) => s + (r[key] - r.outcome) ** 2, 0) / valid.length);
}
