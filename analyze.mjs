import Anthropic from '@anthropic-ai/sdk';
import { activeProvider } from './config.mjs';

// Pouzdani izvori po kategoriji. Claude smije pretraživati SAMO ove domene.
const COMMON = ['reuters.com', 'apnews.com', 'bbc.com', 'bbc.co.uk', 'ft.com', 'bloomberg.com', 'wsj.com', 'nytimes.com', 'economist.com', 'politico.com', 'axios.com'];
const BY_CATEGORY = {
  economy: ['federalreserve.gov', 'bls.gov', 'bea.gov', 'cmegroup.com', 'ecb.europa.eu', 'treasury.gov', 'imf.org'],
  politics: ['ballotpedia.org', 'fec.gov', 'cookpolitical.com', 'realclearpolling.com', 'whitehouse.gov', 'congress.gov', 'europa.eu'],
  crypto: ['coindesk.com', 'theblock.co', 'sec.gov', 'cftc.gov'],
  sports: ['espn.com', 'uefa.com', 'fifa.com', 'nba.com', 'nfl.com', 'theathletic.com'],
  esports: ['liquipedia.net', 'hltv.org', 'lolesports.com', 'gol.gg'],
};
export function trustedDomains(category) {
  return [...new Set([...(BY_CATEGORY[category] || []), ...COMMON])];
}

// Za kripto tržišta dodajemo trenutnu cijenu iz javnog API-ja.
async function cryptoContext(question) {
  const q = question.toLowerCase();
  const sym = q.includes('bitcoin') || /\bbtc\b/.test(q) ? 'BTC'
    : q.includes('ethereum') || /\beth\b/.test(q) ? 'ETH'
    : q.includes('solana') || /\bsol\b/.test(q) ? 'SOL' : null;
  if (!sym) return '';
  try {
    const r = await fetch(`https://api.coinbase.com/v2/prices/${sym}-USD/spot`, { signal: AbortSignal.timeout(5000) });
    const j = await r.json();
    return `\nTrenutna spot cijena ${sym}: ${j.data.amount} USD (Coinbase, ${new Date().toISOString()}).`;
  } catch { return ''; }
}

const SYSTEM = `Ti si oprezan, dobro kalibriran prognostičar (superforecaster).
Zadatak: procijeni vjerojatnost da se tržište riješi s "Yes".
Pravila:
- Pretražuj samo dopuštene pouzdane izvore. Ne izmišljaj činjenice ni izvore.
- Kreni od osnovne stope (koliko često se ovakvi događaji dogode), zatim prilagodi prema svježim, provjerenim informacijama.
- Pažljivo pročitaj pravila rješavanja tržišta; tržište se rješava po njima, ne po "duhu" pitanja.
- Izbjegavaj ekstremne vjerojatnosti (ispod 0.03 ili iznad 0.97) osim ako je ishod praktički potvrđen.
- Ako nema dovoljno informacija, reci to kroz nisku pouzdanost.
- Na kraju vrati ISKLJUČIVO JSON objekt, bez ikakvog drugog teksta.`;

const SCHEMA_HINT = `{
  "probability_yes": 0.0-1.0,
  "confidence": "low" | "medium" | "high",
  "base_rate": "kratko, hrvatski",
  "reasoning_hr": "najviše 4 rečenice, hrvatski",
  "key_factors": ["...", "..."],
  "resolution_risk": "low" | "medium" | "high",
  "sources": [{"title": "...", "url": "https://..."}]
}`;

export function extractJSON(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Model nije vratio JSON');
  return JSON.parse(text.slice(start, end + 1));
}

export function sanitizeAnalysis(j, allowed) {
  const p = Number(j.probability_yes);
  if (!Number.isFinite(p) || p < 0 || p > 1) throw new Error('Neispravna vjerojatnost');
  const conf = ['low', 'medium', 'high'].includes(j.confidence) ? j.confidence : 'low';
  const rr = ['low', 'medium', 'high'].includes(j.resolution_risk) ? j.resolution_risk : 'medium';
  const okDomain = (u) => {
    try {
      const h = new URL(u).hostname.replace(/^www\./, '');
      return allowed.some((d) => h === d || h.endsWith('.' + d));
    } catch { return false; }
  };
  return {
    probabilityYes: Math.min(0.99, Math.max(0.01, p)),
    confidence: conf,
    baseRate: String(j.base_rate || '').slice(0, 400),
    reasoning: String(j.reasoning_hr || '').slice(0, 1200),
    keyFactors: (Array.isArray(j.key_factors) ? j.key_factors : []).slice(0, 6).map((x) => String(x).slice(0, 200)),
    resolutionRisk: rr,
    sources: (Array.isArray(j.sources) ? j.sources : [])
      .filter((s) => s && okDomain(s.url))
      .slice(0, 6)
      .map((s) => ({ title: String(s.title || s.url).slice(0, 160), url: s.url })),
  };
}

export function buildUserPrompt(m, extra = '') {
  return `Danas je ${new Date().toISOString().slice(0, 10)}.
Tržište: ${m.question}${m.groupTitle ? ` (opcija: ${m.groupTitle})` : ''}
Događaj: ${m.eventTitle}
Zatvara se: ${m.endDate}
Pravila rješavanja:
"""${m.description}"""${extra}

Istraži pouzdane izvore i procijeni vjerojatnost ishoda "Yes".
Vrati JSON u ovom obliku:
${SCHEMA_HINT}`;
}

// Koji AI se koristi: AI_PROVIDER ako je zadan, inače onaj čiji ključ postoji (prednost Anthropic).
export const resolveProvider = activeProvider;

async function viaAnthropic(m, cfg, allowed, user, timeoutMs) {
  const client = new Anthropic({ apiKey: cfg.anthropicKey, timeout: timeoutMs, maxRetries: 1 });
  const res = await client.messages.create({
    model: cfg.model,
    max_tokens: 2000,
    system: SYSTEM,
    tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: cfg.maxSearchesPerMarket, allowed_domains: allowed }],
    messages: [{ role: 'user', content: user }],
  });
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  return {
    text,
    model: `anthropic · ${cfg.model}`,
    usage: { input: res.usage?.input_tokens ?? 0, output: res.usage?.output_tokens ?? 0, searches: res.usage?.server_tool_use?.web_search_requests ?? 0 },
  };
}

// OpenAI Responses API s web_search alatom i filtrom domena.
async function viaOpenAI(m, cfg, allowed, user, timeoutMs) {
  const call = async (withFilter) => {
    const tool = { type: 'web_search' };
    if (withFilter) tool.filters = { allowed_domains: allowed.slice(0, 20) };
    const res = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.openaiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: cfg.openaiModel,
        instructions: SYSTEM,
        input: user,
        tools: [tool],
        max_output_tokens: 6000,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, j };
  };
  let r = await call(true);
  // Ako API ne prihvati filter domena, ponovi bez njega (izvori se ionako filtriraju poslije).
  if (!r.ok && r.status === 400 && /filter|allowed_domains/i.test(JSON.stringify(r.j))) r = await call(false);
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${r.j?.error?.message || 'greška'}`);

  const parts = [];
  const cited = [];
  for (const item of r.j.output || []) {
    if (item.type !== 'message') continue;
    for (const c of item.content || []) {
      if (c.type === 'output_text') {
        parts.push(c.text);
        for (const a of c.annotations || []) if (a.type === 'url_citation') cited.push({ title: a.title || a.url, url: a.url });
      }
    }
  }
  const text = parts.join('\n') || r.j.output_text || '';
  const searches = (r.j.output || []).filter((x) => x.type === 'web_search_call').length;
  return {
    text,
    cited,
    model: `openai · ${cfg.openaiModel}`,
    usage: { input: r.j.usage?.input_tokens ?? 0, output: r.j.usage?.output_tokens ?? 0, searches },
  };
}

// Glavna analiza. Tržišnu cijenu NAMJERNO ne šaljemo modelu, da ga ne "usidri".
export async function analyzeMarket(m, cfg, { timeoutMs = 120000 } = {}) {
  const provider = resolveProvider(cfg);
  if (!provider) throw new Error('Nije postavljen ANTHROPIC_API_KEY ni OPENAI_API_KEY (ili AI_PROVIDER ne odgovara ključu)');
  const allowed = trustedDomains(m.category);
  const extra = m.category === 'crypto' ? await cryptoContext(m.question) : '';
  const user = buildUserPrompt(m, extra);

  const out = provider === 'openai'
    ? await viaOpenAI(m, cfg, allowed, user, timeoutMs)
    : await viaAnthropic(m, cfg, allowed, user, timeoutMs);

  const raw = extractJSON(out.text);
  // Ako model nije naveo izvore u JSON-u, uzmi citate koje je API vratio.
  if ((!Array.isArray(raw.sources) || !raw.sources.length) && out.cited?.length) raw.sources = out.cited;
  const parsed = sanitizeAnalysis(raw, allowed);
  return { ...parsed, provider, model: out.model, usage: out.usage };
}
