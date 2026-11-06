// Pokreće se automatski svakih 20 minuta.
// U "background" načinu samo pokrene background funkciju kad prođe SCAN_INTERVAL_HOURS.
// U "inline" načinu (ako plan nema background funkcije) analizira 1 tržište po pokretanju.
import { getConfig, activeProvider } from '../../lib/config.mjs';
import { getJSON, setJSON } from '../../lib/store.mjs';
import { scanSecret } from '../../lib/auth.mjs';
import { runScan } from '../../lib/scan.mjs';

export default async () => {
  const cfg = getConfig();
  if (!cfg.dashboardPassword || !activeProvider(cfg)) {
    console.log('Preskačem: DASHBOARD_PASSWORD ili AI ključ (ANTHROPIC_API_KEY / OPENAI_API_KEY) nisu postavljeni');
    return;
  }

  if (cfg.scanMode === 'inline') {
    const lock = await getJSON('meta/scanLock');
    if (lock && Date.now() - lock.at < 60_000) return;
    await setJSON('meta/scanLock', { at: Date.now() });
    const log = await runScan({ maxAnalyses: 1, deadlineMs: 26_000, analysisTimeoutMs: 20_000 });
    console.log('inline scan', JSON.stringify(log));
    return;
  }

  const last = await getJSON('meta/lastScan');
  const lastAt = last?.startedAt ? new Date(last.startedAt).getTime() : 0;
  if (Date.now() - lastAt < cfg.scanIntervalHours * 36e5) return;

  const res = await fetch(`${process.env.URL}/.netlify/functions/scan-background`, {
    method: 'POST',
    headers: { 'x-scan-secret': scanSecret(cfg) },
  });
  console.log('background scan triggered', res.status);
};

export const config = { schedule: '*/20 * * * *' };
