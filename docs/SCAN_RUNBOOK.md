# Poly — upute za skeniranje i dijagnostiku (Deploy Preview)

## Što je popravljeno
- Autorizirani `POST /api/scan` najprije pokušava Netlify background funkciju (status 202).
- Ako Netlify vrati 401 ili 403, API **ne otključava Netlify zaštitu** i ne šalje tajni ključ pregledniku. Umjesto toga izravno izvršava najviše **jednu** analizu unutar ograničenog vremena (45 s deadline, 35 s AI timeout).
- `GET /api/scan-status` je zaštićen istom lozinkom kao dashboard i vraća napredak, fazu i završetak. UI provjerava stanje svakih 4 s; procjena preostalog vremena nije garancija.
- Dohvat kategorija iz Polymarketa radi paralelno, a potpuna nedostupnost se više ne prikazuje kao "nema rezultata".
- Deploy Preview koristi `getDeployStore` pa **ne čita ni ne mijenja produkcijsku Blob pohranu**. Svaki novi Deploy Preview ima vlastite prazne podatke.
- Stvarni nalozi blokirani su izvan Netlify production konteksta.

## Testiranje u Netlify Deploy Previewu
1. U *Project configuration → Environment variables* postavi vrijednosti **za Deploy Previews** i *Functions* scope:
   - `DASHBOARD_PASSWORD` — jaka lozinka (nikad ne stavljati u GitHub ili chat).
   - `ANTHROPIC_API_KEY` — trenutačni modul analize koristi samo Anthropic.
   - `TRADING_ENABLED=false`.
2. Pokreni novi Deploy Preview; u Functions provjeri jesu li `api` i `scan-background` objavljene.
3. Prijavi se u preview lozinkom koja vrijedi za Deploy Previews.
4. Pritisni **Skeniraj sada**. Ako background vraća 401/403, očekuje se poruka o ograničenom inline fallbacku.
5. Na dashboardu prati oznaku skeniranja, preostalo/proteklo vrijeme, fazu, broj kandidata i stanje završetka.
6. Ako nema analiza: pogledaj greške u dashboardu, **Sustav → Zadnja skeniranja**, pa Netlify *Logs & metrics → Functions*. U rezultatima isključi `Samo sa signalom` i odaberi `Svi`.
7. U previewu automatski scheduled job **ne radi po cron rasporedu**: testiraj ručno gumbom ili iz Netlify UI pomoću *Run now*.

## Ograničenja
- Automatski background scan i dalje može zahtijevati pregled Netlify *Visitor access* i Functions logs. Fallback nije zamjena za potpuno ispravno background pokretanje.
- Synchronous fallback obrađuje najviše jednu novu analizu; složeni AI pozivi mogu isteći prije završetka. Rezultat se ne smije prikazivati kao uspješan ako log sadržava greške.
- **Ne spajati PR #2 s PR #1 bez integracijskog testiranja**. PR #1 donosi bolju konkurentnu zaštitu zaključavanja; trenutni scan-lock u PR #2 nije transakcijski.
- Ne uključivati stvarno trgovanje dok nisu potvrđeni produkcijski tok, evidencija naloga, usklađenost i kalibracija predikcija.

## Lokalni automatski testovi
```sh
npm ci
TRADING_ENABLED=false LOCAL_MEMORY_STORE=1 npm test
```
Testovi koriste mock podatke i ne potvrđuju stvarnu AI/Polymarket dostupnost na Netlifyju.
