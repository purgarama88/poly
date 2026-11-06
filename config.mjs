// Sve postavke dolaze iz Netlify Environment variables.
// Tajne (ključevi, lozinka) NIKAD ne idu u kod ni u git.

const num = (name, def) => {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
};
const str = (name, def = '') => (process.env[name] ?? def).trim();
const bool = (name, def = false) => {
  const v = (process.env[name] ?? '').trim().toLowerCase();
  if (!v) return def;
  return ['1', 'true', 'yes', 'da', 'on'].includes(v);
};

export function getConfig() {
  return {
    // --- pristup ---
    dashboardPassword: str('DASHBOARD_PASSWORD'),

    // --- AI (dovoljan je jedan ključ) ---
    aiProvider: str('AI_PROVIDER', 'auto'), // auto | anthropic | openai
    anthropicKey: str('ANTHROPIC_API_KEY'),
    model: str('CLAUDE_MODEL', 'claude-sonnet-5-5'),
    openaiKey: str('OPENAI_API_KEY'),
    openaiModel: str('OPENAI_MODEL', 'gpt-5'),
    maxSearchesPerMarket: num('MAX_SEARCHES_PER_MARKET', 4),

    // --- Polymarket račun (samo za pravo trgovanje) ---
    polyPrivateKey: str('POLY_PRIVATE_KEY'),
    polyFunder: str('POLY_FUNDER_ADDRESS'),
    polySignatureType: num('POLY_SIGNATURE_TYPE', 1), // 0 = EOA, 1 = email/Magic račun, 2 = browser novčanik (Safe)

    // --- prekidač: dok nije "true", sve kupnje su papirnate ---
    tradingEnabled: bool('TRADING_ENABLED', false),

    // --- limiti novca ---
    bankrollUsd: num('BANKROLL_USD', 100),
    maxBetUsd: num('MAX_BET_USD', 5),
    dailyLimitUsd: num('DAILY_LIMIT_USD', 20),
    kellyFraction: num('KELLY_FRACTION', 0.25),

    // --- kada je nešto "prilika" ---
    minEdge: num('MIN_EDGE', 0.08), // min. razlika procjena - cijena (8 postotnih bodova)
    maxSlippage: num('MAX_SLIPPAGE', 0.02), // koliko se cijena smije pomaknuti od signala do kupnje
    oppMaxAgeHours: num('OPP_MAX_AGE_HOURS', 12), // signal stariji od ovoga se ne može kupiti

    // --- filtri tržišta ---
    categories: str('CATEGORIES', 'economy,politics,crypto,sports,esports')
      .split(',').map((s) => s.trim()).filter(Boolean),
    minVolume24h: num('MIN_VOLUME_24H', 10000),
    minLiquidity: num('MIN_LIQUIDITY', 5000),
    minHoursToEnd: num('MIN_HOURS_TO_END', 24),
    maxDaysToEnd: num('MAX_DAYS_TO_END', 60),
    minPrice: num('MIN_PRICE', 0.08),
    maxPrice: num('MAX_PRICE', 0.92),

    // --- skeniranje ---
    scanMode: str('SCAN_MODE', 'background'), // background | inline
    scanIntervalHours: num('SCAN_INTERVAL_HOURS', 4),
    maxAnalysesPerRun: num('MAX_ANALYSES_PER_RUN', 6),
    reanalyzeHours: num('REANALYZE_HOURS', 24),
    reanalyzeOnMove: num('REANALYZE_ON_MOVE', 0.05),
  };
}

// Koji AI se koristi: AI_PROVIDER ako je zadan, inače onaj čiji ključ postoji (prednost Anthropic).
export function activeProvider(cfg) {
  const want = (cfg.aiProvider || 'auto').toLowerCase();
  if (want === 'anthropic' || want === 'claude') return cfg.anthropicKey ? 'anthropic' : null;
  if (want === 'openai') return cfg.openaiKey ? 'openai' : null;
  return cfg.anthropicKey ? 'anthropic' : cfg.openaiKey ? 'openai' : null;
}

// Javni dio postavki koji smije vidjeti dashboard (bez tajni).
export function publicConfig(cfg = getConfig()) {
  const provider = activeProvider(cfg);
  return {
    provider,
    model: provider === 'openai' ? `OpenAI · ${cfg.openaiModel}` : provider === 'anthropic' ? `Anthropic · ${cfg.model}` : null,
    tradingEnabled: cfg.tradingEnabled,
    walletConfigured: Boolean(cfg.polyPrivateKey && cfg.polyFunder),
    aiConfigured: Boolean(provider),
    bankrollUsd: cfg.bankrollUsd,
    maxBetUsd: cfg.maxBetUsd,
    dailyLimitUsd: cfg.dailyLimitUsd,
    minEdge: cfg.minEdge,
    maxSlippage: cfg.maxSlippage,
    categories: cfg.categories,
    scanMode: cfg.scanMode,
    scanIntervalHours: cfg.scanIntervalHours,
    maxAnalysesPerRun: cfg.maxAnalysesPerRun,
  };
}
