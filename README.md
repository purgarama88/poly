# Prognoza: sustav predikcije za Polymarket

Sustav svakih nekoliko sati:

1. povuče aktivna tržišta s Polymarketa u odabranim kategorijama (ekonomija/Fed, politika, kripto, sport, esport),
2. za svako tržište pusti AI (Claude ili OpenAI) da pretraži **samo pouzdane izvore** (Reuters, AP, BBC, Fed, BLS, Liquipedia, ESPN…) i procijeni vjerojatnost, **bez da vidi cijenu na tržištu**,
3. procjenu konzervativno "povuče" prema tržištu ovisno o pouzdanosti,
4. izračuna prednost, očekivani povrat, predloženi ulog (¼ Kelly) i **ocjenu rizika 0–100**,
5. sve prikaže u dashboardu, gdje ti jednim klikom **odobriš ili odbiješ** kupnju.

Kupnja se nikad ne izvršava sama. Prije svake kupnje server ponovo provjerava trenutnu cijenu, prednost, limite i starost procjene.

## Struktura

```
public/index.html                  dashboard (prijava lozinkom)
netlify/functions/api.mjs           API za dashboard (/api/*)
netlify/functions/scheduled-scan.mjs  pokreće se svakih 20 min
netlify/functions/scan-background.mjs skeniranje + AI analize (do 15 min)
lib/                                logika (Polymarket, AI, rizik, trgovanje, pohrana)
test/                               testovi (npm test)
```

Podaci se spremaju u **Netlify Blobs**, pa ne treba nikakva baza.

## Deploy na Netlify

Funkcije imaju npm pakete, pa **drag & drop deploy ne radi**. Koristi Git ili Netlify CLI.

**Opcija A: GitHub (preporučeno)**
1. Napravi privatni GitHub repo i pushaj ovaj folder.
2. Netlify → *Add new project* → *Import an existing project* → odaberi repo. Build postavke čita iz `netlify.toml`, ne treba ništa mijenjati.

**Opcija B: CLI**
```bash
npm install
npx netlify-cli login
npx netlify-cli init
npx netlify-cli deploy --prod
```

### 1. Environment variables

Netlify → *Site configuration → Environment variables*. Nakon svake promjene napravi novi deploy.

| Varijabla | Obavezno | Opis |
|---|---|---|
| `DASHBOARD_PASSWORD` | da | Lozinka za dashboard. Dugačka i jedinstvena, jer tko je zna, može odobravati kupnje. |
| `OPENAI_API_KEY` | da za AI | Ključ s platform.openai.com |
| `OPENAI_MODEL` | ne | Zadano `gpt-5`. Model mora podržavati web_search alat. |
| `TRADING_ENABLED` | ne | `false` (zadano) = papirnato. `true` = pravi nalozi. |
| `PAPER_ALLOW_HIGH_RISK` | ne | `false` (zadano); lokalno `true` dopušta simulaciju high-risk tržišta. Ne uključuje live trading. |
| `POLY_PRIVATE_KEY` | za live | Privatni ključ novčanika (vidi dolje) |
| `POLY_FUNDER_ADDRESS` | za live | Adresa Polymarket novčanika s USDC-om |
| `POLY_SIGNATURE_TYPE` | za live | `1` = račun preko e-maila, `2` = MetaMask/browser novčanik, `0` = običan EOA |
| `BANKROLL_USD` | ne | Ukupni iznos za oklade, za izračun uloga (zadano 100) |
| `MAX_BET_USD` | ne | Maks. po okladi (zadano 5) |
| `DAILY_LIMIT_USD` | ne | Maks. ukupno dnevno (zadano 20) |
| `MIN_EDGE` | ne | Min. prednost za signal (zadano 0.08 = 8 postotnih bodova) |
| `MAX_SLIPPAGE` | ne | Koliko cijena smije porasti od signala do kupnje (zadano 0.02) |
| `CATEGORIES` | ne | Zadano `economy,politics,crypto,sports,esports` |
| `MAX_ANALYSES_PER_RUN` | ne | AI analiza po skeniranju (zadano 6) |
| `SCAN_INTERVAL_HOURS` | ne | Razmak između skeniranja (zadano 4) |
| `SCAN_MODE` | ne | `background` (zadano), `inline` ili `local-background` za Netlify Dev |

Ostale postavke (filtri volumena, likvidnosti, cijene i roka) nalaze se u `lib/config.mjs`.

### 2. Regija funkcija

Polymarket blokira trgovanje iz nekih država, a Netlify funkcije po defaultu rade u SAD-u.
Netlify → *Site configuration → Build & deploy → Functions → Functions region* → odaberi EU regiju (npr. Frankfurt) i napravi novi deploy.
Zatim u dashboardu otvori karticu **Sustav → Pristup s lokacije servera**: mora pisati **Dopušteno**. Ako tvoj plan ne nudi izbor regije, pravo trgovanje s Netlifyja vjerojatno neće raditi, ali papirnato hoće.

Provjeri i Polymarketove uvjete korištenja za Hrvatsku.

### 3. Background funkcije

Skeniranje koristi background funkciju (do 15 min), jer jedna AI analiza s pretraživanjem traje 20–60 s.
Ako tvoj Netlify plan nema background funkcije, postavi `SCAN_MODE=inline`. Sustav će tada svakih 20 minuta analizirati jedno tržište, uz kraće vrijeme i manje pretraga.
Za lokalni Netlify Dev postavi `SCAN_MODE=local-background` i `LOCAL_FILE_STORE=1`: zaseban lokalni worker nastavlja skeniranje nakon HTTP odgovora, a dashboard čita iste rezultate bez prekida nakon 30 sekundi.

## AI: OpenAI

Sustav koristi OpenAI Responses API s web pretraživanjem ograničenim na pouzdane domene.
Kod OpenAI-ja sustav pokušava ograničiti pretraživanje na pouzdane domene. Ako API to ne prihvati, pretražuje bez ograničenja, ali u procjenu i dalje ulaze samo izvori s popisa pouzdanih domena.
Koji se AI trenutno koristi vidiš u dashboardu pod **Sustav → AI model**.

## Polymarket novčanik (samo za pravo trgovanje)

- **Napravi zaseban račun ili novčanik samo za ovaj sustav**, s malim iznosom USDC-a. Nikad ne koristi glavni novčanik.
- Račun preko e-maila: u postavkama Polymarketa nađi opciju za izvoz privatnog ključa (export private key) i to je `POLY_PRIVATE_KEY`. Adresa tvog Polymarket novčanika (gdje je USDC) je `POLY_FUNDER_ADDRESS`, a `POLY_SIGNATURE_TYPE=1`.
- MetaMask: privatni ključ MetaMask računa, Polymarket proxy adresa kao funder, `POLY_SIGNATURE_TYPE=2`.
- Privatni ključ upisuješ **samo** u Netlify environment variables. Ne šalji ga nikome, pa ni u chat.

## Preporučeni početak

1. Deploy s `TRADING_ENABLED=false` i bez Polymarket ključeva.
2. **Barem 3–4 tjedna papirnato.** Odobravaj ili odbijaj prilike kao da su prave.
3. Prati karticu **Točnost**. Brier score prilagođene procjene mora biti dosljedno niži od tržišnog, na 50+ riješenih tržišta. Ako nije, sustav nema prednost i pravi novac nema smisla.
4. Tek tada dodaj ključeve, stavi `TRADING_ENABLED=true` i drži niske limite.

Filtar **Najniži rizik** (zadani) prikazuje prilike s ocjenom rizika ≤ 30. To su uglavnom tržišta sa službenim izvorima (npr. Fed), visokom likvidnošću, uskim rasponom, visokom pouzdanošću procjene i jasnim pravilima. Niži rizik ne znači sigurnu zaradu.

## Troškovi

- Netlify: besplatni plan je obično dovoljan, osim background funkcija i izbora regije (ovisi o planu).
- AI API (Claude ili OpenAI): jedna analiza s pretraživanjem košta približno $0,03–0,15. Uz 6 analiza svaka 4 sata to je oko $1–4 dnevno. Smanji `MAX_ANALYSES_PER_RUN` ili povećaj `SCAN_INTERVAL_HOURS` za manji trošak.

## Testovi

```bash
npm install
npm test
```

Testovi provjeravaju izračune i cijeli tok (skeniranje → signal → odbijanje kod pomaka cijene → papirnata kupnja → limiti) s lažnim podacima, bez mreže.

## Važno

Ovo je alat za odlučivanje, ne garancija zarade. Tržišta predviđanja su učinkovita, a većina sudionika dugoročno ne pobjeđuje tržište. Ulaži samo iznos koji si spreman izgubiti.

## Demo deploy

Za javni demo postavi `DEMO_MODE=true`, `TRADING_ENABLED=false` i zaseban `DEMO_STORE_NAME` na odvojenom Netlify siteu. Nemoj postaviti wallet klju�eve ni `OPENAI_API_KEY`: Demo Mode ih ne koristi i blokira stvarne Polymarket, AI i trading pozive. Detaljni koraci su u [docs/LOCAL_DEMO.md](docs/LOCAL_DEMO.md).
