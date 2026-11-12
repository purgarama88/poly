// Pokreće se automatski svakih 20 minuta.
// U "background" načinu samo pokrene background funkciju kad prođe SCAN_INTERVAL_HOURS.
// U "inline" načinu (ako plan nema background funkcije) analizira 1 tržište po pokretanju.
import { getConfig } from '../../lib/config.mjs';
import { getJSON } from '../../lib/store.mjs';
import { withLease } from '../../lib/lease.mjs';
import { scanSecret } from '../../lib/auth.mjs';
import { runScan } from '../../lib/scan.mjs';
import { demoRequested } from '../../lib/demo.mjs';

export default async () => {
  if (demoRequested()) return;
  const cfg = getConfig();
  if (!cfg.dashboardPassword || !cfg.anthropicKey) {
    console.log('Preskačem: DASHBOARD_PASSWORD ili ANTHROPIC_API_KEY nisu postavljeni');
    return;
  }

  if (cfg.scanMode === 'inline') {
    try {
      const log = await withLease('lock/scan-v2', 15 * 60_000, () =>
        runScan({ maxAnalyses: 1, deadlineMs: 26_000, analysisTimeoutMs: 20_000, resolveExisting: false }));
      console.log('inline scan', JSON.stringify(log));
    } catch (e) {
      if (e.message.includes('Druga operacija')) return;
      throw e;
    }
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
