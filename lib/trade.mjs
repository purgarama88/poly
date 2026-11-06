import { ClobClient, Side, OrderType, Chain } from '@polymarket/clob-client';
import { createWalletClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { polygon } from 'viem/chains';
import { fetchBook, costToFill } from './polymarket.mjs';
import { getJSON, setJSON, listJSON, marketKey, tradeKey } from './store.mjs';

const CLOB_HOST = 'https://clob.polymarket.com';

async function getClient(cfg) {
  if (!cfg.polyPrivateKey || !cfg.polyFunder) throw new Error('POLY_PRIVATE_KEY i POLY_FUNDER_ADDRESS nisu postavljeni');
  const pk = cfg.polyPrivateKey.startsWith('0x') ? cfg.polyPrivateKey : `0x${cfg.polyPrivateKey}`;
  const wallet = createWalletClient({ account: privateKeyToAccount(pk), chain: polygon, transport: http() });
  const l1 = new ClobClient(CLOB_HOST, Chain.POLYGON, wallet);
  const creds = await l1.createOrDeriveApiKey();
  return new ClobClient(CLOB_HOST, Chain.POLYGON, wallet, creds, cfg.polySignatureType, cfg.polyFunder);
}

const todayKey = () => new Date().toISOString().slice(0, 10);

export async function spentToday(mode) {
  const trades = await listJSON('trade/');
  return trades
    .filter((t) => t.at.slice(0, 10) === todayKey() && t.ok && (!mode || t.mode === mode))
    .reduce((s, t) => s + t.usd, 0);
}

export const roundToTick = (p, tick) => {
  const dec = Math.max(0, Math.round(-Math.log10(tick)));
  return Number((Math.floor(p / tick + 1e-9) * tick).toFixed(dec));
};

// Izvršava kupnju koju je korisnik odobrio u dashboardu.
// Svi zaštitni uvjeti provjeravaju se ponovo na serveru, s TRENUTNOM cijenom.
export async function executeApproved(id, requestedUsd, cfg) {
  const rec = await getJSON(marketKey(id));
  if (!rec) throw new Error('Tržište nije pronađeno');
  if (rec.status !== 'open') throw new Error(`Status je "${rec.status}", kupnja nije moguća`);
  const sig = rec.signal;
  if (!sig || sig.blocked || !sig.stakeUsd) throw new Error('Nema aktivnog signala za kupnju');

  const ageH = (Date.now() - new Date(rec.analyzedAt).getTime()) / 36e5;
  if (ageH > cfg.oppMaxAgeHours) throw new Error(`Procjena je stara ${ageH.toFixed(1)} h (limit ${cfg.oppMaxAgeHours} h). Pokreni novo skeniranje.`);

  const usd = Math.round(Math.min(Number(requestedUsd) || sig.stakeUsd, cfg.maxBetUsd) * 100) / 100;
  if (usd <= 0) throw new Error('Iznos mora biti veći od 0');

  const mode = cfg.tradingEnabled ? 'live' : 'paper';
  const spent = await spentToday(mode);
  if (spent + usd > cfg.dailyLimitUsd + 1e-9) throw new Error(`Dnevni limit: potrošeno $${spent.toFixed(2)} od $${cfg.dailyLimitUsd}`);

  const token = sig.side === 'YES' ? rec.tokenYes : rec.tokenNo;
  const book = await fetchBook(token);
  if (!book.bestAsk) throw new Error('Nema ponuda u knjizi naloga');
  if (book.bestAsk > sig.ask + cfg.maxSlippage) {
    throw new Error(`Cijena se pomaknula: signal ${sig.ask}, sada ${book.bestAsk} (dopušteno +${cfg.maxSlippage})`);
  }
  const maxPrice = Math.min(0.99, roundToTick(sig.ask + cfg.maxSlippage, book.tickSize));
  const fill = costToFill(book.asks, usd, maxPrice);
  if (!fill.filled) throw new Error(`Nema dovoljno ponuda do cijene ${maxPrice} za $${usd}`);
  const edgeNow = sig.prob - fill.avgPrice;
  if (edgeNow < cfg.minEdge) throw new Error(`Prednost po trenutnoj cijeni je ${(edgeNow * 100).toFixed(1)} pb, ispod minimuma ${(cfg.minEdge * 100).toFixed(0)} pb`);
  if (fill.shares < book.minOrderSize) throw new Error(`Premalo dionica (${fill.shares.toFixed(2)}), minimum je ${book.minOrderSize}`);

  const trade = {
    marketId: id, question: rec.question, url: rec.url, side: sig.side, token,
    usd, expectedPrice: fill.avgPrice, expectedShares: fill.shares, maxPrice,
    probAtTrade: sig.prob, mode, at: new Date().toISOString(), ok: false,
  };

  if (mode === 'paper') {
    trade.ok = true;
    trade.response = { note: 'Papirnata kupnja (TRADING_ENABLED nije true)' };
  } else {
    const client = await getClient(cfg);
    const resp = await client.createAndPostMarketOrder(
      { tokenID: token, amount: usd, side: Side.BUY, price: maxPrice },
      { tickSize: String(book.tickSize), negRisk: book.negRisk },
      OrderType.FOK,
    );
    trade.response = resp;
    trade.ok = Boolean(resp?.success ?? resp?.orderID);
    if (!trade.ok) {
      await setJSON(tradeKey(id), trade);
      throw new Error(`Polymarket je odbio nalog: ${resp?.errorMsg || resp?.error || JSON.stringify(resp).slice(0, 200)}`);
    }
  }

  await setJSON(tradeKey(id), trade);
  rec.status = 'bought';
  rec.boughtAt = trade.at;
  await setJSON(marketKey(id), rec);
  return trade;
}
