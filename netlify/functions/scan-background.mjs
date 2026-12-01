// Background funkcija (do 15 min): resolve + skeniranje + AI analize.
import { getConfig } from '../../lib/config.mjs';
import { withLease } from '../../lib/lease.mjs';
import { scanSecret } from '../../lib/auth.mjs';
import { runScan } from '../../lib/scan.mjs';
import { timingSafeEqual } from 'node:crypto';
import { demoRequested } from '../../lib/demo.mjs';

export default async (req) => {
  if (demoRequested()) return;
  const cfg = getConfig();
  const given = Buffer.from(req.headers.get('x-scan-secret') || '');
  const expected = Buffer.from(scanSecret(cfg));
  if (!cfg.dashboardPassword || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    console.warn('scan-background: neovlašten poziv');
    return;
  }
  try {
    const log = await withLease('lock/scan-v2', 15 * 60_000, () =>
      runScan({ deadlineMs: 14 * 60_000, analysisTimeoutMs: 150_000 }));
    console.log('scan gotov', JSON.stringify(log));
  } catch (e) {
    if (e.message.includes('Druga operacija')) {
      console.log('scan već radi, preskačem');
      return;
    }
    throw e;
  }
};

