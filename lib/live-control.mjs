import { getJSON, setJSON, del } from './store.mjs';

const CONTROL_KEY = 'control/live-trading';
const ARM_TTL_MS = 30 * 60 * 1000;

function deploymentId() {
  if (process.env.DEPLOY_ID && process.env.DEPLOY_ID !== '0') return process.env.DEPLOY_ID;
  return process.env.CONTEXT === 'production' ? 'production' : `local:${process.pid}`;
}

export const liveArmDurationMinutes = ARM_TTL_MS / 60000;

export async function liveTradingState(cfg) {
  if (cfg.demoMode || !cfg.tradingEnabled) {
    return { enabled: false, available: false, expiresAt: null };
  }
  const state = await getJSON(CONTROL_KEY);
  const valid = state?.armed === true
    && state.deploymentId === deploymentId()
    && Number(state.expiresAt) > Date.now();
  if (!valid && state) await del(CONTROL_KEY).catch(() => {});
  return { enabled: valid, available: Boolean(cfg.polyPrivateKey && cfg.polyFunder), expiresAt: valid ? state.expiresAt : null };
}

export async function armLiveTrading(cfg) {
  if (cfg.demoMode) throw new Error('Live trgovanje nije dostupno u Demo Modeu.');
  if (!cfg.tradingEnabled) throw new Error('Prvo postavi TRADING_ENABLED=true u lokalnom .env-u ili Netlify postavkama.');
  if (!cfg.polyPrivateKey || !cfg.polyFunder) throw new Error('Za live trgovanje nedostaju POLY_PRIVATE_KEY i POLY_FUNDER_ADDRESS.');
  const expiresAt = Date.now() + ARM_TTL_MS;
  await setJSON(CONTROL_KEY, { armed: true, deploymentId: deploymentId(), expiresAt, armedAt: new Date().toISOString() });
  return { enabled: true, available: true, expiresAt };
}

export async function disarmLiveTrading() {
  await del(CONTROL_KEY);
  return { enabled: false, expiresAt: null };
}
