# Poly — Paper Trading (virtualni portfelj)

## Što je uključeno
- Nova kartica **Paper Trading** potpuno je odvojena od stare kartice *Nalozi* i od live Polymarket izvršavanja.
- Poluautomatski način: AI prikazuje prijedloge, **korisnik potvrđuje svaki paper nalog**.
- Početni virtualni kapital **$1000**, maksimum **$10 po nalogu ili manji AI preporučeni ulog**, dnevni limit **$100**, min. edge **8 postotnih bodova**, dopušten rizik **low/medium**.
- Dodatne zaštite: svježa analiza, validna YES/NO strana, aktivno tržište, ponovna provjera bid/ask cijene, veličina i likvidnost, max slippage, virtualni saldo, limit i blokada dvostrukog naloga.
- Virtualni nalozi zapisuju se pod `paper/order/<marketId>`; nemaju poziv koji stvara stvarne Polymarket naloge. Za utrku paralelnih paper naloga koristi se zaseban CAS lease.
- Vrednovanje otvorenih pozicija po zadnjem dohvaćenom **best bidu**, a ako bid nedostaje koristi se jasno označena **troškovna osnovica**. Klik *Osvježi tržišne cijene* ažurira ponude. Cijene nisu garantiran izlazni fill.
- Riješeni nalozi obračunavaju se nakon što standardni skener zabilježi Polymarket ishod. Prikazuju se realizirani P&L, uspješnost i povijest.
- Graf prikazuje **stvarno spremljene snimke** portfelja nakon naloga i osvježavanja, bez izmišljene povijesti.
- Tooltipovi (?) dostupni su klikom ili tipkovnicom uz metrike, filtre, tablice, prijedloge i potvrdu naloga.

## Ograničenja
- Nema auto-postavljanja paper naloga ni novih stvarnih naloga; odluku potvrđuje korisnik.
- Nema simulacije prodaje prije razrješenja ni tržišnih naknada; nerealizirani P&L je indikativan.
- Mark-to-market je **na zahtjev**, ne kontinuirano live-streamanje. Max 15 pozicija po osvježavanju; neosvježene ostaju sa zadnjom cijenom.
- Stari paper nalozi u `trade/` ne prelaze automatski u novi virtualni ledger, da se ne pokvari računovodstvo.
- Podaci za Deploy Preview imaju izoliranu pohranu i ne predstavljaju stanje produkcije.
- Postavke početnog bankrolla i paper limita trenutačno su konzervativne konstante u `lib/paper.mjs`, ne korisnički izmjenjive u aplikaciji.

## Provjera
`npm ci && npm test` koristi mock tržišta i nikad ne šalje stvarne naloge.
Ručna provjera: otvori Paper Trading, pregledaj tooltipe, nakon skeniranja otvori simulirani nalog, potvrdi, osvježi cijene, provjeri virtualni saldo i otvorene pozicije. Pravo trgovanje ostavi isključeno.
