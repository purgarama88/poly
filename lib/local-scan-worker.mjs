import { runScan } from './scan.mjs';
import { withLease } from './lease.mjs';

try {
  const log = await withLease('lock/scan-v2', 15 * 60_000, () =>
    runScan({ deadlineMs: 14 * 60_000, analysisTimeoutMs: 75_000 }));
  console.log('local scan gotov', JSON.stringify(log));
} catch (error) {
  console.error('local scan nije uspio', error);
  process.exitCode = 1;
}
