# Demo Mode: localno ili online

Demo Mode koristi deterministička sintetička tržišta. Ne zove Polymarket, OpenAI, wallet ili stvarno trgovanje.

## Lokalno

U `.env` postavi:

```dotenv
DASHBOARD_PASSWORD=tvoja_lokalna_lozinka
DEMO_MODE=true
LOCAL_MEMORY_STORE=1
TRADING_ENABLED=false
```

Pokreni `npm run dev`, otvori `http://localhost:8888` i prijavi se. Kartica **Paper Trading -> Demo laboratorij** omogućuje virtualni nalog, pomak cijene, ručni ishod i reset.

## Netlify demo deploy

Za javni demo napravi zaseban Netlify site ili deploy context. Postavi:

```dotenv
DASHBOARD_PASSWORD=duga_jedinstvena_demo_lozinka
DEMO_MODE=true
TRADING_ENABLED=false
DEMO_STORE_NAME=polypredict-demo
```

Na demo siteu nemoj postavljati `POLY_PRIVATE_KEY`, `POLY_FUNDER_ADDRESS` ni `OPENAI_API_KEY`. Netlify Blobs tada koristi `polypredict-demo`, odvojeno od produkcijskog `polypredict` storea. Demo zahtjevi ostaju aktivni i na javnoj domeni, ali sve tržište, nalozi i P&L ostaju sintetički.

Za produkcijski site ostavi `DEMO_MODE=false` i koristi zasebnu lozinku. Ne prebacuj postojeći produkcijski site u Demo Mode.

## Provjera

```powershell
npm test
```

Testovi potvrđuju da Demo Mode ne radi vanjske pozive, da su virtualni nalozi i settlement funkcionalni te da online demo koristi zaseban store namespace.
