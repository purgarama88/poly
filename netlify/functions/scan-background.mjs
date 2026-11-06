// Background funkcija (do 15 min): resolve + skeniranje + AI analize.
import { getConfig } from '../../lib/config.mjs';
import { getJSON, setJSON } from '../../lib/store.mjs';
import { scanSecret } from '../../lib/auth.mjs';
import { runScan } from '../../lib/scan.mjs';
import { timingSafeEqual } from 'node:crypto';

export default async (req) => {
  const cfg = getConfig();
  const given = Buffer.from(req.headers.get('x-scan-secret') || '');
  const expected = Buffer.from(scanSecret(cfg));
  if (!cfg.dashboardPassword || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    console.warn('scan-background: neovlašten poziv');
    return;
  }
  const lock = await getJSON('meta/scanLock');
  if (lock && Date.now() - lock.at < 15 * 60_000) {
    console.log('scan već radi, preskačem');
    return;
  }
  await setJSON('meta/scanLock', { at: Date.now() });
  try {
    const log = await runScan({ deadlineMs: 14 * 60_000, analysisTimeoutMs: 150_000 });
    console.log('scan gotov', JSON.stringify(log));
  } finally {
    await setJSON('meta/scanLock', { at: 0 });
  }
};
