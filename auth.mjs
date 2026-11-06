import { createHash, timingSafeEqual } from 'node:crypto';

const sha = (s) => createHash('sha256').update(String(s)).digest();

export function checkPassword(given, expected) {
  if (!expected) return false; // bez postavljene lozinke API je zaključan
  return timingSafeEqual(sha(given ?? ''), sha(expected));
}

export function isAuthorized(req, cfg) {
  const h = req.headers.get('authorization') || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  return checkPassword(token, cfg.dashboardPassword);
}

// Interni tajni ključ za poziv background funkcije (izveden iz lozinke).
export function scanSecret(cfg) {
  return createHash('sha256').update(`scan:${cfg.dashboardPassword}`).digest('hex');
}
