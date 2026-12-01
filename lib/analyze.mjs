import { demoRequested } from './demo.mjs';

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

// Anthropic može odbiti cijeli web_search zahtjev ako je i jedna domena
// u allowed_domains nedostupna njegovu crawleru. U tom slučaju uklonimo
// isključivo domene koje je Anthropic izričito odbio i pokušamo ponovno.
// Nikad ne uklanjamo allowed_domains filter niti proširujemo popis izvora.
export function inaccessibleDomains(error) {
  if (error?.status !== 400) return [];
  const text = String(error?.message || '');
  const match = text.match(/The following domains are not accessible to our user agent:\s*\[([^\]]+)\]/i);
  if (!match) return [];
  return [...match[1].matchAll(/['"]([a-z0-9.-]+)['"]/gi)].map((m) => m[1].toLowerCase());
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

// Glavna analiza. Tržišnu cijenu NAMJERNO ne šaljemo modelu, da ga ne "usidri".
export async function analyzeMarket(m, cfg, { timeoutMs = 120000 } = {}) {
  if (demoRequested()) throw new Error('Anthropic API pozivi isključeni su u Demo Modeu.');
  if (!cfg.openaiKey) throw new Error('OPENAI_API_KEY nije postavljen');
  // A very large allowlist makes the provider try too many hosts before
  // returning. Keep four category-specific sources and four common news
  // sources so each market finishes within the worker budget.
  const allowed = [...new Set([
    ...(BY_CATEGORY[m.category] || []).slice(0, 4),
    ...COMMON.slice(0, 4),
  ])];
  const extra = m.category === 'crypto' ? await cryptoContext(m.question) : '';

  const user = `Danas je ${new Date().toISOString().slice(0, 10)}.
Tržište: ${m.question}${m.groupTitle ? ` (opcija: ${m.groupTitle})` : ''}
Događaj: ${m.eventTitle}
Zatvara se: ${m.endDate}
Pravila rješavanja:
"""${m.description}"""${extra}

Istraži pouzdane izvore i procijeni vjerojatnost ishoda "Yes".
Vrati JSON u ovom obliku:
${SCHEMA_HINT}`;

  let searchDomains = allowed;
  let res;
  // Most commonly all unavailable domains are returned together; allow a
  // bounded second/third attempt if the provider exposes further rejected hosts.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { authorization: `Bearer ${cfg.openaiKey}`, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: cfg.model,
          tools: [{ type: 'web_search', filters: { allowed_domains: searchDomains }, search_context_size: 'low' }],
          tool_choice: 'required',
          include: ['web_search_call.action.sources'],
          input: [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }],
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(payload?.error?.message || `OpenAI API ${response.status}`);
        error.status = response.status;
        throw error;
      }
      res = payload;
      break;
    } catch (error) {
      const rejected = inaccessibleDomains(error);
      if (!rejected.length) throw error;
      const next = searchDomains.filter((d) => !rejected.includes(d));
      if (!next.length) {
        throw new Error('AI pretraživanje nije dostupno: Anthropic ne može pristupiti nijednom dopuštenom izvoru.');
      }
      if (next.length === searchDomains.length || attempt === 2) {
        throw new Error('AI pretraživanje ne može koristiti dopuštene izvore. Provjeri dostupnost Anthropic pretraživanja.');
      }
      console.warn('Anthropic web_search: uklanjam nedostupne domene', searchDomains.filter((d) => !next.includes(d)));
      searchDomains = next;
    }
  }
  if (!res) throw new Error('AI nije vratio rezultat pretraživanja.');

  const text = res.output_text || (res.output || [])
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content || [])
    .filter((part) => part.type === 'output_text' || part.type === 'text')
    .map((part) => part.text)
    .join('\n') || (res.content || [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
  const parsed = sanitizeAnalysis(extractJSON(text), searchDomains);
  return {
    ...parsed,
    model: cfg.model,
    usage: { input: res.usage?.input_tokens ?? 0, output: res.usage?.output_tokens ?? 0, searches: (res.output || []).filter((item) => item.type === 'web_search_call').length },
  };
}
