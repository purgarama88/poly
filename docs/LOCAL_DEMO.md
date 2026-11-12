# Poly — lokalni Demo Mode (bez Netlify deploya i vanjskih API-ja)

## Aktivacija u VS Codeu (Windows)
1. Otvori PowerShell terminal u mapi projekta.
2. Pokreni:
   ```powershell
   git fetch origin
   git switch feature/local-demo-mode-no-deploy
   npm ci
   ```
   Ako imaš lokalne promjene, Git može odbiti promjenu grane; **nemoj** brisati ili resetirati datoteke dok ne sačuvaš promjene.
3. U svojoj lokalnoj `.env` datoteci (nije u GitHubu) postavi:
   ```dotenv
   DASHBOARD_PASSWORD=tvoja_lokalna_lozinka
   DEMO_MODE=true
   LOCAL_MEMORY_STORE=1
   TRADING_ENABLED=false
   ```
   Za demo **ne trebaju** `ANTHROPIC_API_KEY`, `POLY_PRIVATE_KEY` ni sredstva.
4. Zaustavi prethodni `netlify dev` (Ctrl+C) i pokreni `netlify dev`, zatim otvori `http://localhost:8888` i prijavi se svojom lokalnom lozinkom.
5. Otvori karticu **Paper Trading → Demo laboratorij**. Odaberi *Potvrdi paper nalog* uz prijedlog, zatim *Pomakni cijenu* i *Ishod DA* / *Ishod NE*. Provjeri realizirani P&L i graf.
6. Gumb **Resetiraj demo** briše testna tržišta, naloge i rezultate te vraća početno stanje.

## Sigurnosna ograničenja
- `DEMO_MODE=true` bez `LOCAL_MEMORY_STORE=1` **ne radi**. Zahtjevi s vanjskih domena odbijaju se.
- Kad je Demo Mode tražen, blokirani su stvarno skeniranje, Anthropic i Polymarket pozivi, legacy izvršavanje, cron i background skeniranje.
- Virtualni paper nalozi čitaju isključivo **lokalni, deterministički demo orderbook**, bez mrežnih poziva i bez korištenja walleta.
- Nijedna procjena ili tržište nisu stvarni; svi naslovi imaju oznaku [DEMO].
- Pohrana je **memorijska**; nestaje nakon ponovnog pokretanja lokalnog servera. Ne koristi Netlify Blobs.
- Ne pokretati javni deploy Demo Modea. `[skip netlify]` u commitima sprečava Netlify branch deploy; nije zamjena za lokalne zaštite koda.

## Testovi bez mreže
```powershell
npm test
```
Datoteka `test/demo.test.mjs` postavlja lažni `fetch` koji namjerno odbija svaki vanjski poziv, pa testira otvaranje virtualnog YES naloga, promjenu cijene, realizirani dobitak i gubitak NO naloga, reset te zaštitu lokalnog načina rada.

> Prije povratka na stvarne podatke ukloni `DEMO_MODE=true` iz lokalne `.env` datoteke i ponovno pokreni server. Samo uklanjanje demo načina **ne** uključuje stvarno trgovanje.
