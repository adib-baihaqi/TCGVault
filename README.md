# TCG Vault: One Piece + Pokémon card tracker (JP + EN)

Scan your One Piece and Pokémon cards, find out exactly which version you have, see today's
price, and track what your whole collection is worth. Switch games with the toggle at the top.

- **Games**: One Piece Card Game (all sets) and Pokémon TCG (modern era: Scarlet & Violet and
  Mega Evolution, 2023 onward, incl. promos and starter decks). Pokémon card codes are
  set + number as printed on the card, e.g. `MEW 007/165` or `SV2A 015/165`; Normal,
  Reverse Holo / Mirror and Holo are separate versions with their own prices.
- **Prices for every version**: regular, parallel (alt art), super parallel/manga,
  SP, TR, promos and reprints are each priced separately.
  - 🇯🇵 **Japanese**: Yuyu-tei 遊々亭 ([One Piece](https://yuyu-tei.jp/sell/opc/),
    [Pokémon](https://yuyu-tei.jp/sell/poc/)) shop sell price in JPY,
    plus the buylist price (what the shop pays you) and stock status.
  - 🇺🇸 **English**: TCGplayer market price in USD, from the free daily mirror at
    [tcgcsv.com](https://tcgcsv.com).
  - Prices refresh automatically every 24 h (configurable) and build up a daily price history.
- **Scanner**: point your phone at a card (or upload a photo). It finds the card,
  reads the card number (e.g. `OP05-119`) with OCR, then compares the artwork against
  every printing with that number in both languages and picks the version that matches best.
  You confirm it and add it to your vault.
- **Vault**: quantity, condition, what you paid, and notes for each card. Shows total
  value, profit/loss, value over time, value by set and language, and your most valuable cards.
  Exports and imports CSV.
- **Set checklists**: for every JP and EN set, tap cards to mark them collected or not,
  with a completion % and how much of the set's value you own.
- **Ringgit first, with USD and JPY alongside**: every price and total is converted to
  **MYR (RM)**, with the **USD** and **JPY** amounts shown underneath. The shop's real
  price (JPY for Yuyu-tei, USD for TCGplayer) is highlighted, so you can always see what
  was converted. Exchange rates update automatically after each daily price refresh
  (open.er-api.com, free, no key). You can change the main currency and the extra
  currencies in Settings (SGD, IDR, EUR, ...).

## Run it

Requires Python 3.10+.

```bash
./run.sh          # macOS / Linux
run.bat           # Windows
```

Open http://localhost:8765 (or pass another port: `./run.sh 9000` / `run.bat 9000`). The first price download starts automatically and takes
about 5–8 minutes, because the scraper waits 1 s between requests to be polite to the shops.
You can watch its progress at the top of the page or start it by hand in **Settings**.

### Scanning from your phone
Run the app on your computer, then open `http://<your-computer-ip>:8765` on your phone
(same Wi-Fi network).

- Over plain `http://`, the **Take photo** button opens the phone camera. This works everywhere.
- A **live camera preview** with a framing guide needs HTTPS. The easiest way to get it is
  `tailscale serve`, `cloudflared tunnel`, or running uvicorn with a certificate
  (`--ssl-keyfile/--ssl-certfile`).
- "Add to Home Screen" installs it like an app.

Tips: one card per photo, card fills most of the frame, avoid glare on the number in
the bottom-right corner. If a number can't be read, type it in; the art matching still
picks the version.

## How it works

```
app/
  sources/yuyutei.py   JP scraper: set list → each set page → every printing + price (+ buylist)
  sources/tcgplayer.py EN: tcgcsv.com groups → products + prices (category 68 = One Piece)
  variants.py          turns "シャンクス(パラレル)(スーパーパラレル)" / "Shanks (Parallel) (Manga)"
                       into a shared version category: Base / Parallel / Manga / SP / TR / Promo
  refresh.py           pulls everything into SQLite, records daily price history
  scan.py              OpenCV card detection + perspective fix → RapidOCR reads the code
                       → visual similarity vs. every printing image with that code
  main.py              FastAPI JSON API + serves the web app
static/                single-page web app (vanilla JS, no build step)
data/                  tracker.db (your collection, keep it backed up!) + image cache
```

The data folder can live elsewhere: set the `OPTCG_DATA` environment variable to its path
(e.g. `setx OPTCG_DATA C:\TCGVault-data`, then restart the app).

Each version in each language is a separate "printing" with its own price. Your vault
stores which printing you own, so a JP manga Shanks and an EN regular Shanks are
valued separately.

## Notes
- Prices are scraped from public pages for personal use. Keep the refresh interval
  reasonable (the default is once a day).
- If Yuyu-tei changes its page layout, the parser is in `app/sources/yuyutei.py`
  (`div.card-product`, `img.card[alt]` = "CODE RARITY NAME", `strong` = price).
- Adding another price source means writing a module that returns items with
  `card_code / rarity / name / price / image_url` and registering it in `refresh.py`.
